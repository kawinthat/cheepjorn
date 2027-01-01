// Turns WHOOP's raw records into one tidy record per calendar day.
// WHOOP counts a "cycle" from one night's sleep to the next, so a day here is labelled
// by the morning the person woke up.

import { dateAtOffset, HOUR, MINUTE, offsetMinutes } from "./thai.ts";

export interface CycleRow {
  id: number; start_at: Date; end_at: Date | null; tz_offset: string; score_state: string;
  strain: number | null; kilojoule: number | null; avg_hr: number | null; max_hr: number | null; steps: number | null;
}
export interface SleepRow {
  id: string; cycle_id: number | null; start_at: Date; end_at: Date; tz_offset: string; nap: boolean; score_state: string;
  in_bed_ms: number | null; awake_ms: number | null; no_data_ms: number | null; light_ms: number | null; deep_ms: number | null; rem_ms: number | null;
  sleep_cycles: number | null; disturbances: number | null;
  need_base_ms: number | null; need_debt_ms: number | null; need_strain_ms: number | null; need_nap_ms: number | null;
  resp_rate: number | null; performance: number | null; consistency: number | null; efficiency: number | null;
}
export interface RecoveryRow {
  cycle_id: number; sleep_id: string | null; score_state: string; calibrating: boolean;
  score: number | null; rhr: number | null; hrv: number | null; spo2: number | null; skin_temp: number | null;
}
export interface WorkoutRow {
  id: string; start_at: Date; end_at: Date; tz_offset: string; sport: string; score_state: string;
  strain: number | null; avg_hr: number | null; max_hr: number | null; kilojoule: number | null; distance_m: number | null;
  zone_ms: number[] | null;
}
export interface RawData { cycles: CycleRow[]; sleeps: SleepRow[]; recoveries: RecoveryRow[]; workouts: WorkoutRow[] }

export interface Night {
  /** Minutes relative to midnight of the waking day; negative means before midnight. */
  bedMin: number;
  wakeMin: number;
  asleepMs: number;
  inBedMs: number;
  deepMs: number;
  remMs: number;
  needMs: number;
  needBaseMs: number;
  respRate: number | null;
  consistency: number | null;
  efficiency: number | null;
  performance: number | null;
}

export interface Exercise {
  id: string; sport: string; startMin: number; minutes: number; strain: number | null;
  avgHr: number | null; maxHr: number | null;
  /** WHO-style minutes: moderate counts once, vigorous counts twice. */
  activeMinutes: number;
}

export interface Day {
  date: string;
  cycleId: number;
  open: boolean; // the cycle is still running
  calibrating: boolean;
  recovery: number | null;
  rhr: number | null;
  hrv: number | null;
  spo2: number | null;
  skinTemp: number | null;
  respRate: number | null;
  strain: number | null;
  steps: number | null;
  kcal: number | null;
  night: Night | null;
  napMs: number;
  workouts: Exercise[];
}

const scored = (r: { score_state: string }) => r.score_state === "SCORED";

function toNight(s: SleepRow, date: string): Night {
  const off = offsetMinutes(s.tz_offset);
  const midnight = Date.parse(date + "T00:00:00Z") - off * MINUTE;
  const base = s.need_base_ms ?? 0;
  return {
    bedMin: (s.start_at.getTime() - midnight) / MINUTE,
    wakeMin: (s.end_at.getTime() - midnight) / MINUTE,
    asleepMs: (s.light_ms ?? 0) + (s.deep_ms ?? 0) + (s.rem_ms ?? 0),
    inBedMs: s.in_bed_ms ?? s.end_at.getTime() - s.start_at.getTime(),
    deepMs: s.deep_ms ?? 0,
    remMs: s.rem_ms ?? 0,
    // Nap credit arrives as a negative number, so adding it lowers the need.
    needMs: base + (s.need_debt_ms ?? 0) + (s.need_strain_ms ?? 0) + (s.need_nap_ms ?? 0),
    needBaseMs: base,
    respRate: s.resp_rate,
    consistency: s.consistency,
    efficiency: s.efficiency,
    performance: s.performance,
  };
}

