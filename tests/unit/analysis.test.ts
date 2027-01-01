import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { findProblems, streak, warningDays } from "../../supabase/functions/cheepjorn/lib/alerts.ts";
import { normalRange, readSpo2, readVital, VITALS } from "../../supabase/functions/cheepjorn/lib/baseline.ts";
import { buildDays, type Day } from "../../supabase/functions/cheepjorn/lib/days.ts";
import {
  chooseFocus, dailyReport, findPatterns, monthlyReport, summarize, tonightBedtime, weeklyReport, zoneOf,
} from "../../supabase/functions/cheepjorn/lib/reports.ts";
import { describe } from "../../supabase/functions/cheepjorn/lib/service.ts";
import { addDays, HOUR } from "../../supabase/functions/cheepjorn/lib/thai.ts";
import { toDays } from "../support/records.ts";
import { type Episode, simulate } from "../support/sim.ts";

const TODAY = "2026-12-31"; // a Thursday
const world = (episodes: Episode[] = [], days = 60, seed = 7) => toDays(simulate({ until: TODAY, days, seed, episodes }));
const last = (d: Day[]) => d.at(-1)!;
const rules = (d: Day[], day = last(d)) => findProblems(d, day).map((f) => f.rule);

Deno.test("days: one record per waking date, in order, with last night attached", () => {
  const d = world();
  assertEquals(d.length, 60);
  assertEquals(last(d).date, TODAY);
  assert(last(d).open);
  assert(d.every((x, i) => i === 0 || x.date === addDays(d[i - 1]!.date, 1)));
  assert(d.every((x) => x.night!.bedMin < x.night!.wakeMin && x.night!.asleepMs > 4 * HOUR));
  assert(d.some((x) => x.workouts.some((w) => w.sport === "weightlifting" && w.activeMinutes > 0)));
});

Deno.test("days: naps, odd nights, unscored records and travel don't confuse the date", () => {
  const sim = simulate({ until: TODAY, days: 12 });
  const cycle = sim.cycles.at(-2)!, night = sim.sleeps.at(-2)!;
  sim.sleeps.push({ ...night, id: "00000000-0000-4000-a000-000000000001", nap: true, start: `${addDays(TODAY, -1)}T07:00:00.000Z`, end: `${addDays(TODAY, -1)}T07:40:00.000Z` });
  sim.recoveries.at(-1)!.score_state = "PENDING_SCORE";
  const d = toDays(sim);
  const day = d.find((x) => x.cycleId === cycle.id)!;
  assertEquals(day.date, addDays(TODAY, -1));
  assert(day.napMs > 0);
  assertEquals(last(d).recovery, null, "a pending score must stay unknown, never zero");
  // New York: same instants, other calendar
  const ny = toDays(simulate({ until: TODAY, days: 3, offset: "-05:00" }));
  assertEquals(ny.map((x) => x.date), [addDays(TODAY, -2), addDays(TODAY, -1), TODAY]);
  // A cycle without any sleep still gets a date
  const bare = simulate({ until: TODAY, days: 2 });
  bare.sleeps.pop();
  bare.recoveries.pop();
  assertEquals(last(toDays(bare)).date, TODAY);
  // Two cycles ending on one date: the one with a recovery wins
  const twin = simulate({ until: TODAY, days: 2 });
  const c = twin.cycles.at(-1)!;
  twin.cycles.push({ ...c, id: 5, start: c.start, score: { ...c.score!, strain: 1 } });
  assertEquals(toDays(twin).filter((x) => x.date === TODAY).length, 1);
  assertEquals(last(toDays(twin)).cycleId, c.id);
});

Deno.test("days: effort is counted the way WHOOP draws its zones", () => {
  const start_at = new Date("2026-12-31T00:00:00Z"), end_at = new Date("2026-12-31T01:00:00Z");
  const [day] = buildDays({
    cycles: [{ id: 1, start_at, end_at: null, tz_offset: "+07:00", score_state: "SCORED", strain: 5, kilojoule: 1, avg_hr: 60, max_hr: 90, steps: 1 }],
    sleeps: [],
    recoveries: [],
    workouts: [{
      id: "w", start_at, end_at, tz_offset: "+07:00", sport: "walking", score_state: "SCORED", strain: 5, avg_hr: 119, max_hr: 140, kilojoule: 1, distance_m: null,
      zone_ms: [10, 30, 10, 5, 4, 1].map((m) => m * 60_000), // below the zones, then zones 1 to 5
    }],
  });
  assertEquals(day!.workouts[0]!.activeMinutes, 30 + 10 + 5 + 2 * (4 + 1), "a brisk walk in zone 1 is moderate effort");
});

