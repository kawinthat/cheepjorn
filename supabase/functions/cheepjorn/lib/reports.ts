// The daily brief, the weekly review and the monthly overview.
// Every sentence is built from this person's own numbers, by fixed rules that can be read below.

import { deviation, MIN_NIGHTS, mean, median, readVitals, SPO2_USUAL_LOW } from "./baseline.ts";
import { type Finding, GREEN_MIN, HEAVY_STRAIN, RED_MAX, warningDays } from "./alerts.ts";
import type { Day } from "./days.ts";
import {
  addDays, formatNumber, glue, HOUR, MINUTE, previousMonthStart, monthStart, round, signed, thaiClock, thaiDuration, thaiList, thaiMonth,
  thaiMonthName, thaiRange, weekdayOf,
} from "./thai.ts";

export type Trend = "better" | "worse" | "same";
export interface Stat { key: string; label: string; value: string; unit?: string; change?: string; trend?: Trend }
export interface Action { kind: "train" | "sleep" | "care"; title: string; text: string }
export interface Focus { title: string; why: string; how: string[] }
export interface Detail {
  lead: string;
  stats: Stat[];
  actions?: Action[];
  sections?: { title: string; items: string[] }[];
  focus?: Focus;
  evidence?: string[];
  steps?: string[];
  note?: string;
}
export interface Report { level: "good" | "info" | "watch" | "urgent"; title: string; body: string; detail: Detail }

export const SLEEP_GOAL_MS = 7 * HOUR; // adults: 7 hours or more (AASM / Sleep Research Society)
export const ACTIVE_GOAL_MIN = 150; // moderate activity per week (WHO)
export const STEPS_GOAL = 7000;

export type Zone = "green" | "yellow" | "red";
export const zoneOf = (recovery: number): Zone => recovery >= GREEN_MIN ? "green" : recovery > RED_MAX ? "yellow" : "red";

const present = (xs: (number | null | undefined)[]): number[] => xs.filter((x): x is number => x !== null && x !== undefined);
const avg = (xs: (number | null | undefined)[]): number | null => {
  const v = present(xs);
  return v.length ? mean(v) : null;
};

// ---------------------------------------------------------------- tonight's bedtime

export interface Bedtime { clock: string; earlierBy: number; owing: boolean }

/** Bedtime that would cover tonight's sleep need, moved at most 75 minutes from habit so it stays doable. */
export function tonightBedtime(days: Day[], day: Day): Bedtime | null {
  const from = addDays(day.date, -13);
  const nights = days.filter((d) => d.date >= from && d.date <= day.date).flatMap((d) => d.night ? [d.night] : []);
  const last = day.night ?? nights.at(-1);
  if (nights.length < 5 || !last || !last.needBaseMs) return null;
  const wake = median(nights.map((n) => n.wakeMin));
  const usual = median(nights.map((n) => n.bedMin));
  const inBedPerSleep = median(nights.map((n) => n.inBedMs / Math.max(n.asleepMs, HOUR)));
  const owed = Math.min(Math.max(last.needMs - last.asleepMs, 0) / 2, HOUR);
  const wanted = wake - ((last.needBaseMs + owed) * inBedPerSleep) / MINUTE;
  const target = Math.round(Math.max(wanted, usual - 75) / 5) * 5;
  const earlierBy = Math.round((usual - target) / 5) * 5;
  const owing = last.needMs - last.asleepMs > 20 * MINUTE;
  // Already going to bed early enough: keep the habit.
  return earlierBy < 10 ? { clock: thaiClock(Math.round(usual / 5) * 5), earlierBy: 0, owing } : { clock: thaiClock(target), earlierBy, owing };
}

// ---------------------------------------------------------------- daily brief

