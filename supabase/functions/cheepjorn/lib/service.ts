// The working core: brings data in, looks at it, and speaks up when there is something to say.

import { findProblems } from "./alerts.ts";
import { median, readVitals } from "./baseline.ts";
import type { Sql } from "./db.ts";
import { upsert } from "./db.ts";
import { buildDays, type CycleRow, type Day, type RecoveryRow, type SleepRow, type WorkoutRow } from "./days.ts";
import { dailyReport, monthlyReport, type Report, tonightBedtime, weeklyReport, zoneOf } from "./reports.ts";
import { addDays, DAY, daysBetween, HOUR, MINUTE, monthStart, previousMonthStart, weekdayOf, zonedParts } from "./thai.ts";
import { createPushKeys, type PushKeys, sendPush } from "./webpush.ts";
import {
  type ApiCycle, type ApiRecovery, type ApiSleep, type ApiWorkout, cycleRow, ReconnectNeeded, recoveryRow, sleepRow, Whoop, workoutRow,
} from "./whoop.ts";

export interface Deps {
  sql: Sql;
  fetch: typeof fetch;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  /** Lets work finish after the reply has been sent. */
  background: (work: Promise<unknown>) => void;
  log: (message: string, detail?: unknown) => void;
  whoopBase: string;
  publicBase: string;
  /** Extra push host allowed in tests. */
  pushTestHost?: string;
}

export type Kind = "alert" | "daily" | "weekly" | "monthly" | "system";
export interface Settings { alert: boolean; daily: boolean; weekly: boolean; monthly: boolean }
export const DEFAULT_SETTINGS: Settings = { alert: true, daily: true, weekly: true, monthly: true };

const HISTORY_DAYS = 180;
const RECHECK_EVERY = 3 * HOUR; // safety net in case a live update was missed
const RECHECK_SPAN = 4 * DAY;
/** While last night is still missing, look every time. The morning brief must not depend on WHOOP remembering to call. */
const EXPECT_NIGHT = { from: 4, to: 15 };
/** The same worry is not repeated for this many days. Short sleep is already in every morning brief. */
const COOLDOWN_DAYS: Record<string, number> = { "short-sleep": 7 };
const COOLDOWN_DEFAULT = 3;
const NO_DATA_HOUR = 11;
const WEEKLY_HOUR = 9;
const MONTHLY_HOUR = 10;
/** Weekly and monthly reports wait for this morning's sleep to come in, so they never wake anyone. At noon they go out regardless. */
const WAIT_UNTIL = 12;

interface Outgoing {
  kind: Kind; rule?: string; key: string; date: string;
  level: "info" | "good" | "watch" | "urgent"; title: string; body: string; detail: unknown;
}

export interface WhoopEvent { trace_id: string; type: string; id: string }

export class Service {
  readonly whoop: Whoop;
  constructor(readonly d: Deps) {
    this.whoop = new Whoop({ sql: d.sql, fetch: d.fetch, now: d.now, sleep: d.sleep, base: d.whoopBase });
  }

  // -------------------------------------------------------------- bringing data in

  async syncBetween(from: Date, to?: Date): Promise<void> {
    const { sql } = this.d;
    const w = this.whoop;
    // Sleep before recovery: a recovery refers to its sleep.
    const cycles = await w.list<ApiCycle>("/cycle", from, to);
    await this.rememberMember(cycles[0]?.user_id);
    await upsert(sql, "cycle", "id", cycles.map(cycleRow));
    await upsert(sql, "sleep", "id", (await w.list<ApiSleep>("/activity/sleep", from, to)).map(sleepRow));
    await upsert(sql, "recovery", "cycle_id", (await w.list<ApiRecovery>("/recovery", from, to)).map(recoveryRow));
    await upsert(sql, "workout", "id", (await w.list<ApiWorkout>("/activity/workout", from, to)).map((x) => workoutRow(sql, x)));
    await sql`update cheepjorn.whoop_account set last_sync_at = ${this.d.now()}, last_cycle_at = ${this.d.now()}, last_error = null`;
  }