Deno.test("normal range needs ten nights and ignores the day being judged", () => {
  const rhr = VITALS[0]!;
  const few = world([], 10);
  assertEquals(normalRange(few, TODAY, rhr), null);
  assertEquals(readVital(few, last(few), rhr).state, "learning");
  const enough = world([], 11);
  const range = normalRange(enough, TODAY, rhr)!;
  assertEquals(range.nights, 10);
  assert(range.low < range.middle && range.middle < range.high);
  // One wild night must not widen or move the range much
  const wild = world([{ from: addDays(TODAY, -12), days: 1, rhr: 40 }], 40);
  const calm = world([], 40);
  assert(Math.abs(normalRange(wild, TODAY, rhr)!.middle - normalRange(calm, TODAY, rhr)!.middle) <= 1);
  // A problem that drags on must not become the yardstick
  const dragging = world([{ from: addDays(TODAY, -6), days: 7, rhr: 9 }], 60);
  assertEquals(normalRange(dragging, TODAY, rhr)!.middle, normalRange(world([], 60), TODAY, rhr)!.middle);
  assert(dragging.slice(-7).every((x) => readVital(dragging, x, rhr).state !== "normal"));
  // Calibration nights don't count
  const cal = toDays(simulate({ until: TODAY, days: 15, calibratingFirst: 8 }));
  assertEquals(normalRange(cal, TODAY, rhr), null);
});

Deno.test("a quiet body stays quiet: false alarms over 40 simulated healthy years", () => {
  let alerts = 0, judged = 0;
  const seen: Record<string, number> = {};
  for (let seed = 1; seed <= 40; seed++) {
    const d = world([], 365, seed);
    let lastSaid: Record<string, string> = {};
    for (const day of d.slice(30)) {
      judged++;
      for (const f of findProblems(d, day)) {
        if (lastSaid[f.rule] && day.date < addDays(lastSaid[f.rule]!, f.rule === "short-sleep" ? 7 : 3)) continue; // same pause as the app
        lastSaid = { ...lastSaid, [f.rule]: day.date };
        seen[f.rule] = (seen[f.rule] ?? 0) + 1;
        alerts++;
      }
    }
  }
  const perMonth = alerts / (judged / 30);
  console.log("   false alarms per month:", perMonth.toFixed(2), JSON.stringify(seen));
  assert(perMonth < 0.5, `${perMonth} per month`);
});

Deno.test("a brewing illness is caught within two days", () => {
  let first = 0, second = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const from = addDays(TODAY, -1);
    const d = world([{ from, days: 2, rhr: 8, hrv: -0.4, resp: 1.5, temp: 0.9 }], 60, seed);
    const dayOne = rules(d, d.at(-2)!).length > 0, dayTwo = rules(d).length > 0;
    first += Number(dayOne);
    second += Number(dayOne || dayTwo);
  }
  console.log(`   caught on day one: ${first}%, by day two: ${second}%`);
  assert(first >= 95 && second === 100);
});

Deno.test("alert: several signals at once", () => {
  const d = world([{ from: TODAY, days: 1, rhr: 9, hrv: -0.5, resp: 2, temp: 1.2 }]);
  const [f] = findProblems(d, last(d));
  assertEquals(f!.rule, "signals");
  assertStringIncludes(f!.title, "4 อย่าง");
  assertStringIncludes(f!.actions.at(-1)!, "วัดไข้");
  assertEquals(f!.evidence.length, 4);
  const mild = world([{ from: TODAY, days: 1, rhr: 9, hrv: -0.6 }]);
  assert(!findProblems(mild, last(mild))[0]!.actions.at(-1)!.includes("วัดไข้"), "no fever advice without a temperature or breathing sign");
});