function trainAdvice(day: Day, mustRest: boolean, yesterdayStrain: number | null): Action {
  if (mustRest) return { kind: "train", title: "พักการฝึก", text: "เดินเบาหรือยืดเหยียดไม่เกิน 20–30 นาที เลื่อนเวทไปวันที่สัญญาณกลับมาปกติ" };
  if (day.recovery === null) return { kind: "train", title: "ฟังร่างกายตัวเอง", text: "เช้านี้ยังไม่มีคะแนนฟื้นตัว เริ่มเบาก่อน แล้วค่อยเพิ่มถ้ารู้สึกดี" };
  const zone = zoneOf(day.recovery);
  if (zone === "red") return { kind: "train", title: "ฝึกเบา ๆ พอ", text: "เดินหรือยืดเหยียด ให้ความหนักทั้งวันต่ำกว่า 10" };
  if (zone === "yellow") {
    return yesterdayStrain !== null && yesterdayStrain >= HEAVY_STRAIN
      ? { kind: "train", title: "สลับเป็นวันเบา", text: `เมื่อวานใช้แรงไป ${formatNumber(yesterdayStrain, 1)} จาก 21 วันนี้เดินเร็วหรือเวทน้ำหนักเบา ความหนักทั้งวันราว 10–13` }
      : { kind: "train", title: "ฝึกได้ปานกลาง", text: "เวทได้ แต่ลดน้ำหนักหรือลดเซ็ตลงหน่อย ความหนักทั้งวันราว 10–13" };
  }
  return { kind: "train", title: "ฝึกหนักได้", text: "เหมาะกับวันเวทหรือคาร์ดิโอหนัก ความหนักทั้งวันราว 14–17" };
}

const EVERYDAY_CARE: Omit<Action, "kind">[] = [
  { title: "ผักครึ่งจาน", text: "มื้อกลางวันกับเย็น ให้ผักกินที่ครึ่งจาน และมีโปรตีนทุกมื้อ" },
  { title: "รับแดดเช้า 10 นาที", text: "ออกไปรับแสงภายใน 1 ชั่วโมงหลังตื่น ช่วยให้คืนนี้ง่วงตรงเวลา" },
  { title: "ลุกทุกชั่วโมง", text: "นั่งทำงานนาน ให้ลุกเดินหรือยืดตัว 2–3 นาทีทุกชั่วโมง" },
  { title: "จิบน้ำทั้งวัน", text: "วางขวดน้ำไว้ใกล้มือ ถ้าปัสสาวะสีเข้มแปลว่ายังดื่มไม่พอ" },
  { title: "หายใจช้า 5 นาที", text: "หายใจเข้า 4 วินาที ออก 6 วินาที ก่อนนอนหรือช่วงเครียด" },
  { title: "มื้อเย็นเร็วขึ้น", text: "กินมื้อหนักให้เสร็จก่อนนอนอย่างน้อย 3 ชั่วโมง" },
  { title: "วางจอก่อนนอน", text: "หยุดดูจอ 30–60 นาทีก่อนนอน เปลี่ยนเป็นอ่านหนังสือหรืออาบน้ำอุ่น" },
];

function careAdvice(days: Day[], day: Day): Action {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const yesterday = byDate.get(addDays(day.date, -1));
  const care = (title: string, text: string): Action => ({ kind: "care", title, text });

  if (day.night && day.night.asleepMs < 6 * HOUR) {
    return care("คาเฟอีนก่อนบ่ายสอง", "เมื่อคืนนอนน้อย กาแฟช่วยได้ แต่แก้วสุดท้ายควรก่อนบ่ายสอง จะได้ไม่กินเวลานอนคืนนี้");
  }
  if (yesterday?.strain != null && yesterday.strain >= HEAVY_STRAIN) {
    return care("เติมโปรตีนกับน้ำ", `เมื่อวานใช้แรงไป ${formatNumber(yesterday.strain, 1)} จาก 21 วันนี้ให้มีโปรตีนทุกมื้อและดื่มน้ำให้พอ`);
  }
  const nights = days.filter((d) => d.date < day.date && d.date >= addDays(day.date, -30) && d.night).map((d) => d.night!);
  if (day.night && nights.length >= MIN_NIGHTS && day.night.deepMs < 0.7 * median(nights.map((n) => n.deepMs))) {
    return care("ช่วยให้หลับลึกขึ้น", "เมื่อคืนหลับลึกน้อยกว่าปกติของคุณ คืนนี้เว้นแอลกอฮอล์และมื้อหนัก 3 ชั่วโมงก่อนนอน และให้ห้องเย็นมืด");
  }
  if (yesterday?.steps != null && yesterday.steps < STEPS_GOAL * 0.75) {
    return care("เดินหลังอาหาร", `เมื่อวานเดิน ${formatNumber(yesterday.steps)} ก้าว วันนี้เดินหลังมื้ออาหารครั้งละ 10–15 นาที 2 รอบ`);
  }
  return { kind: "care", ...EVERYDAY_CARE[weekdayOf(day.date)]! };
}