  /** Live updates name the member they are about. Every record does too, so the app never has to ask for the profile. */
  private async rememberMember(id?: number): Promise<void> {
    if (id) await this.d.sql`update cheepjorn.whoop_account set whoop_user_id = ${id} where whoop_user_id is distinct from ${id}`;
  }

  /** First connection: load the last six months, then write the reports that are already possible. */
  async backfill(): Promise<void> {
    const now = this.d.now();
    await this.syncBetween(new Date(now.getTime() - HISTORY_DAYS * DAY));
    await this.d.sql`update cheepjorn.whoop_account set backfill_done = true`;
    await this.review({ quiet: true });
  }

  /** Strain and steps change all day long, and WHOOP sends no live update for them. */
  async refreshToday(): Promise<void> {
    const from = new Date(this.d.now().getTime() - 2 * DAY);
    await upsert(this.d.sql, "cycle", "id", (await this.whoop.list<ApiCycle>("/cycle", from)).map(cycleRow));
    await this.d.sql`update cheepjorn.whoop_account set last_cycle_at = ${this.d.now()}`;
  }

  /** WHOOP's live updates say what changed, not the new values, so fetch exactly that record. */
  async applyEvent(e: WhoopEvent): Promise<void> {
    const { sql } = this.d;
    const [subject, action] = e.type.split(".");
    if (action === "deleted") {
      if (subject === "workout") await sql`delete from cheepjorn.workout where id = ${e.id}`;
      if (subject === "sleep") await sql`delete from cheepjorn.sleep where id = ${e.id}`;
      if (subject === "recovery") await sql`delete from cheepjorn.recovery where sleep_id = ${e.id}`;
      return;
    }
    if (subject === "workout") {
      const w = await this.whoop.get<ApiWorkout>(`/activity/workout/${e.id}`);
      if (w) await upsert(sql, "workout", "id", [workoutRow(sql, w)]);
    }
    if (subject === "sleep" || subject === "recovery") {
      // For a recovery, WHOOP sends the id of the sleep it belongs to.
      const s = await this.whoop.get<ApiSleep>(`/activity/sleep/${e.id}`);
      if (!s) return;
      await upsert(sql, "sleep", "id", [sleepRow(s)]);
      const r = await this.whoop.get<ApiRecovery>(`/cycle/${s.cycle_id}/recovery`);
      if (r) await upsert(sql, "recovery", "cycle_id", [recoveryRow(r)]);
    }
    await this.refreshToday();
  }

  async handleEvent(e: WhoopEvent): Promise<void> {
    const { sql } = this.d;
    try {
      await this.applyEvent(e);
      await sql`update cheepjorn.webhook_event set processed_at = ${this.d.now()}, attempts = attempts + 1, error = null where trace_id = ${e.trace_id}`;
      await this.review();
    } catch (err) {
      this.d.log("live update failed", { type: e.type, reason: message(err) });
      await sql`update cheepjorn.webhook_event set attempts = attempts + 1, error = ${message(err)} where trace_id = ${e.trace_id}`;
      if (err instanceof ReconnectNeeded) await this.tellReconnect();
    }
  }

  // -------------------------------------------------------------- looking at it

  async timezone(): Promise<string> {
    const [o] = await this.d.sql`select timezone from cheepjorn.owner`;
    return o!.timezone;
  }

  async loadDays(span = HISTORY_DAYS + 20): Promise<Day[]> {
    const { sql } = this.d;
    const since = new Date(this.d.now().getTime() - span * DAY);
    const cycles = await sql<CycleRow[]>`select * from cheepjorn.cycle where start_at >= ${since} order by start_at`;
    const sleeps = await sql<SleepRow[]>`select * from cheepjorn.sleep where start_at >= ${since} order by start_at`;
    const recoveries = await sql<RecoveryRow[]>`select * from cheepjorn.recovery where created_at >= ${since}`;
    const workouts = await sql<WorkoutRow[]>`select * from cheepjorn.workout where start_at >= ${since} order by start_at`;
    return buildDays({ cycles, sleeps, recoveries, workouts });
  }