Deno.test("alert: one signal needs two days, or one very clear day", () => {
  const spec = VITALS[0]!;
  // Build a value just outside the range, but not far outside.
  const base = world();
  const r = normalRange(base, TODAY, spec)!;
  const nudge = (d: Day[], back: number, value: number) => {
    d.find((x) => x.date === addDays(TODAY, -back))!.rhr = value;
    return d;
  };
  const just = r.middle + (r.high - r.middle) * 1.2;
  assertEquals(rules(nudge(world(), 0, just)), []);
  const two = nudge(nudge(world(), 0, just), 1, just);
  assertEquals(rules(two), ["vital-rhr"]);
  assertStringIncludes(findProblems(two, last(two))[0]!.title, "2 วันติด");
  const clear = nudge(world(), 0, r.middle + (r.high - r.middle) * 1.8);
  assertStringIncludes(findProblems(clear, last(clear))[0]!.title, "มาก");
  let long = world();
  for (let i = 0; i < 5; i++) long = nudge(long, i, just);
  assertStringIncludes(findProblems(long, last(long))[0]!.actions.at(-1)!, "ปรึกษาแพทย์");
  // Better than usual is never an alarm
  assertEquals(rules(nudge(world(), 0, r.low - 8)), []);
});

Deno.test("alert: blood oxygen and a pulse of 100 act on their own, urgent first", () => {
  const at = (spo2: number) => world([{ from: TODAY, days: 1, spo2 }]);
  assertEquals(rules(at(94)), []);
  assertEquals(findProblems(at(92.4), last(at(92.4)))[0]!.level, "watch", "92.4 is shown as 92, so it must act as 92");
  assertEquals(rules(at(92.6)), []);
  const low = findProblems(at(87), last(at(87)))[0]!;
  assertEquals([low.rule, low.level], ["spo2", "urgent"]);
  assertStringIncludes(low.body, "1669");
  assertStringIncludes(low.actions[1]!, "88%");
  const again = world([{ from: addDays(TODAY, -1), days: 2, spo2: 91 }]);
  assertStringIncludes(findProblems(again, last(again))[0]!.title, "2 คืนติด");

  const fast = world([{ from: TODAY, days: 1, rhr: 48, hrv: -0.6 }]);
  const f = findProblems(fast, last(fast));
  assertEquals(f[0]!.rule, "pulse100");
  assertEquals(f[0]!.level, "urgent");
  assert(f.length >= 2);
  const none = world();
  last(none).spo2 = null;
  assertEquals(readSpo2(last(none)).state, "missing");
  // 93–94% raises no alarm, but it must not be called normal either
  const state = (spo2: number) => readSpo2({ ...last(none), spo2 }).state;
  assertEquals([88.4, 88.6, 92.4, 92.6, 94.4, 94.5, 97].map(state), ["high", "watch", "watch", "edge", "edge", "normal", "normal"]);
});

Deno.test("looking back: warning days come from the data, by kind", () => {
  const d = world([
    { from: "2026-12-05", days: 1, rhr: 12, hrv: -0.6 }, { from: "2026-12-15", days: 2, spo2: 91 }, { from: "2026-12-16", days: 1, recovery: 20, strain: 17 },
  ]);
  const w = warningDays(d, "2026-12-01", "2026-12-20");
  assertEquals(w.days, 3);
  assertEquals(w.kinds[0], { name: "ออกซิเจนต่ำ", days: 2 });
  assertEquals(w.kinds.slice(1).map((k) => k.name).sort(), ["สัญญาณร่างกายผิดปกติ", "ใช้แรงเกินตัว"].sort());
  assertEquals(warningDays(d, "2026-11-20", "2026-11-25"), { days: 0, kinds: [] });
});

Deno.test("alert: red streak, short sleep, overload", () => {
  const red = world([{ from: addDays(TODAY, -2), days: 3, recovery: 20 }]);
  assert(rules(red).includes("red-streak"));
  assert(!rules(world([{ from: addDays(TODAY, -1), days: 2, recovery: 20 }])).includes("red-streak"));
  assertEquals(streak(red, last(red), (d) => d.recovery === 20), 3);

  assert(rules(world([{ from: addDays(TODAY, -1), days: 2, sleepH: 4.5 }])).includes("short-sleep"));
  assert(rules(world([{ from: addDays(TODAY, -2), days: 3, sleepH: 5.6 }])).includes("short-sleep"));
  assert(!rules(world([{ from: TODAY, days: 1, sleepH: 4.5 }])).includes("short-sleep"), "one short night is just life");

  assert(rules(world([{ from: TODAY, days: 1, recovery: 25, strain: 16 }])).includes("overload"));
  assert(!rules(world([{ from: TODAY, days: 1, recovery: 80, strain: 16 }])).includes("overload"));
});

