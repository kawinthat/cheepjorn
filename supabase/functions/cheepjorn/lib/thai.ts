// Dates, durations and numbers, written the way a Thai reader expects them.

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

const DAYS_SHORT = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];
const DAYS_FULL = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];
const MONTHS_SHORT = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
const MONTHS_FULL = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
];

/** WHOOP offsets look like "+07:00", "-05:00" or "Z". */
export function offsetMinutes(tz: string | null | undefined): number {
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(tz ?? "");
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

/** Calendar date (YYYY-MM-DD) of an instant, seen from a fixed offset. */
export const dateAtOffset = (t: Date, offsetMin: number): string =>
  new Date(t.getTime() + offsetMin * MINUTE).toISOString().slice(0, 10);

/** Calendar date and clock time of an instant in a named time zone. */
export function zonedParts(t: Date, timeZone: string): { date: string; hour: number; minute: number; weekday: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(t).map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, hour: Number(parts.hour), minute: Number(parts.minute), weekday: weekdayOf(date) };
}

export const addDays = (date: string, n: number): string =>
  new Date(Date.parse(date + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);

export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / DAY);

/** 0 = Sunday */
export const weekdayOf = (date: string): number => new Date(date + "T00:00:00Z").getUTCDay();

export const monthStart = (date: string): string => date.slice(0, 8) + "01";
export const previousMonthStart = (date: string): string => monthStart(addDays(monthStart(date), -1));

const split = (date: string) => {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return { y, m, d };
};

/** พฤ. 31 ธ.ค. */
export const thaiDay = (date: string): string => {
  const { m, d } = split(date);
  return `${DAYS_SHORT[weekdayOf(date)]} ${d} ${MONTHS_SHORT[m - 1]}`;
};

export const thaiWeekday = (date: string): string => DAYS_FULL[weekdayOf(date)]!;

/** ธันวาคม 2569 */
export const thaiMonth = (date: string): string => {
  const { y, m } = split(date);
  return `${MONTHS_FULL[m - 1]} ${y + 543}`;
};

export const thaiMonthName = (date: string): string => MONTHS_FULL[split(date).m - 1]!;

/** 22–28 ธ.ค. or 29 ธ.ค. – 4 ม.ค. */
export const thaiRange = (from: string, to: string): string => {
  const a = split(from), b = split(to);
  return a.m === b.m
    ? `${a.d}–${b.d} ${MONTHS_SHORT[a.m - 1]}`
    : `${a.d} ${MONTHS_SHORT[a.m - 1]} – ${b.d} ${MONTHS_SHORT[b.m - 1]}`;
};

/** 6 ชม. 40 นาที */
export function thaiDuration(ms: number): string {
  const total = Math.round(Math.max(0, ms) / MINUTE);
  const h = Math.floor(total / 60), m = total % 60;
  if (h === 0) return `${m} นาที`;
  return m === 0 ? `${h} ชม.` : `${h} ชม. ${m} นาที`;
}

/** Minutes after midnight (negative = before midnight) to "22:45 น." */
export function thaiClock(minutes: number): string {
  const t = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")} น.`;
}

/** Joins two pieces, with a space only where Thai meets Latin letters or digits. */
export const glue = (a: string, b: string): string => a + (/[A-Za-z0-9%)]$/.test(a) || /^[A-Za-z0-9(]/.test(b) ? " " : "") + b;

/** ก และข, or ก ข และค */
export const thaiList = (xs: string[]): string =>
  xs.length < 2 ? xs[0] ?? "" : xs.length === 2 ? glue(glue(xs[0]!, "และ"), xs[1]!) : `${xs.slice(0, -1).join(" ")} ${glue("และ", xs.at(-1)!)}`;

export const round = (x: number, digits = 0): number => {
  const k = 10 ** digits;
  return Math.round((x + Number.EPSILON) * k) / k;
};

export const formatNumber = (x: number, digits = 0): string =>
  round(x, digits).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** +3, −2 or 0, always with a real minus sign */
export const signed = (x: number, digits = 0): string => {
  const r = round(x, digits);
  return r === 0 ? "0" : (r > 0 ? "+" : "−") + formatNumber(Math.abs(r), digits);
};
