// When to raise a hand. Each rule looks at one day in the light of the days before it.
//
// Design rules:
//  - One odd reading is noise. A personal signal must be off for two days running, be far off,
//    or be joined by a second signal before it becomes an alert.
//  - Fixed medical limits (blood oxygen, a resting pulse of 100) act on their own.
//  - Every alert says what was seen, what to do now, and when to see a doctor. It never names a disease.

import { readSpo2, readVital, SPO2_CONTACT, SPO2_EMERGENCY, VITALS, type VitalKey, type VitalReading } from "./baseline.ts";
import type { Day } from "./days.ts";
import { addDays, formatNumber, HOUR, thaiDuration } from "./thai.ts";

export interface Finding {
  rule: string;
  level: "watch" | "urgent";
  title: string;
  body: string;
  evidence: string[];
  actions: string[];
  note?: string;
}

export const RED_MAX = 33; // WHOOP: red 0–33, yellow 34–66, green 67–100
export const GREEN_MIN = 67;
export const HEAVY_STRAIN = 14; // WHOOP: 14–17 is "high"
export const RESTING_PULSE_LIMIT = 100; // adult resting pulse is normally 60–100 (Mayo Clinic)

const CAUSES = "อาจมาจากนอนน้อย แอลกอฮอล์ ความเครียด ฝึกหนัก อากาศร้อน หรือเริ่มป่วย ตัวเลขอย่างเดียวบอกสาเหตุไม่ได้";
const REST_TODAY = "งดฝึกหนักวันนี้ เดินเบา ๆ หรือยืดเหยียดพอ";
const RECOVER = "ดื่มน้ำให้พอ งดแอลกอฮอล์ และเข้านอนเร็วขึ้น";

const PHRASE: Record<Exclude<VitalKey, "spo2">, string> = {
  rhr: "ชีพจรขณะพักสูงกว่าปกติ",
  hrv: "HRV ต่ำกว่าปกติ",
  respRate: "หายใจตอนหลับเร็วกว่าปกติ",
  skinTemp: "อุณหภูมิผิวสูงกว่าปกติ",
};

const off = (r: VitalReading) => r.state === "watch" || r.state === "high";

/** "ชีพจรขณะพัก 66 (ปกติราว 57)" */
export const compare = (r: VitalReading): string =>
  `${r.label} ${formatNumber(r.value!, r.digits)}${r.unit === "°C" || r.unit === "%" ? r.unit : ""} (ปกติราว ${formatNumber(r.range!.middle, r.digits)})`;

/** How many days in a row, ending on `day`, satisfy a test. */
export function streak(days: Day[], day: Day, test: (d: Day) => boolean): number {
  const byDate = new Map(days.map((d) => [d.date, d]));
  let n = 0;
  for (let d: Day | undefined = day; d && test(d); d = byDate.get(addDays(d.date, -1))) n++;
  return n;
}

function bloodOxygen(days: Day[], day: Day): Finding | null {
  const r = readSpo2(day);
  if (r.state !== "watch" && r.state !== "high") return null;
  const shown = Math.round(r.value!);
  const evidence = [`เมื่อคืนเฉลี่ย ${shown}% เกณฑ์ทั่วไปคือ 95–100%`];
  const loose = "ค่าจากสายรัดข้อมือคลาดเคลื่อนได้ คืนนี้ลองรัดให้แนบข้อมือขึ้น";
  if (r.state === "high") {
    return {
      rule: "spo2",
      level: "urgent",
      title: "ออกซิเจนในเลือดเมื่อคืนต่ำมาก",
      body: `วัดได้เฉลี่ย ${shown}% วัดซ้ำด้วยเครื่องวัดปลายนิ้วตอนนี้ ถ้ายังต่ำหรือหายใจไม่อิ่ม โทร 1669`,
      evidence,
      actions: [
        "วัดซ้ำด้วยเครื่องวัดออกซิเจนปลายนิ้วตอนนี้",
        `ถ้าวัดซ้ำได้ ${SPO2_EMERGENCY}% หรือต่ำกว่า หรือหายใจไม่อิ่ม เจ็บหน้าอก สับสน ให้โทร 1669 ทันที`,
        `ถ้าวัดซ้ำได้ไม่เกิน ${SPO2_CONTACT}% ให้ติดต่อแพทย์วันนี้`,
      ],
      note: loose,
    };
  }
  const nights = streak(days, day, (d) => off(readSpo2(d)));
  if (nights > 1) evidence.push(`ต่ำกว่าเกณฑ์ ${nights} คืนติด`);
  return {
    rule: "spo2",
    level: "watch",
    title: nights > 1 ? `ออกซิเจนในเลือดต่ำกว่าเกณฑ์ ${nights} คืนติด` : "ออกซิเจนในเลือดเมื่อคืนต่ำกว่าเกณฑ์",
    body: `วัดได้เฉลี่ย ${shown}% ลองวัดซ้ำด้วยเครื่องวัดปลายนิ้ว ถ้าได้ไม่เกิน ${SPO2_CONTACT}% ให้ติดต่อแพทย์`,
    evidence,
    actions: [
      "วัดซ้ำด้วยเครื่องวัดออกซิเจนปลายนิ้ว",
      `ถ้าวัดซ้ำได้ไม่เกิน ${SPO2_CONTACT}% หรือต่ำแบบนี้อีกคืน ให้ปรึกษาแพทย์`,
      "ถ้าหายใจไม่อิ่ม เจ็บหน้าอก หรือสับสน ให้โทร 1669 ทันที",
    ],
    note: loose,
  };
}