function sleepSentence(day: Day): string | null {
  if (!day.night) return null;
  const { asleepMs, needMs } = day.night;
  const slept = `นอน ${thaiDuration(asleepMs)}`;
  if (!needMs) return slept;
  const gap = needMs - asleepMs;
  if (gap > 20 * MINUTE) return `${slept} ขาดไป ${thaiDuration(gap)}`;
  return `${slept} พอกับที่ร่างกายต้องการ`;
}

export function dailyReport(days: Day[], day: Day, findings: Finding[]): Report {
  const vitals = readVitals(days, day);
  const top = findings[0];
  const urgent = top?.level === "urgent";
  const mustRest = findings.some((f) => f.level === "urgent" || f.rule === "signals" || f.rule === "red-streak");
  const yesterday = days.find((d) => d.date === addDays(day.date, -1));
  const train = trainAdvice(day, mustRest, yesterday?.strain ?? null);
  const bed = tonightBedtime(days, day);

  const headline = urgent ? "เช้านี้ดูแลตัวเองก่อน" : mustRest ? "วันนี้พักก่อน" : {
    green: "วันนี้ฝึกหนักได้", yellow: "วันนี้ฝึกได้ปานกลาง", red: "วันนี้เบา ๆ ก่อน", none: "สรุปเช้านี้",
  }[day.recovery === null ? "none" : zoneOf(day.recovery)];
  const score = day.recovery === null ? "" : ` ฟื้นตัว ${Math.round(day.recovery)}%`;

  const slept = sleepSentence(day);
  const learning = vitals.find((v) => v.state === "learning");
  const nightsSoFar = days.filter((d) => d.date < day.date && d.rhr !== null && !d.calibrating).length;
  const unusual = vitals.filter((v) => v.state === "watch" || v.state === "high");
  const bodyLine = learning
    ? `กำลังเรียนรู้ค่าปกติของคุณ (${Math.min(nightsSoFar, MIN_NIGHTS)} จาก ${MIN_NIGHTS} คืน)`
    : unusual.length === 0
    ? "สัญญาณร่างกายอยู่ในช่วงปกติของคุณ"
    : unusual.length > 2
    ? `มีสัญญาณ ${unusual.length} อย่างออกนอกช่วงปกติ`
    : glue(thaiList(unusual.map((v) => v.label)), "ออกนอกช่วงปกติ");

  const sleepAction: Action = bed
    ? {
      kind: "sleep",
      title: `เข้านอนราว ${bed.clock}`,
      text: bed.earlierBy
        ? `เร็วกว่าปกติ ${thaiDuration(bed.earlierBy * MINUTE)} ${bed.owing ? "เพื่อชดเชยที่นอนขาด" : "จะได้นอนครบตามที่ร่างกายต้องการ"}`
        : "เวลาเดิมของคุณพอดีกับที่ร่างกายต้องการ",
    }
    : { kind: "sleep", title: "นอนให้ถึง 7 ชั่วโมง", text: "เข้านอนและตื่นเวลาเดิมทุกวัน รวมวันหยุด" };

  const pushParts = [top?.title, slept, bed && !top ? `คืนนี้เข้านอนราว ${bed.clock}` : null].filter(Boolean);
  const stats: Stat[] = [];
  if (day.recovery !== null) stats.push({ key: "recovery", label: "ฟื้นตัว", value: String(Math.round(day.recovery)), unit: "%" });
  if (day.night) stats.push({ key: "sleep", label: "นอน", value: thaiDuration(day.night.asleepMs) });
  for (const v of vitals) {
    if (v.value === null) continue;
    stats.push({
      key: v.key, label: v.label, value: formatNumber(v.value, v.digits), unit: v.unit,
      ...(v.key === "spo2" ? { change: "เกณฑ์ทั่วไป 95–100%" } : v.range ? { change: `ปกติราว ${formatNumber(v.range.middle, v.digits)}` } : {}),
    });
  }

  return {
    level: urgent ? "urgent" : top ? "watch" : day.recovery !== null && day.recovery >= GREEN_MIN ? "good" : "info",
    title: headline + score,
    body: pushParts.join(" "),
    detail: {
      lead: [slept, bodyLine].filter(Boolean).join(" "),
      stats,
      actions: [train, sleepAction, careAdvice(days, day)],
      sections: findings.length
        ? [{ title: "สิ่งที่ต้องระวังวันนี้", items: findings.map((f) => `${f.title}: ${f.evidence.join(", ")}`) }]
        : [],
    },
  };
}

// ---------------------------------------------------------------- weekly and monthly numbers

const STRENGTH = /weight|power|strength|functional|hypertrophy|crossfit/i;

