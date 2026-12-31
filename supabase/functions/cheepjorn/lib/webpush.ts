// Web Push: message encryption (RFC 8291) and sender identification (RFC 8292).
// The phone's push service only ever sees ciphertext, never the health text.

import { type Bytes, bytes, fromBase64Url, toBase64Url } from "./crypto.ts";

export interface PushKeys {
  publicKey: string; // uncompressed P-256 point, base64url
  privateJwk: JsonWebKey;
}

export interface Subscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface PushResult {
  ok: boolean;
  gone: boolean; // the phone unsubscribed; forget this address
  status: number;
}

const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/,
];

/** Only real push services are allowed, so a stored address can't point the server at something else. */
export function isPushEndpoint(endpoint: string, extraHost?: string): boolean {
  try {
    const u = new URL(endpoint);
    if (extraHost && u.host === extraHost) return true;
    return u.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}

const concat = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}

const rawPublic = async (key: CryptoKey): Promise<Bytes> => new Uint8Array(await crypto.subtle.exportKey("raw", key));

export async function createPushKeys(): Promise<PushKeys> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  return {
    publicKey: toBase64Url(await rawPublic(pair.publicKey)),
    privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey),
  };
}

export interface EncryptOptions {
  /** Fixed values, used only to check against the RFC's published example. */
  salt?: Bytes;
  sender?: CryptoKeyPair;
}

export async function encryptPayload(sub: Subscription, text: string, opt: EncryptOptions = {}): Promise<Bytes> {
  const phonePublic = fromBase64Url(sub.p256dh);
  const authSecret = fromBase64Url(sub.auth);
  const salt = opt.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const sender = opt.sender ??
    await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const senderPublic = await rawPublic(sender.publicKey);

  const phoneKey = await crypto.subtle.importKey("raw", phonePublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: phoneKey }, sender.privateKey, 256));

  const ikm = await hkdf(authSecret, shared, concat(bytes("WebPush: info\0"), phonePublic, senderPublic), 32);
  const cek = await hkdf(salt, ikm, bytes("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, bytes("Content-Encoding: nonce\0"), 12);

  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(bytes(text), new Uint8Array([2]))),
  );
  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096);
  return concat(salt, recordSize, new Uint8Array([senderPublic.length]), senderPublic, sealed);
}

async function senderToken(endpoint: string, keys: PushKeys, contact: string, now: Date): Promise<string> {
  const part = (o: unknown) => toBase64Url(bytes(JSON.stringify(o)));
  const unsigned = part({ typ: "JWT", alg: "ES256" }) + "." +
    part({ aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: contact });
  const key = await crypto.subtle.importKey("jwk", keys.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, bytes(unsigned)));
  return unsigned + "." + toBase64Url(sig);
}

export async function sendPush(
  sub: Subscription,
  payload: unknown,
  keys: PushKeys,
  opt: { contact: string; urgent?: boolean; now: Date; fetch: typeof fetch },
): Promise<PushResult> {
  const res = await opt.fetch(sub.endpoint, {
    method: "POST",
    headers: {
      "Authorization": `vapid t=${await senderToken(sub.endpoint, keys, opt.contact, opt.now)}, k=${keys.publicKey}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "86400",
      "Urgency": opt.urgent ? "high" : "normal",
    },
    body: await encryptPayload(sub, JSON.stringify(payload)),
  });
  await res.body?.cancel();
  return { ok: res.ok, gone: res.status === 404 || res.status === 410, status: res.status };
}