Deno.test("daily brief: the headline follows recovery, and warnings override it", () => {
  const brief = (e: Episode[]) => {
    const d = world(e);
    return dailyReport(d, last(d), findProblems(d, last(d)));
  };
  const day = { from: TODAY, days: 1 };
  const green = brief([{ ...day, recovery: 80, rhr: 0 }]);
  assertEquals(green.title, "วันนี้ฝึกหนักได้ ฟื้นตัว 80%");
  assertEquals(green.level, "good");
  assertStringIncludes(green.detail.actions![0]!.text, "14–17");
  assertStringIncludes(brief([{ ...day, recovery: 50 }]).title, "ปานกลาง");
  assertStringIncludes(brief([{ ...day, recovery: 20 }]).title, "เบา ๆ");
  const sick = brief([{ ...day, recovery: 70, rhr: 10, resp: 2 }]);
  assertStringIncludes(sick.title, "วันนี้พักก่อน");
  assertEquals(sick.detail.actions![0]!.title, "พักการฝึก");
  assertStringIncludes(sick.body, "ร่างกายส่งสัญญาณผิดปกติ");
  assertEquals(brief([{ ...day, spo2: 86 }]).level, "urgent");
  for (const r of [green, sick]) {
    assertEquals(r.detail.actions!.length, 3);
    assert(r.body.length < 180, r.body);
  }
  const tired = world([{ from: addDays(TODAY, -1), days: 1, strain: 17 }, { ...day, recovery: 50 }]);
  assertEquals(dailyReport(tired, last(tired), []).detail.actions![0]!.title, "สลับเป็นวันเบา");
  // A rough night: both signals are named, in the sentence and in the list
  const rough = brief([{ ...day, recovery: 13, rhr: 17, hrv: -0.8, spo2: 94 }]);
  assertStringIncludes(rough.detail.lead, "ชีพจรขณะพักและ HRV ออกนอกช่วงปกติ");
  const item = rough.detail.sections![0]!.items[0]!;
  assert(item.includes("ชีพจรขณะพัก") && item.includes("HRV"), item);
  assertEquals(rough.detail.stats.find((s) => s.key === "spo2")!.change, "เกณฑ์ทั่วไป 95–100%");
});

Deno.test("daily brief: early days say they are still learning", () => {
  const d = world([], 6);
  const r = dailyReport(d, last(d), findProblems(d, last(d)));
  assertStringIncludes(r.detail.lead, "5 จาก 10 คืน");
  const one = world([], 1);
  const f = dailyReport(one, last(one), []);
  assertEquals(f.detail.actions![1]!.title, "นอนให้ถึง 7 ชั่วโมง");
  last(one).recovery = null;
  assertStringIncludes(dailyReport(one, last(one), []).title, "สรุปเช้านี้");
});

Deno.test("daily brief: care tip fits the day", () => {
  const tip = (e: Episode[], edit?: (d: Day[]) => void) => {
    const d = world(e);
    edit?.(d);
    return dailyReport(d, last(d), []).detail.actions![2]!.title;
  };
  assertEquals(tip([{ from: TODAY, days: 1, sleepH: 5 }]), "คาเฟอีนก่อนบ่ายสอง");
  assertEquals(tip([{ from: addDays(TODAY, -1), days: 1, strain: 16 }]), "เติมโปรตีนกับน้ำ");
  const calm = (d: Day[]) => {
    d.at(-2)!.strain = 8;
    last(d).night!.asleepMs = 7 * HOUR;
  };
  assertEquals(tip([], (d) => { calm(d); last(d).night!.deepMs = 0.3 * HOUR; }), "ช่วยให้หลับลึกขึ้น");
  assertEquals(tip([], (d) => { calm(d); d.at(-2)!.steps = 2100; }), "เดินหลังอาหาร");
  assertEquals(tip([], (d) => { calm(d); d.at(-2)!.steps = 9000; }), "หายใจช้า 5 นาที");
});