export interface Period {
  days: Day[];
  nights: number;
  recovery: number | null;
  sleepMs: number | null;
  shortNights: number;
  bedSpread: number | null; // minutes
  rhr: number | null;
  hrv: number | null;
  strain: number | null;
  activeMinutes: number;
  workouts: number;
  strengthDays: number;
  steps: number | null;
  zones: Record<Zone, number>;
}

export function summarize(days: Day[], from: string, to: string): Period {
  const d = days.filter((x) => x.date >= from && x.date <= to);
  const nights = d.flatMap((x) => x.night ? [x.night] : []);
  const zones: Record<Zone, number> = { green: 0, yellow: 0, red: 0 };
  for (const x of d) if (x.recovery !== null) zones[zoneOf(x.recovery)]++;
  const closed = d.filter((x) => !x.open);
  return {
    days: d,
    nights: nights.length,
    recovery: avg(d.map((x) => x.recovery)),
    sleepMs: avg(nights.map((n) => n.asleepMs)),
    shortNights: nights.filter((n) => n.asleepMs < SLEEP_GOAL_MS).length,
    bedSpread: nights.length >= 4 ? deviation(nights.map((n) => n.bedMin)) : null,
    rhr: avg(d.map((x) => x.rhr)),
    hrv: avg(d.map((x) => x.hrv)),
    strain: avg(closed.map((x) => x.strain)),
    activeMinutes: d.reduce((n, x) => n + x.workouts.reduce((m, w) => m + w.activeMinutes, 0), 0),
    workouts: d.reduce((n, x) => n + x.workouts.length, 0),
    strengthDays: d.filter((x) => x.workouts.some((w) => STRENGTH.test(w.sport))).length,
    steps: avg(closed.map((x) => x.steps)),
    zones,
  };
}

/** Change against an earlier period, called better or worse only when it is big enough to matter. */
function change(now: number | null, before: number | null, goodUp: boolean, enough: number, show: (diff: number) => string, versus: string) {
  if (now === null || before === null) return {};
  const diff = now - before;
  const trend: Trend = Math.abs(diff) < enough ? "same" : (diff > 0) === goodUp ? "better" : "worse";
  return { change: trend === "same" ? `เท่า ๆ ${versus}` : `${show(diff)} จาก${versus}`, trend };
}

function periodStats(now: Period, before: Period, versus: string): Stat[] {
  const stats: Stat[] = [];
  if (now.recovery !== null) {
    stats.push({
      key: "recovery", label: "ฟื้นตัวเฉลี่ย", value: formatNumber(now.recovery), unit: "%",
      ...change(now.recovery, before.recovery, true, 3, (d) => `${signed(d)} จุด`, versus),
    });
  }
  if (now.sleepMs !== null) {
    stats.push({
      key: "sleep", label: "นอนเฉลี่ย", value: thaiDuration(now.sleepMs),
      ...change(now.sleepMs, before.sleepMs, true, 15 * MINUTE, (d) => `${d > 0 ? "+" : "−"}${thaiDuration(Math.abs(d))}`, versus),
    });
  }
  if (now.rhr !== null) {
    stats.push({
      key: "rhr", label: "ชีพจรขณะพัก", value: formatNumber(now.rhr), unit: "ครั้ง/นาที",
      ...change(now.rhr, before.rhr, false, 1, (d) => signed(d, 1), versus),
    });
  }
  if (now.hrv !== null) {
    stats.push({
      key: "hrv", label: "HRV", value: formatNumber(now.hrv), unit: "มิลลิวินาที",
      ...change(now.hrv, before.hrv, true, now.hrv * 0.05, (d) => signed(d), versus),
    });
  }
  if (now.strain !== null) {
    stats.push({ key: "strain", label: "ความหนักต่อวัน", value: formatNumber(now.strain, 1), unit: "จาก 21" });
  }
  if (now.steps !== null) {
    stats.push({
      key: "steps", label: "ก้าวต่อวัน", value: formatNumber(round(now.steps / 100) * 100),
      ...change(now.steps, before.steps, true, 700, (d) => signed(round(d / 100) * 100), versus),
    });
  }
  return stats;
}

// ---------------------------------------------------------------- the one thing to work on