function toExercise(w: WorkoutRow, date: string): Exercise {
  const off = offsetMinutes(w.tz_offset);
  const midnight = Date.parse(date + "T00:00:00Z") - off * MINUTE;
  // WHOOP draws its zones on heart rate reserve, so a brisk walk already sits in zone 1.
  // Its own guide counts zones 1–3 as moderate and 4–5 as vigorous.
  const z = w.zone_ms ?? [];
  const moderate = (z[1] ?? 0) + (z[2] ?? 0) + (z[3] ?? 0);
  const vigorous = (z[4] ?? 0) + (z[5] ?? 0);
  return {
    id: w.id,
    sport: w.sport,
    startMin: (w.start_at.getTime() - midnight) / MINUTE,
    minutes: (w.end_at.getTime() - w.start_at.getTime()) / MINUTE,
    strain: w.strain,
    avgHr: w.avg_hr,
    maxHr: w.max_hr,
    activeMinutes: (moderate + 2 * vigorous) / MINUTE,
  };
}

const asleep = (s: SleepRow) => (s.light_ms ?? 0) + (s.deep_ms ?? 0) + (s.rem_ms ?? 0);

export function buildDays(raw: RawData): Day[] {
  const recoveryOf = new Map(raw.recoveries.map((r) => [r.cycle_id, r]));
  const sleepsOf = new Map<number, SleepRow[]>();
  for (const s of raw.sleeps) {
    if (s.cycle_id === null) continue;
    const list = sleepsOf.get(s.cycle_id) ?? [];
    list.push(s);
    sleepsOf.set(s.cycle_id, list);
  }

  const cycles = [...raw.cycles].sort((a, b) => a.start_at.getTime() - b.start_at.getTime());
  const byDate = new Map<string, Day>();

  cycles.forEach((c, i) => {
    const own = sleepsOf.get(c.id) ?? [];
    const recovery = recoveryOf.get(c.id);
    // The main sleep is the one the recovery was computed from; failing that, the longest scored one.
    const mains = own.filter((s) => !s.nap).sort((a, b) => asleep(b) - asleep(a));
    const main = mains.find((s) => s.id === recovery?.sleep_id) ?? mains.find(scored) ?? mains[0];
    const date = main
      ? dateAtOffset(main.end_at, offsetMinutes(main.tz_offset))
      : dateAtOffset(new Date(c.start_at.getTime() + 12 * HOUR), offsetMinutes(c.tz_offset));

    const from = c.start_at.getTime();
    const to = c.end_at?.getTime() ?? cycles[i + 1]?.start_at.getTime() ?? Infinity;
    const rec = recovery && scored(recovery) ? recovery : undefined;
    const night = main && scored(main) ? toNight(main, date) : null;

    const day: Day = {
      date,
      cycleId: c.id,
      open: c.end_at === null,
      calibrating: rec?.calibrating ?? false,
      recovery: rec?.score ?? null,
      rhr: rec?.rhr ?? null,
      hrv: rec?.hrv ?? null,
      spo2: rec?.spo2 ?? null,
      skinTemp: rec?.skin_temp ?? null,
      respRate: night?.respRate ?? null,
      strain: scored(c) ? c.strain : null,
      steps: c.steps,
      kcal: scored(c) && c.kilojoule !== null ? c.kilojoule / 4.184 : null,
      night,
      napMs: own.filter((s) => s.nap && scored(s)).reduce((n, s) => n + asleep(s), 0),
      workouts: raw.workouts
        .filter((w) => scored(w) && w.start_at.getTime() >= from && w.start_at.getTime() < to)
        .sort((a, b) => a.start_at.getTime() - b.start_at.getTime())
        .map((w) => toExercise(w, date)),
    };

    // Two cycles can end on the same date after an odd night. Keep the one with the fuller record.
    const other = byDate.get(date);
    const weight = (d: Day) => (d.recovery !== null ? 1e12 : 0) + (d.night?.asleepMs ?? 0);
    if (!other || weight(day) >= weight(other)) byDate.set(date, day);
  });

  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}