Deno.test("bedtime advice moves at most 75 minutes from habit", () => {
  const d = world([{ from: addDays(TODAY, -3), days: 4, sleepH: 4 }]);
  const b = tonightBedtime(d, last(d))!;
  assert(b.earlierBy >= 10 && b.earlierBy <= 75);
  assertEquals(tonightBedtime(world([], 3), last(world([], 3))), null);
  const rested = world();
  for (const x of rested) x.night!.needBaseMs = 5 * HOUR, x.night!.needMs = 5 * HOUR;
  assertEquals(tonightBedtime(rested, last(rested))!.earlierBy, 0);
  // Slept enough last night but usually goes to bed a little late: say it is for a full night, not for a debt
  const fine = world();
  for (const x of fine) x.night!.needBaseMs = 7.6 * HOUR, x.night!.needMs = 7.6 * HOUR;
  last(fine).night!.asleepMs = 7.6 * HOUR;
  const bed = tonightBedtime(fine, last(fine))!;
  assert(bed.earlierBy > 0 && !bed.owing);
  assertStringIncludes(dailyReport(fine, last(fine), []).detail.actions![1]!.text, "จะได้นอนครบ");
});

Deno.test("weekly review: numbers, comparison and one focus", () => {
  const monday = "2026-12-21";
  const tired = toDays(simulate({ until: TODAY, days: 80, episodes: [{ from: monday, days: 7, sleepH: 5.4, rhr: 5, hrv: -0.25 }] }));
  const r = weeklyReport(tired, monday);
  assertEquals(r.title, "สรุปสัปดาห์ 21–27 ธ.ค.");
  assertStringIncludes(r.detail.lead, "ล้ากว่า");
  assertEquals(r.detail.focus!.title, "นอนให้ถึง 7 ชั่วโมง");
  assertStringIncludes(r.detail.focus!.why, "7 จาก 7 คืน");
  const sleep = r.detail.stats.find((s) => s.key === "sleep")!;
  assertEquals(sleep.trend, "worse");
  assertStringIncludes(sleep.change!, "จากสัปดาห์ก่อนหน้า");
  const better = toDays(simulate({ until: TODAY, days: 80, episodes: [{ from: "2026-12-14", days: 7, sleepH: 5, rhr: 6, hrv: -0.3 }] }));
  assertStringIncludes(weeklyReport(better, monday).detail.lead, "ดีขึ้น");
  // Recovery and sleep down, heart signals up: say so, don't call it steady
  const mixed = toDays(simulate({ until: TODAY, days: 80 }));
  for (const x of mixed) {
    const now = x.date >= monday && x.date < "2026-12-28", before = x.date >= "2026-12-14" && x.date < monday;
    if (!now && !before) continue;
    x.recovery = now ? 61 : 71;
    x.night!.asleepMs = (now ? 6 : 7.8) * HOUR;
    x.rhr = now ? 71 : 73;
    x.hrv = now ? 37 : 34;
  }
  const both = weeklyReport(mixed, monday);
  assertEquals(both.detail.lead, "สัปดาห์ที่ผ่านมามีทั้งขึ้นและลง การฟื้นตัวและการนอนแย่ลง แต่ชีพจรขณะพักและ HRV ดีขึ้น ฟื้นตัวเฉลี่ย 61%");
  assertEquals(both.level, "info");
  const thin = toDays(simulate({ until: TODAY, days: 40, missing: [0, 1, 2, 3, 4].map((n) => addDays(monday, n)) }));
  assertStringIncludes(weeklyReport(thin, monday).body, "มีข้อมูล 2 คืน");
});

Deno.test("focus: each weak spot can win, and a good week is told to carry on", () => {
  const d = world([], 60);
  const from = addDays(TODAY, -10), to = addDays(TODAY, -4);
  const base = summarize(d, addDays(from, -30), addDays(from, -1));
  const good = { ...summarize(d, from, to), shortNights: 0, bedSpread: 20, activeMinutes: 200, strengthDays: 3, steps: 9000 };
  assertEquals(chooseFocus(good, base), null);
  assertEquals(chooseFocus({ ...good, bedSpread: 130 }, base)!.title, "เข้านอนเวลาเดิม");
  assertEquals(chooseFocus({ ...good, activeMinutes: 20 }, base)!.title, "ขยับให้ถึงสัปดาห์ละ 150 นาที");
  assertEquals(chooseFocus({ ...good, strengthDays: 0 }, base)!.title, "เวทให้ได้สัปดาห์ละ 2 วัน");
  assertEquals(chooseFocus({ ...good, steps: 2500 }, base)!.title, "เดินให้ถึง 7,000 ก้าว");
  assertEquals(chooseFocus({ ...good, rhr: base.rhr! + 5 }, base)!.title, "ลดความเครียดสะสม");
  const hard = good.days.map((x, i) => (i < 3 ? { ...x, recovery: 20, strain: 17 } : x));
  assertEquals(chooseFocus({ ...good, days: hard }, base)!.title, "วันแดงให้เป็นวันเบา");
});

