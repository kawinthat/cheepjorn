import { assert, assertEquals, assertMatch, assertStringIncludes } from "jsr:@std/assert@1";
import { addDays, DAY, HOUR, MINUTE } from "../../supabase/functions/cheepjorn/lib/thai.ts";
import { MockPhone } from "../support/mocks.ts";
import { bangkok, simulate } from "../support/sim.ts";
import { APP_URL, BASE, inWorld, PASSCODE, SETUP_CODE } from "../support/world.ts";

const TODAY = "2026-12-31"; // Thursday
const MORNING = bangkok(TODAY, "07:30");
const HEALTHY = { until: TODAY, days: 75, seed: 7 };

// ---------------------------------------------------------------- setting up

inWorld("setup: only the holder of the code can claim the app, and only once", MORNING, HEALTHY, async (w) => {
  assertEquals((await w.call("GET", "/status", undefined, { token: null })).body, { app: "cheepjorn", claimed: false });
  const claim = (b: Record<string, unknown>) => w.call("POST", "/claim", { code: SETUP_CODE, passcode: PASSCODE, app_url: APP_URL, ...b }, { token: null });
  assertEquals((await claim({ passcode: "short" })).body.error, "short");
  assertEquals((await claim({ app_url: "http://evil.test/" })).status, 400);
  assertEquals((await claim({ app_url: "not a url" })).status, 400);
  assertEquals((await claim({ code: undefined })).status, 400);
  const wrong = await claim({ code: "WRONG-CODE-1234" });
  assertEquals([wrong.status, wrong.body.error], [401, "wrong"]);
  const ok = await claim({});
  assertEquals(ok.status, 200);
  assertMatch(ok.body.token, /^[\w-]{43}$/);
  assertEquals((await claim({})).body.error, "claimed");
  const [o] = await w.sql`select passcode_hash, setup_code_hash, app_url from cheepjorn.owner`;
  assertMatch(o!.passcode_hash, /^pbkdf2-sha256\$600000\$/);
  assertEquals(o!.setup_code_hash, null);
  assertEquals(o!.app_url, APP_URL);
  const [s] = await w.sql`select token_hash from cheepjorn.session`;
  assert(s!.token_hash !== ok.body.token, "the session token itself is never stored");
});

inWorld("sign-in: wrong passcodes lock the door for longer and longer", MORNING, HEALTHY, async (w) => {
  await w.claim();
  const login = (passcode: string) => w.call("POST", "/login", { passcode }, { token: null });
  for (let i = 0; i < 5; i++) assertEquals((await login("wrong pass " + i)).status, 401);
  const locked = await login(PASSCODE);
  assertEquals([locked.status, locked.body.error], [429, "locked"]);
  assertStringIncludes(locked.body.message, "15 นาที");
  w.clock.now = new Date(w.clock.now.getTime() + 16 * MINUTE);
  assertEquals((await login("wrong again")).status, 401);
  assertStringIncludes((await login(PASSCODE)).body.message, "30 นาที");
  w.clock.now = new Date(w.clock.now.getTime() + 31 * MINUTE);
  const good = await login(PASSCODE);
  assertEquals(good.status, 200);
  assertEquals((await w.call("GET", "/dashboard", undefined, { token: good.body.token })).status, 200);
  assertEquals((await login("one miss")).status, 401);
  assertEquals((await login(PASSCODE)).status, 200, "a success clears the count");
});

inWorld("access: every private address refuses strangers, sign-out works, sessions expire and renew", MORNING, HEALTHY, async (w) => {
  await w.claim();
  for (const [m, p] of [
    ["GET", "/dashboard"], ["GET", "/setup"], ["GET", "/export"], ["POST", "/whoop/keys"], ["POST", "/whoop/connect"], ["POST", "/whoop/disconnect"],
    ["POST", "/whoop/sync"], ["POST", "/settings"], ["POST", "/push/subscribe"], ["POST", "/push/unsubscribe"], ["POST", "/push/test"],
    ["POST", "/messages/read"], ["POST", "/wipe"], ["POST", "/logout"],
  ] as ["GET" | "POST", string][]) {
    for (const token of [null, "x".repeat(43)]) {
      const r = await w.call(m, p, m === "POST" ? {} : undefined, { token });
      assertEquals([r.status, r.body.error], [401, "signed_out"], `${m} ${p}`);
    }
  }
  assertEquals((await w.call("POST", "/tick", {}, { token: null })).status, 401);
  assertEquals((await w.call("POST", "/tick", {}, { headers: { "x-cron-key": "guess" } })).status, 401);
  assertEquals((await w.call("GET", "/nowhere")).status, 404);

  w.clock.now = new Date(w.clock.now.getTime() + 170 * DAY);
  assertEquals((await w.call("GET", "/dashboard")).status, 200, "using the app renews the session");
  w.clock.now = new Date(w.clock.now.getTime() + 170 * DAY);
  assertEquals((await w.call("GET", "/dashboard")).status, 200);
  w.clock.now = new Date(w.clock.now.getTime() + 181 * DAY);
  assertEquals((await w.call("GET", "/dashboard")).status, 401, "a forgotten phone is signed out");

  const again = await w.call("POST", "/login", { passcode: PASSCODE }, { token: null });
  w.token = again.body.token;
  assertEquals((await w.call("POST", "/logout", {})).status, 200);
  assertEquals((await w.call("GET", "/dashboard")).status, 401);
});

