// The whole system on one address for browser tests: the web app, the real server code,
// a real database, and stand-ins for WHOOP and the phone's push service.
// Test controls live under /__test/.

import { createApp } from "../../supabase/functions/cheepjorn/lib/app.ts";
import { MockPhone, MockWhoop } from "../support/mocks.ts";
import { bangkok, simulate } from "../support/sim.ts";
import { freshDatabase, SETUP_CODE } from "../support/world.ts";

const PORT = 8787, ORIGIN = `http://localhost:${PORT}`;
const today = Deno.env.get("TODAY") ?? "2026-12-31";
const clock = { now: bangkok(today, "07:30") };
const sim = simulate({ until: today, days: 120, seed: 21, episodes: JSON.parse(Deno.env.get("EPISODES") ?? "[]") });
const { sql, drop } = await freshDatabase();
const whoop = new MockWhoop(sim, () => new Date(clock.now));
const phone = new MockPhone("e2e", () => new Date(clock.now));
const pending: Promise<unknown>[] = [];
let slow = 0;

const app = createApp({
  sql, now: () => new Date(clock.now), sleep: () => Promise.resolve(), background: (p) => pending.push(p),
  log: (m, d) => console.log("app:", m, JSON.stringify(d)), whoopBase: ORIGIN, publicBase: `${ORIGIN}/functions/v1/cheepjorn`, pushTestHost: MockPhone.HOST,
  fetch: (async (input: string, init?: RequestInit) => {
    const req = new Request(input, init);
    if (new URL(req.url).host === MockPhone.HOST) return phone.handle(req);
    if (slow) await new Promise((r) => setTimeout(r, slow));
    return whoop.handle(req);
  }) as typeof fetch,
});

const TYPES: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css", json: "application/json", png: "image/png", woff2: "font/woff2", webmanifest: "application/manifest+json" };
const DOCS = new URL("../../docs/", import.meta.url);

Deno.serve({ port: PORT, onListen: () => console.log("ready") }, async (req) => {
  const url = new URL(req.url), p = url.pathname;
  if (p.startsWith("/functions/")) return await app(req);
  if (p.startsWith("/oauth/")) return await whoop.handle(req);
  if (p === "/__test/info") return Response.json({ code: SETUP_CODE, clientId: whoop.clientId, clientSecret: whoop.clientSecret, phone: phone.subscription, received: phone.received });
  if (p === "/__test/slow") { slow = Number(url.searchParams.get("ms")); return new Response("ok"); }
  if (p === "/__test/quit") { setTimeout(async () => { await Promise.allSettled(pending); await drop(); Deno.exit(0); }, 50); return new Response("bye"); }
  if (p === "/__test/frame") return new Response(`<!doctype html><link rel="icon" href="data:,"><iframe src="/app/?demo" width="390" height="800"></iframe>`, { headers: { "content-type": "text/html" } });
  if (p.startsWith("/app/")) {
    const name = p.slice(5) || "index.html";
    if (name === "js/config.js") return new Response(`export const API = "/functions/v1/cheepjorn";`, { headers: { "content-type": "text/javascript" } });
    try {
      return new Response(await Deno.readFile(new URL(name, DOCS)), { headers: { "content-type": TYPES[name.split(".").pop()!] ?? "text/plain" } });
    } catch { /* fall through */ }
  }
  return new Response("not found", { status: 404 });
});
