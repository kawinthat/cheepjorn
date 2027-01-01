// Stand-ins for the two outside services: WHOOP and the phone's push service.
// They are deliberately strict, so a request the real service would refuse is refused here too.

import { Buffer } from "node:buffer";
import { createECDH, randomBytes } from "node:crypto";
import ece from "npm:http_ece@1.2.1";
import { fromBase64Url, hmacSha256Base64, toBase64Url } from "../../supabase/functions/cheepjorn/lib/crypto.ts";
import type { SimData } from "./sim.ts";

const reply = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });

export class MockWhoop {
  data: SimData;
  clientId = "11111111-2222-3333-4444-555555555555";
  clientSecret = "c".repeat(64);
  codes = new Set<string>();
  access = new Map<string, number>(); // token -> expiry (ms)
  refresh = new Set<string>();
  revoked = false;
  requests: string[] = [];
  renewals = 0;
  /** Queue of answers to give instead of the real one. */
  failNext: { match: RegExp; status: number; headers?: Record<string, string> }[] = [];
  tokenDelay = 0;
  /** What the member allowed when signing in. */
  granted: string[] = [];
  private serial = 0;

  constructor(data: SimData, private now: () => Date) {
    this.data = data;
  }

  private issue() {
    const access_token = `access-${++this.serial}`, refresh_token = `refresh-${this.serial}`;
    this.access.set(access_token, this.now().getTime() + 3600_000);
    this.refresh.add(refresh_token);
    return { access_token, refresh_token, expires_in: 3600, token_type: "bearer", scope: "offline read:recovery" };
  }

  authorize(url: URL): string {
    const q = url.searchParams;
    if (q.get("client_id") !== this.clientId || q.get("response_type") !== "code") throw new Error("bad authorize request");
    if (q.get("state")?.length !== 8) throw new Error("state must be eight characters");
    if (!q.get("scope")?.split(" ").includes("offline")) throw new Error("offline scope missing");
    this.granted = q.get("scope")!.split(" ");
    const code = `code-${++this.serial}`;
    this.codes.add(code);
    return `${q.get("redirect_uri")}?code=${code}&state=${q.get("state")}&scope=${encodeURIComponent(q.get("scope")!)}`;
  }

  handle = async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    this.requests.push(`${req.method} ${url.pathname}`);
    const i = this.failNext.findIndex((f) => f.match.test(url.pathname));
    if (i >= 0) {
      const [f] = this.failNext.splice(i, 1);
      return reply({ error: "injected" }, f!.status, f!.headers);
    }
    if (url.pathname === "/oauth/oauth2/auth") {
      return new Response(null, { status: 302, headers: { location: this.authorize(url) } });
    }
    if (url.pathname === "/oauth/oauth2/token") return await this.token(req);