  /** Looks at the newest data and writes whatever is due. Safe to call at any time, as often as you like. */
  async review(opt: { quiet?: boolean } = {}): Promise<void> {
    const tz = await this.timezone();
    const now = zonedParts(this.d.now(), tz);
    const days = await this.loadDays();
    const today = days.find((d) => d.date === now.date);

    if (today?.recovery != null) {
      const findings = findProblems(days, today);
      // The morning brief stays a morning brief: what happens later in the day gets its own alert.
      const morning = findings.filter((f) => f.rule !== "overload");
      const daily = await this.save({ kind: "daily", key: `daily:${today.date}`, date: today.date, ...dailyReport(days, today, morning) });
      if (daily.isNew && !opt.quiet) await this.notify(daily.id);

      for (const f of findings) {
        if (await this.recentlySaid(f.rule, f.level, today.date)) continue;
        const saved = await this.save({
          kind: "alert", rule: f.rule, key: `alert:${f.rule}:${today.date}`, date: today.date, level: f.level, title: f.title, body: f.body,
          detail: { lead: f.body, stats: [], evidence: f.evidence, steps: f.actions, note: f.note },
        });
        // A fresh morning brief already opens with the finding, so only urgent ones ring on their own.
        if (saved.isNew && !opt.quiet && (f.level === "urgent" || !daily.isNew)) await this.notify(saved.id);
      }
    }
    await this.periodReports(days, now, opt.quiet ?? false);
  }

  private async periodReports(days: Day[], now: ReturnType<typeof zonedParts>, quiet: boolean): Promise<void> {
    if (days.length === 0) return;
    const awake = days.at(-1)!.date >= now.date || now.hour >= WAIT_UNTIL;
    const write = async (kind: "weekly" | "monthly", from: string, to: string, hour: number, ringDays: number, report: () => Report) => {
      const key = `${kind}:${from}`;
      if (!days.some((d) => d.date >= from && d.date < to)) return;
      const due = quiet || (awake && (now.date > to || now.hour >= hour));
      // Once written, the newest report keeps following the data: nights can arrive late, and WHOOP corrects its numbers.
      if (!due && !(await this.exists(key))) return;
      const saved = await this.save({ kind, key, date: from, ...report() });
      if (saved.isNew && !quiet && daysBetween(to, now.date) <= ringDays) await this.notify(saved.id);
    };

    const monday = addDays(now.date, -((weekdayOf(now.date) + 6) % 7)), lastWeek = addDays(monday, -7);
    await write("weekly", lastWeek, monday, WEEKLY_HOUR, 1, () => weeklyReport(days, lastWeek));
    const thisMonth = monthStart(now.date), lastMonth = previousMonthStart(now.date);
    await write("monthly", lastMonth, thisMonth, MONTHLY_HOUR, 2, () => monthlyReport(days, lastMonth));
  }

  // -------------------------------------------------------------- writing messages

  private async exists(key: string): Promise<boolean> {
    return (await this.d.sql`select 1 from cheepjorn.message where dedupe_key = ${key}`).length > 0;
  }

  /** Urgent findings are always said again. */
  private async recentlySaid(rule: string, level: string, date: string): Promise<boolean> {
    if (level === "urgent") return false;
    const [last] = await this.d.sql`
      select to_char(for_date, 'YYYY-MM-DD') as d from cheepjorn.message
      where kind = 'alert' and rule = ${rule} and for_date < ${date} order by for_date desc limit 1`;
    return last !== undefined && daysBetween(last.d, date) < (COOLDOWN_DAYS[rule] ?? COOLDOWN_DEFAULT);
  }

