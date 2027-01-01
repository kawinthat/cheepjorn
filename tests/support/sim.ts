// An imaginary WHOOP member: steady habits, ordinary noise, and problems that can be switched on.
// Produces records in exactly the shape of WHOOP's API.

import type { ApiCycle, ApiRecovery, ApiSleep, ApiWorkout } from "../../supabase/functions/cheepjorn/lib/whoop.ts";
import { addDays, DAY, HOUR, MINUTE, weekdayOf } from "../../supabase/functions/cheepjorn/lib/thai.ts";

export interface Episode {
  from: string;
  days: number;
  rhr?: number; // beats per minute added
  hrv?: number; // change on a log scale, negative = lower
  resp?: number;
  temp?: number;
  spo2?: number; // replaces the night's value
  sleepH?: number; // replaces the hours slept
  recovery?: number; // replaces the score
  strain?: number; // replaces the day's strain
}

export interface SimOptions {
  /** Last waking day to generate (YYYY-MM-DD, Bangkok time). */
  until: string;
  days: number;
  seed?: number;
  episodes?: Episode[];
  /** Leave out these waking days entirely (band not worn). */
  missing?: string[];
  userId?: number;
  offset?: string;
  calibratingFirst?: number;
}

export interface SimData { userId: number; cycles: ApiCycle[]; sleeps: ApiSleep[]; recoveries: ApiRecovery[]; workouts: ApiWorkout[] }

