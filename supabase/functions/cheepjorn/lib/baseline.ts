// "Your normal": what each body signal usually does for this one person.
//
// For every signal we take 30 days, find the middle value (median) and how much it usually
// wobbles (median absolute deviation, which one odd night cannot distort), and call anything
// within two wobbles normal. A minimum width stops a very steady signal from raising an alarm
// over a change too small to matter.
//
// Those 30 days end one week before the day being judged. Otherwise a problem that lasts a few
// days would slip into its own yardstick and quietly start to look normal.

import type { Day } from "./days.ts";
import { addDays } from "./thai.ts";

export const WINDOW_DAYS = 30;
export const SETTLE_DAYS = 7;
export const MIN_NIGHTS = 10;

export type VitalKey = "rhr" | "hrv" | "respRate" | "skinTemp" | "spo2";
/** "edge": just outside the general guidance, but not enough to act on by itself. */
export type VitalState = "normal" | "edge" | "watch" | "high" | "learning" | "missing";

export interface VitalSpec {
  key: VitalKey;
  label: string;
  unit: string;
  digits: number;
  /** Which direction is a warning sign. */
  worry: "up" | "down";
  /** Smallest change worth mentioning (HRV works in ratios, so this one is on a log scale). */
  minChange: number;
  log?: boolean;
}

export const VITALS: VitalSpec[] = [
  { key: "rhr", label: "ชีพจรขณะพัก", unit: "ครั้ง/นาที", digits: 0, worry: "up", minChange: 4 },
  { key: "hrv", label: "HRV", unit: "มิลลิวินาที", digits: 0, worry: "down", minChange: -Math.log(0.8), log: true },
  { key: "respRate", label: "หายใจตอนหลับ", unit: "ครั้ง/นาที", digits: 1, worry: "up", minChange: 1 },
  { key: "skinTemp", label: "อุณหภูมิผิว", unit: "°C", digits: 1, worry: "up", minChange: 0.6 },
];

export const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
export const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
export const deviation = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};

export interface Range { middle: number; low: number; high: number; nights: number }

/** Normal range from the days before `date` (that day itself never counts). */
export function normalRange(days: Day[], date: string, spec: VitalSpec): Range | null {
  const nightsEnding = (gap: number) => {
    const from = addDays(date, -gap - WINDOW_DAYS), to = addDays(date, -gap);
    return days
      .filter((d) => d.date >= from && d.date < to && !d.calibrating && d[spec.key] !== null)
      .map((d) => (spec.log ? Math.log(d[spec.key]!) : d[spec.key]!));
  };
  let values = nightsEnding(SETTLE_DAYS);
  if (values.length < MIN_NIGHTS) values = nightsEnding(0); // a new member: use what there is
  if (values.length < MIN_NIGHTS) return null;
  const mid = median(values);
  const wobble = 1.4826 * median(values.map((v) => Math.abs(v - mid)));
  const half = Math.max(2 * wobble, spec.minChange);
  const back = spec.log ? Math.exp : (x: number) => x;
  return { middle: back(mid), low: back(mid - half), high: back(mid + half), nights: values.length };
}

export interface VitalReading {
  key: VitalKey;
  label: string;
  unit: string;
  digits: number;
  value: number | null;
  range: Range | null;
  state: VitalState;
}

export function readVital(days: Day[], day: Day, spec: VitalSpec): VitalReading {
  const value = day[spec.key];
  const range = normalRange(days, day.date, spec);
  const out = { key: spec.key, label: spec.label, unit: spec.unit, digits: spec.digits, value, range };
  if (value === null) return { ...out, state: "missing" };
  if (!range || day.calibrating) return { ...out, state: "learning" };

  const f = spec.log ? Math.log : (x: number) => x;
  const half = f(range.high) - f(range.middle);
  const off = (f(value) - f(range.middle)) * (spec.worry === "up" ? 1 : -1);
  return { ...out, state: off > 1.5 * half ? "high" : off > half ? "watch" : "normal" };
}

/** Blood oxygen is judged against general medical guidance, not against personal habit. */
export const SPO2_USUAL_LOW = 95; // normal is 95–100% (Cleveland Clinic)
export const SPO2_CONTACT = 92; // contact a provider at 92% or lower at home (Cleveland Clinic)
export const SPO2_EMERGENCY = 88; // get help right away at 88% or lower (Cleveland Clinic)

export function readSpo2(day: Day): VitalReading {
  const value = day.spo2;
  // Judge the number the person sees on screen, so 92.3 and "92%" can't disagree.
  const shown = value === null ? null : Math.round(value);
  return {
    key: "spo2",
    label: "ออกซิเจนในเลือด",
    unit: "%",
    digits: 0,
    value,
    range: { middle: 97, low: SPO2_USUAL_LOW, high: 100, nights: 0 },
    state: shown === null
      ? "missing"
      : shown <= SPO2_EMERGENCY
      ? "high"
      : shown <= SPO2_CONTACT
      ? "watch"
      : shown < SPO2_USUAL_LOW
      ? "edge"
      : "normal",
  };
}

export const readVitals = (days: Day[], day: Day): VitalReading[] => [
  ...VITALS.map((spec) => readVital(days, day, spec)),
  readSpo2(day),
];