  /** Stores a message once. If WHOOP later corrects the numbers, the text is refreshed without a second notification. */
  private async save(m: Outgoing): Promise<{ id: number; isNew: boolean }> {
    const { sql } = this.d;
    const [row] = await sql`
      insert into cheepjorn.message (kind, rule, dedupe_key, level, title, body, detail, for_date, created_at, updated_at)
      values (${m.kind}, ${m.rule ?? null}, ${m.key}, ${m.level}, ${m.title}, ${m.body}, ${sql.json(m.detail as never)}, ${m.date}, ${this.d.now()}, ${this.d.now()})
      on conflict (dedupe_key) do update set
        level = excluded.level, title = excluded.title, body = excluded.body, detail = excluded.detail, updated_at = excluded.updated_at
      returning id, (xmax = 0) as is_new`;
    return { id: row!.id, isNew: row!.is_new };
  }

  async tellReconnect(): Promise<void> {
    const { date } = zonedParts(this.d.now(), await this.timezone());
    const saved = await this.save({
      kind: "system", key: `reconnect:${date}`, date, level: "watch",
      title: "ต้องเชื่อม WHOOP ใหม่", body: "WHOOP ยกเลิกสิทธิ์อ่านข้อมูล เปิดแอปแล้วกดเชื่อม WHOOP อีกครั้ง ข้อมูลเดิมยังอยู่ครบ",
      detail: { lead: "WHOOP ยกเลิกสิทธิ์อ่านข้อมูลของแอปนี้ ข้อมูลเดิมยังอยู่ครบ", stats: [], steps: ["ไปที่หน้าตั้งค่า", "กดเชื่อม WHOOP แล้วกดอนุญาต"] },
    });
    if (saved.isNew) await this.notify(saved.id);
  }

  // -------------------------------------------------------------- notifications

  async pushKeys(): Promise<PushKeys> {
    const { sql } = this.d;
    const [row] = await sql`select value from cheepjorn.secret where name = 'push_keys'`;
    if (row) return JSON.parse(row.value);
    await sql`insert into cheepjorn.secret (name, value) values ('push_keys', ${JSON.stringify(await createPushKeys())}) on conflict (name) do nothing`;
    const [saved] = await sql`select value from cheepjorn.secret where name = 'push_keys'`;
    return JSON.parse(saved!.value);
  }

  async settings(): Promise<Settings> {
    const [o] = await this.d.sql`select settings from cheepjorn.owner`;
    return { ...DEFAULT_SETTINGS, ...o!.settings };
  }

  async notify(id: number): Promise<void> {
    const { sql } = this.d;
    const [m] = await sql`select id, kind, level, title, body, dedupe_key from cheepjorn.message where id = ${id}`;
    if (!m) return;
    const settings = await this.settings();
    if (m.kind !== "system" && m.level !== "urgent" && !settings[m.kind as keyof Settings]) return;
    const delivered = await this.push({ title: m.title, body: m.body, tag: m.dedupe_key, open: `#/m/${m.id}` }, m.level === "urgent");
    if (delivered) await sql`update cheepjorn.message set pushed_at = ${this.d.now()} where id = ${id}`;
  }

