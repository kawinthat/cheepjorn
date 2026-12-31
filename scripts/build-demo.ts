// Writes docs/demo.json: an imaginary member, run through the same analysis as real data.
// Run: deno run -A scripts/build-demo.ts [today]

import { findProblems } from "../supabase/functions/cheepjorn/lib/alerts.ts";
import { dailyReport, monthlyReport, weeklyReport } from "../supabase/functions/cheepjorn/lib/reports.ts";
import { describe } from "../supabase/functions/cheepjorn/lib/service.ts";
import { addDays, previousMonthStart, weekdayOf } from "../supabase/functions/cheepjorn/lib/thai.ts";
import { bangkok, type Episode, simulate } from "../tests/support/sim.ts";
import { toDays } from "../tests/support/records.ts";

const today = Deno.args[0] ?? "2026-12-31";

function scene(episodes: Episode[]) {
  const days = toDays(
    simulate({ until: today, days: 150, seed: 21, episodes: [{ from: addDays(today, -9), days: 2, rhr: 8, hrv: -0.42, resp: 1.6, temp: 0.9 }, ...episodes] }),
  );
  let id = 0;
  // deno-lint-ignore no-explicit-any
  const messages: any[] = [];
  const add = (kind: string, date: string, at: Date, r: { level: string; title: string; body: string; detail: unknown }, rule: string | null = null) =>
    messages.push({
      id: ++id,
      kind,
      rule,
      level: r.level,
      title: r.title,
      body: r.body,
      detail: r.detail,
      date,
      created_at: at.toISOString(),
      read_at: at.toISOString(),
    });

  const month = previousMonthStart(today);
  add("monthly", month, bangkok(addDays(month, 31).slice(0, 8) + "01", "10:00"), monthlyReport(days, month, 1));
  const monday = addDays(today, -((weekdayOf(today) + 6) % 7));
  const said: Record<string, string> = {};
  for (let n = 13; n >= 0; n--) {
    const date = addDays(today, -n);
    if (weekdayOf(date) === 1) {
      const week = addDays(date, -7);
      add("weekly", week, bangkok(date, "09:00"), weeklyReport(days, week));
    }
    const day = days.find((d) => d.date === date)!;
    const findings = findProblems(days, day);
    add("daily", date, bangkok(date, "07:05"), dailyReport(days, day, findings));
    for (const f of findings) {
      if (said[f.rule] && date < addDays(said[f.rule]!, f.rule === "short-sleep" ? 7 : 3)) continue;
      said[f.rule] = date;
      add("alert", date, bangkok(date, "07:05"), { ...f, detail: { lead: f.body, stats: [], evidence: f.evidence, steps: f.actions, note: f.note } }, f.rule);
    }
  }
  messages.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id));
  for (const m of messages) if (m.date === today || (m.kind === "weekly" && m.date === addDays(monday, -7))) m.read_at = null;

  return {
    today,
    whoop: { status: "demo", hasKeys: false, ready: true, lastSync: null, lastCycle: null, trouble: false },
    ...describe(days, today),
    messages,
    refreshing: false,
  };
}

const demo = {
  usual: scene([{ from: addDays(today, -1), days: 1, sleepH: 6.1, strain: 14.6 }, { from: today, days: 1, sleepH: 6.6, recovery: 71, rhr: -1, strain: 5.2 }]),
  warning: scene([{ from: today, days: 1, sleepH: 6.2, recovery: 21, rhr: 9, hrv: -0.45, resp: 1.7, temp: 1, strain: 4.1 }]),
};
const tidy = (_: string, v: unknown) => (typeof v === "number" ? Number(v.toFixed(3)) : v);
await Deno.writeTextFile(new URL("../docs/demo.json", import.meta.url), JSON.stringify(demo, tidy));
for (const [name, d] of Object.entries(demo)) console.log(`${name}: "${d.day!.headline}", ${d.messages.length} messages`);