inWorld("access: only the owner's app may call from a browser, and errors give nothing away", MORNING, HEALTHY, async (w) => {
  const cors = async (origin: string) => (await w.call("GET", "/status", undefined, { token: null, origin })).headers.get("access-control-allow-origin");
  assertEquals(await cors("https://anywhere.test"), "https://anywhere.test", "open until the app has an owner");
  await w.claim();
  w.clock.now = new Date(w.clock.now.getTime() + 2 * MINUTE);
  assertEquals(await cors("https://kawinthat.github.io"), "https://kawinthat.github.io");
  assertEquals(await cors("https://evil.test"), null);
  const pre = await w.handler(new Request(BASE + "/dashboard", { method: "OPTIONS", headers: { origin: "https://kawinthat.github.io" } }));
  assertEquals(pre.status, 204);
  assertStringIncludes(pre.headers.get("access-control-allow-headers")!, "authorization");

  assertEquals((await w.call("POST", "/login", "{broken", { token: null })).status, 400);
  assertEquals((await w.call("POST", "/login", "[1]", { token: null })).status, 400);
  assertEquals((await w.call("POST", "/login", { passcode: "x".repeat(70_000) }, { token: null })).status, 413);
  await w.sql`alter table cheepjorn.owner rename to moved`;
  const broken = await w.call("GET", "/status", undefined, { token: null });
  assertEquals([broken.status, broken.body.error], [500, "server"]);
  assert(!JSON.stringify(broken.body).includes("relation"), "no database details in the reply");
  await w.sql`alter table cheepjorn.moved rename to owner`;
});

inWorld("recovery code: a forgotten passcode can be reset without losing health data", MORNING, HEALTHY, async (w) => {
  await w.ready();
  await w.sql`select cheepjorn.reset_access('A-BRAND-NEW-CODE')`;
  assertEquals((await w.call("GET", "/dashboard")).status, 401);
  const r = await w.call("POST", "/claim", { code: "A-BRAND-NEW-CODE", passcode: "another pass", app_url: APP_URL }, { token: null });
  assertEquals(r.status, 200);
  w.token = r.body.token;
  assertEquals((await w.call("GET", "/dashboard")).body.series.length, 75);
});

// ---------------------------------------------------------------- connecting WHOOP

inWorld("connect: keys, consent, six months of history, first reports, no notification storm", MORNING, HEALTHY, async (w) => {
  await w.claim();
  await w.subscribe();
  assertEquals((await w.call("POST", "/whoop/connect")).body.error, "no_keys");
  assertEquals((await w.call("POST", "/whoop/keys", { client_id: "a b", client_secret: "short" })).body.error, "bad_keys");
  const empty = await w.call("GET", "/dashboard");
  assertEquals([empty.body.whoop.status, empty.body.day], ["none", null]);

  const back = await w.connect();
  assertEquals(back.status, 302);
  assertEquals(back.headers.get("location"), APP_URL + "#/whoop/connected");
  const { body } = await w.call("GET", "/dashboard");
  assertEquals([body.whoop.status, body.whoop.ready], ["connected", true]);
  assertEquals(body.series.length, 75);
  assert(body.day.isToday);
  assertEquals(body.messages.map((m: { kind: string }) => m.kind).sort(), ["daily", "monthly", "weekly"]);
  assertEquals(w.phone.received.length, 0, "history must not ring the phone");

  const setup = (await w.call("GET", "/setup")).body;
  assertEquals(setup.redirectUrl, BASE + "/oauth/callback");
  assertEquals(setup.webhookUrl, BASE + "/webhook");
  assertEquals(setup.clientId, "…5555");
  assert(!JSON.stringify(setup).includes(w.whoop.clientSecret), "the secret never comes back out");
  assert(w.whoop.requests.length < 60, "stays far below WHOOP's 100 requests a minute");
});