Deno.test("monthly overview: compares months and finds this person's own patterns", () => {
  const sim = simulate({
    until: TODAY, days: 100, seed: 3,
    episodes: [0, 3, 6, 9, 12, 15, 18, 21].map((n) => ({ from: addDays("2026-11-02", n), days: 1, sleepH: 4.8, hrv: -0.35, rhr: 4 })),
  });
  const d = toDays(sim);
  const nov = monthlyReport(d, "2026-11-01");
  assertEquals(nov.title, "ภาพรวมเดือนพฤศจิกายน 2569");
  const w = warningDays(d, "2026-11-01", "2026-11-30");
  assert(w.days > 0 && nov.detail.sections!.some((s) => s.items.some((i) => i.startsWith(`มีวันที่เข้าเกณฑ์เตือน ${w.days} วัน`))));
  const patterns = nov.detail.sections!.find((s) => s.title === "สิ่งที่ข้อมูลของคุณบอก")!.items;
  assert(patterns.some((p) => p.startsWith("คืนที่นอนถึง 7 ชั่วโมง")), patterns.join("\n"));
  assertStringIncludes(nov.detail.note!, "สาเหตุ");
  const first = monthlyReport(toDays(simulate({ until: TODAY, days: 50 })), "2026-12-01");
  assertStringIncludes(first.detail.lead, "เดือนธันวาคมภาพรวม");
  const alone = monthlyReport(toDays(simulate({ until: TODAY, days: 31 })), "2026-12-01");
  assertStringIncludes(alone.detail.lead, "เดือนแรก");
  assert(alone.detail.stats.every((s) => !s.change));
  assertStringIncludes(monthlyReport(toDays(simulate({ until: TODAY, days: 8 })), "2026-12-01").body, "มีข้อมูล 8 คืน");
  assertEquals(findPatterns([], []), []);
  // Oxygen just under the guidance night after night: no single alert, but the month says it
  const low = toDays(simulate({ until: TODAY, days: 60, episodes: [{ from: "2026-12-03", days: 16, spo2: 93.8 }] }));
  const dec = monthlyReport(low, "2026-12-01");
  assertEquals(dec.detail.sections![0]!.title, "ควรจับตา: ออกซิเจนตอนหลับ");
  assertStringIncludes(dec.detail.sections![0]!.items[0]!, "16 จาก 31 คืน");
  assertStringIncludes(dec.body, "ควรจับตา: ออกซิเจนตอนหลับ");
  assertEquals(dec.level, "info");
  assert(!monthlyReport(toDays(simulate({ until: TODAY, days: 60 })), "2026-12-01").detail.sections!.some((s) => s.title.startsWith("ควรจับตา")));
});

Deno.test("dashboard view: empty, partial and full", () => {
  assertEquals(describe([], TODAY).day, null);
  const d = world();
  const v = describe(d, TODAY);
  assert(v.day!.isToday);
  assertEquals(v.day!.vitals.length, 5);
  assertEquals(v.series.length, 60);
  assert(!/ฟื้นตัว \d/.test(v.day!.headline));
  assert(!describe(d, addDays(TODAY, 1)).day!.isToday);
  // Days without the strap keep their place on the calendar
  const holes = describe(toDays(simulate({ until: addDays(TODAY, -2), days: 40, missing: [addDays(TODAY, -9), addDays(TODAY, -8)] })), TODAY).series;
  assertEquals(holes.length, 42);
  assert(holes.every((x, i) => i === 0 || x.date === addDays(holes[i - 1]!.date, 1)));
  assertEquals(holes.filter((x) => x.recovery === null).map((x) => x.date), [-9, -8, -1, 0].map((n) => addDays(TODAY, n)));
  assertEquals([zoneOf(67), zoneOf(66), zoneOf(34), zoneOf(33)], ["green", "yellow", "yellow", "red"]);
});