function fastPulse(day: Day): Finding | null {
  if (day.rhr === null || Math.round(day.rhr) < RESTING_PULSE_LIMIT) return null;
  const shown = Math.round(day.rhr);
  return {
    rule: "pulse100",
    level: "urgent",
    title: `ชีพจรขณะพักสูงถึง ${shown}`,
    body: `เกณฑ์ผู้ใหญ่ทั่วไปคือ 60–100 นั่งพักแล้ววัดซ้ำ ถ้าเจ็บหน้าอก หน้ามืด หรือหายใจไม่ทัน โทร 1669`,
    evidence: [`เมื่อคืนวัดได้ ${shown} ครั้ง/นาที เกณฑ์ผู้ใหญ่ทั่วไปคือ 60–100`],
    actions: [
      "นั่งพักเงียบ ๆ 10 นาที แล้วจับชีพจรซ้ำ พร้อมวัดไข้",
      "ถ้าวัดซ้ำแล้วยังเกิน 100 ให้ติดต่อแพทย์วันนี้",
      "ถ้าเจ็บหน้าอก หน้ามืด หรือหายใจไม่ทัน ให้โทร 1669 ทันที",
    ],
    note: CAUSES,
  };
}

function bodySignals(days: Day[], day: Day): Finding[] {
  const readings = VITALS.map((spec) => ({ spec, r: readVital(days, day, spec) }));
  const flagged = readings.filter(({ r }) => off(r));
  if (flagged.length === 0) return [];

  if (flagged.length >= 2) {
    const hot = flagged.some(({ spec }) => spec.key === "skinTemp" || spec.key === "respRate");
    return [{
      rule: "signals",
      level: "watch",
      title: `ร่างกายส่งสัญญาณผิดปกติ ${flagged.length} อย่าง`,
      body: `${flagged.map(({ r }) => compare(r)).join(", ")} วันนี้พักก่อน`,
      evidence: flagged.map(({ r }) => compare(r)),
      actions: [
        REST_TODAY,
        RECOVER,
        hot
          ? "วัดไข้วันนี้ ถ้ามีไข้ ไอ หรือเหนื่อยผิดปกติ ให้พบแพทย์"
          : "ถ้ามีอาการร่วม หรือยังเป็นแบบนี้เกิน 3 วัน ให้พบแพทย์",
      ],
      note: CAUSES,
    }];
  }

  const { spec, r } = flagged[0]!;
  const run = streak(days, day, (d) => off(readVital(days, d, spec)));
  if (run < 2 && r.state !== "high") return [];
  const title = PHRASE[spec.key as keyof typeof PHRASE] + (run > 1 ? ` ${run} วันติด` : "มาก");
  return [{
    rule: `vital-${spec.key}`,
    level: "watch",
    title,
    body: `${compare(r)} วันนี้ลดความหนักลง และพักให้พอ`,
    evidence: [compare(r), ...(run > 1 ? [`เป็นแบบนี้ ${run} วันติด`] : [])],
    actions: [
      REST_TODAY,
      RECOVER,
      run > 3 ? "เป็นมาเกิน 3 วันแล้ว ถ้าไม่มีเหตุผลชัดเจน ควรปรึกษาแพทย์" : "ถ้ามีอาการร่วม หรือยังเป็นแบบนี้เกิน 3 วัน ให้พบแพทย์",
    ],
    note: CAUSES,
  }];
}

function redStreak(days: Day[], day: Day): Finding | null {
  const run = streak(days, day, (d) => d.recovery !== null && d.recovery <= RED_MAX);
  if (run < 3) return null;
  return {
    rule: "red-streak",
    level: "watch",
    title: `ฟื้นตัวอยู่โซนแดง ${run} วันติด`,
    body: "ร่างกายยังไล่ตามไม่ทัน พักจริงจัง 1–2 วัน จะกลับมาได้เร็วกว่าฝืนฝึก",
    evidence: [`เช้านี้ฟื้นตัว ${Math.round(day.recovery!)}% ต่ำกว่า 34% มา ${run} วัน`],
    actions: [REST_TODAY, "กันเวลานอนเพิ่มคืนนี้อย่างน้อย 1 ชั่วโมง", "ถ้าเหนื่อยผิดปกติทั้งที่พักแล้ว ให้ปรึกษาแพทย์"],
    note: CAUSES,
  };
}