inWorld("connect: refused, expired, reused and failed sign-ins all come back with a reason", MORNING, HEALTHY, async (w) => {
  await w.claim();
  await w.call("POST", "/whoop/keys", { client_id: w.whoop.clientId, client_secret: w.whoop.clientSecret });
  const start = async () => new URL((await w.call("POST", "/whoop/connect")).body.url);
  const visit = async (u: string) => (await w.handler(new Request(u))).headers.get("location")!.split("#")[1];

  const u1 = await start();
  assertEquals(u1.searchParams.get("scope"), "offline read:recovery read:cycles read:sleep read:workout", "asks only for what it uses");
  assertEquals(await visit(`${BASE}/oauth/callback?error=access_denied&state=${u1.searchParams.get("state")}`), "/whoop/denied");
  assertEquals(await visit(`${BASE}/oauth/callback?code=x&state=${u1.searchParams.get("state")}`), "/whoop/expired", "a state works once");
  assertEquals(await visit(`${BASE}/oauth/callback?code=x&state=forged00`), "/whoop/expired");
  const u2 = await start();
  w.clock.now = new Date(w.clock.now.getTime() + 20 * MINUTE);
  assertEquals(await visit(w.whoop.authorize(u2)), "/whoop/expired");
  const u3 = await start();
  assertEquals(await visit(`${BASE}/oauth/callback?code=stolen&state=${u3.searchParams.get("state")}`), "/whoop/refused");
  const u4 = await start();
  w.whoop.failNext.push({ match: /token/, status: 503 });
  assertEquals(await visit(w.whoop.authorize(u4)), "/whoop/unavailable");
  assertEquals((await w.call("GET", "/dashboard")).body.whoop.status, "none");
});

inWorld("tokens: ten requests at once renew exactly once", MORNING, HEALTHY, async (w) => {
  await w.ready();
  w.clock.now = new Date(w.clock.now.getTime() + 2 * HOUR); // the access token has expired
  w.whoop.tokenDelay = 30;
  const all = await Promise.all(Array.from({ length: 10 }, () => w.call("POST", "/whoop/sync", {})));
  assertEquals(all.map((r) => r.status), Array(10).fill(200));
  assertEquals(w.whoop.renewals, 1);
});

inWorld("tokens: withdrawn early is renewed; refused for good asks the owner to reconnect, once", MORNING, HEALTHY, async (w) => {
  await w.ready();
  w.whoop.access.clear(); // WHOOP forgot the access token before its time
  assertEquals((await w.call("POST", "/whoop/sync", {})).status, 200);
  assertEquals(w.whoop.renewals, 1);

  w.whoop.access.clear();
  w.whoop.refresh.clear(); // access removed in the WHOOP app
  assertEquals((await w.tick()).status, 200);
  assertEquals((await w.call("POST", "/whoop/sync", {})).body.error, "reconnect");
  assertEquals((await w.call("GET", "/dashboard")).body.whoop.status, "reauth");
  await w.tick();
  assertEquals(w.phone.received.map((p) => p.title), ["ต้องเชื่อม WHOOP ใหม่"]);
  await w.connect();
  assertEquals((await w.call("GET", "/dashboard")).body.whoop.status, "connected");
});

inWorld("trouble at WHOOP: waits when asked to slow down, retries, then gives up politely", MORNING, HEALTHY, async (w) => {
  await w.ready();
  w.whoop.failNext.push({ match: /cycle/, status: 429, headers: { "X-RateLimit-Reset": "12" } }, { match: /sleep/, status: 500 });
  assertEquals((await w.call("POST", "/whoop/sync", {})).status, 200);
  assertEquals(w.waits, [12_000, 500]);
  for (let i = 0; i < 3; i++) w.whoop.failNext.push({ match: /cycle/, status: 502 });
  const r = await w.call("POST", "/whoop/sync", {});
  assertEquals([r.status, r.body.error], [503, "whoop_down"]);
  w.whoop.failNext.push({ match: /cycle/, status: 403 });
  assertEquals((await w.call("POST", "/whoop/sync", {})).body.error, "reconnect");
});

