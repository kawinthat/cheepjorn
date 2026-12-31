// Small WebCrypto helpers. No third-party crypto code.

const utf8 = new TextEncoder();

/** WebCrypto wants plain ArrayBuffer-backed views; this keeps the types honest. */
export type Bytes = Uint8Array<ArrayBuffer>;

export const bytes = (s: string): Bytes => new Uint8Array(utf8.encode(s));

export function toBase64(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

export function fromBase64(s: string): Bytes {
  const raw = atob(s);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export const toBase64Url = (b: Uint8Array): string =>
  toBase64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export function fromBase64Url(s: string): Bytes {
  const t = s.replace(/-/g, "+").replace(/_/g, "/");
  return fromBase64(t + "=".repeat((4 - (t.length % 4)) % 4));
}

export async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(s)));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Compares without leaking where the first difference is. */
export function safeEqual(a: string, b: string): boolean {
  const x = bytes(a), y = bytes(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export const randomToken = (size = 32): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(size)));

/** Random string from an alphabet, without modulo bias. */
export function randomCode(length: number, alphabet: string): string {
  const limit = 256 - (256 % alphabet.length);
  let out = "";
  while (out.length < length) {
    for (const x of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (x < limit && out.length < length) out += alphabet[x % alphabet.length];
    }
  }
  return out;
}

const PBKDF2_ROUNDS = 600_000;

async function pbkdf2(pass: string, salt: Bytes, rounds: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", bytes(pass), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, key, 256),
  );
}

export async function hashPasscode(pass: string, rounds = PBKDF2_ROUNDS): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return ["pbkdf2-sha256", rounds, toBase64Url(salt), toBase64Url(await pbkdf2(pass, salt, rounds))].join("$");
}

export async function verifyPasscode(pass: string, stored: string): Promise<boolean> {
  const [scheme, rounds, salt, hash] = stored.split("$");
  if (scheme !== "pbkdf2-sha256" || !rounds || !salt || !hash) return false;
  return safeEqual(toBase64Url(await pbkdf2(pass, fromBase64Url(salt), Number(rounds))), hash);
}

export async function hmacSha256Base64(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toBase64(new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes(message))));
}