export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function simulate(o: SimOptions): SimData {
  const rand = rng(o.seed ?? 7);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const uuid = () => {
    const h = Array.from({ length: 32 }, () => Math.floor(rand() * 16).toString(16)).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20)}`;
  };
  const offset = o.offset ?? "+07:00";
  const offMin = (offset[0] === "-" ? -1 : 1) * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  const at = (date: string, minutes: number) => new Date(Date.parse(date + "T00:00:00Z") + (minutes - offMin) * MINUTE);
  const iso = (t: Date) => t.toISOString();
  const userId = o.userId ?? 10129;
  const out: SimData = { userId, cycles: [], sleeps: [], recoveries: [], workouts: [] };

  let previousStrain = 10;
  let debtH = 0.5;
  const nights: { date: string; bed: number; wake: number }[] = [];
  for (let i = 0; i < o.days; i++) {
    const date = addDays(o.until, i - o.days + 1);
    const weekend = [0, 6].includes(weekdayOf(date));
    nights.push({
      date,
      bed: -72 + gauss() * 25 + (weekend ? 65 : 0),
      wake: 405 + gauss() * 15 + (weekend ? 65 : 0),
    });
  }

  nights.forEach((n, i) => {
    const ep = (o.episodes ?? []).filter((e) => n.date >= e.from && n.date < addDays(e.from, e.days));
    const pick = <K extends keyof Episode>(k: K) => ep.map((e) => e[k]).find((x) => x !== undefined) as Episode[K] | undefined;
    const sum = (k: "rhr" | "hrv" | "resp" | "temp") => ep.reduce((a, e) => a + (e[k] ?? 0), 0);

    const wantH = pick("sleepH");
    const eff = clamp(0.9 + gauss() * 0.025, 0.78, 0.97);
    if (wantH !== undefined) n.bed = n.wake - (wantH * 60) / eff;
    const bed = at(n.date, n.bed), wake = at(n.date, n.wake);
    const next = nights[i + 1];
    const end = next ? at(next.date, next.bed) : null;
    const inBed = wake.getTime() - bed.getTime();
    const asleep = inBed * eff;
    const asleepH = asleep / HOUR;

    const skip = o.missing?.includes(n.date) ?? false;
    const id = 900000 + i * 7;
    const weekday = weekdayOf(n.date);
    const lift = [1, 3, 5].includes(weekday) && rand() < 0.85;
    const walk = rand() < 0.45;
    const strain = pick("strain") ?? clamp(6.5 + (lift ? 5.2 : 0) + (walk ? 1.6 : 0) + gauss() * 1.6, 3, 20.5);

    if (!skip) {
      const updated = iso(new Date((end ?? wake).getTime() + 10 * MINUTE));
      out.cycles.push({
        user_id: userId, id, start: iso(bed), end: end ? iso(end) : null, timezone_offset: offset, created_at: iso(wake), updated_at: updated,
        score_state: "SCORED", step_count: Math.round(clamp(7400 + (walk ? 2600 : -900) + gauss() * 1500, 1200, 21000)),
        score: { strain, kilojoule: 8600 + strain * 260 + gauss() * 300, average_heart_rate: Math.round(70 + strain * 0.7), max_heart_rate: Math.round(118 + strain * 3) },
      });
      const deep = asleep * clamp(0.19 + gauss() * 0.03, 0.08, 0.3), rem = asleep * clamp(0.22 + gauss() * 0.035, 0.08, 0.34);
      const needBase = 7.4 * HOUR, needDebt = debtH * 0.35 * HOUR, needStrain = clamp((previousStrain - 8) * 0.05, 0, 0.7) * HOUR;
      const sleepId = uuid();
      out.sleeps.push({
        user_id: userId, id: sleepId, cycle_id: id, start: iso(bed), end: iso(wake), timezone_offset: offset, nap: false,
        created_at: iso(wake), updated_at: iso(new Date(wake.getTime() + 5 * MINUTE)), score_state: "SCORED",
        score: {
          stage_summary: {
            total_in_bed_time_milli: Math.round(inBed), total_awake_time_milli: Math.round(inBed - asleep), total_no_data_time_milli: 0,
            total_light_sleep_time_milli: Math.round(asleep - deep - rem), total_slow_wave_sleep_time_milli: Math.round(deep),
            total_rem_sleep_time_milli: Math.round(rem), sleep_cycle_count: Math.round(asleepH / 1.6), disturbance_count: Math.round(8 + rand() * 8),
          },
          sleep_needed: {
            baseline_milli: Math.round(needBase), need_from_sleep_debt_milli: Math.round(needDebt),
            need_from_recent_strain_milli: Math.round(needStrain), need_from_recent_nap_milli: 0,
          },
          respiratory_rate: 15.2 + gauss() * 0.3 + sum("resp"),
          sleep_performance_percentage: Math.round(clamp((asleep / (needBase + needDebt + needStrain)) * 100, 0, 100)),
          sleep_consistency_percentage: Math.round(clamp(80 + gauss() * 8 - ([0, 6].includes(weekday) ? 10 : 0), 30, 98)),
          sleep_efficiency_percentage: eff * 100,
        },
      });
      const short = clamp(7 - asleepH, 0, 4);
      const load = previousStrain - 10;
      const rhr = 58 + load * 0.25 + short * 0.9 + gauss() * 1.5 + sum("rhr");
      const hrv = 46 * Math.exp(gauss() * 0.1 - load * 0.012 - short * 0.05 + sum("hrv"));
      const feel = 0.62 * ((Math.log(hrv / 46)) / 0.13) - 0.42 * ((rhr - 58) / 2) - 0.45 * short + 0.45;
      out.recoveries.push({
        user_id: userId, cycle_id: id, sleep_id: sleepId, created_at: iso(wake), updated_at: iso(new Date(wake.getTime() + 5 * MINUTE)), score_state: "SCORED",
        score: {
          user_calibrating: i < (o.calibratingFirst ?? 0),
          recovery_score: Math.round(pick("recovery") ?? clamp(100 / (1 + Math.exp(-0.75 * feel - 0.3)), 2, 98)),
          resting_heart_rate: Math.round(rhr), hrv_rmssd_milli: hrv,
          spo2_percentage: pick("spo2") ?? clamp(96.3 + gauss() * 0.5, 94, 99), skin_temp_celsius: 33.8 + gauss() * 0.22 + sum("temp"),
        },
      });
      const session = (sport: string, startMin: number, minutes: number, s: number, zones: number[]) => {
        const start = at(n.date, startMin);
        const [z0, z1, z2, z3, z4, z5] = zones.map((z) => Math.round(z * minutes * MINUTE)) as [number, number, number, number, number, number];
        out.workouts.push({
          user_id: userId, id: uuid(), start: iso(start), end: iso(new Date(start.getTime() + minutes * MINUTE)), timezone_offset: offset, sport_name: sport,
          created_at: iso(start), updated_at: iso(new Date(start.getTime() + (minutes + 5) * MINUTE)), score_state: "SCORED",
          score: {
            strain: s, average_heart_rate: Math.round(96 + s * 3), max_heart_rate: Math.round(125 + s * 3), kilojoule: minutes * 28,
            zone_durations: { zone_zero_milli: z0, zone_one_milli: z1, zone_two_milli: z2, zone_three_milli: z3, zone_four_milli: z4, zone_five_milli: z5 },
          },
        });
      };
      if (walk) session("walking", 430, 32, 5.1, [0.1, 0.35, 0.5, 0.05, 0, 0]);
      if (lift) session("weightlifting", 1110, 52, 9.2, [0.15, 0.4, 0.3, 0.12, 0.03, 0]);
    }
    debtH = clamp(debtH * 0.6 + (7.4 - asleepH) * 0.8, 0, 6);
    previousStrain = strain;
  });
  return out;
}

export const noon = (date: string): Date => new Date(Date.parse(date + "T05:00:00Z")); // 12:00 in Bangkok
export const bangkok = (date: string, clock: string): Date => {
  const [h, m] = clock.split(":").map(Number) as [number, number];
  return new Date(Date.parse(date + "T00:00:00Z") + (h * 60 + m - 420) * MINUTE);
};
export { DAY };