inWorld("disconnect: revokes at WHOOP and stops listening; wipe needs the passcode and clears everything", MORNING, HEALTHY, async (w) => {
  await w.ready();
  assertEquals((await w.call("POST", "/whoop/disconnect", {})).status, 200);
  assert(w.whoop.revoked);
  assertEquals((await w.live("recovery.updated", w.whoop.data.sleeps.at(-1)!.id)).body, { ok: true, ignored: true });
  assertEquals((await w.tick()).body.did, []);
  assertEquals((await w.call("GET", "/dashboard")).body.series.length, 75, "disconnecting keeps past data");

  const file = (await w.call("GET", "/export")).body;
  assertEquals([file.cycles.length, file.sleeps.length], [75, 75]);
  assert(!/access-\d|refresh-\d|pbkdf2|cccccc/.test(JSON.stringify(file)));

  assertEquals((await w.call("POST", "/wipe", { passcode: "nope nope" })).status, 401);
  assertEquals((await w.call("POST", "/wipe", { passcode: PASSCODE })).status, 200);
  const after = (await w.call("GET", "/dashboard")).body;
  assertEquals([after.series.length, after.messages.length], [0, 0]);
});

// ---------------------------------------------------------------- live updates and notifications

/** History up to yesterday; this morning arrives live. */
const holdBack = (sim: ReturnType<typeof simulate>) => {
  const cut = { cycles: sim.cycles.splice(-1), sleeps: sim.sleeps.splice(-1), recoveries: sim.recoveries.splice(-1), workouts: sim.workouts.splice(0) };
  return () => {
    sim.cycles.push(...cut.cycles);
    sim.sleeps.push(...cut.sleeps);
    sim.recoveries.push(...cut.recoveries);
    return { sleepId: cut.sleeps[0]!.id, workouts: cut.workouts };
  };
};

inWorld("live: this morning's recovery rings once with the daily brief", MORNING, HEALTHY, async (w) => {
  const release = holdBack(w.whoop.data);
  await w.ready();
  assert(!(await w.call("GET", "/dashboard")).body.day.isToday);
  const { sleepId } = release();
  assertEquals((await w.live("sleep.updated", sleepId)).status, 200);
  await w.live("recovery.updated", sleepId);
  await w.live("recovery.updated", sleepId, "same-trace");
  await w.live("recovery.updated", sleepId, "same-trace");
  assertEquals(w.phone.received.length, 1);
  const [p] = w.phone.received;
  assertMatch(p!.title, /^วันนี้.+ ฟื้นตัว \d+%$/);
  assertMatch(p!.body, /^นอน .+ คืนนี้เข้านอนราว \d\d:\d\d น\.$/);
  assertEquals(p!.urgency, "normal");
  const m = (await w.call("GET", "/dashboard")).body.messages.find((x: { kind: string }) => x.kind === "daily" );
  assertEquals(p!.open, `#/m/${m.id}`);
  assertEquals((await w.sql`select count(*)::int as n from cheepjorn.webhook_event`)[0]!.n, 3, "the repeat was recognised");
});

inWorld("live: a sick morning opens with the warning, in one notification", MORNING,
  { ...HEALTHY, episodes: [{ from: TODAY, days: 1, rhr: 10, hrv: -0.5, resp: 2, temp: 1.2 }] }, async (w) => {
    const release = holdBack(w.whoop.data);
    await w.ready();
    await w.live("recovery.updated", release().sleepId);
    assertEquals(w.phone.received.length, 1);
    assertStringIncludes(w.phone.received[0]!.title, "วันนี้พักก่อน");
    assertStringIncludes(w.phone.received[0]!.body, "ร่างกายส่งสัญญาณผิดปกติ 4 อย่าง");
    const alert = (await w.call("GET", "/dashboard")).body.messages.find((m: { kind: string }) => m.kind === "alert");
    assertEquals(alert.rule, "signals");
    assertEquals(alert.detail.steps.length, 3);
  });

inWorld("live: very low oxygen rings on its own, marked urgent, even with alerts switched off", MORNING,
  { ...HEALTHY, episodes: [{ from: TODAY, days: 1, spo2: 86 }] }, async (w) => {
    const release = holdBack(w.whoop.data);
    await w.ready();
    const s = await w.call("POST", "/settings", { alert: false, daily: false, bogus: true, weekly: "yes" });
    assertEquals(s.body, { alert: false, daily: false, weekly: true, monthly: true });
    await w.live("recovery.updated", release().sleepId);
    const urgent = w.phone.received.filter((p) => p.urgency === "high");
    assert(urgent.some((p) => p.title === "ออกซิเจนในเลือดเมื่อคืนต่ำมาก" && p.body.includes("1669")));
  });