/** Scores each possible weak spot; the heaviest becomes the focus. Nothing above 1 means: keep going. */
export function chooseFocus(p: Period, base: Period, weeks = 1): Focus | null {
  const options: { weight: number; focus: Focus }[] = [];
  const add = (weight: number, title: string, why: string, how: string[]) => options.push({ weight, focus: { title, why, how } });
  const share = p.nights ? p.shortNights / p.nights : 0;

  if (p.sleepMs !== null && (share >= 0.5 || p.sleepMs < SLEEP_GOAL_MS)) {
    add(2 + 2 * Math.max(0, (SLEEP_GOAL_MS - p.sleepMs) / HOUR), "นอนให้ถึง 7 ชั่วโมง",
      `นอนไม่ถึง 7 ชั่วโมง ${p.shortNights} จาก ${p.nights} คืน เฉลี่ย ${thaiDuration(p.sleepMs)}`, [
        "ตั้งเวลาเข้านอนให้เร็วขึ้น 30 นาที แล้วทำให้ได้ 5 คืนใน 7 คืน",
        "งดคาเฟอีนหลังบ่ายสอง",
        "ปิดจอก่อนนอน 30–60 นาที",
      ]);
  }
  if (p.bedSpread !== null && p.bedSpread > 60) {
    add(1.5 + (p.bedSpread - 60) / 40, "เข้านอนเวลาเดิม",
      `เวลาเข้านอนแกว่งราว ${thaiDuration(p.bedSpread * MINUTE)} ทำให้ร่างกายปรับจังหวะไม่ทัน`, [
        "เลือกเวลาเข้านอนหนึ่งเวลา คลาดได้ไม่เกิน 30 นาที รวมวันหยุด",
        "ตื่นเวลาเดิมแม้คืนก่อนนอนดึก แล้วงีบสั้น ๆ แทน",
      ]);
  }
  const overdone = p.days.filter((d) => d.recovery !== null && d.recovery <= RED_MAX && (d.strain ?? 0) >= HEAVY_STRAIN).length;
  if (overdone >= 2 * weeks) {
    add(3.5, "วันแดงให้เป็นวันเบา", `มี ${overdone} วันที่ฟื้นตัวโซนแดงแต่ยังใช้แรงหนัก`, [
      "เช้าไหนฟื้นตัวต่ำกว่า 34% ให้สลับเป็นเดินหรือยืดเหยียด",
      "ย้ายเวทหนักไปวันที่ฟื้นตัวโซนเขียว",
    ]);
  }
  if (p.rhr !== null && base.rhr !== null && base.nights >= MIN_NIGHTS && p.rhr - base.rhr >= 3) {
    add(2.5, "ลดความเครียดสะสม", `ชีพจรขณะพักเฉลี่ย ${formatNumber(p.rhr)} สูงกว่าช่วงก่อนหน้า ${formatNumber(p.rhr - base.rhr, 1)} ครั้ง/นาที`, [
      "ลดความหนักการฝึกลงราวหนึ่งในสามเป็นเวลา 1 สัปดาห์",
      "งดแอลกอฮอล์สัปดาห์นี้ แล้วดูว่าชีพจรลงไหม",
      "ถ้ายังสูงต่อเนื่องโดยไม่มีเหตุผล ให้ปรึกษาแพทย์",
    ]);
  }
  const active = p.activeMinutes / weeks;
  if (active < ACTIVE_GOAL_MIN) {
    add(1 + (ACTIVE_GOAL_MIN - active) / 100, "ขยับให้ถึงสัปดาห์ละ 150 นาที",
      `ออกแรงระดับปานกลางขึ้นไปราว ${formatNumber(active)} นาทีต่อสัปดาห์ ผู้ใหญ่ควรได้อย่างน้อย 150 นาที`, [
        "เดินเร็ววันละ 30 นาที 5 วัน แบ่งเป็นรอบละ 10–15 นาทีก็นับ",
        "นัดเวลาไว้ในปฏิทินเหมือนนัดประชุม",
      ]);
  }
  if (p.strengthDays / weeks < 2) {
    add(1.1, "เวทให้ได้สัปดาห์ละ 2 วัน", "กล้ามเนื้อช่วยเรื่องน้ำตาล กระดูก และการเผาผลาญ แนะนำอย่างน้อยสัปดาห์ละ 2 วัน", [
      "เลือก 2 วันที่แน่นอน ครั้งละ 30–45 นาที",
      "เน้นท่าใหญ่ เช่น สควอต ดัน ดึง",
    ]);
  }
  if (p.steps !== null && p.steps < STEPS_GOAL) {
    add(0.9 + (STEPS_GOAL - p.steps) / 4000, `เดินให้ถึง ${formatNumber(STEPS_GOAL)} ก้าว`, `เฉลี่ยวันละ ${formatNumber(round(p.steps / 100) * 100)} ก้าว`, [
      "เดินหลังมื้ออาหาร 10–15 นาที",
      "คุยโทรศัพท์ตอนเดิน จอดรถให้ไกลขึ้นหนึ่งช่วง",
    ]);
  }
  options.sort((a, b) => b.weight - a.weight);
  return options[0] && options[0].weight >= 1 ? options[0].focus : null;
}

