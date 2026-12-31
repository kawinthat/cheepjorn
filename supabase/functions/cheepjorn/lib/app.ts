// The web address book: which request does what, and who is allowed to make it.

import { hashPasscode, randomCode, randomToken, safeEqual, sha256Hex, verifyPasscode } from "./crypto.ts";
import { DEFAULT_SETTINGS, type Deps, message, Service, type Settings } from "./service.ts";
import { DAY, HOUR, MINUTE } from "./thai.ts";
import { isPushEndpoint } from "./webpush.ts";
import { isFromWhoop, ReconnectNeeded, WhoopUnavailable } from "./whoop.ts";

const SESSION_LIFE = 180 * DAY; // renewed on use, so an active phone stays signed in
const MAX_BODY = 64 * 1024;
const MIN_PASSCODE = 8;

/** An error whose text is meant for the person using the app. */
class Problem extends Error {
  constructor(readonly status: number, readonly code: string, text: string) {
    super(text);
  }
}

interface Ctx { req: Request; url: URL; body: Record<string, unknown>; tokenHash: string | null }
type Handler = (c: Ctx) => Promise<unknown>;

export function createApp(d: Deps): (req: Request) => Promise<Response> {
  const { sql } = d;
  const service = new Service(d);
  const redirectUri = `${d.publicBase}/oauth/callback`;
  const webhookUrl = `${d.publicBase}/webhook`;

  const text = (c: Ctx, name: string, max = 4000): string => {
    const v = c.body[name];
    if (typeof v !== "string" || v.length === 0 || v.length > max) throw new Problem(400, "bad_input", "ข้อมูลที่ส่งมาไม่ครบ ลองใหม่อีกครั้ง");
    return v;
  };

  // ------------------------------------------------------------ signing in

  async function startSession(c: Ctx): Promise<{ token: string }> {
    const token = randomToken();
    await sql`
      insert into cheepjorn.session (token_hash, user_agent, created_at, last_seen_at, expires_at)
      values (${await sha256Hex(token)}, ${c.req.headers.get("user-agent")?.slice(0, 200) ?? null}, ${d.now()}, ${d.now()},
              ${new Date(d.now().getTime() + SESSION_LIFE)})`;
    return { token };
  }

  /** Wrong guesses lock the door: 5 misses, then 15 minutes, doubling up to a day. */
  async function guarded<T>(check: () => Promise<T | null>, wrong: string): Promise<T> {
    const [o] = await sql`select failed_logins, locked_until from cheepjorn.owner`;
    if (o!.locked_until && o!.locked_until.getTime() > d.now().getTime()) {
      const minutes = Math.ceil((o!.locked_until.getTime() - d.now().getTime()) / MINUTE);
      throw new Problem(429, "locked", `ใส่รหัสผิดหลายครั้ง ลองใหม่ได้ในอีก ${minutes} นาที`);
    }
    const result = await check();
    if (result !== null) {
      await sql`update cheepjorn.owner set failed_logins = 0, locked_until = null`;
      return result;
    }
    const [n] = await sql`update cheepjorn.owner set failed_logins = failed_logins + 1 returning failed_logins`;
    const misses = n!.failed_logins as number;
    if (misses >= 5) {
      const wait = Math.min(15 * MINUTE * 2 ** (misses - 5), DAY);
      await sql`update cheepjorn.owner set locked_until = ${new Date(d.now().getTime() + wait)}`;
    }
    throw new Problem(401, "wrong", wrong);
  }

  const passcodeIsRight = (pass: string) => async () => {
    const [o] = await sql`select passcode_hash from cheepjorn.owner`;
    return o!.passcode_hash && await verifyPasscode(pass, o!.passcode_hash) ? true : null;
  };

  const open: Record<string, Handler> = {
    "GET /status": async () => {
      const [o] = await sql`select claimed_at is not null as claimed from cheepjorn.owner`;
      return { app: "cheepjorn", claimed: o!.claimed };
    },

    /** First visit: whoever holds the one-time setup code becomes the owner. */
    "POST /claim": async (c) => {
      const pass = text(c, "passcode", 200), code = text(c, "code", 200), appUrl = text(c, "app_url", 500);
      if (pass.length < MIN_PASSCODE) throw new Problem(400, "short", `รหัสผ่านต้องยาวอย่างน้อย ${MIN_PASSCODE} ตัว`);
      const app = new URL(appUrl);
      if (app.protocol !== "https:" && app.hostname !== "localhost" && app.hostname !== "127.0.0.1") {
        throw new Problem(400, "bad_input", "ที่อยู่แอปต้องเป็น https");
      }
      const codeHash = await sha256Hex(code);
      await guarded(async () => {
        const [o] = await sql`select setup_code_hash, claimed_at from cheepjorn.owner`;
        if (o!.claimed_at) throw new Problem(409, "claimed", "แอปนี้ตั้งเจ้าของแล้ว ใช้รหัสผ่านเข้าสู่ระบบได้เลย");
        return o!.setup_code_hash && safeEqual(codeHash, o!.setup_code_hash) ? true : null;
      }, "รหัสตั้งค่าไม่ถูกต้อง");
      const hash = await hashPasscode(pass);
      const [won] = await sql`
        update cheepjorn.owner set passcode_hash = ${hash}, setup_code_hash = null, claimed_at = ${d.now()}, app_url = ${app.origin + app.pathname}
        where claimed_at is null and setup_code_hash = ${codeHash} returning 1 as ok`;
      if (!won) throw new Problem(409, "claimed", "แอปนี้ตั้งเจ้าของแล้ว ใช้รหัสผ่านเข้าสู่ระบบได้เลย");
      // The scheduler in the database reads these two to know what to call.
      await sql`
        insert into cheepjorn.secret (name, value) values ('function_url', ${d.publicBase}), ('cron_key', ${randomToken()})
        on conflict (name) do update set value = excluded.value`;
      await service.pushKeys();
      return startSession(c);
    },

    "POST /login": async (c) => {
      await guarded(passcodeIsRight(text(c, "passcode", 200)), "รหัสผ่านไม่ถูกต้อง");
      return startSession(c);
    },
  };

  // ------------------------------------------------------------ for the signed-in owner

  const owner: Record<string, Handler> = {
    "POST /logout": async (c) => {
      await sql`delete from cheepjorn.session where token_hash = ${c.tokenHash}`;
      return { ok: true };
    },

    "GET /dashboard": async () => {
      const [a] = await sql`select status, backfill_done, last_cycle_at from cheepjorn.whoop_account`;
      const stale = a!.status === "connected" && a!.backfill_done &&
        (!a!.last_cycle_at || d.now().getTime() - a!.last_cycle_at.getTime() > 5 * MINUTE);
      if (stale) d.background(service.refreshToday().catch((e) => d.log("refresh failed", { reason: message(e) })));
      return { ...await service.dashboard(), refreshing: stale };
    },

    "GET /setup": async () => {
      const [a] = await sql`select client_id, client_secret is not null as has_secret, status from cheepjorn.whoop_account`;
      const [n] = await sql`select count(*)::int as n from cheepjorn.push_subscription`;
      return {
        redirectUrl: redirectUri, webhookUrl,
        clientId: a!.client_id ? "…" + a!.client_id.slice(-4) : null, hasSecret: a!.has_secret, whoop: a!.status,
        pushKey: (await service.pushKeys()).publicKey, devices: n!.n, settings: await service.settings(),
      };
    },

    "POST /whoop/keys": async (c) => {
      const id = text(c, "client_id", 200).trim(), secret = text(c, "client_secret", 300).trim();
      if (/\s/.test(id + secret) || id.length < 8 || secret.length < 16) {
        throw new Problem(400, "bad_keys", "รหัสไม่ครบ คัดลอกจากหน้า WHOOP มาวางใหม่ทั้งสองช่อง");
      }
      await sql`update cheepjorn.whoop_account set client_id = ${id}, client_secret = ${secret}`;
      return { ok: true };
    },

    "POST /whoop/connect": async () => {
      const [a] = await sql`select client_id, client_secret from cheepjorn.whoop_account`;
      if (!a!.client_id || !a!.client_secret) throw new Problem(400, "no_keys", "ยังไม่ได้ใส่รหัสจาก WHOOP");
      // WHOOP asks for exactly eight characters here. Single use, valid for 15 minutes.
      const state = randomCode(8, "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789");
      await sql`insert into cheepjorn.oauth_state (state, created_at) values (${state}, ${d.now()})`;
      return { url: service.whoop.authorizeUrl(a!.client_id, redirectUri, state) };
    },

    "POST /whoop/disconnect": async () => {
      await service.whoop.revoke();
      return { ok: true };
    },

    "POST /whoop/sync": async () => {
      await service.syncBetween(new Date(d.now().getTime() - 7 * DAY));
      await service.review();
      return { ok: true };
    },

    "POST /settings": async (c) => {
      const next: Partial<Settings> = {};
      for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
        if (typeof c.body[k] === "boolean") next[k] = c.body[k] as boolean;
      }
      await sql`update cheepjorn.owner set settings = settings || ${sql.json(next)}`;
      return service.settings();
    },

    "POST /push/subscribe": async (c) => {
      const endpoint = text(c, "endpoint", 1000), p256dh = text(c, "p256dh", 200), auth = text(c, "auth", 100);
      if (!isPushEndpoint(endpoint, d.pushTestHost)) throw new Problem(400, "bad_push", "เบราว์เซอร์นี้ใช้ระบบแจ้งเตือนที่ไม่รองรับ");
      await sql`
        insert into cheepjorn.push_subscription (endpoint, p256dh, auth, user_agent, created_at)
        values (${endpoint}, ${p256dh}, ${auth}, ${c.req.headers.get("user-agent")?.slice(0, 200) ?? null}, ${d.now()})
        on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, failures = 0`;
      return { ok: true };
    },

    "POST /push/unsubscribe": async (c) => {
      await sql`delete from cheepjorn.push_subscription where endpoint = ${text(c, "endpoint", 1000)}`;
      return { ok: true };
    },

    "POST /push/test": async () => {
      const delivered = await service.push({
        title: "แจ้งเตือนใช้งานได้แล้ว", body: "จากนี้ชีพจรจะส่งสรุปเช้าและเตือนเมื่อค่าผิดจากปกติของคุณ", tag: "test", open: "#/",
      });
      if (!delivered) throw new Problem(502, "push_failed", "ส่งแจ้งเตือนไม่สำเร็จ ปิดแล้วเปิดแจ้งเตือนใหม่อีกครั้ง");
      return { delivered };
    },

    "POST /messages/read": async (c) => {
      const id = c.body.id;
      if (typeof id === "number") await sql`update cheepjorn.message set read_at = ${d.now()} where id = ${id} and read_at is null`;
      else await sql`update cheepjorn.message set read_at = ${d.now()} where read_at is null`;
      return { ok: true };
    },

    /** Everything the app knows, in one file. Tokens and passwords are not included. */
    "GET /export": async () => ({
      exported_at: d.now(),
      cycles: await sql`select * from cheepjorn.cycle order by start_at`,
      sleeps: await sql`select * from cheepjorn.sleep order by start_at`,
      recoveries: await sql`select * from cheepjorn.recovery order by created_at`,
      workouts: await sql`select * from cheepjorn.workout order by start_at`,
      messages: await sql`select kind, level, title, body, detail, for_date, created_at from cheepjorn.message order by created_at`,
    }),

    "POST /wipe": async (c) => {
      await guarded(passcodeIsRight(text(c, "passcode", 200)), "รหัสผ่านไม่ถูกต้อง");
      await service.whoop.revoke();
      await sql`truncate cheepjorn.cycle, cheepjorn.sleep, cheepjorn.recovery, cheepjorn.workout, cheepjorn.message, cheepjorn.webhook_event`;
      return { ok: true };
    },
  };

  // ------------------------------------------------------------ requests that come from machines

  async function oauthCallback(url: URL): Promise<Response> {
    const [o] = await sql`select app_url from cheepjorn.owner`;
    const back = (result: string) =>
      new Response(null, { status: 302, headers: { Location: `${o!.app_url ?? "about:blank"}#/whoop/${result}`, "Cache-Control": "no-store" } });
    const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code");
    const [known] = await sql`
      delete from cheepjorn.oauth_state where state = ${state} and created_at > ${new Date(d.now().getTime() - 15 * MINUTE)} returning 1 as ok`;
    if (!known) return back("expired");
    if (!code) return back("denied");
    try {
      if (!await service.whoop.exchange(code, redirectUri)) return back("refused");
      // Only the member number is kept: live updates carry it, so it shows they are about this person.
      const me = await service.whoop.get<{ user_id: number }>("/user/profile/basic");
      if (me) await sql`update cheepjorn.whoop_account set whoop_user_id = ${me.user_id}`;
    } catch (err) {
      d.log("connect failed", { reason: message(err) });
      return back("unavailable");
    }
    // If this is cut short, the scheduler finishes it.
    d.background(service.backfill().catch((e) => d.log("backfill failed", { reason: message(e) })));
    return back("connected");
  }

  async function webhook(req: Request, raw: string): Promise<Response> {
    const [a] = await sql`select client_secret, whoop_user_id, status from cheepjorn.whoop_account`;
    if (!a!.client_secret || !await isFromWhoop(req.headers, raw, a!.client_secret)) return json({ error: "signature" }, 401);
    const e = JSON.parse(raw) as { user_id: number; id: string | number; type: string; trace_id: string };
    if (a!.status !== "connected" || e.user_id !== a!.whoop_user_id) return json({ ok: true, ignored: true });
    // WHOOP may send the same update more than once.
    const fresh = await sql`
      insert into cheepjorn.webhook_event (trace_id, type, object_id, received_at)
      values (${e.trace_id}, ${e.type}, ${String(e.id)}, ${d.now()}) on conflict (trace_id) do nothing returning 1 as ok`;
    // Answer at once, work afterwards: WHOOP expects a reply within a second.
    if (fresh.length) d.background(service.handleEvent({ trace_id: e.trace_id, type: e.type, id: String(e.id) }));
    return json({ ok: true });
  }

  async function tick(req: Request): Promise<Response> {
    const [k] = await sql`select value from cheepjorn.secret where name = 'cron_key'`;
    if (!k || !safeEqual(req.headers.get("x-cron-key") ?? "", k.value)) return json({ error: "key" }, 401);
    return json(await service.tick());
  }

  // ------------------------------------------------------------ plumbing

  const SAFE_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  const json = (data: unknown, status = 200): Response =>
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...SAFE_HEADERS } });

  let appOrigin: { value: string | null; until: number } | null = null;
  /** After setup, only the owner's own app may call from a browser. */
  async function allowedOrigin(): Promise<string | null> {
    if (!appOrigin || appOrigin.until < d.now().getTime()) {
      const [o] = await sql`select app_url from cheepjorn.owner`;
      appOrigin = { value: o!.app_url ? new URL(o!.app_url).origin : null, until: d.now().getTime() + MINUTE };
    }
    return appOrigin.value;
  }
  async function withCors(req: Request, res: Response): Promise<Response> {
    const origin = req.headers.get("origin");
    if (!origin) return res;
    const allowed = await allowedOrigin();
    if (allowed !== null && allowed !== origin) return res;
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Vary", "Origin");
    res.headers.set("Access-Control-Allow-Headers", "authorization, content-type");
    res.headers.set("Access-Control-Allow-Methods", "GET, POST");
    res.headers.set("Access-Control-Max-Age", "3600");
    return res;
  }

  async function signedIn(req: Request): Promise<string | null> {
    const token = /^Bearer (\S{20,200})$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!token) return null;
    const hash = await sha256Hex(token);
    const [s] = await sql`select last_seen_at from cheepjorn.session where token_hash = ${hash} and expires_at > ${d.now()}`;
    if (!s) return null;
    if (d.now().getTime() - s.last_seen_at.getTime() > HOUR) {
      await sql`update cheepjorn.session set last_seen_at = ${d.now()}, expires_at = ${new Date(d.now().getTime() + SESSION_LIFE)} where token_hash = ${hash}`;
    }
    return hash;
  }

  async function route(req: Request): Promise<Response> {
    const url = new URL(req.url);
    // Supabase serves this at /cheepjorn/... or /functions/v1/cheepjorn/...
    const path = url.pathname.replace(/^(\/functions\/v1)?\/cheepjorn(?=\/|$)/, "").replace(/\/+$/, "") || "/status";
    if (req.method === "OPTIONS") return new Response(null, { status: 204 });
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return json({ error: "too_large" }, 413);
    const raw = req.method === "POST" ? await req.text() : "";
    if (raw.length > MAX_BODY) return json({ error: "too_large" }, 413);

    const name = `${req.method} ${path}`;
    if (name === "GET /oauth/callback") return oauthCallback(url);
    if (name === "POST /webhook") return webhook(req, raw);
    if (name === "POST /tick") return tick(req);

    let body: Record<string, unknown> = {};
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    }
    if (open[name]) return json(await open[name]({ req, url, body, tokenHash: null }));
    if (!owner[name]) return json({ error: "not_found" }, 404);
    const tokenHash = await signedIn(req);
    if (!tokenHash) return json({ error: "signed_out", message: "เข้าสู่ระบบอีกครั้ง" }, 401);
    return json(await owner[name]({ req, url, body, tokenHash }));
  }

  return async (req) => {
    let res: Response;
    try {
      res = await route(req);
    } catch (err) {
      if (err instanceof Problem) res = json({ error: err.code, message: err.message }, err.status);
      else if (err instanceof ReconnectNeeded) res = json({ error: "reconnect", message: "ต้องเชื่อม WHOOP ใหม่" }, 409);
      else if (err instanceof WhoopUnavailable) res = json({ error: "whoop_down", message: "WHOOP ยังไม่ตอบ ลองใหม่อีกครั้งในไม่กี่นาที" }, 503);
      else if (err instanceof SyntaxError || err instanceof TypeError && /URL/.test(err.message)) res = json({ error: "bad_input", message: "ข้อมูลที่ส่งมาไม่ถูกต้อง" }, 400);
      else {
        d.log("unexpected", { reason: message(err) });
        res = json({ error: "server", message: "ระบบขัดข้อง ลองใหม่อีกครั้ง" }, 500);
      }
    }
    return withCors(req, res);
  };
}