function shortSleep(days: Day[], day: Day): Finding | null {
  if (!day.night) return null;
  const byDate = new Map(days.map((d) => [d.date, d]));
  const recent = [0, 1, 2, 3].map((n) => byDate.get(addDays(day.date, -n))?.night?.asleepMs ?? null);
  const twoVeryShort = recent[0]! < 5 * HOUR && recent[1] !== null && recent[1]! < 5 * HOUR;
  const known = recent.filter((x): x is number => x !== null);
  const manyShort = recent[0]! < 6 * HOUR && known.length === 4 && known.filter((x) => x < 6 * HOUR).length >= 3;
  if (!twoVeryShort && !manyShort) return null;
  const nights = twoVeryShort ? 2 : 4;
  const avg = known.slice(0, nights).reduce((a, b) => a + b, 0) / nights;
  return {
    rule: "short-sleep",
    level: "watch",
    title: "นอนน้อยสะสม",
    body: `${nights} คืนล่าสุดนอนเฉลี่ย ${thaiDuration(avg)} ผู้ใหญ่ควรได้อย่างน้อย 7 ชั่วโมง คืนนี้เข้านอนเร็วขึ้น`,
    evidence: [`${nights} คืนล่าสุดนอนเฉลี่ย ${thaiDuration(avg)}`, `เมื่อคืนนอน ${thaiDuration(day.night.asleepMs)}`],
    actions: [
      "คืนนี้เข้านอนเร็วขึ้นอย่างน้อย 1 ชั่วโมง",
      "คาเฟอีนแก้วสุดท้ายก่อนบ่ายสอง",
      "ถ้าง่วงมาก อย่าขับรถไกล งีบ 20 นาทีก่อนได้",
    ],
  };
}

function overload(day: Day): Finding | null {
  if (day.recovery === null || day.recovery > RED_MAX || day.strain === null || day.strain < HEAVY_STRAIN) return null;
  return {
    rule: "overload",
    level: "watch",
    title: "วันนี้ใช้แรงเกินที่ร่างกายพร้อม",
    body: `เช้านี้ฟื้นตัวแค่ ${Math.round(day.recovery)}% แต่ความหนักสะสมถึง ${formatNumber(day.strain, 1)} แล้ว หยุดฝึกเพิ่ม และเข้านอนเร็ว`,
    evidence: [`ฟื้นตัว ${Math.round(day.recovery)}% (โซนแดง)`, `ความหนักสะสมวันนี้ ${formatNumber(day.strain, 1)} จาก 21`],
    actions: ["ไม่ฝึกเพิ่มแล้ววันนี้", "กินมื้อที่มีโปรตีน และดื่มน้ำให้พอ", "คืนนี้เข้านอนเร็วขึ้น และพรุ่งนี้ให้เป็นวันเบา"],
  };
}

/** All findings for one day, most serious first. */
export function findProblems(days: Day[], day: Day): Finding[] {
  const found = [
    bloodOxygen(days, day),
    fastPulse(day),
    ...bodySignals(days, day),
    redStreak(days, day),
    shortSleep(days, day),
    overload(day),
  ].filter((f): f is Finding => f !== null);
  return found.sort((a, b) => Number(b.level === "urgent") - Number(a.level === "urgent"));
}

const KIND: Record<string, string> = {
  spo2: "ออกซิเจนต่ำ", pulse100: "ชีพจรขณะพักเกิน 100", "red-streak": "ฟื้นตัวแดงหลายวันติด", "short-sleep": "นอนน้อยสะสม", overload: "ใช้แรงเกินตัว",
};

/** Days in a period that called for a warning. Read from the data itself, so it also holds for days before this app existed. */
export function warningDays(days: Day[], from: string, to: string): { days: number; kinds: { name: string; days: number }[] } {
  const count = new Map<string, number>();
  let total = 0;
  for (const day of days) {
    if (day.date < from || day.date > to) continue;
    const names = new Set(findProblems(days, day).map((f) => KIND[f.rule] ?? "สัญญาณร่างกายผิดปกติ"));
    if (names.size) total++;
    for (const n of names) count.set(n, (count.get(n) ?? 0) + 1);
  }
  return { days: total, kinds: [...count].map(([name, n]) => ({ name, days: n })).sort((a, b) => b.days - a.days) };
}