inWorld("live: corrected numbers update the text without ringing again; deletions are honoured", MORNING, HEALTHY, async (w) => {
  const release = holdBack(w.whoop.data);
  await w.ready();
  const { sleepId } = release();
  await w.live("recovery.updated", sleepId);
  const r = w.whoop.data.recoveries.at(-1)!;
  r.score!.recovery_score = 12;
  r.updated_at = new Date(w.clock.now.getTime() + HOUR).toISOString();
  await w.live("recovery.updated", sleepId);
  assertEquals(w.phone.received.length, 1);
  const daily = (await w.call("GET", "/dashboard")).body.messages.find((m: { kind: string }) => m.kind === "daily");
  assertStringIncludes(daily.title, "12%");
  // An older copy arriving late must not overwrite the newer one
  r.score!.recovery_score = 99;
  r.updated_at = "2020-01-01T00:00:00.000Z";
  await w.live("recovery.updated", sleepId);
  assertEquals((await w.sql`select score from cheepjorn.recovery order by created_at desc limit 1`)[0]!.score, 12);

  await w.live("recovery.deleted", sleepId);
  await w.live("sleep.deleted", sleepId);
  assert(!(await w.call("GET", "/dashboard")).body.day.isToday);
});

inWorld("live: a hard workout on a red day raises a hand right away", bangkok(TODAY, "19:40"),
  { ...HEALTHY, episodes: [{ from: TODAY, days: 1, recovery: 22, strain: 16.4 }] }, async (w) => {
    const sim = w.whoop.data;
    const cycle = sim.cycles.at(-1)!;
    const strain = cycle.score!.strain;
    cycle.score!.strain = 6;
    await w.ready();
    cycle.score!.strain = strain;
    cycle.updated_at = new Date(w.clock.now.getTime() + MINUTE).toISOString();
    const workout = { ...simulate({ until: TODAY, days: 7 }).workouts[0]!, start: bangkok(TODAY, "18:30").toISOString(), end: bangkok(TODAY, "19:30").toISOString() };
    sim.workouts.push(workout);
    await w.live("workout.updated", workout.id);
    assertEquals(w.phone.received.map((p) => p.title), ["วันนี้ใช้แรงเกินที่ร่างกายพร้อม"]);
    const d = (await w.call("GET", "/dashboard")).body.day;
    assert(d.workouts.some((x: { id: string }) => x.id === workout.id));
    await w.live("workout.deleted", workout.id);
    assert(!(await w.call("GET", "/dashboard")).body.day.workouts.some((x: { id: string }) => x.id === workout.id));
  });

inWorld("live: forged, foreign and unknown updates are turned away", MORNING, HEALTHY, async (w) => {
  await w.ready();
  const before = w.whoop.requests.length;
  const e = await w.whoop.event("recovery.updated", w.whoop.data.sleeps.at(-1)!.id);
  const post = (body: string, headers: Record<string, string>) => w.call("POST", "/webhook", body, { token: null, headers });
  assertEquals((await post(e.body, {})).status, 401);
  assertEquals((await post(e.body.replace("recovery", "workout"), e.headers)).status, 401);
  assertEquals((await post(e.body, { ...e.headers, "X-WHOOP-Signature": "AAAA" })).status, 401);
  const other = await w.whoop.event("recovery.updated", "x", undefined, 666);
  assertEquals((await post(other.body, other.headers)).body.ignored, true);
  await w.settle();
  assertEquals(w.whoop.requests.length, before, "nothing was fetched for any of them");
  assertEquals((await w.live("recovery.updated", crypto.randomUUID())).status, 200, "a record that no longer exists is not an error");
});

