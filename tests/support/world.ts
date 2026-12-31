// A complete little world for one test: its own empty database, a clock that can be moved,
// a fake WHOOP, a fake phone, and the real app in the middle.

import { createApp } from "../../supabase/functions/cheepjorn/lib/app.ts";
import { createSql, type Sql } from "../../supabase/functions/cheepjorn/lib/db.ts";
import { MockPhone, MockWhoop } from "./mocks.ts";
import { type SimData, simulate, type SimOptions } from "./sim.ts";

export const PG = Deno.env.get("TEST_PG") ?? "postgres://postgres@127.0.0.1:54399";
export const BASE = "https://ref.supabase.co/functions/v1/cheepjorn";
export const APP_URL = "https://kawinthat.github.io/cheepjorn/";
export const SETUP_CODE = "TEST-SETUP-CODE-1";
export const PASSCODE = "correct horse 9";

export async function freshDatabase(): Promise<{ sql: Sql; drop: () => Promise<void> }> {
  const name = `t_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = createSql(`${PG}/postgres`);
  await admin.unsafe(`create database ${name}`);
  const sql = createSql(`${PG}/${name}`);
  const dir = new URL("../../supabase/migrations/", import.meta.url);
  // The scheduler extensions only exist on Supabase, so record what would have been scheduled.
  await sql.unsafe(`
    create schema cron; create table cron.job (name text, schedule text, command text);
    create table cron.job_run_details (end_time timestamptz);
    create function cron.schedule(a text, b text, c text) returns bigint language sql as $$ insert into cron.job values (a, b, c); select 1::bigint $$;
    create schema net; create table net.sent (url text, body jsonb, headers jsonb);
    create function net.http_post(url text, body jsonb, headers jsonb, timeout_milliseconds int) returns bigint language sql as
      $$ insert into net.sent values (url, body, headers); select 1::bigint $$;`);
  for (const f of [...Deno.readDirSync(dir)].map((e) => e.name).sort()) {
    const text = (await Deno.readTextFile(new URL(f, dir))).replace(/^create extension.*$/gm, "");
    await sql.unsafe(text);
  }
  await sql`select cheepjorn.reset_access(${SETUP_CODE})`;
  return {
    sql,
    drop: async () => {
      await sql.end();
      await admin.unsafe(`drop database ${name} with (force)`);
      await admin.end();
    },
  };
}

export class World {
  token = "";
  pending: Promise<unknown>[] = [];
  logs: { message: string; detail?: unknown }[] = [];
  waits: number[] = [];
  handler!: (req: Request) => Promise<Response>;

  constructor(public sql: Sql, public clock: { now: Date }, public whoop: MockWhoop, public phone: MockPhone, private drop: () => Promise<void>) {}

  /** Sends a request to the app the way the browser would. */
  async call(method: "GET" | "POST", path: string, body?: unknown, opt: { token?: string | null; headers?: Record<string, string>; origin?: string } = {}) {
    const headers: Record<string, string> = { ...(opt.headers ?? {}) };
    const token = opt.token === undefined ? this.token : opt.token;
    if (token) headers.authorization = `Bearer ${token}`;
    if (opt.origin) headers.origin = opt.origin;
    const res = await this.handler(new Request(BASE + path, { method, headers, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) }));
    const text = await res.text();
    // deno-lint-ignore no-explicit-any
    return { status: res.status, headers: res.headers, body: (text ? JSON.parse(text) : null) as any };
  }

  /** Waits for work the app left running after its reply. */
  async settle() {
    while (this.pending.length) await Promise.all(this.pending.splice(0));
  }

  async claim() {
    const r = await this.call("POST", "/claim", { code: SETUP_CODE, passcode: PASSCODE, app_url: APP_URL }, { token: null });
    if (r.status !== 200) throw new Error(`claim: ${JSON.stringify(r.body)}`);
    this.token = r.body.token;
  }

  async connect() {
    await this.call("POST", "/whoop/keys", { client_id: this.whoop.clientId, client_secret: this.whoop.clientSecret });
    const { body } = await this.call("POST", "/whoop/connect");
    const back = this.whoop.authorize(new URL(body.url));
    const res = await this.handler(new Request(back));
    await this.settle();
    return res;
  }

  async subscribe() {
    return await this.call("POST", "/push/subscribe", this.phone.subscription);
  }

  async ready() {
    await this.claim();
    await this.connect();
    await this.subscribe();
  }

  async live(type: string, id: string, trace?: string) {
    const e = await this.whoop.event(type, id, trace);
    const r = await this.call("POST", "/webhook", e.body, { token: null, headers: e.headers });
    await this.settle();
    return r;
  }

  async tick() {
    const [k] = await this.sql`select value from cheepjorn.secret where name = 'cron_key'`;
    const r = await this.call("POST", "/tick", {}, { token: null, headers: { "x-cron-key": k!.value } });
    await this.settle();
    return r;
  }

  async end() {
    await this.settle();
    await this.drop();
  }
}

export async function createWorld(now: Date, sim: SimOptions | SimData): Promise<World> {
  const { sql, drop } = await freshDatabase();
  const clock = { now };
  const read = () => new Date(clock.now);
  const whoop = new MockWhoop("until" in sim ? simulate(sim) : sim, read);
  const phone = new MockPhone("a", read);
  const w = new World(sql, clock, whoop, phone, drop);
  w.handler = createApp({
    sql,
    now: read,
    sleep: (ms) => (w.waits.push(ms), Promise.resolve()),
    background: (p) => w.pending.push(p),
    log: (message, detail) => w.logs.push({ message, detail }),
    whoopBase: "https://whoop.test",
    publicBase: BASE,
    pushTestHost: MockPhone.HOST,
    fetch: ((input: string, init?: RequestInit) => {
      const req = new Request(input, init);
      const host = new URL(req.url).host;
      if (host === "whoop.test") return whoop.handle(req);
      if (host === MockPhone.HOST) return phone.handle(req);
      throw new Error(`unexpected request to ${host}`);
    }) as typeof fetch,
  });
  return w;
}

/** Runs a test in a fresh world and always cleans up. */
export function inWorld(name: string, now: Date, sim: SimOptions, body: (w: World) => Promise<void>) {
  Deno.test({
    name,
    sanitizeOps: false,
    sanitizeResources: false,
    fn: async () => {
      const w = await createWorld(now, sim);
      try {
        await body(w);
      } finally {
        await w.end();
      }
    },
  });
}
