// Entry point on Supabase. Everything it needs comes from values Supabase already provides,
// so there is nothing to configure by hand.

import { createApp } from "./lib/app.ts";
import { createSql } from "./lib/db.ts";

declare const EdgeRuntime: { waitUntil(work: Promise<unknown>): void } | undefined;

const need = (name: string): string => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`missing ${name}`);
  return value;
};

const app = createApp({
  sql: createSql(need("SUPABASE_DB_URL")),
  fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(20_000) }),
  now: () => new Date(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  background: (work) => {
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work);
  },
  log: (message, detail) => console.log(JSON.stringify({ message, detail })),
  whoopBase: "https://api.prod.whoop.com",
  publicBase: `${need("SUPABASE_URL")}/functions/v1/cheepjorn`,
});

Deno.serve(app);
