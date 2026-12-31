import { buildDays, type Day } from "../../supabase/functions/cheepjorn/lib/days.ts";
import type { SimData } from "./sim.ts";

/** API records to days, without a database in between. */
export function toDays(d: SimData): Day[] {
  const date = (s: string) => new Date(s);
  return buildDays({
    cycles: d.cycles.map((c) => ({
      id: c.id, start_at: date(c.start), end_at: c.end ? date(c.end) : null, tz_offset: c.timezone_offset, score_state: c.score_state,
      strain: c.score?.strain ?? null, kilojoule: c.score?.kilojoule ?? null, avg_hr: null, max_hr: null, steps: c.step_count ?? null,
    })),
    sleeps: d.sleeps.map((s) => ({
      id: s.id, cycle_id: s.cycle_id, start_at: date(s.start), end_at: date(s.end), tz_offset: s.timezone_offset, nap: s.nap, score_state: s.score_state,
      in_bed_ms: s.score!.stage_summary.total_in_bed_time_milli, awake_ms: 0, no_data_ms: 0,
      light_ms: s.score!.stage_summary.total_light_sleep_time_milli, deep_ms: s.score!.stage_summary.total_slow_wave_sleep_time_milli,
      rem_ms: s.score!.stage_summary.total_rem_sleep_time_milli, sleep_cycles: 4, disturbances: 8,
      need_base_ms: s.score!.sleep_needed.baseline_milli, need_debt_ms: s.score!.sleep_needed.need_from_sleep_debt_milli,
      need_strain_ms: s.score!.sleep_needed.need_from_recent_strain_milli, need_nap_ms: s.score!.sleep_needed.need_from_recent_nap_milli,
      resp_rate: s.score!.respiratory_rate!, performance: 80, consistency: 80, efficiency: 90,
    })),
    recoveries: d.recoveries.map((r) => ({
      cycle_id: r.cycle_id, sleep_id: r.sleep_id, score_state: r.score_state, calibrating: r.score!.user_calibrating, score: r.score!.recovery_score,
      rhr: r.score!.resting_heart_rate, hrv: r.score!.hrv_rmssd_milli, spo2: r.score!.spo2_percentage!, skin_temp: r.score!.skin_temp_celsius!,
    })),
    workouts: d.workouts.map((w) => ({
      id: w.id, start_at: date(w.start), end_at: date(w.end), tz_offset: w.timezone_offset, sport: w.sport_name, score_state: w.score_state,
      strain: w.score!.strain, avg_hr: null, max_hr: null, kilojoule: null, distance_m: null,
      zone_ms: Object.values(w.score!.zone_durations) as number[],
    })),
  });
}