  /** Sends to every device that asked for notifications. Returns how many accepted. */
  async push(payload: { title: string; body: string; tag: string; open: string }, urgent = false): Promise<number> {
    const { sql } = this.d;
    const devices = await sql`select endpoint, p256dh, auth from cheepjorn.push_subscription`;
    if (devices.length === 0) return 0;
    const keys = await this.pushKeys();
    const [o] = await sql`select app_url from cheepjorn.owner`;
    let delivered = 0;
    for (const dev of devices) {
      try {
        const r = await sendPush(dev as never, payload, keys, {
          contact: o!.app_url ?? this.d.publicBase, urgent, now: this.d.now(), fetch: this.d.fetch,
        });
        if (r.ok) {
          delivered++;
          await sql`update cheepjorn.push_subscription set last_ok_at = ${this.d.now()}, failures = 0 where endpoint = ${dev.endpoint}`;
        } else if (r.gone) {
          await sql`delete from cheepjorn.push_subscription where endpoint = ${dev.endpoint}`;
        } else {
          this.d.log("push refused", { status: r.status });
          await sql`update cheepjorn.push_subscription set failures = failures + 1 where endpoint = ${dev.endpoint}`;
        }
      } catch (err) {
        this.d.log("push failed", { reason: message(err) });
        await sql`update cheepjorn.push_subscription set failures = failures + 1 where endpoint = ${dev.endpoint}`;
      }
    }
    return delivered;
  }

  // -------------------------------------------------------------- every 15 minutes

  async tick(): Promise<{ did: string[] }> {
    const { sql } = this.d;
    const now = this.d.now();
    const did: string[] = [];
    await sql`delete from cheepjorn.session where expires_at < ${now}`;
    await sql`delete from cheepjorn.oauth_state where created_at < ${new Date(now.getTime() - 15 * MINUTE)}`;
    await sql`delete from cheepjorn.webhook_event where received_at < ${new Date(now.getTime() - 30 * DAY)}`;

    const [a] = await sql`select status, backfill_done, last_sync_at from cheepjorn.whoop_account`;
    if (a!.status !== "connected") return { did };
    try {
      if (!a!.backfill_done) {
        await this.backfill();
        did.push("backfill");
        return { did };
      }
      // Failed ones, and ones whose processing was cut off before it could even report a failure.
      const stuck = await sql`
        select trace_id, type, object_id from cheepjorn.webhook_event
        where processed_at is null and attempts <= 5 and (attempts > 0 or received_at < ${new Date(now.getTime() - 2 * MINUTE)})
        order by received_at limit 10`;
      for (const e of stuck) {
        await this.handleEvent({ trace_id: e.trace_id, type: e.type, id: e.object_id });
        did.push(`retry ${e.type}`);
      }
      if (!a!.last_sync_at || now.getTime() - a!.last_sync_at.getTime() >= RECHECK_EVERY || await this.nightIsDue()) {
        await this.syncBetween(new Date(now.getTime() - RECHECK_SPAN));
        did.push("sync");
      } else {
        await this.refreshToday();
        did.push("today");
      }
      await this.review();
      await this.remindIfNoData();
    } catch (err) {
      this.d.log("tick failed", { reason: message(err) });
      await sql`update cheepjorn.whoop_account set last_error = ${message(err)}`;
      if (err instanceof ReconnectNeeded) await this.tellReconnect();
      did.push("error");
    }
    return { did };
  }

  private async nightIsDue(): Promise<boolean> {
    const { date, hour } = zonedParts(this.d.now(), await this.timezone());
    if (hour < EXPECT_NIGHT.from || hour >= EXPECT_NIGHT.to) return false;
    return !(await this.loadDays(3)).some((d) => d.date === date && d.recovery !== null);
  }

  /** One gentle nudge when last night is missing. Silent if yesterday was missing too, so it never nags. */
  private async remindIfNoData(): Promise<void> {
    const now = zonedParts(this.d.now(), await this.timezone());
    if (now.hour < NO_DATA_HOUR || now.hour >= 20) return;
    const days = await this.loadDays(20);
    // Late sleepers are left alone until four hours after their usual wake-up.
    const wakes = days.flatMap((d) => d.night ? [d.night.wakeMin] : []);
    if (wakes.length && now.hour * 60 + now.minute < median(wakes) + 240) return;
    const has = (date: string) => days.some((d) => d.date === date && d.recovery !== null);
    if (has(now.date) || !has(addDays(now.date, -1))) return;
    const saved = await this.save({
      kind: "system", key: `nodata:${now.date}`, date: now.date, level: "info",
      title: "ยังไม่มีข้อมูลเมื่อคืน", body: "เปิดแอป WHOOP ให้ซิงก์ และเช็กว่าสายรัดมีแบตเตอรี่",
      detail: { lead: "ยังไม่ได้รับข้อมูลการนอนเมื่อคืนจาก WHOOP", stats: [], steps: ["เปิดแอป WHOOP บนมือถือให้ซิงก์", "เช็กว่าสายรัดมีแบตเตอรี่และใส่ตอนนอน"] },
    });
    if (saved.isNew) await this.notify(saved.id);
  }