const KEEP_GOING: Focus = {
  title: "รักษาจังหวะนี้ไว้",
  why: "การนอน การฟื้นตัว และการขยับร่างกายอยู่ในเกณฑ์ดี",
  how: ["เข้านอนและตื่นเวลาเดิม", "สลับวันหนักกับวันเบาแบบที่ทำอยู่"],
};

const zoneLine = (z: Record<Zone, number>) => `โซนเขียว ${z.green} วัน เหลือง ${z.yellow} วัน แดง ${z.red} วัน`;

function movementItems(p: Period, weeks: number): string[] {
  const items = [`ออกกำลังกาย ${p.workouts} ครั้ง ออกแรงระดับปานกลางขึ้นไปราว ${formatNumber(p.activeMinutes / weeks)} นาทีต่อสัปดาห์ (เป้า 150)`];
  if (p.strengthDays) items.push(`เวท ${p.strengthDays} วัน`);
  return items;
}

function verdict(stats: Stat[]): { better: string[]; worse: string[] } {
  const names: Record<string, string> = { recovery: "การฟื้นตัว", sleep: "การนอน", rhr: "ชีพจรขณะพัก", hrv: "HRV" };
  const named = (trend: Trend) => stats.filter((s) => s.trend === trend && names[s.key]).map((s) => names[s.key]!);
  return { better: named("better"), worse: named("worse") };
}

/** "การฟื้นตัวและการนอนแย่ลง แต่ชีพจรขณะพักและ HRV ดีขึ้น" */
const mixed = (v: { better: string[]; worse: string[] }) => `${glue(thaiList(v.worse), "แย่ลง")} ${glue(glue("แต่", thaiList(v.better)), "ดีขึ้น")}`;

function warningLine(days: Day[], from: string, to: string): string {
  const w = warningDays(days, from, to);
  return w.days ? `มีวันที่เข้าเกณฑ์เตือน ${w.days} วัน (${w.kinds.map((k) => `${k.name} ${k.days} วัน`).join(", ")})` : "ไม่มีวันไหนเข้าเกณฑ์เตือน";
}

/** A month of nights mostly under the general guidance is worth checking, even when no single night called for an alert. */
function lowOxygen(days: Day[]): { title: string; items: string[] } | null {
  const nights = present(days.map((d) => d.spo2));
  const below = nights.filter((x) => Math.round(x) < SPO2_USUAL_LOW).length;
  if (nights.length < 14 || below * 2 < nights.length) return null;
  return {
    title: "ควรจับตา: ออกซิเจนตอนหลับ",
    items: [
      `เฉลี่ยทั้งเดือน ${formatNumber(mean(nights))}% และต่ำกว่าเกณฑ์ทั่วไป (95–100%) ${below} จาก ${nights.length} คืน`,
      "ค่าจากสายรัดข้อมือคลาดเคลื่อนได้ ลองรัดให้แนบขึ้นตอนนอน และวัดเทียบด้วยเครื่องวัดปลายนิ้ว",
      "ถ้าปลายนิ้วก็ได้ต่ำกว่า 95% บ่อย หรือนอนกรน สะดุ้งตื่นเพราะหายใจไม่ทัน หรือง่วงกลางวันมาก ให้ปรึกษาแพทย์",
    ],
  };
}

const notEnough = (title: string, nights: number, need: number): Report => ({
  level: "info",
  title,
  body: `มีข้อมูล ${nights} คืน ยังสรุปไม่ได้ ใส่ WHOOP ตอนนอนให้ได้อย่างน้อย ${need} คืน`,
  detail: { lead: `มีข้อมูล ${nights} คืน ต้องมีอย่างน้อย ${need} คืนจึงจะสรุปได้`, stats: [] },
});

// ---------------------------------------------------------------- weekly review