inWorld("live: an update that fails is retried by the scheduler", MORNING, HEALTHY, async (w) => {
  const release = holdBack(w.whoop.data);
  await w.ready();
  const { sleepId } = release();
  for (let i = 0; i < 3; i++) w.whoop.failNext.push({ match: /activity\/sleep\//, status: 500 });
  await w.live("recovery.updated", sleepId);
  assertEquals(w.phone.received.length, 0);
  const t = await w.tick();
  assert(t.body.did.includes("retry recovery.updated"));
  assertEquals(w.phone.received.length, 1);
});

// ---------------------------------------------------------------- the scheduler

inWorld("scheduler: catches a morning WHOOP never announced", bangkok(TODAY, "05:00"), HEALTHY, async (w) => {
  const release = holdBack(w.whoop.data);
  await w.ready();
  w.clock.now = bangkok(TODAY, "07:00");
  assertEquals((await w.tick()).body.did, ["sync"], "last night is expected, so it looks every time");
  assertEquals(w.phone.received.length, 0);
  release();
  w.clock.now = bangkok(TODAY, "07:15");
  assertEquals((await w.tick()).body.did, ["sync"]);
  assertEquals(w.phone.received.length, 1, "at most a quarter of an hour late");
  w.clock.now = bangkok(TODAY, "07:30");
  assertEquals((await w.tick()).body.did, ["today"], "the night is in: back to the light check");
  w.clock.now = bangkok(TODAY, "10:30");
  assertEquals((await w.tick()).body.did, ["sync"], "and a full one every three hours");
  assertEquals(w.phone.received.length, 1);
});

inWorld("scheduler: weekly on Monday at nine, monthly on the first at ten, once each", bangkok("2027-02-01", "07:00"),
  { until: "2027-02-02", days: 110, seed: 5 }, async (w) => {
    // 1 Feb 2027 is both a Monday and the first of the month.
    const sim = w.whoop.data;
    const tomorrow = { c: sim.cycles.pop()!, s: sim.sleeps.pop()!, r: sim.recoveries.pop()! };
    await w.ready();
    await w.sql`delete from cheepjorn.message`; // pretend history was connected long ago
    const titles = () => w.phone.received.map((p) => p.title);
    await w.tick();
    assertMatch(titles()[0]!, /ฟื้นตัว/);
    w.clock.now = bangkok("2027-02-01", "09:00");
    await w.tick();
    assertEquals(titles().slice(1), ["สรุปสัปดาห์ 25–31 ม.ค."]);
    w.clock.now = bangkok("2027-02-01", "10:00");
    await w.tick();
    await w.tick();
    assertEquals(titles().slice(2), ["ภาพรวมเดือนมกราคม 2570"]);
    assertStringIncludes(w.phone.received[1]!.body, "เรื่องเดียวที่ควรทำสัปดาห์นี้");
    assertStringIncludes(w.phone.received[2]!.body, "เป้าเดือนนี้");
    sim.cycles.push(tomorrow.c);
    sim.sleeps.push(tomorrow.s);
    sim.recoveries.push(tomorrow.r);
    w.clock.now = bangkok("2027-02-02", "09:30");
    await w.tick();
    assertEquals(titles().length, 4, "Tuesday brings only the daily brief");
  });

inWorld("scheduler: reports missed while offline are written but don't ring days later", bangkok("2027-02-05", "12:00"),
  { until: "2027-02-05", days: 110, seed: 5 }, async (w) => {
    await w.ready();
    await w.sql`delete from cheepjorn.message`;
    await w.tick();
    const kinds = (await w.call("GET", "/dashboard")).body.messages.map((m: { kind: string }) => m.kind).sort();
    assertEquals(kinds, ["daily", "monthly", "weekly"]);
    assertEquals(w.phone.received.length, 1);
  });

inWorld("scheduler: one nudge when last night is missing, then silence", bangkok(TODAY, "10:30"),
  { ...HEALTHY, until: addDays(TODAY, -1) }, async (w) => {
    await w.ready();
    await w.tick();
    assertEquals(w.phone.received.length, 0, "it may still arrive");
    w.clock.now = bangkok(TODAY, "11:15");
    await w.tick();
    await w.tick();
    assertEquals(w.phone.received.map((p) => p.title), ["ยังไม่มีข้อมูลเมื่อคืน"]);
    w.clock.now = bangkok(addDays(TODAY, 1), "11:15");
    await w.tick();
    assertEquals(w.phone.received.length, 1, "nobody is up yet, as far as the data shows");
    w.clock.now = bangkok(addDays(TODAY, 1), "12:00");
    await w.tick();
    // The next day is the first of the month, so only the monthly overview arrives.
    assertEquals(w.phone.received.map((p) => p.tag), [`nodata:${TODAY}`, "monthly:2026-12-01"]);
  });

inWorld("scheduler: reports wait until you are up, and follow nights that arrive late without ringing again", bangkok("2026-12-27", "20:00"),
  { until: "2026-12-28", days: 90, seed: 5 }, async (w) => {
    const sim = w.whoop.data;
    const monday = { c: sim.cycles.pop()!, s: sim.sleeps.pop()!, r: sim.recoveries.pop()! };
    const sunday = { s: sim.sleeps.pop()!, r: sim.recoveries.pop()! }; // the strap had not synced yet
    await w.ready();
    await w.sql`delete from cheepjorn.message`;
    const nights = async () => (await w.sql`select body, detail from cheepjorn.message where kind = 'weekly'`).map((m) => /จาก (\d) คืน|ทั้ง (\d) คืน/.exec(JSON.stringify(m.detail))!.slice(1).find(Boolean));
    w.clock.now = bangkok("2026-12-28", "09:00");
    await w.tick();
    assertEquals(await nights(), [], "still asleep at nine");
    sim.cycles.push(monday.c);
    sim.sleeps.push(monday.s);
    sim.recoveries.push(monday.r);
    w.clock.now = bangkok("2026-12-28", "10:30");
    await w.sql`update cheepjorn.whoop_account set last_sync_at = null`;
    await w.tick();
    assertEquals(await nights(), ["6"]);
    assertEquals(w.phone.received.filter((p) => p.tag.startsWith("weekly")).length, 1);
    sim.sleeps.push(sunday.s);
    sim.recoveries.push(sunday.r);
    w.clock.now = bangkok("2026-12-28", "14:00");
    await w.tick();
    assertEquals(await nights(), ["7"], "the late night is counted");
    assertEquals(w.phone.received.filter((p) => p.tag.startsWith("weekly")).length, 1, "and nothing rings twice");
  });

inWorld("scheduler: a late sleeper is not nudged at eleven", bangkok(TODAY, "10:30"), { ...HEALTHY, until: addDays(TODAY, -1) }, async (w) => {
  for (const list of [w.whoop.data.cycles, w.whoop.data.sleeps] as { start: string; end?: string | null }[][]) {
    for (const x of list) {
      x.start = new Date(Date.parse(x.start) + 3 * HOUR).toISOString();
      if (x.end) x.end = new Date(Date.parse(x.end) + 3 * HOUR).toISOString();
    }
  }
  await w.ready();
  w.clock.now = bangkok(TODAY, "11:15");
  await w.tick();
  assertEquals(w.phone.received.length, 0, "usually up around a quarter to ten");
  w.clock.now = bangkok(TODAY, "14:15");
  await w.tick();
  assertEquals(w.phone.received.map((p) => p.title), ["ยังไม่มีข้อมูลเมื่อคืน"]);
});

inWorld("scheduler: the same worry is said once, then not again for three days", bangkok(TODAY, "08:00"),
  { until: TODAY, days: 75, episodes: [{ from: addDays(TODAY, -5), days: 6, rhr: 10, hrv: -0.5, resp: 2 }] }, async (w) => {
    const all = w.whoop.data;
    const later = { c: all.cycles.splice(-6), s: all.sleeps.splice(-6), r: all.recoveries.splice(-6) };
    w.clock.now = bangkok(addDays(TODAY, -6), "20:00");
    await w.ready();
    for (let i = 0; i < 6; i++) {
      all.cycles.push(later.c[i]!);
      all.sleeps.push(later.s[i]!);
      all.recoveries.push(later.r[i]!);
      w.clock.now = bangkok(addDays(TODAY, i - 5), "08:00");
      await w.tick();
    }
    const rows = await w.sql`select to_char(for_date, 'YYYY-MM-DD') as d from cheepjorn.message where rule = 'signals' order by for_date`;
    assertEquals(rows.map((r) => r.d), [addDays(TODAY, -5), addDays(TODAY, -2)]);
    const tags = w.phone.received.map((p) => p.tag.split(":")[0]);
    assertEquals(tags.filter((t) => t === "daily").length, 6, "one brief each morning");
    assertEquals(tags.filter((t) => t !== "daily"), ["weekly"], "the warnings travel inside the briefs");
  });

inWorld("scheduler: finishes a first load that was cut short, and tidies up", MORNING, HEALTHY, async (w) => {
  await w.ready();
  await w.sql`update cheepjorn.whoop_account set backfill_done = false`;
  await w.sql`truncate cheepjorn.cycle, cheepjorn.sleep, cheepjorn.recovery`;
  await w.sql`insert into cheepjorn.oauth_state values ('old', now() - interval '10 years')`;
  assertEquals((await w.tick()).body.did, ["backfill"]);
  assertEquals((await w.call("GET", "/dashboard")).body.series.length, 75);
  assertEquals((await w.sql`select * from cheepjorn.oauth_state`).length, 0);
});

inWorld("scheduler: the database job calls the function with the right key, and only after setup", MORNING, HEALTHY, async (w) => {
  const jobs = await w.sql`select name, schedule, command from cron.job order by name`;
  assertEquals(jobs.map((j) => [j.name, j.schedule]), [["cheepjorn-tidy", "17 20 * * *"], ["cheepjorn-wake", "*/15 * * * *"]]);
  await w.sql.unsafe(jobs[1]!.command);
  assertEquals((await w.sql`select * from net.sent`).length, 0);
  await w.claim();
  await w.sql.unsafe(jobs[1]!.command);
  const [sent] = await w.sql`select url, headers from net.sent`;
  assertEquals(sent!.url, BASE + "/tick");
  assertEquals((await w.call("POST", "/tick", {}, { token: null, headers: sent!.headers })).status, 200);
  await w.sql.unsafe(jobs[0]!.command);
});

// ---------------------------------------------------------------- phones

inWorld("phones: test message, several devices, dead addresses, strangers' addresses", MORNING, HEALTHY, async (w) => {
  await w.claim();
  assertEquals((await w.call("POST", "/push/test", {})).status, 502, "nothing to send to yet");
  assertEquals((await w.call("POST", "/push/subscribe", { ...w.phone.subscription, endpoint: "https://10.0.0.1/x" })).body.error, "bad_push");
  await w.subscribe();
  await w.subscribe();
  assertEquals((await w.call("GET", "/setup")).body.devices, 1);
  assertEquals((await w.call("POST", "/push/test", {})).body.delivered, 1);
  assertEquals(w.phone.received[0]!.title, "แจ้งเตือนใช้งานได้แล้ว");
  w.phone.status = 500;
  assertEquals((await w.call("POST", "/push/test", {})).status, 502);
  assertEquals((await w.call("GET", "/setup")).body.devices, 1, "a hiccup is not a goodbye");
  w.phone.status = 410;
  await w.call("POST", "/push/test", {});
  assertEquals((await w.call("GET", "/setup")).body.devices, 0, "the phone unsubscribed, so it is forgotten");
  w.phone.status = 201;
  await w.subscribe();
  await w.call("POST", "/push/unsubscribe", { endpoint: w.phone.endpoint });
  assertEquals((await w.call("GET", "/setup")).body.devices, 0);
  assertEquals(MockPhone.HOST, "push.test");
});

inWorld("messages can be marked as read, and opening the app refreshes stale strain", MORNING, HEALTHY, async (w) => {
  await w.ready();
  const { messages } = (await w.call("GET", "/dashboard")).body;
  await w.call("POST", "/messages/read", { id: messages[0].id });
  let now = (await w.call("GET", "/dashboard")).body.messages;
  assertEquals(now.filter((m: { read_at: string | null }) => m.read_at).length, 1);
  await w.call("POST", "/messages/read", {});
  now = (await w.call("GET", "/dashboard")).body.messages;
  assert(now.every((m: { read_at: string | null }) => m.read_at));

  w.whoop.data.cycles.at(-1)!.score!.strain = 12.5;
  w.whoop.data.cycles.at(-1)!.updated_at = new Date(w.clock.now.getTime() + HOUR).toISOString();
  w.clock.now = new Date(w.clock.now.getTime() + 6 * MINUTE);
  assertEquals((await w.call("GET", "/dashboard")).body.refreshing, true);
  await w.settle();
  const fresh = (await w.call("GET", "/dashboard")).body;
  assertEquals([fresh.refreshing, fresh.day.strain], [false, 12.5]);
});

inWorld("database: nothing is reachable through Supabase's public API roles", MORNING, HEALTHY, async (w) => {
  const rows = await w.sql`
    select c.relname, c.relrowsecurity as rls, has_table_privilege('anon', c.oid, 'select') as anon, has_table_privilege('authenticated', c.oid, 'select') as auth
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'cheepjorn' and c.relkind = 'r'`;
  assert(rows.length >= 11);
  for (const r of rows) assertEquals([r.rls, r.anon, r.auth], [true, false, false], r.relname);
  const [s] = await w.sql`select has_schema_privilege('anon', 'cheepjorn', 'usage') as anon, has_function_privilege('anon', 'cheepjorn.reset_access(text)', 'execute') as reset`;
  assertEquals([s!.anon, s!.reset], [false, false]);
});