  // -------------------------------------------------------------- what the app shows

  async dashboard() {
    const { sql } = this.d;
    const tz = await this.timezone();
    const now = zonedParts(this.d.now(), tz);
    const [a] = await sql`
      select status, client_id is not null and client_secret is not null as has_keys, backfill_done, last_sync_at, last_cycle_at, last_error
      from cheepjorn.whoop_account`;
    const days = await this.loadDays();
    const messages = await sql`
      select id, kind, rule, level, title, body, detail, to_char(for_date, 'YYYY-MM-DD') as date, created_at, read_at
      from cheepjorn.message order by created_at desc, id desc limit 80`;
    return {
      today: now.date,
      whoop: {
        status: a!.status, hasKeys: a!.has_keys, ready: a!.backfill_done, lastSync: a!.last_sync_at, lastCycle: a!.last_cycle_at,
        trouble: a!.last_error !== null,
      },
      ...describe(days, now.date),
      messages,
    };
  }
}

/** The part of the dashboard that comes purely from the data. Also used to build the demo. */
export function describe(days: Day[], today: string) {
  const day = days.findLast((d) => d.recovery !== null || d.night !== null) ?? null;
  // One entry per calendar day, so days without the strap show up as gaps instead of quietly shrinking the chart.
  const byDate = new Map(days.map((d) => [d.date, d]));
  const first = days[0]?.date ?? today, end = days.length && days.at(-1)!.date > today ? days.at(-1)!.date : today;
  const series = (days.length ? Array.from({ length: daysBetween(first, end) + 1 }, (_, i) => addDays(first, i)) : []).map((date) => {
    const d = byDate.get(date);
    return {
      date, recovery: d?.recovery ?? null, rhr: d?.rhr ?? null, hrv: d?.hrv ?? null, resp: d?.respRate ?? null, spo2: d?.spo2 ?? null,
      temp: d?.skinTemp ?? null, sleepH: d?.night ? d.night.asleepMs / HOUR : null, needH: d?.night?.needMs ? d.night.needMs / HOUR : null,
      bed: d?.night?.bedMin ?? null, wake: d?.night?.wakeMin ?? null, strain: d?.strain ?? null, steps: d?.steps ?? null,
    };
  });
  if (!day) return { day: null, series };
  const findings = findProblems(days, day);
  const brief: Report = dailyReport(days, day, findings);
  const current = days.at(-1)!;
  return {
    day: {
      date: day.date,
      isToday: day.date === today,
      recovery: day.recovery,
      zone: day.recovery === null ? null : zoneOf(day.recovery),
      calibrating: day.calibrating,
      headline: brief.title.replace(/ ฟื้นตัว \d+%$/, ""),
      lead: brief.detail.lead,
      actions: brief.detail.actions ?? [],
      findings,
      vitals: readVitals(days, day),
      sleep: day.night && {
        asleepMs: day.night.asleepMs, needMs: day.night.needMs, bedMin: day.night.bedMin, wakeMin: day.night.wakeMin,
        deepMs: day.night.deepMs, remMs: day.night.remMs, napMs: day.napMs,
      },
      bedtime: tonightBedtime(days, day),
      strain: current.strain,
      steps: current.steps,
      workouts: current.workouts,
    },
    series,
  };
}

export const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