/** `from` is the Monday that starts the week being reviewed. */
export function weeklyReport(days: Day[], from: string): Report {
  const to = addDays(from, 6);
  const name = `สรุปสัปดาห์ ${thaiRange(from, to)}`;
  const now = summarize(days, from, to);
  if (now.nights < 4) return notEnough(name, now.nights, 4);
  const before = summarize(days, addDays(from, -7), addDays(from, -1));
  const base = summarize(days, addDays(from, -35), addDays(from, -1));
  const stats = periodStats(now, before, "สัปดาห์ก่อนหน้า");
  const v = verdict(stats), { better, worse } = v;
  const focus = chooseFocus(now, base) ?? KEEP_GOING;

  const lead = (worse.length > better.length
    ? "สัปดาห์ที่ผ่านมาร่างกายล้ากว่าสัปดาห์ก่อนหน้า"
    : better.length > worse.length
    ? "สัปดาห์ที่ผ่านมาร่างกายดีขึ้น"
    : better.length
    ? `สัปดาห์ที่ผ่านมามีทั้งขึ้นและลง ${mixed(v)}`
    : "สัปดาห์ที่ผ่านมาทรงตัว") + ` ฟื้นตัวเฉลี่ย ${formatNumber(now.recovery ?? 0)}%`;

  const best = [...now.days].filter((d) => d.recovery !== null).sort((a, b) => b.recovery! - a.recovery!)[0];
  const sections = [
    {
      title: "การฟื้นตัวและการนอน",
      items: [
        zoneLine(now.zones),
        now.shortNights ? `นอนไม่ถึง 7 ชั่วโมง ${now.shortNights} จาก ${now.nights} คืน` : `นอนถึง 7 ชั่วโมงครบทั้ง ${now.nights} คืน`,
        ...(now.bedSpread === null ? [] : [`เวลาเข้านอนแกว่งราว ${thaiDuration(now.bedSpread * MINUTE)}`]),
        ...(best?.night ? [`เช้าที่ดีที่สุดคือ${dayName(best.date)} ฟื้นตัว ${Math.round(best.recovery!)}% หลังนอน ${thaiDuration(best.night.asleepMs)}`] : []),
        warningLine(days, from, to),
      ],
    },
    { title: "การเคลื่อนไหว", items: movementItems(now, 1) },
  ];
  return {
    level: better.length > worse.length || worse.length === 0 ? "good" : "info",
    title: name,
    body: `${lead} เรื่องเดียวที่ควรทำสัปดาห์นี้: ${focus.title}`,
    detail: { lead, stats, sections, focus },
  };
}

const dayName = (date: string) => "วัน" + ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"][weekdayOf(date)];

// ---------------------------------------------------------------- monthly overview

/** Links between habits and recovery that hold in this person's own month. */
export function findPatterns(days: Day[], all: Day[]): string[] {
  const out: string[] = [];
  const byDate = new Map(all.map((d) => [d.date, d]));
  const known = days.filter((d) => d.recovery !== null && d.night);
  const rec = (xs: Day[]) => mean(xs.map((d) => d.recovery!));
  const compareGroups = (a: Day[], b: Day[], say: (ra: string, rb: string) => string) => {
    if (a.length < 5 || b.length < 5 || Math.abs(rec(a) - rec(b)) < 5) return;
    out.push(say(formatNumber(rec(a)) + "%", formatNumber(rec(b)) + "%"));
  };

  compareGroups(
    known.filter((d) => d.night!.asleepMs >= SLEEP_GOAL_MS),
    known.filter((d) => d.night!.asleepMs < SLEEP_GOAL_MS),
    (a, b) => `คืนที่นอนถึง 7 ชั่วโมง เช้ามาฟื้นตัวเฉลี่ย ${a} คืนที่นอนน้อยกว่านั้นได้ ${b}`,
  );
  if (known.length >= 10) {
    const mid = median(known.map((d) => d.night!.bedMin));
    compareGroups(
      known.filter((d) => d.night!.bedMin <= mid),
      known.filter((d) => d.night!.bedMin > mid),
      (a, b) => `คืนที่เข้านอนก่อน ${thaiClock(mid)} ฟื้นตัวเฉลี่ย ${a} คืนที่ช้ากว่านั้นได้ ${b}`,
    );
  }
  const afterStrain = (test: (s: number) => boolean) =>
    known.filter((d) => {
      const s = byDate.get(addDays(d.date, -1))?.strain;
      return s != null && test(s);
    });
  compareGroups(
    afterStrain((s) => s < HEAVY_STRAIN),
    afterStrain((s) => s >= HEAVY_STRAIN),
    (a, b) => `เช้าหลังวันสบาย ๆ ฟื้นตัวเฉลี่ย ${a} เช้าหลังวันใช้แรงหนักได้ ${b}`,
  );

  const free = known.filter((d) => [0, 6].includes(weekdayOf(d.date))).map((d) => d.night!.bedMin);
  const work = known.filter((d) => ![0, 6].includes(weekdayOf(d.date))).map((d) => d.night!.bedMin);
  if (free.length >= 4 && work.length >= 8 && median(free) - median(work) >= 45) {
    out.push(`คืนวันศุกร์และเสาร์เข้านอนช้ากว่าวันธรรมดาราว ${thaiDuration((median(free) - median(work)) * MINUTE)}`);
  }
  return out;
}