    const token = req.headers.get("authorization")?.replace("Bearer ", "") ?? "";
    if ((this.access.get(token) ?? 0) <= this.now().getTime()) return reply({ message: "unauthorized" }, 401);
    const path = url.pathname.replace("/developer/v2", "");
    // A read outside the permissions is refused with 401, not 403: seen on the real server on 1 Jan 2027.
    const needs = /recovery/.test(path) ? "recovery" : /^\/cycle/.test(path) ? "cycles" : /^\/activity\/(\w+)/.exec(path)?.[1] ??
      (path.startsWith("/user/profile") ? "profile" : path.startsWith("/user/measurement") ? "body_measurement" : null);
    if (needs && !this.granted.includes(`read:${needs}`)) return new Response("Authorization was not valid", { status: 401 });
    if (req.method === "DELETE" && path === "/user/access") {
      this.access.clear();
      this.refresh.clear();
      this.revoked = true;
      return new Response(null, { status: 204 });
    }
    if (path === "/user/profile/basic") return reply({ user_id: this.data.userId, email: "member@example.com", first_name: "กฤศ", last_name: "ทดสอบ" });
    const lists: Record<string, { start?: string; created_at: string }[]> = {
      "/cycle": this.data.cycles, "/activity/sleep": this.data.sleeps, "/recovery": this.data.recoveries, "/activity/workout": this.data.workouts,
    };
    if (lists[path]) return this.page(lists[path]!, url);
    let m = /^\/activity\/(sleep|workout)\/([0-9a-f-]{36})$/.exec(path);
    if (m) {
      const row = (m[1] === "sleep" ? this.data.sleeps : this.data.workouts).find((x) => x.id === m![2]);
      return row ? reply(row) : reply({}, 404);
    }
    m = /^\/cycle\/(\d+)\/recovery$/.exec(path);
    if (m) {
      const row = this.data.recoveries.find((r) => r.cycle_id === Number(m![1]));
      return row ? reply(row) : reply({}, 404);
    }
    return reply({}, 404);
  };

  private page(rows: { start?: string; created_at: string }[], url: URL): Response {
    const limit = Number(url.searchParams.get("limit") ?? 10);
    if (limit > 25) return reply({ message: "limit must be 25 or less" }, 400);
    const start = url.searchParams.get("start"), end = url.searchParams.get("end");
    const when = (r: { start?: string; created_at: string }) => r.start ?? r.created_at;
    const hits = rows.filter((r) => (!start || when(r) >= start) && (!end || when(r) < end)).sort((a, b) => (when(a) < when(b) ? 1 : -1));
    const at = Number(atob(url.searchParams.get("nextToken") ?? btoa("0")));
    const next = at + limit < hits.length ? btoa(String(at + limit)) : undefined;
    return reply({ records: hits.slice(at, at + limit), ...(next ? { next_token: next } : {}) });
  }

  private async token(req: Request): Promise<Response> {
    // The real server ignores JSON bodies here; checked on 31 Dec 2026.
    if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) return reply({ error: "invalid_request" }, 400);
    const f = new URLSearchParams(await req.text());
    if (f.get("client_id") !== this.clientId || f.get("client_secret") !== this.clientSecret) return reply({ error: "invalid_client" }, 401);
    if (this.tokenDelay) await new Promise((r) => setTimeout(r, this.tokenDelay));
    if (f.get("grant_type") === "authorization_code") {
      if (!this.codes.delete(f.get("code") ?? "")) return reply({ error: "invalid_grant" }, 400);
      return reply(this.issue());
    }
    if (f.get("grant_type") === "refresh_token") {
      // A renewal ends both old tokens; using the old one again is an error.
      if (!this.refresh.delete(f.get("refresh_token") ?? "")) return reply({ error: "invalid_grant" }, 400);
      this.access.clear();
      this.renewals++;
      return reply(this.issue());
    }
    return reply({ error: "unsupported_grant_type" }, 400);
  }

  async event(type: string, id: string, trace: string = crypto.randomUUID(), userId = this.data.userId) {
    const body = JSON.stringify({ user_id: userId, id, type, trace_id: trace });
    const stamp = String(this.now().getTime());
    return {
      body,
      headers: {
        "content-type": "application/json",
        "X-WHOOP-Signature": await hmacSha256Base64(this.clientSecret, stamp + body),
        "X-WHOOP-Signature-Timestamp": stamp,
      },
    };
  }
}

export interface Received { title: string; body: string; tag: string; open: string; urgency: string }

/** A phone: holds the private key, checks who is calling, and decrypts with an independent library. */
export class MockPhone {
  static HOST = "push.test";
  private ecdh = createECDH("prime256v1");
  private secret = randomBytes(16);
  readonly endpoint: string;
  received: Received[] = [];
  status = 201;

  constructor(readonly name = "phone", private now: () => Date) {
    this.ecdh.generateKeys();
    this.endpoint = `https://${MockPhone.HOST}/send/${name}`;
  }

  get subscription() {
    return { endpoint: this.endpoint, p256dh: toBase64Url(new Uint8Array(this.ecdh.getPublicKey())), auth: toBase64Url(new Uint8Array(this.secret)) };
  }

  handle = async (req: Request): Promise<Response> => {
    if (this.status !== 201) return new Response(null, { status: this.status });
    const auth = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(req.headers.get("authorization") ?? "");
    if (!auth) return new Response("no vapid", { status: 401 });
    const [, head, claims, sig, key] = auth as unknown as [string, string, string, string, string];
    const pub = await crypto.subtle.importKey("raw", fromBase64Url(key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pub, fromBase64Url(sig), new TextEncoder().encode(`${head}.${claims}`));
    const c = JSON.parse(new TextDecoder().decode(fromBase64Url(claims)));
    const now = this.now().getTime() / 1000;
    if (!valid || c.aud !== `https://${MockPhone.HOST}` || c.exp < now || c.exp > now + 86400 || !/^(https:|mailto:|http:\/\/localhost)/.test(c.sub)) {
      return new Response("bad vapid", { status: 403 });
    }
    if (req.headers.get("content-encoding") !== "aes128gcm" || !req.headers.get("ttl")) return new Response("bad headers", { status: 400 });
    const plain = ece.decrypt(Buffer.from(await req.arrayBuffer()), { version: "aes128gcm", privateKey: this.ecdh, authSecret: this.secret.toString("base64url") });
    this.received.push({ ...JSON.parse(new TextDecoder().decode(plain)), urgency: req.headers.get("urgency")! });
    return new Response(null, { status: 201 });
  };
}