export function monthlyReport(days: Day[], from: string): Report {
  const to = addDays(monthStart(addDays(from, 32)), -1);
  const name = `ภาพรวมเดือน${thaiMonth(from)}`;
  const now = summarize(days, from, to);
  if (now.nights < 14) return notEnough(name, now.nights, 14);
  const prevFrom = previousMonthStart(from);
  const before = summarize(days, prevFrom, addDays(from, -1));
  const comparable = before.nights >= 14;
  const stats = periodStats(now, comparable ? before : summarize([], from, from), "เดือนก่อนหน้า");
  const v = verdict(stats), { better, worse } = v;
  const weeks = now.days.length / 7;
  const focus = chooseFocus(now, before, weeks) ?? KEEP_GOING;

  const lead = !comparable
    ? `เดือนแรกที่มีข้อมูลครบ ฟื้นตัวเฉลี่ย ${formatNumber(now.recovery ?? 0)}% รอบหน้าจะเทียบให้เห็นแนวโน้ม`
    : better.length > worse.length
    ? `เดือน${thaiMonthName(from)}ภาพรวมดีขึ้นจากเดือนก่อนหน้า ${glue("เห็นชัดที่", thaiList(better))}`
    : worse.length > better.length
    ? `เดือน${thaiMonthName(from)}ภาพรวมล้ากว่าเดือนก่อนหน้า ${glue("เห็นชัดที่", thaiList(worse))}`
    : better.length
    ? `เดือน${thaiMonthName(from)}มีทั้งขึ้นและลง ${mixed(v)}`
    : `เดือน${thaiMonthName(from)}ภาพรวมทรงตัวเมื่อเทียบกับเดือนก่อนหน้า`;

  // Best and hardest full weeks inside the month.
  const chunks: { from: string; to: string; r: number }[] = [];
  for (let f = from; f <= to; f = addDays(f, 7)) {
    const t = addDays(f, 6) < to ? addDays(f, 6) : to;
    const s = summarize(days, f, t);
    if (s.nights >= 4 && s.recovery !== null) chunks.push({ from: f, to: t, r: s.recovery });
  }
  chunks.sort((a, b) => b.r - a.r);
  const top = chunks[0], low = chunks.at(-1);

  const patterns = findPatterns(now.days, days);
  const oxygen = lowOxygen(now.days);
  const sections = [
    ...(oxygen ? [oxygen] : []),
    {
      title: "การฟื้นตัวและการนอน",
      items: [
        zoneLine(now.zones),
        `นอนไม่ถึง 7 ชั่วโมง ${now.shortNights} จาก ${now.nights} คืน`,
        ...(top && low && top.r - low.r >= 5
          ? [`ช่วงที่ดีที่สุด ${thaiRange(top.from, top.to)} (${formatNumber(top.r)}%) ช่วงที่ล้าที่สุด ${thaiRange(low.from, low.to)} (${formatNumber(low.r)}%)`]
          : []),
        warningLine(days, from, to),
      ],
    },
    { title: "การเคลื่อนไหว", items: movementItems(now, weeks) },
    ...(patterns.length ? [{ title: "สิ่งที่ข้อมูลของคุณบอก", items: patterns }] : []),
  ];
  return {
    level: !oxygen && (better.length > worse.length || worse.length === 0) ? "good" : "info",
    title: name,
    body: [lead, oxygen?.title, `เป้าเดือนนี้: ${focus.title}`].filter(Boolean).join(" "),
    detail: {
      lead, stats, sections, focus,
      ...(patterns.length ? { note: "ตัวเลขเหล่านี้คือสิ่งที่เกิดพร้อมกัน ยังไม่ได้พิสูจน์ว่าอะไรเป็นสาเหตุ" } : {}),
    },
  };
}
