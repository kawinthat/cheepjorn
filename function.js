// supabase/functions/cheepjorn/lib/crypto.ts
var utf8 = new TextEncoder();
var bytes = (s) => new Uint8Array(utf8.encode(s));
function toBase64(b) {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}
function fromBase64(s) {
  const raw = atob(s);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
var toBase64Url = (b) => toBase64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function fromBase64Url(s) {
  const t = s.replace(/-/g, "+").replace(/_/g, "/");
  return fromBase64(t + "=".repeat((4 - t.length % 4) % 4));
}
async function sha256Hex(s) {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes(s)));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a, b) {
  const x = bytes(a), y = bytes(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
var randomToken = (size = 32) => toBase64Url(crypto.getRandomValues(new Uint8Array(size)));
function randomCode(length, alphabet) {
  const limit = 256 - 256 % alphabet.length;
  let out = "";
  while (out.length < length) {
    for (const x of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (x < limit && out.length < length) out += alphabet[x % alphabet.length];
    }
  }
  return out;
}
var PBKDF2_ROUNDS = 6e5;
async function pbkdf2(pass, salt, rounds) {
  const key = await crypto.subtle.importKey("raw", bytes(pass), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: rounds }, key, 256)
  );
}
async function hashPasscode(pass, rounds = PBKDF2_ROUNDS) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return ["pbkdf2-sha256", rounds, toBase64Url(salt), toBase64Url(await pbkdf2(pass, salt, rounds))].join("$");
}
async function verifyPasscode(pass, stored) {
  const [scheme, rounds, salt, hash] = stored.split("$");
  if (scheme !== "pbkdf2-sha256" || !rounds || !salt || !hash) return false;
  return safeEqual(toBase64Url(await pbkdf2(pass, fromBase64Url(salt), Number(rounds))), hash);
}
async function hmacSha256Base64(secret, message2) {
  const key = await crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toBase64(new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes(message2))));
}

// supabase/functions/cheepjorn/lib/thai.ts
var MINUTE = 6e4;
var HOUR = 36e5;
var DAY = 864e5;
var MONTHS_SHORT = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
var MONTHS_FULL = [
  "มกราคม",
  "กุมภาพันธ์",
  "มีนาคม",
  "เมษายน",
  "พฤษภาคม",
  "มิถุนายน",
  "กรกฎาคม",
  "สิงหาคม",
  "กันยายน",
  "ตุลาคม",
  "พฤศจิกายน",
  "ธันวาคม"
];
function offsetMinutes(tz) {
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(tz ?? "");
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}
var dateAtOffset = (t, offsetMin) => new Date(t.getTime() + offsetMin * MINUTE).toISOString().slice(0, 10);
function zonedParts(t, timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(t).map((p) => [p.type, p.value])
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, hour: Number(parts.hour), minute: Number(parts.minute), weekday: weekdayOf(date) };
}
var addDays = (date, n) => new Date(Date.parse(date + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
var daysBetween = (from, to) => Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / DAY);
var weekdayOf = (date) => (/* @__PURE__ */ new Date(date + "T00:00:00Z")).getUTCDay();
var monthStart = (date) => date.slice(0, 8) + "01";
var previousMonthStart = (date) => monthStart(addDays(monthStart(date), -1));
var split = (date) => {
  const [y, m, d] = date.split("-").map(Number);
  return { y, m, d };
};
var thaiMonth = (date) => {
  const { y, m } = split(date);
  return `${MONTHS_FULL[m - 1]} ${y + 543}`;
};
var thaiMonthName = (date) => MONTHS_FULL[split(date).m - 1];
var thaiRange = (from, to) => {
  const a = split(from), b = split(to);
  return a.m === b.m ? `${a.d}–${b.d} ${MONTHS_SHORT[a.m - 1]}` : `${a.d} ${MONTHS_SHORT[a.m - 1]} – ${b.d} ${MONTHS_SHORT[b.m - 1]}`;
};
function thaiDuration(ms) {
  const total = Math.round(Math.max(0, ms) / MINUTE);
  const h = Math.floor(total / 60), m = total % 60;
  if (h === 0) return `${m} นาที`;
  return m === 0 ? `${h} ชม.` : `${h} ชม. ${m} นาที`;
}
function thaiClock(minutes) {
  const t = (Math.round(minutes) % 1440 + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")} น.`;
}
var glue = (a, b) => a + (/[A-Za-z0-9%)]$/.test(a) || /^[A-Za-z0-9(]/.test(b) ? " " : "") + b;
var thaiList = (xs) => xs.length < 2 ? xs[0] ?? "" : xs.length === 2 ? glue(glue(xs[0], "และ"), xs[1]) : `${xs.slice(0, -1).join(" ")} ${glue("และ", xs.at(-1))}`;
var round = (x, digits = 0) => {
  const k = 10 ** digits;
  return Math.round((x + Number.EPSILON) * k) / k;
};
var formatNumber = (x, digits = 0) => round(x, digits).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
var signed = (x, digits = 0) => {
  const r = round(x, digits);
  return r === 0 ? "0" : (r > 0 ? "+" : "−") + formatNumber(Math.abs(r), digits);
};

// supabase/functions/cheepjorn/lib/baseline.ts
var WINDOW_DAYS = 30;
var SETTLE_DAYS = 7;
var MIN_NIGHTS = 10;
var VITALS = [
  { key: "rhr", label: "ชีพจรขณะพัก", unit: "ครั้ง/นาที", digits: 0, worry: "up", minChange: 4 },
  { key: "hrv", label: "HRV", unit: "มิลลิวินาที", digits: 0, worry: "down", minChange: -Math.log(0.8), log: true },
  { key: "respRate", label: "หายใจตอนหลับ", unit: "ครั้ง/นาที", digits: 1, worry: "up", minChange: 1 },
  { key: "skinTemp", label: "อุณหภูมิผิว", unit: "°C", digits: 1, worry: "up", minChange: 0.6 }
];
var median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
var mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
var deviation = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
};
function normalRange(days, date, spec) {
  const nightsEnding = (gap) => {
    const from = addDays(date, -gap - WINDOW_DAYS), to = addDays(date, -gap);
    return days.filter((d) => d.date >= from && d.date < to && !d.calibrating && d[spec.key] !== null).map((d) => spec.log ? Math.log(d[spec.key]) : d[spec.key]);
  };
  let values = nightsEnding(SETTLE_DAYS);
  if (values.length < MIN_NIGHTS) values = nightsEnding(0);
  if (values.length < MIN_NIGHTS) return null;
  const mid = median(values);
  const wobble = 1.4826 * median(values.map((v) => Math.abs(v - mid)));
  const half = Math.max(2 * wobble, spec.minChange);
  const back = spec.log ? Math.exp : (x) => x;
  return { middle: back(mid), low: back(mid - half), high: back(mid + half), nights: values.length };
}
function readVital(days, day, spec) {
  const value = day[spec.key];
  const range = normalRange(days, day.date, spec);
  const out = { key: spec.key, label: spec.label, unit: spec.unit, digits: spec.digits, value, range };
  if (value === null) return { ...out, state: "missing" };
  if (!range || day.calibrating) return { ...out, state: "learning" };
  const f = spec.log ? Math.log : (x) => x;
  const half = f(range.high) - f(range.middle);
  const off2 = (f(value) - f(range.middle)) * (spec.worry === "up" ? 1 : -1);
  return { ...out, state: off2 > 1.5 * half ? "high" : off2 > half ? "watch" : "normal" };
}
var SPO2_USUAL_LOW = 95;
var SPO2_CONTACT = 92;
var SPO2_EMERGENCY = 88;
function readSpo2(day) {
  const value = day.spo2;
  const shown = value === null ? null : Math.round(value);
  return {
    key: "spo2",
    label: "ออกซิเจนในเลือด",
    unit: "%",
    digits: 0,
    value,
    range: { middle: 97, low: SPO2_USUAL_LOW, high: 100, nights: 0 },
    state: shown === null ? "missing" : shown <= SPO2_EMERGENCY ? "high" : shown <= SPO2_CONTACT ? "watch" : shown < SPO2_USUAL_LOW ? "edge" : "normal"
  };
}
var readVitals = (days, day) => [
  ...VITALS.map((spec) => readVital(days, day, spec)),
  readSpo2(day)
];

// supabase/functions/cheepjorn/lib/alerts.ts
var RED_MAX = 33;
var GREEN_MIN = 67;
var HEAVY_STRAIN = 14;
var RESTING_PULSE_LIMIT = 100;
var CAUSES = "อาจมาจากนอนน้อย แอลกอฮอล์ ความเครียด ฝึกหนัก อากาศร้อน หรือเริ่มป่วย ตัวเลขอย่างเดียวบอกสาเหตุไม่ได้";
var REST_TODAY = "งดฝึกหนักวันนี้ เดินเบา ๆ หรือยืดเหยียดพอ";
var RECOVER = "ดื่มน้ำให้พอ งดแอลกอฮอล์ และเข้านอนเร็วขึ้น";
var PHRASE = {
  rhr: "ชีพจรขณะพักสูงกว่าปกติ",
  hrv: "HRV ต่ำกว่าปกติ",
  respRate: "หายใจตอนหลับเร็วกว่าปกติ",
  skinTemp: "อุณหภูมิผิวสูงกว่าปกติ"
};
var off = (r) => r.state === "watch" || r.state === "high";
var compare = (r) => `${r.label} ${formatNumber(r.value, r.digits)}${r.unit === "°C" || r.unit === "%" ? r.unit : ""} (ปกติราว ${formatNumber(r.range.middle, r.digits)})`;
function streak(days, day, test) {
  const byDate = new Map(days.map((d) => [d.date, d]));
  let n = 0;
  for (let d = day; d && test(d); d = byDate.get(addDays(d.date, -1))) n++;
  return n;
}
function bloodOxygen(days, day) {
  const r = readSpo2(day);
  if (r.state !== "watch" && r.state !== "high") return null;
  const shown = Math.round(r.value);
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
        `ถ้าวัดซ้ำได้ไม่เกิน ${SPO2_CONTACT}% ให้ติดต่อแพทย์วันนี้`
      ],
      note: loose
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
      "ถ้าหายใจไม่อิ่ม เจ็บหน้าอก หรือสับสน ให้โทร 1669 ทันที"
    ],
    note: loose
  };
}
function fastPulse(day) {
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
      "ถ้าเจ็บหน้าอก หน้ามืด หรือหายใจไม่ทัน ให้โทร 1669 ทันที"
    ],
    note: CAUSES
  };
}
function bodySignals(days, day) {
  const readings = VITALS.map((spec2) => ({ spec: spec2, r: readVital(days, day, spec2) }));
  const flagged = readings.filter(({ r: r2 }) => off(r2));
  if (flagged.length === 0) return [];
  if (flagged.length >= 2) {
    const hot = flagged.some(({ spec: spec2 }) => spec2.key === "skinTemp" || spec2.key === "respRate");
    return [{
      rule: "signals",
      level: "watch",
      title: `ร่างกายส่งสัญญาณผิดปกติ ${flagged.length} อย่าง`,
      body: `${flagged.map(({ r: r2 }) => compare(r2)).join(", ")} วันนี้พักก่อน`,
      evidence: flagged.map(({ r: r2 }) => compare(r2)),
      actions: [
        REST_TODAY,
        RECOVER,
        hot ? "วัดไข้วันนี้ ถ้ามีไข้ ไอ หรือเหนื่อยผิดปกติ ให้พบแพทย์" : "ถ้ามีอาการร่วม หรือยังเป็นแบบนี้เกิน 3 วัน ให้พบแพทย์"
      ],
      note: CAUSES
    }];
  }
  const { spec, r } = flagged[0];
  const run = streak(days, day, (d) => off(readVital(days, d, spec)));
  if (run < 2 && r.state !== "high") return [];
  const title = PHRASE[spec.key] + (run > 1 ? ` ${run} วันติด` : "มาก");
  return [{
    rule: `vital-${spec.key}`,
    level: "watch",
    title,
    body: `${compare(r)} วันนี้ลดความหนักลง และพักให้พอ`,
    evidence: [compare(r), ...run > 1 ? [`เป็นแบบนี้ ${run} วันติด`] : []],
    actions: [
      REST_TODAY,
      RECOVER,
      run > 3 ? "เป็นมาเกิน 3 วันแล้ว ถ้าไม่มีเหตุผลชัดเจน ควรปรึกษาแพทย์" : "ถ้ามีอาการร่วม หรือยังเป็นแบบนี้เกิน 3 วัน ให้พบแพทย์"
    ],
    note: CAUSES
  }];
}
function redStreak(days, day) {
  const run = streak(days, day, (d) => d.recovery !== null && d.recovery <= RED_MAX);
  if (run < 3) return null;
  return {
    rule: "red-streak",
    level: "watch",
    title: `ฟื้นตัวอยู่โซนแดง ${run} วันติด`,
    body: "ร่างกายยังไล่ตามไม่ทัน พักจริงจัง 1–2 วัน จะกลับมาได้เร็วกว่าฝืนฝึก",
    evidence: [`เช้านี้ฟื้นตัว ${Math.round(day.recovery)}% ต่ำกว่า 34% มา ${run} วัน`],
    actions: [REST_TODAY, "กันเวลานอนเพิ่มคืนนี้อย่างน้อย 1 ชั่วโมง", "ถ้าเหนื่อยผิดปกติทั้งที่พักแล้ว ให้ปรึกษาแพทย์"],
    note: CAUSES
  };
}
function shortSleep(days, day) {
  if (!day.night) return null;
  const byDate = new Map(days.map((d) => [d.date, d]));
  const recent = [0, 1, 2, 3].map((n) => byDate.get(addDays(day.date, -n))?.night?.asleepMs ?? null);
  const twoVeryShort = recent[0] < 5 * HOUR && recent[1] !== null && recent[1] < 5 * HOUR;
  const known = recent.filter((x) => x !== null);
  const manyShort = recent[0] < 6 * HOUR && known.length === 4 && known.filter((x) => x < 6 * HOUR).length >= 3;
  if (!twoVeryShort && !manyShort) return null;
  const nights = twoVeryShort ? 2 : 4;
  const avg2 = known.slice(0, nights).reduce((a, b) => a + b, 0) / nights;
  return {
    rule: "short-sleep",
    level: "watch",
    title: "นอนน้อยสะสม",
    body: `${nights} คืนล่าสุดนอนเฉลี่ย ${thaiDuration(avg2)} ผู้ใหญ่ควรได้อย่างน้อย 7 ชั่วโมง คืนนี้เข้านอนเร็วขึ้น`,
    evidence: [`${nights} คืนล่าสุดนอนเฉลี่ย ${thaiDuration(avg2)}`, `เมื่อคืนนอน ${thaiDuration(day.night.asleepMs)}`],
    actions: [
      "คืนนี้เข้านอนเร็วขึ้นอย่างน้อย 1 ชั่วโมง",
      "คาเฟอีนแก้วสุดท้ายก่อนบ่ายสอง",
      "ถ้าง่วงมาก อย่าขับรถไกล งีบ 20 นาทีก่อนได้"
    ]
  };
}
function overload(day) {
  if (day.recovery === null || day.recovery > RED_MAX || day.strain === null || day.strain < HEAVY_STRAIN) return null;
  return {
    rule: "overload",
    level: "watch",
    title: "วันนี้ใช้แรงเกินที่ร่างกายพร้อม",
    body: `เช้านี้ฟื้นตัวแค่ ${Math.round(day.recovery)}% แต่ความหนักสะสมถึง ${formatNumber(day.strain, 1)} แล้ว หยุดฝึกเพิ่ม และเข้านอนเร็ว`,
    evidence: [`ฟื้นตัว ${Math.round(day.recovery)}% (โซนแดง)`, `ความหนักสะสมวันนี้ ${formatNumber(day.strain, 1)} จาก 21`],
    actions: ["ไม่ฝึกเพิ่มแล้ววันนี้", "กินมื้อที่มีโปรตีน และดื่มน้ำให้พอ", "คืนนี้เข้านอนเร็วขึ้น และพรุ่งนี้ให้เป็นวันเบา"]
  };
}
function findProblems(days, day) {
  const found = [
    bloodOxygen(days, day),
    fastPulse(day),
    ...bodySignals(days, day),
    redStreak(days, day),
    shortSleep(days, day),
    overload(day)
  ].filter((f) => f !== null);
  return found.sort((a, b) => Number(b.level === "urgent") - Number(a.level === "urgent"));
}
var KIND = {
  spo2: "ออกซิเจนต่ำ",
  pulse100: "ชีพจรขณะพักเกิน 100",
  "red-streak": "ฟื้นตัวแดงหลายวันติด",
  "short-sleep": "นอนน้อยสะสม",
  overload: "ใช้แรงเกินตัว"
};
function warningDays(days, from, to) {
  const count = /* @__PURE__ */ new Map();
  let total = 0;
  for (const day of days) {
    if (day.date < from || day.date > to) continue;
    const names = new Set(findProblems(days, day).map((f) => KIND[f.rule] ?? "สัญญาณร่างกายผิดปกติ"));
    if (names.size) total++;
    for (const n of names) count.set(n, (count.get(n) ?? 0) + 1);
  }
  return { days: total, kinds: [...count].map(([name, n]) => ({ name, days: n })).sort((a, b) => b.days - a.days) };
}

// supabase/functions/cheepjorn/lib/db.ts
import postgres from "npm:postgres@3.4.7";
var createSql = (url) => postgres(url, {
  prepare: false,
  // works through a connection pooler as well as directly
  max: 4,
  idle_timeout: 20,
  connect_timeout: 10,
  onnotice: () => {
  },
  types: {
    // WHOOP ids and millisecond counts fit safely in a JavaScript number.
    bigint: { to: 20, from: [20], parse: (x) => Number(x), serialize: (x) => String(x) }
  }
});
async function upsert(sql, table, key, rows) {
  if (rows.length === 0) return;
  const columns = Object.keys(rows[0]);
  const name = sql(`cheepjorn.${table}`);
  const assignments = columns.filter((c) => c !== key).map((c) => `"${c}" = excluded."${c}"`).join(", ");
  await sql`
    insert into ${name} ${sql(rows, columns)}
    on conflict (${sql(key)}) do update set ${sql.unsafe(assignments)}
    where excluded.updated_at >= ${name}.updated_at`;
}

// supabase/functions/cheepjorn/lib/days.ts
var scored = (r) => r.score_state === "SCORED";
function toNight(s, date) {
  const off2 = offsetMinutes(s.tz_offset);
  const midnight = Date.parse(date + "T00:00:00Z") - off2 * MINUTE;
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
    performance: s.performance
  };
}
function toExercise(w, date) {
  const off2 = offsetMinutes(w.tz_offset);
  const midnight = Date.parse(date + "T00:00:00Z") - off2 * MINUTE;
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
    activeMinutes: (moderate + 2 * vigorous) / MINUTE
  };
}
var asleep = (s) => (s.light_ms ?? 0) + (s.deep_ms ?? 0) + (s.rem_ms ?? 0);
function buildDays(raw) {
  const recoveryOf = new Map(raw.recoveries.map((r) => [r.cycle_id, r]));
  const sleepsOf = /* @__PURE__ */ new Map();
  for (const s of raw.sleeps) {
    if (s.cycle_id === null) continue;
    const list = sleepsOf.get(s.cycle_id) ?? [];
    list.push(s);
    sleepsOf.set(s.cycle_id, list);
  }
  const cycles = [...raw.cycles].sort((a, b) => a.start_at.getTime() - b.start_at.getTime());
  const byDate = /* @__PURE__ */ new Map();
  cycles.forEach((c, i) => {
    const own = sleepsOf.get(c.id) ?? [];
    const recovery = recoveryOf.get(c.id);
    const mains = own.filter((s) => !s.nap).sort((a, b) => asleep(b) - asleep(a));
    const main = mains.find((s) => s.id === recovery?.sleep_id) ?? mains.find(scored) ?? mains[0];
    const date = main ? dateAtOffset(main.end_at, offsetMinutes(main.tz_offset)) : dateAtOffset(new Date(c.start_at.getTime() + 12 * HOUR), offsetMinutes(c.tz_offset));
    const from = c.start_at.getTime();
    const to = c.end_at?.getTime() ?? cycles[i + 1]?.start_at.getTime() ?? Infinity;
    const rec = recovery && scored(recovery) ? recovery : void 0;
    const night = main && scored(main) ? toNight(main, date) : null;
    const day = {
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
      workouts: raw.workouts.filter((w) => scored(w) && w.start_at.getTime() >= from && w.start_at.getTime() < to).sort((a, b) => a.start_at.getTime() - b.start_at.getTime()).map((w) => toExercise(w, date))
    };
    const other = byDate.get(date);
    const weight = (d) => (d.recovery !== null ? 1e12 : 0) + (d.night?.asleepMs ?? 0);
    if (!other || weight(day) >= weight(other)) byDate.set(date, day);
  });
  return [...byDate.values()].sort((a, b) => a.date < b.date ? -1 : 1);
}

// supabase/functions/cheepjorn/lib/reports.ts
var SLEEP_GOAL_MS = 7 * HOUR;
var ACTIVE_GOAL_MIN = 150;
var STEPS_GOAL = 7e3;
var zoneOf = (recovery) => recovery >= GREEN_MIN ? "green" : recovery > RED_MAX ? "yellow" : "red";
var present = (xs) => xs.filter((x) => x !== null && x !== void 0);
var avg = (xs) => {
  const v = present(xs);
  return v.length ? mean(v) : null;
};
function tonightBedtime(days, day) {
  const from = addDays(day.date, -13);
  const nights = days.filter((d) => d.date >= from && d.date <= day.date).flatMap((d) => d.night ? [d.night] : []);
  const last = day.night ?? nights.at(-1);
  if (nights.length < 5 || !last || !last.needBaseMs) return null;
  const wake = median(nights.map((n) => n.wakeMin));
  const usual = median(nights.map((n) => n.bedMin));
  const inBedPerSleep = median(nights.map((n) => n.inBedMs / Math.max(n.asleepMs, HOUR)));
  const owed = Math.min(Math.max(last.needMs - last.asleepMs, 0) / 2, HOUR);
  const wanted = wake - (last.needBaseMs + owed) * inBedPerSleep / MINUTE;
  const target = Math.round(Math.max(wanted, usual - 75) / 5) * 5;
  const earlierBy = Math.round((usual - target) / 5) * 5;
  const owing = last.needMs - last.asleepMs > 20 * MINUTE;
  return earlierBy < 10 ? { clock: thaiClock(Math.round(usual / 5) * 5), earlierBy: 0, owing } : { clock: thaiClock(target), earlierBy, owing };
}
function trainAdvice(day, mustRest, yesterdayStrain) {
  if (mustRest) return { kind: "train", title: "พักการฝึก", text: "เดินเบาหรือยืดเหยียดไม่เกิน 20–30 นาที เลื่อนเวทไปวันที่สัญญาณกลับมาปกติ" };
  if (day.recovery === null) return { kind: "train", title: "ฟังร่างกายตัวเอง", text: "เช้านี้ยังไม่มีคะแนนฟื้นตัว เริ่มเบาก่อน แล้วค่อยเพิ่มถ้ารู้สึกดี" };
  const zone = zoneOf(day.recovery);
  if (zone === "red") return { kind: "train", title: "ฝึกเบา ๆ พอ", text: "เดินหรือยืดเหยียด ให้ความหนักทั้งวันต่ำกว่า 10" };
  if (zone === "yellow") {
    return yesterdayStrain !== null && yesterdayStrain >= HEAVY_STRAIN ? { kind: "train", title: "สลับเป็นวันเบา", text: `เมื่อวานใช้แรงไป ${formatNumber(yesterdayStrain, 1)} จาก 21 วันนี้เดินเร็วหรือเวทน้ำหนักเบา ความหนักทั้งวันราว 10–13` } : { kind: "train", title: "ฝึกได้ปานกลาง", text: "เวทได้ แต่ลดน้ำหนักหรือลดเซ็ตลงหน่อย ความหนักทั้งวันราว 10–13" };
  }
  return { kind: "train", title: "ฝึกหนักได้", text: "เหมาะกับวันเวทหรือคาร์ดิโอหนัก ความหนักทั้งวันราว 14–17" };
}
var EVERYDAY_CARE = [
  { title: "ผักครึ่งจาน", text: "มื้อกลางวันกับเย็น ให้ผักกินที่ครึ่งจาน และมีโปรตีนทุกมื้อ" },
  { title: "รับแดดเช้า 10 นาที", text: "ออกไปรับแสงภายใน 1 ชั่วโมงหลังตื่น ช่วยให้คืนนี้ง่วงตรงเวลา" },
  { title: "ลุกทุกชั่วโมง", text: "นั่งทำงานนาน ให้ลุกเดินหรือยืดตัว 2–3 นาทีทุกชั่วโมง" },
  { title: "จิบน้ำทั้งวัน", text: "วางขวดน้ำไว้ใกล้มือ ถ้าปัสสาวะสีเข้มแปลว่ายังดื่มไม่พอ" },
  { title: "หายใจช้า 5 นาที", text: "หายใจเข้า 4 วินาที ออก 6 วินาที ก่อนนอนหรือช่วงเครียด" },
  { title: "มื้อเย็นเร็วขึ้น", text: "กินมื้อหนักให้เสร็จก่อนนอนอย่างน้อย 3 ชั่วโมง" },
  { title: "วางจอก่อนนอน", text: "หยุดดูจอ 30–60 นาทีก่อนนอน เปลี่ยนเป็นอ่านหนังสือหรืออาบน้ำอุ่น" }
];
function careAdvice(days, day) {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const yesterday = byDate.get(addDays(day.date, -1));
  const care = (title, text) => ({ kind: "care", title, text });
  if (day.night && day.night.asleepMs < 6 * HOUR) {
    return care("คาเฟอีนก่อนบ่ายสอง", "เมื่อคืนนอนน้อย กาแฟช่วยได้ แต่แก้วสุดท้ายควรก่อนบ่ายสอง จะได้ไม่กินเวลานอนคืนนี้");
  }
  if (yesterday?.strain != null && yesterday.strain >= HEAVY_STRAIN) {
    return care("เติมโปรตีนกับน้ำ", `เมื่อวานใช้แรงไป ${formatNumber(yesterday.strain, 1)} จาก 21 วันนี้ให้มีโปรตีนทุกมื้อและดื่มน้ำให้พอ`);
  }
  const nights = days.filter((d) => d.date < day.date && d.date >= addDays(day.date, -30) && d.night).map((d) => d.night);
  if (day.night && nights.length >= MIN_NIGHTS && day.night.deepMs < 0.7 * median(nights.map((n) => n.deepMs))) {
    return care("ช่วยให้หลับลึกขึ้น", "เมื่อคืนหลับลึกน้อยกว่าปกติของคุณ คืนนี้เว้นแอลกอฮอล์และมื้อหนัก 3 ชั่วโมงก่อนนอน และให้ห้องเย็นมืด");
  }
  if (yesterday?.steps != null && yesterday.steps < STEPS_GOAL * 0.75) {
    return care("เดินหลังอาหาร", `เมื่อวานเดิน ${formatNumber(yesterday.steps)} ก้าว วันนี้เดินหลังมื้ออาหารครั้งละ 10–15 นาที 2 รอบ`);
  }
  return { kind: "care", ...EVERYDAY_CARE[weekdayOf(day.date)] };
}
function sleepSentence(day) {
  if (!day.night) return null;
  const { asleepMs, needMs } = day.night;
  const slept = `นอน ${thaiDuration(asleepMs)}`;
  if (!needMs) return slept;
  const gap = needMs - asleepMs;
  if (gap > 20 * MINUTE) return `${slept} ขาดไป ${thaiDuration(gap)}`;
  return `${slept} พอกับที่ร่างกายต้องการ`;
}
function dailyReport(days, day, findings) {
  const vitals = readVitals(days, day);
  const top = findings[0];
  const urgent = top?.level === "urgent";
  const mustRest = findings.some((f) => f.level === "urgent" || f.rule === "signals" || f.rule === "red-streak");
  const yesterday = days.find((d) => d.date === addDays(day.date, -1));
  const train = trainAdvice(day, mustRest, yesterday?.strain ?? null);
  const bed = tonightBedtime(days, day);
  const headline = urgent ? "เช้านี้ดูแลตัวเองก่อน" : mustRest ? "วันนี้พักก่อน" : {
    green: "วันนี้ฝึกหนักได้",
    yellow: "วันนี้ฝึกได้ปานกลาง",
    red: "วันนี้เบา ๆ ก่อน",
    none: "สรุปเช้านี้"
  }[day.recovery === null ? "none" : zoneOf(day.recovery)];
  const score = day.recovery === null ? "" : ` ฟื้นตัว ${Math.round(day.recovery)}%`;
  const slept = sleepSentence(day);
  const learning = vitals.find((v) => v.state === "learning");
  const nightsSoFar = days.filter((d) => d.date < day.date && d.rhr !== null && !d.calibrating).length;
  const unusual = vitals.filter((v) => v.state === "watch" || v.state === "high");
  const bodyLine = learning ? `กำลังเรียนรู้ค่าปกติของคุณ (${Math.min(nightsSoFar, MIN_NIGHTS)} จาก ${MIN_NIGHTS} คืน)` : unusual.length === 0 ? "สัญญาณร่างกายอยู่ในช่วงปกติของคุณ" : unusual.length > 2 ? `มีสัญญาณ ${unusual.length} อย่างออกนอกช่วงปกติ` : glue(thaiList(unusual.map((v) => v.label)), "ออกนอกช่วงปกติ");
  const sleepAction = bed ? {
    kind: "sleep",
    title: `เข้านอนราว ${bed.clock}`,
    text: bed.earlierBy ? `เร็วกว่าปกติ ${thaiDuration(bed.earlierBy * MINUTE)} ${bed.owing ? "เพื่อชดเชยที่นอนขาด" : "จะได้นอนครบตามที่ร่างกายต้องการ"}` : "เวลาเดิมของคุณพอดีกับที่ร่างกายต้องการ"
  } : { kind: "sleep", title: "นอนให้ถึง 7 ชั่วโมง", text: "เข้านอนและตื่นเวลาเดิมทุกวัน รวมวันหยุด" };
  const pushParts = [top?.title, slept, bed && !top ? `คืนนี้เข้านอนราว ${bed.clock}` : null].filter(Boolean);
  const stats = [];
  if (day.recovery !== null) stats.push({ key: "recovery", label: "ฟื้นตัว", value: String(Math.round(day.recovery)), unit: "%" });
  if (day.night) stats.push({ key: "sleep", label: "นอน", value: thaiDuration(day.night.asleepMs) });
  for (const v of vitals) {
    if (v.value === null) continue;
    stats.push({
      key: v.key,
      label: v.label,
      value: formatNumber(v.value, v.digits),
      unit: v.unit,
      ...v.key === "spo2" ? { change: "เกณฑ์ทั่วไป 95–100%" } : v.range ? { change: `ปกติราว ${formatNumber(v.range.middle, v.digits)}` } : {}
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
      sections: findings.length ? [{ title: "สิ่งที่ต้องระวังวันนี้", items: findings.map((f) => `${f.title}: ${f.evidence.join(", ")}`) }] : []
    }
  };
}
var STRENGTH = /weight|power|strength|functional|hypertrophy|crossfit/i;
function summarize(days, from, to) {
  const d = days.filter((x) => x.date >= from && x.date <= to);
  const nights = d.flatMap((x) => x.night ? [x.night] : []);
  const zones = { green: 0, yellow: 0, red: 0 };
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
    zones
  };
}
function change(now, before, goodUp, enough, show, versus) {
  if (now === null || before === null) return {};
  const diff = now - before;
  const trend = Math.abs(diff) < enough ? "same" : diff > 0 === goodUp ? "better" : "worse";
  return { change: trend === "same" ? `เท่า ๆ ${versus}` : `${show(diff)} จาก${versus}`, trend };
}
function periodStats(now, before, versus) {
  const stats = [];
  if (now.recovery !== null) {
    stats.push({
      key: "recovery",
      label: "ฟื้นตัวเฉลี่ย",
      value: formatNumber(now.recovery),
      unit: "%",
      ...change(now.recovery, before.recovery, true, 3, (d) => `${signed(d)} จุด`, versus)
    });
  }
  if (now.sleepMs !== null) {
    stats.push({
      key: "sleep",
      label: "นอนเฉลี่ย",
      value: thaiDuration(now.sleepMs),
      ...change(now.sleepMs, before.sleepMs, true, 15 * MINUTE, (d) => `${d > 0 ? "+" : "−"}${thaiDuration(Math.abs(d))}`, versus)
    });
  }
  if (now.rhr !== null) {
    stats.push({
      key: "rhr",
      label: "ชีพจรขณะพัก",
      value: formatNumber(now.rhr),
      unit: "ครั้ง/นาที",
      ...change(now.rhr, before.rhr, false, 1, (d) => signed(d, 1), versus)
    });
  }
  if (now.hrv !== null) {
    stats.push({
      key: "hrv",
      label: "HRV",
      value: formatNumber(now.hrv),
      unit: "มิลลิวินาที",
      ...change(now.hrv, before.hrv, true, now.hrv * 0.05, (d) => signed(d), versus)
    });
  }
  if (now.strain !== null) {
    stats.push({ key: "strain", label: "ความหนักต่อวัน", value: formatNumber(now.strain, 1), unit: "จาก 21" });
  }
  if (now.steps !== null) {
    stats.push({
      key: "steps",
      label: "ก้าวต่อวัน",
      value: formatNumber(round(now.steps / 100) * 100),
      ...change(now.steps, before.steps, true, 700, (d) => signed(round(d / 100) * 100), versus)
    });
  }
  return stats;
}
function chooseFocus(p, base, weeks = 1) {
  const options = [];
  const add = (weight, title, why, how) => options.push({ weight, focus: { title, why, how } });
  const share = p.nights ? p.shortNights / p.nights : 0;
  if (p.sleepMs !== null && (share >= 0.5 || p.sleepMs < SLEEP_GOAL_MS)) {
    add(
      2 + 2 * Math.max(0, (SLEEP_GOAL_MS - p.sleepMs) / HOUR),
      "นอนให้ถึง 7 ชั่วโมง",
      `นอนไม่ถึง 7 ชั่วโมง ${p.shortNights} จาก ${p.nights} คืน เฉลี่ย ${thaiDuration(p.sleepMs)}`,
      [
        "ตั้งเวลาเข้านอนให้เร็วขึ้น 30 นาที แล้วทำให้ได้ 5 คืนใน 7 คืน",
        "งดคาเฟอีนหลังบ่ายสอง",
        "ปิดจอก่อนนอน 30–60 นาที"
      ]
    );
  }
  if (p.bedSpread !== null && p.bedSpread > 60) {
    add(
      1.5 + (p.bedSpread - 60) / 40,
      "เข้านอนเวลาเดิม",
      `เวลาเข้านอนแกว่งราว ${thaiDuration(p.bedSpread * MINUTE)} ทำให้ร่างกายปรับจังหวะไม่ทัน`,
      [
        "เลือกเวลาเข้านอนหนึ่งเวลา คลาดได้ไม่เกิน 30 นาที รวมวันหยุด",
        "ตื่นเวลาเดิมแม้คืนก่อนนอนดึก แล้วงีบสั้น ๆ แทน"
      ]
    );
  }
  const overdone = p.days.filter((d) => d.recovery !== null && d.recovery <= RED_MAX && (d.strain ?? 0) >= HEAVY_STRAIN).length;
  if (overdone >= 2 * weeks) {
    add(3.5, "วันแดงให้เป็นวันเบา", `มี ${overdone} วันที่ฟื้นตัวโซนแดงแต่ยังใช้แรงหนัก`, [
      "เช้าไหนฟื้นตัวต่ำกว่า 34% ให้สลับเป็นเดินหรือยืดเหยียด",
      "ย้ายเวทหนักไปวันที่ฟื้นตัวโซนเขียว"
    ]);
  }
  if (p.rhr !== null && base.rhr !== null && base.nights >= MIN_NIGHTS && p.rhr - base.rhr >= 3) {
    add(2.5, "ลดความเครียดสะสม", `ชีพจรขณะพักเฉลี่ย ${formatNumber(p.rhr)} สูงกว่าช่วงก่อนหน้า ${formatNumber(p.rhr - base.rhr, 1)} ครั้ง/นาที`, [
      "ลดความหนักการฝึกลงราวหนึ่งในสามเป็นเวลา 1 สัปดาห์",
      "งดแอลกอฮอล์สัปดาห์นี้ แล้วดูว่าชีพจรลงไหม",
      "ถ้ายังสูงต่อเนื่องโดยไม่มีเหตุผล ให้ปรึกษาแพทย์"
    ]);
  }
  const active = p.activeMinutes / weeks;
  if (active < ACTIVE_GOAL_MIN) {
    add(
      1 + (ACTIVE_GOAL_MIN - active) / 100,
      "ขยับให้ถึงสัปดาห์ละ 150 นาที",
      `ออกแรงระดับปานกลางขึ้นไปราว ${formatNumber(active)} นาทีต่อสัปดาห์ ผู้ใหญ่ควรได้อย่างน้อย 150 นาที`,
      [
        "เดินเร็ววันละ 30 นาที 5 วัน แบ่งเป็นรอบละ 10–15 นาทีก็นับ",
        "นัดเวลาไว้ในปฏิทินเหมือนนัดประชุม"
      ]
    );
  }
  if (p.strengthDays / weeks < 2) {
    add(1.1, "เวทให้ได้สัปดาห์ละ 2 วัน", "กล้ามเนื้อช่วยเรื่องน้ำตาล กระดูก และการเผาผลาญ แนะนำอย่างน้อยสัปดาห์ละ 2 วัน", [
      "เลือก 2 วันที่แน่นอน ครั้งละ 30–45 นาที",
      "เน้นท่าใหญ่ เช่น สควอต ดัน ดึง"
    ]);
  }
  if (p.steps !== null && p.steps < STEPS_GOAL) {
    add(0.9 + (STEPS_GOAL - p.steps) / 4e3, `เดินให้ถึง ${formatNumber(STEPS_GOAL)} ก้าว`, `เฉลี่ยวันละ ${formatNumber(round(p.steps / 100) * 100)} ก้าว`, [
      "เดินหลังมื้ออาหาร 10–15 นาที",
      "คุยโทรศัพท์ตอนเดิน จอดรถให้ไกลขึ้นหนึ่งช่วง"
    ]);
  }
  options.sort((a, b) => b.weight - a.weight);
  return options[0] && options[0].weight >= 1 ? options[0].focus : null;
}
var KEEP_GOING = {
  title: "รักษาจังหวะนี้ไว้",
  why: "การนอน การฟื้นตัว และการขยับร่างกายอยู่ในเกณฑ์ดี",
  how: ["เข้านอนและตื่นเวลาเดิม", "สลับวันหนักกับวันเบาแบบที่ทำอยู่"]
};
var zoneLine = (z) => `โซนเขียว ${z.green} วัน เหลือง ${z.yellow} วัน แดง ${z.red} วัน`;
function movementItems(p, weeks) {
  const items = [`ออกกำลังกาย ${p.workouts} ครั้ง ออกแรงระดับปานกลางขึ้นไปราว ${formatNumber(p.activeMinutes / weeks)} นาทีต่อสัปดาห์ (เป้า 150)`];
  if (p.strengthDays) items.push(`เวท ${p.strengthDays} วัน`);
  return items;
}
function verdict(stats) {
  const names = { recovery: "การฟื้นตัว", sleep: "การนอน", rhr: "ชีพจรขณะพัก", hrv: "HRV" };
  const named = (trend) => stats.filter((s) => s.trend === trend && names[s.key]).map((s) => names[s.key]);
  return { better: named("better"), worse: named("worse") };
}
var mixed = (v) => `${glue(thaiList(v.worse), "แย่ลง")} ${glue(glue("แต่", thaiList(v.better)), "ดีขึ้น")}`;
function warningLine(days, from, to) {
  const w = warningDays(days, from, to);
  return w.days ? `มีวันที่เข้าเกณฑ์เตือน ${w.days} วัน (${w.kinds.map((k) => `${k.name} ${k.days} วัน`).join(", ")})` : "ไม่มีวันไหนเข้าเกณฑ์เตือน";
}
function lowOxygen(days) {
  const nights = present(days.map((d) => d.spo2));
  const below = nights.filter((x) => Math.round(x) < SPO2_USUAL_LOW).length;
  if (nights.length < 14 || below * 2 < nights.length) return null;
  return {
    title: "ควรจับตา: ออกซิเจนตอนหลับ",
    items: [
      `เฉลี่ยทั้งเดือน ${formatNumber(mean(nights))}% และต่ำกว่าเกณฑ์ทั่วไป (95–100%) ${below} จาก ${nights.length} คืน`,
      "ค่าจากสายรัดข้อมือคลาดเคลื่อนได้ ลองรัดให้แนบขึ้นตอนนอน และวัดเทียบด้วยเครื่องวัดปลายนิ้ว",
      "ถ้าปลายนิ้วก็ได้ต่ำกว่า 95% บ่อย หรือนอนกรน สะดุ้งตื่นเพราะหายใจไม่ทัน หรือง่วงกลางวันมาก ให้ปรึกษาแพทย์"
    ]
  };
}
var notEnough = (title, nights, need2) => ({
  level: "info",
  title,
  body: `มีข้อมูล ${nights} คืน ยังสรุปไม่ได้ ใส่ WHOOP ตอนนอนให้ได้อย่างน้อย ${need2} คืน`,
  detail: { lead: `มีข้อมูล ${nights} คืน ต้องมีอย่างน้อย ${need2} คืนจึงจะสรุปได้`, stats: [] }
});
function weeklyReport(days, from) {
  const to = addDays(from, 6);
  const name = `สรุปสัปดาห์ ${thaiRange(from, to)}`;
  const now = summarize(days, from, to);
  if (now.nights < 4) return notEnough(name, now.nights, 4);
  const before = summarize(days, addDays(from, -7), addDays(from, -1));
  const base = summarize(days, addDays(from, -35), addDays(from, -1));
  const stats = periodStats(now, before, "สัปดาห์ก่อนหน้า");
  const v = verdict(stats), { better, worse } = v;
  const focus = chooseFocus(now, base) ?? KEEP_GOING;
  const lead = (worse.length > better.length ? "สัปดาห์ที่ผ่านมาร่างกายล้ากว่าสัปดาห์ก่อนหน้า" : better.length > worse.length ? "สัปดาห์ที่ผ่านมาร่างกายดีขึ้น" : better.length ? `สัปดาห์ที่ผ่านมามีทั้งขึ้นและลง ${mixed(v)}` : "สัปดาห์ที่ผ่านมาทรงตัว") + ` ฟื้นตัวเฉลี่ย ${formatNumber(now.recovery ?? 0)}%`;
  const best = [...now.days].filter((d) => d.recovery !== null).sort((a, b) => b.recovery - a.recovery)[0];
  const sections = [
    {
      title: "การฟื้นตัวและการนอน",
      items: [
        zoneLine(now.zones),
        now.shortNights ? `นอนไม่ถึง 7 ชั่วโมง ${now.shortNights} จาก ${now.nights} คืน` : `นอนถึง 7 ชั่วโมงครบทั้ง ${now.nights} คืน`,
        ...now.bedSpread === null ? [] : [`เวลาเข้านอนแกว่งราว ${thaiDuration(now.bedSpread * MINUTE)}`],
        ...best?.night ? [`เช้าที่ดีที่สุดคือ${dayName(best.date)} ฟื้นตัว ${Math.round(best.recovery)}% หลังนอน ${thaiDuration(best.night.asleepMs)}`] : [],
        warningLine(days, from, to)
      ]
    },
    { title: "การเคลื่อนไหว", items: movementItems(now, 1) }
  ];
  return {
    level: better.length > worse.length || worse.length === 0 ? "good" : "info",
    title: name,
    body: `${lead} เรื่องเดียวที่ควรทำสัปดาห์นี้: ${focus.title}`,
    detail: { lead, stats, sections, focus }
  };
}
var dayName = (date) => "วัน" + ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"][weekdayOf(date)];
function findPatterns(days, all) {
  const out = [];
  const byDate = new Map(all.map((d) => [d.date, d]));
  const known = days.filter((d) => d.recovery !== null && d.night);
  const rec = (xs) => mean(xs.map((d) => d.recovery));
  const compareGroups = (a, b, say) => {
    if (a.length < 5 || b.length < 5 || Math.abs(rec(a) - rec(b)) < 5) return;
    out.push(say(formatNumber(rec(a)) + "%", formatNumber(rec(b)) + "%"));
  };
  compareGroups(
    known.filter((d) => d.night.asleepMs >= SLEEP_GOAL_MS),
    known.filter((d) => d.night.asleepMs < SLEEP_GOAL_MS),
    (a, b) => `คืนที่นอนถึง 7 ชั่วโมง เช้ามาฟื้นตัวเฉลี่ย ${a} คืนที่นอนน้อยกว่านั้นได้ ${b}`
  );
  if (known.length >= 10) {
    const mid = median(known.map((d) => d.night.bedMin));
    compareGroups(
      known.filter((d) => d.night.bedMin <= mid),
      known.filter((d) => d.night.bedMin > mid),
      (a, b) => `คืนที่เข้านอนก่อน ${thaiClock(mid)} ฟื้นตัวเฉลี่ย ${a} คืนที่ช้ากว่านั้นได้ ${b}`
    );
  }
  const afterStrain = (test) => known.filter((d) => {
    const s = byDate.get(addDays(d.date, -1))?.strain;
    return s != null && test(s);
  });
  compareGroups(
    afterStrain((s) => s < HEAVY_STRAIN),
    afterStrain((s) => s >= HEAVY_STRAIN),
    (a, b) => `เช้าหลังวันสบาย ๆ ฟื้นตัวเฉลี่ย ${a} เช้าหลังวันใช้แรงหนักได้ ${b}`
  );
  const free = known.filter((d) => [0, 6].includes(weekdayOf(d.date))).map((d) => d.night.bedMin);
  const work = known.filter((d) => ![0, 6].includes(weekdayOf(d.date))).map((d) => d.night.bedMin);
  if (free.length >= 4 && work.length >= 8 && median(free) - median(work) >= 45) {
    out.push(`คืนวันศุกร์และเสาร์เข้านอนช้ากว่าวันธรรมดาราว ${thaiDuration((median(free) - median(work)) * MINUTE)}`);
  }
  return out;
}
function monthlyReport(days, from) {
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
  const lead = !comparable ? `เดือนแรกที่มีข้อมูลครบ ฟื้นตัวเฉลี่ย ${formatNumber(now.recovery ?? 0)}% รอบหน้าจะเทียบให้เห็นแนวโน้ม` : better.length > worse.length ? `เดือน${thaiMonthName(from)}ภาพรวมดีขึ้นจากเดือนก่อนหน้า ${glue("เห็นชัดที่", thaiList(better))}` : worse.length > better.length ? `เดือน${thaiMonthName(from)}ภาพรวมล้ากว่าเดือนก่อนหน้า ${glue("เห็นชัดที่", thaiList(worse))}` : better.length ? `เดือน${thaiMonthName(from)}มีทั้งขึ้นและลง ${mixed(v)}` : `เดือน${thaiMonthName(from)}ภาพรวมทรงตัวเมื่อเทียบกับเดือนก่อนหน้า`;
  const chunks = [];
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
    ...oxygen ? [oxygen] : [],
    {
      title: "การฟื้นตัวและการนอน",
      items: [
        zoneLine(now.zones),
        `นอนไม่ถึง 7 ชั่วโมง ${now.shortNights} จาก ${now.nights} คืน`,
        ...top && low && top.r - low.r >= 5 ? [`ช่วงที่ดีที่สุด ${thaiRange(top.from, top.to)} (${formatNumber(top.r)}%) ช่วงที่ล้าที่สุด ${thaiRange(low.from, low.to)} (${formatNumber(low.r)}%)`] : [],
        warningLine(days, from, to)
      ]
    },
    { title: "การเคลื่อนไหว", items: movementItems(now, weeks) },
    ...patterns.length ? [{ title: "สิ่งที่ข้อมูลของคุณบอก", items: patterns }] : []
  ];
  return {
    level: !oxygen && (better.length > worse.length || worse.length === 0) ? "good" : "info",
    title: name,
    body: [lead, oxygen?.title, `เป้าเดือนนี้: ${focus.title}`].filter(Boolean).join(" "),
    detail: {
      lead,
      stats,
      sections,
      focus,
      ...patterns.length ? { note: "ตัวเลขเหล่านี้คือสิ่งที่เกิดพร้อมกัน ยังไม่ได้พิสูจน์ว่าอะไรเป็นสาเหตุ" } : {}
    }
  };
}

// supabase/functions/cheepjorn/lib/webpush.ts
var PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)push\.services\.mozilla\.com$/,
  /(^|\.)notify\.windows\.com$/
];
function isPushEndpoint(endpoint, extraHost) {
  try {
    const u = new URL(endpoint);
    if (extraHost && u.host === extraHost) return true;
    return u.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
}
var concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8));
}
var rawPublic = async (key) => new Uint8Array(await crypto.subtle.exportKey("raw", key));
async function createPushKeys() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return {
    publicKey: toBase64Url(await rawPublic(pair.publicKey)),
    privateJwk: await crypto.subtle.exportKey("jwk", pair.privateKey)
  };
}
async function encryptPayload(sub, text, opt = {}) {
  const phonePublic = fromBase64Url(sub.p256dh);
  const authSecret = fromBase64Url(sub.auth);
  const salt = opt.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const sender = opt.sender ?? await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const senderPublic = await rawPublic(sender.publicKey);
  const phoneKey = await crypto.subtle.importKey("raw", phonePublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: phoneKey }, sender.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(bytes("WebPush: info\0"), phonePublic, senderPublic), 32);
  const cek = await hkdf(salt, ikm, bytes("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, bytes("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(bytes(text), new Uint8Array([2])))
  );
  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, 4096);
  return concat(salt, recordSize, new Uint8Array([senderPublic.length]), senderPublic, sealed);
}
async function senderToken(endpoint, keys, contact, now) {
  const part = (o) => toBase64Url(bytes(JSON.stringify(o)));
  const unsigned = part({ typ: "JWT", alg: "ES256" }) + "." + part({ aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1e3) + 12 * 3600, sub: contact });
  const key = await crypto.subtle.importKey("jwk", keys.privateJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, bytes(unsigned)));
  return unsigned + "." + toBase64Url(sig);
}
async function sendPush(sub, payload, keys, opt) {
  const res = await opt.fetch(sub.endpoint, {
    method: "POST",
    headers: {
      "Authorization": `vapid t=${await senderToken(sub.endpoint, keys, opt.contact, opt.now)}, k=${keys.publicKey}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "86400",
      "Urgency": opt.urgent ? "high" : "normal"
    },
    body: await encryptPayload(sub, JSON.stringify(payload))
  });
  await res.body?.cancel();
  return { ok: res.ok, gone: res.status === 404 || res.status === 410, status: res.status };
}

// supabase/functions/cheepjorn/lib/whoop.ts
var SCOPES = [
  "offline",
  // lets the app renew its access without asking again
  "read:recovery",
  "read:cycles",
  "read:sleep",
  "read:workout"
  // only what the analysis uses: no name, email, height or weight
];
var ReconnectNeeded = class extends Error {
};
var WhoopUnavailable = class extends Error {
};
var Whoop = class {
  constructor(d) {
    this.d = d;
  }
  d;
  authorizeUrl(clientId, redirectUri, state) {
    const q = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: SCOPES.join(" "),
      state
    });
    return `${this.d.base}/oauth/oauth2/auth?${q}`;
  }
  async askForToken(fields) {
    let res;
    try {
      res = await this.d.fetch(`${this.d.base}/oauth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
        body: new URLSearchParams(fields).toString()
      });
    } catch {
      throw new WhoopUnavailable("token request failed");
    }
    if (res.ok) return { status: res.status, token: await res.json() };
    await res.body?.cancel();
    return { status: res.status, token: null };
  }
  expiry = (t) => new Date(this.d.now().getTime() + t.expires_in * 1e3);
  /** Trades the one-time code from WHOOP's consent page for tokens. */
  async exchange(code, redirectUri) {
    const { sql } = this.d;
    const [a] = await sql`select client_id, client_secret from cheepjorn.whoop_account`;
    const { token, status } = await this.askForToken({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: a.client_id,
      client_secret: a.client_secret
    });
    if (!token?.refresh_token) {
      if (status >= 500) throw new WhoopUnavailable(`token exchange answered ${status}`);
      return false;
    }
    await sql`
      update cheepjorn.whoop_account set
        access_token = ${token.access_token}, refresh_token = ${token.refresh_token}, token_expires_at = ${this.expiry(token)},
        status = 'connected', connected_at = ${this.d.now()}, last_error = null`;
    return true;
  }
  /**
   * A valid access token. WHOOP replaces both tokens at every renewal and the old pair stops working,
   * so two renewals at once would break the connection. Locking the row makes them take turns.
   */
  async accessToken(rejected) {
    const { sql } = this.d;
    const fresh = (a) => typeof a.access_token === "string" && a.access_token !== rejected && a.token_expires_at instanceof Date && a.token_expires_at.getTime() > this.d.now().getTime() + MINUTE;
    const [seen] = await sql`select status, access_token, token_expires_at from cheepjorn.whoop_account`;
    if (seen.status !== "connected") throw new ReconnectNeeded("not connected");
    if (fresh(seen)) return seen.access_token;
    const token = await sql.begin(async (tx) => {
      const [a] = await tx`select * from cheepjorn.whoop_account for update`;
      if (a.status !== "connected") return null;
      if (fresh(a)) return a.access_token;
      const { status, token: token2 } = await this.askForToken({
        grant_type: "refresh_token",
        refresh_token: a.refresh_token,
        scope: "offline",
        client_id: a.client_id,
        client_secret: a.client_secret
      });
      if (token2) {
        await tx`
          update cheepjorn.whoop_account set
            access_token = ${token2.access_token}, refresh_token = ${token2.refresh_token ?? a.refresh_token},
            token_expires_at = ${this.expiry(token2)}, last_error = null`;
        return token2.access_token;
      }
      if (status === 429 || status >= 500) throw new WhoopUnavailable(`token renewal answered ${status}`);
      await tx`
        update cheepjorn.whoop_account set status = 'reauth', access_token = null, refresh_token = null, last_error = 'renewal refused'`;
      return null;
    });
    if (!token) throw new ReconnectNeeded("renewal refused");
    return token;
  }
  /** Reads one resource. Returns null when WHOOP says it does not exist. */
  async get(path, params = {}) {
    const q = new URLSearchParams(params).toString();
    const url = `${this.d.base}/developer/v2${path}${q ? "?" + q : ""}`;
    let rejected;
    for (let attempt = 1; ; attempt++) {
      const token = await this.accessToken(rejected);
      let res;
      try {
        res = await this.d.fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
      } catch {
        if (attempt >= 3) throw new WhoopUnavailable("request failed");
        await this.d.sleep(500 * attempt);
        continue;
      }
      if (res.ok) return await res.json();
      await res.body?.cancel();
      if (res.status === 404) return null;
      if (res.status === 401 && !rejected) {
        rejected = token;
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        await this.d.sql`update cheepjorn.whoop_account set status = 'reauth', last_error = ${`read refused (${res.status})`}`;
        throw new ReconnectNeeded("read refused");
      }
      if (attempt >= 3) throw new WhoopUnavailable(`${path} answered ${res.status}`);
      const wait = res.status === 429 ? Math.min(Number(res.headers.get("X-RateLimit-Reset")) || 5, 30) * 1e3 : 500 * attempt;
      await this.d.sleep(wait);
    }
  }
  /** Reads every page of a list between two moments. */
  async list(path, from, to) {
    const out = [];
    let next;
    do {
      const params = { limit: "25", start: from.toISOString() };
      if (to) params.end = to.toISOString();
      if (next) params.nextToken = next;
      const page = await this.get(path, params);
      out.push(...page?.records ?? []);
      next = page?.next_token || void 0;
    } while (next);
    return out;
  }
  async revoke() {
    try {
      const token = await this.accessToken();
      const res = await this.d.fetch(`${this.d.base}/developer/v2/user/access`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` }
      });
      await res.body?.cancel();
    } catch {
    }
    await this.d.sql`
      update cheepjorn.whoop_account set status = 'none', access_token = null, refresh_token = null,
        token_expires_at = null, whoop_user_id = null, backfill_done = false, last_sync_at = null, last_cycle_at = null`;
  }
};
async function isFromWhoop(req, body, clientSecret) {
  const signature = req.get("X-WHOOP-Signature");
  const timestamp = req.get("X-WHOOP-Signature-Timestamp");
  if (!signature || !timestamp) return false;
  return safeEqual(await hmacSha256Base64(clientSecret, timestamp + body), signature);
}
var cycleRow = (c) => ({
  id: c.id,
  start_at: c.start,
  end_at: c.end ?? null,
  tz_offset: c.timezone_offset,
  score_state: c.score_state,
  strain: c.score?.strain ?? null,
  kilojoule: c.score?.kilojoule ?? null,
  avg_hr: c.score?.average_heart_rate ?? null,
  max_hr: c.score?.max_heart_rate ?? null,
  steps: c.step_count ?? null,
  updated_at: c.updated_at
});
var sleepRow = (s) => {
  const st = s.score?.stage_summary, need2 = s.score?.sleep_needed;
  return {
    id: s.id,
    cycle_id: s.cycle_id,
    start_at: s.start,
    end_at: s.end,
    tz_offset: s.timezone_offset,
    nap: s.nap,
    score_state: s.score_state,
    in_bed_ms: st?.total_in_bed_time_milli ?? null,
    awake_ms: st?.total_awake_time_milli ?? null,
    no_data_ms: st?.total_no_data_time_milli ?? null,
    light_ms: st?.total_light_sleep_time_milli ?? null,
    deep_ms: st?.total_slow_wave_sleep_time_milli ?? null,
    rem_ms: st?.total_rem_sleep_time_milli ?? null,
    sleep_cycles: st?.sleep_cycle_count ?? null,
    disturbances: st?.disturbance_count ?? null,
    need_base_ms: need2?.baseline_milli ?? null,
    need_debt_ms: need2?.need_from_sleep_debt_milli ?? null,
    need_strain_ms: need2?.need_from_recent_strain_milli ?? null,
    need_nap_ms: need2?.need_from_recent_nap_milli ?? null,
    resp_rate: s.score?.respiratory_rate ?? null,
    performance: s.score?.sleep_performance_percentage ?? null,
    consistency: s.score?.sleep_consistency_percentage ?? null,
    efficiency: s.score?.sleep_efficiency_percentage ?? null,
    updated_at: s.updated_at
  };
};
var recoveryRow = (r) => ({
  cycle_id: r.cycle_id,
  sleep_id: r.sleep_id,
  score_state: r.score_state,
  calibrating: r.score?.user_calibrating ?? false,
  score: r.score?.recovery_score ?? null,
  rhr: r.score?.resting_heart_rate ?? null,
  hrv: r.score?.hrv_rmssd_milli ?? null,
  spo2: r.score?.spo2_percentage ?? null,
  skin_temp: r.score?.skin_temp_celsius ?? null,
  created_at: r.created_at,
  updated_at: r.updated_at
});
var workoutRow = (sql, w) => {
  const z = w.score?.zone_durations;
  return {
    id: w.id,
    start_at: w.start,
    end_at: w.end,
    tz_offset: w.timezone_offset,
    sport: w.sport_name,
    score_state: w.score_state,
    strain: w.score?.strain ?? null,
    avg_hr: w.score?.average_heart_rate ?? null,
    max_hr: w.score?.max_heart_rate ?? null,
    kilojoule: w.score?.kilojoule ?? null,
    distance_m: w.score?.distance_meter ?? null,
    zone_ms: z ? sql.json([z.zone_zero_milli, z.zone_one_milli, z.zone_two_milli, z.zone_three_milli, z.zone_four_milli, z.zone_five_milli]) : null,
    updated_at: w.updated_at
  };
};

// supabase/functions/cheepjorn/lib/service.ts
var DEFAULT_SETTINGS = { alert: true, daily: true, weekly: true, monthly: true };
var HISTORY_DAYS = 180;
var RECHECK_EVERY = 3 * HOUR;
var RECHECK_SPAN = 4 * DAY;
var EXPECT_NIGHT = { from: 4, to: 15 };
var COOLDOWN_DAYS = { "short-sleep": 7 };
var COOLDOWN_DEFAULT = 3;
var NO_DATA_HOUR = 11;
var WEEKLY_HOUR = 9;
var MONTHLY_HOUR = 10;
var WAIT_UNTIL = 12;
var Service = class {
  constructor(d) {
    this.d = d;
    this.whoop = new Whoop({ sql: d.sql, fetch: d.fetch, now: d.now, sleep: d.sleep, base: d.whoopBase });
  }
  d;
  whoop;
  // -------------------------------------------------------------- bringing data in
  async syncBetween(from, to) {
    const { sql } = this.d;
    const w = this.whoop;
    const cycles = await w.list("/cycle", from, to);
    await this.rememberMember(cycles[0]?.user_id);
    await upsert(sql, "cycle", "id", cycles.map(cycleRow));
    await upsert(sql, "sleep", "id", (await w.list("/activity/sleep", from, to)).map(sleepRow));
    await upsert(sql, "recovery", "cycle_id", (await w.list("/recovery", from, to)).map(recoveryRow));
    await upsert(sql, "workout", "id", (await w.list("/activity/workout", from, to)).map((x) => workoutRow(sql, x)));
    await sql`update cheepjorn.whoop_account set last_sync_at = ${this.d.now()}, last_cycle_at = ${this.d.now()}, last_error = null`;
  }
  /** Live updates name the member they are about. Every record does too, so the app never has to ask for the profile. */
  async rememberMember(id) {
    if (id) await this.d.sql`update cheepjorn.whoop_account set whoop_user_id = ${id} where whoop_user_id is distinct from ${id}`;
  }
  /** First connection: load the last six months, then write the reports that are already possible. */
  async backfill() {
    const now = this.d.now();
    await this.syncBetween(new Date(now.getTime() - HISTORY_DAYS * DAY));
    await this.d.sql`update cheepjorn.whoop_account set backfill_done = true`;
    await this.review({ quiet: true });
  }
  /** Strain and steps change all day long, and WHOOP sends no live update for them. */
  async refreshToday() {
    const from = new Date(this.d.now().getTime() - 2 * DAY);
    await upsert(this.d.sql, "cycle", "id", (await this.whoop.list("/cycle", from)).map(cycleRow));
    await this.d.sql`update cheepjorn.whoop_account set last_cycle_at = ${this.d.now()}`;
  }
  /** WHOOP's live updates say what changed, not the new values, so fetch exactly that record. */
  async applyEvent(e) {
    const { sql } = this.d;
    const [subject, action] = e.type.split(".");
    if (action === "deleted") {
      if (subject === "workout") await sql`delete from cheepjorn.workout where id = ${e.id}`;
      if (subject === "sleep") await sql`delete from cheepjorn.sleep where id = ${e.id}`;
      if (subject === "recovery") await sql`delete from cheepjorn.recovery where sleep_id = ${e.id}`;
      return;
    }
    if (subject === "workout") {
      const w = await this.whoop.get(`/activity/workout/${e.id}`);
      if (w) await upsert(sql, "workout", "id", [workoutRow(sql, w)]);
    }
    if (subject === "sleep" || subject === "recovery") {
      const s = await this.whoop.get(`/activity/sleep/${e.id}`);
      if (!s) return;
      await upsert(sql, "sleep", "id", [sleepRow(s)]);
      const r = await this.whoop.get(`/cycle/${s.cycle_id}/recovery`);
      if (r) await upsert(sql, "recovery", "cycle_id", [recoveryRow(r)]);
    }
    await this.refreshToday();
  }
  async handleEvent(e) {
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
  async timezone() {
    const [o] = await this.d.sql`select timezone from cheepjorn.owner`;
    return o.timezone;
  }
  async loadDays(span = HISTORY_DAYS + 20) {
    const { sql } = this.d;
    const since = new Date(this.d.now().getTime() - span * DAY);
    const cycles = await sql`select * from cheepjorn.cycle where start_at >= ${since} order by start_at`;
    const sleeps = await sql`select * from cheepjorn.sleep where start_at >= ${since} order by start_at`;
    const recoveries = await sql`select * from cheepjorn.recovery where created_at >= ${since}`;
    const workouts = await sql`select * from cheepjorn.workout where start_at >= ${since} order by start_at`;
    return buildDays({ cycles, sleeps, recoveries, workouts });
  }
  /** Looks at the newest data and writes whatever is due. Safe to call at any time, as often as you like. */
  async review(opt = {}) {
    const tz = await this.timezone();
    const now = zonedParts(this.d.now(), tz);
    const days = await this.loadDays();
    const today = days.find((d) => d.date === now.date);
    if (today?.recovery != null) {
      const findings = findProblems(days, today);
      const morning = findings.filter((f) => f.rule !== "overload");
      const daily = await this.save({ kind: "daily", key: `daily:${today.date}`, date: today.date, ...dailyReport(days, today, morning) });
      if (daily.isNew && !opt.quiet) await this.notify(daily.id);
      for (const f of findings) {
        if (await this.recentlySaid(f.rule, f.level, today.date)) continue;
        const saved = await this.save({
          kind: "alert",
          rule: f.rule,
          key: `alert:${f.rule}:${today.date}`,
          date: today.date,
          level: f.level,
          title: f.title,
          body: f.body,
          detail: { lead: f.body, stats: [], evidence: f.evidence, steps: f.actions, note: f.note }
        });
        if (saved.isNew && !opt.quiet && (f.level === "urgent" || !daily.isNew)) await this.notify(saved.id);
      }
    }
    await this.periodReports(days, now, opt.quiet ?? false);
  }
  async periodReports(days, now, quiet) {
    if (days.length === 0) return;
    const awake = days.at(-1).date >= now.date || now.hour >= WAIT_UNTIL;
    const write = async (kind, from, to, hour, ringDays, report) => {
      const key = `${kind}:${from}`;
      if (!days.some((d) => d.date >= from && d.date < to)) return;
      const due = quiet || awake && (now.date > to || now.hour >= hour);
      if (!due && !await this.exists(key)) return;
      const saved = await this.save({ kind, key, date: from, ...report() });
      if (saved.isNew && !quiet && daysBetween(to, now.date) <= ringDays) await this.notify(saved.id);
    };
    const monday = addDays(now.date, -((weekdayOf(now.date) + 6) % 7)), lastWeek = addDays(monday, -7);
    await write("weekly", lastWeek, monday, WEEKLY_HOUR, 1, () => weeklyReport(days, lastWeek));
    const thisMonth = monthStart(now.date), lastMonth = previousMonthStart(now.date);
    await write("monthly", lastMonth, thisMonth, MONTHLY_HOUR, 2, () => monthlyReport(days, lastMonth));
  }
  // -------------------------------------------------------------- writing messages
  async exists(key) {
    return (await this.d.sql`select 1 from cheepjorn.message where dedupe_key = ${key}`).length > 0;
  }
  /** Urgent findings are always said again. */
  async recentlySaid(rule, level, date) {
    if (level === "urgent") return false;
    const [last] = await this.d.sql`
      select to_char(for_date, 'YYYY-MM-DD') as d from cheepjorn.message
      where kind = 'alert' and rule = ${rule} and for_date < ${date} order by for_date desc limit 1`;
    return last !== void 0 && daysBetween(last.d, date) < (COOLDOWN_DAYS[rule] ?? COOLDOWN_DEFAULT);
  }
  /** Stores a message once. If WHOOP later corrects the numbers, the text is refreshed without a second notification. */
  async save(m) {
    const { sql } = this.d;
    const [row] = await sql`
      insert into cheepjorn.message (kind, rule, dedupe_key, level, title, body, detail, for_date, created_at, updated_at)
      values (${m.kind}, ${m.rule ?? null}, ${m.key}, ${m.level}, ${m.title}, ${m.body}, ${sql.json(m.detail)}, ${m.date}, ${this.d.now()}, ${this.d.now()})
      on conflict (dedupe_key) do update set
        level = excluded.level, title = excluded.title, body = excluded.body, detail = excluded.detail, updated_at = excluded.updated_at
      returning id, (xmax = 0) as is_new`;
    return { id: row.id, isNew: row.is_new };
  }
  async tellReconnect() {
    const { date } = zonedParts(this.d.now(), await this.timezone());
    const saved = await this.save({
      kind: "system",
      key: `reconnect:${date}`,
      date,
      level: "watch",
      title: "ต้องเชื่อม WHOOP ใหม่",
      body: "WHOOP ยกเลิกสิทธิ์อ่านข้อมูล เปิดแอปแล้วกดเชื่อม WHOOP อีกครั้ง ข้อมูลเดิมยังอยู่ครบ",
      detail: { lead: "WHOOP ยกเลิกสิทธิ์อ่านข้อมูลของแอปนี้ ข้อมูลเดิมยังอยู่ครบ", stats: [], steps: ["ไปที่หน้าตั้งค่า", "กดเชื่อม WHOOP แล้วกดอนุญาต"] }
    });
    if (saved.isNew) await this.notify(saved.id);
  }
  // -------------------------------------------------------------- notifications
  async pushKeys() {
    const { sql } = this.d;
    const [row] = await sql`select value from cheepjorn.secret where name = 'push_keys'`;
    if (row) return JSON.parse(row.value);
    await sql`insert into cheepjorn.secret (name, value) values ('push_keys', ${JSON.stringify(await createPushKeys())}) on conflict (name) do nothing`;
    const [saved] = await sql`select value from cheepjorn.secret where name = 'push_keys'`;
    return JSON.parse(saved.value);
  }
  async settings() {
    const [o] = await this.d.sql`select settings from cheepjorn.owner`;
    return { ...DEFAULT_SETTINGS, ...o.settings };
  }
  async notify(id) {
    const { sql } = this.d;
    const [m] = await sql`select id, kind, level, title, body, dedupe_key from cheepjorn.message where id = ${id}`;
    if (!m) return;
    const settings = await this.settings();
    if (m.kind !== "system" && m.level !== "urgent" && !settings[m.kind]) return;
    const delivered = await this.push({ title: m.title, body: m.body, tag: m.dedupe_key, open: `#/m/${m.id}` }, m.level === "urgent");
    if (delivered) await sql`update cheepjorn.message set pushed_at = ${this.d.now()} where id = ${id}`;
  }
  /** Sends to every device that asked for notifications. Returns how many accepted. */
  async push(payload, urgent = false) {
    const { sql } = this.d;
    const devices = await sql`select endpoint, p256dh, auth from cheepjorn.push_subscription`;
    if (devices.length === 0) return 0;
    const keys = await this.pushKeys();
    const [o] = await sql`select app_url from cheepjorn.owner`;
    let delivered = 0;
    for (const dev of devices) {
      try {
        const r = await sendPush(dev, payload, keys, {
          contact: o.app_url ?? this.d.publicBase,
          urgent,
          now: this.d.now(),
          fetch: this.d.fetch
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
  async tick() {
    const { sql } = this.d;
    const now = this.d.now();
    const did = [];
    await sql`delete from cheepjorn.session where expires_at < ${now}`;
    await sql`delete from cheepjorn.oauth_state where created_at < ${new Date(now.getTime() - 15 * MINUTE)}`;
    await sql`delete from cheepjorn.webhook_event where received_at < ${new Date(now.getTime() - 30 * DAY)}`;
    const [a] = await sql`select status, backfill_done, last_sync_at from cheepjorn.whoop_account`;
    if (a.status !== "connected") return { did };
    try {
      if (!a.backfill_done) {
        await this.backfill();
        did.push("backfill");
        return { did };
      }
      const stuck = await sql`
        select trace_id, type, object_id from cheepjorn.webhook_event
        where processed_at is null and attempts <= 5 and (attempts > 0 or received_at < ${new Date(now.getTime() - 2 * MINUTE)})
        order by received_at limit 10`;
      for (const e of stuck) {
        await this.handleEvent({ trace_id: e.trace_id, type: e.type, id: e.object_id });
        did.push(`retry ${e.type}`);
      }
      if (!a.last_sync_at || now.getTime() - a.last_sync_at.getTime() >= RECHECK_EVERY || await this.nightIsDue()) {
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
  async nightIsDue() {
    const { date, hour } = zonedParts(this.d.now(), await this.timezone());
    if (hour < EXPECT_NIGHT.from || hour >= EXPECT_NIGHT.to) return false;
    return !(await this.loadDays(3)).some((d) => d.date === date && d.recovery !== null);
  }
  /** One gentle nudge when last night is missing. Silent if yesterday was missing too, so it never nags. */
  async remindIfNoData() {
    const now = zonedParts(this.d.now(), await this.timezone());
    if (now.hour < NO_DATA_HOUR || now.hour >= 20) return;
    const days = await this.loadDays(20);
    const wakes = days.flatMap((d) => d.night ? [d.night.wakeMin] : []);
    if (wakes.length && now.hour * 60 + now.minute < median(wakes) + 240) return;
    const has = (date) => days.some((d) => d.date === date && d.recovery !== null);
    if (has(now.date) || !has(addDays(now.date, -1))) return;
    const saved = await this.save({
      kind: "system",
      key: `nodata:${now.date}`,
      date: now.date,
      level: "info",
      title: "ยังไม่มีข้อมูลเมื่อคืน",
      body: "เปิดแอป WHOOP ให้ซิงก์ และเช็กว่าสายรัดมีแบตเตอรี่",
      detail: { lead: "ยังไม่ได้รับข้อมูลการนอนเมื่อคืนจาก WHOOP", stats: [], steps: ["เปิดแอป WHOOP บนมือถือให้ซิงก์", "เช็กว่าสายรัดมีแบตเตอรี่และใส่ตอนนอน"] }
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
        status: a.status,
        hasKeys: a.has_keys,
        ready: a.backfill_done,
        lastSync: a.last_sync_at,
        lastCycle: a.last_cycle_at,
        trouble: a.last_error !== null
      },
      ...describe(days, now.date),
      messages
    };
  }
};
function describe(days, today) {
  const day = days.findLast((d) => d.recovery !== null || d.night !== null) ?? null;
  const byDate = new Map(days.map((d) => [d.date, d]));
  const first = days[0]?.date ?? today, end = days.length && days.at(-1).date > today ? days.at(-1).date : today;
  const series = (days.length ? Array.from({ length: daysBetween(first, end) + 1 }, (_, i) => addDays(first, i)) : []).map((date) => {
    const d = byDate.get(date);
    return {
      date,
      recovery: d?.recovery ?? null,
      rhr: d?.rhr ?? null,
      hrv: d?.hrv ?? null,
      resp: d?.respRate ?? null,
      spo2: d?.spo2 ?? null,
      temp: d?.skinTemp ?? null,
      sleepH: d?.night ? d.night.asleepMs / HOUR : null,
      needH: d?.night?.needMs ? d.night.needMs / HOUR : null,
      bed: d?.night?.bedMin ?? null,
      wake: d?.night?.wakeMin ?? null,
      strain: d?.strain ?? null,
      steps: d?.steps ?? null
    };
  });
  if (!day) return { day: null, series };
  const findings = findProblems(days, day);
  const brief = dailyReport(days, day, findings);
  const current = days.at(-1);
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
        asleepMs: day.night.asleepMs,
        needMs: day.night.needMs,
        bedMin: day.night.bedMin,
        wakeMin: day.night.wakeMin,
        deepMs: day.night.deepMs,
        remMs: day.night.remMs,
        napMs: day.napMs
      },
      bedtime: tonightBedtime(days, day),
      strain: current.strain,
      steps: current.steps,
      workouts: current.workouts
    },
    series
  };
}
var message = (err) => err instanceof Error ? err.message : String(err);

// supabase/functions/cheepjorn/lib/app.ts
var SESSION_LIFE = 180 * DAY;
var MAX_BODY = 64 * 1024;
var MIN_PASSCODE = 8;
var Problem = class extends Error {
  constructor(status, code, text) {
    super(text);
    this.status = status;
    this.code = code;
  }
  status;
  code;
};
function createApp(d) {
  const { sql } = d;
  const service = new Service(d);
  const redirectUri = `${d.publicBase}/oauth/callback`;
  const webhookUrl = `${d.publicBase}/webhook`;
  const text = (c, name, max = 4e3) => {
    const v = c.body[name];
    if (typeof v !== "string" || v.length === 0 || v.length > max) throw new Problem(400, "bad_input", "ข้อมูลที่ส่งมาไม่ครบ ลองใหม่อีกครั้ง");
    return v;
  };
  async function startSession(c) {
    const token = randomToken();
    await sql`
      insert into cheepjorn.session (token_hash, user_agent, created_at, last_seen_at, expires_at)
      values (${await sha256Hex(token)}, ${c.req.headers.get("user-agent")?.slice(0, 200) ?? null}, ${d.now()}, ${d.now()},
              ${new Date(d.now().getTime() + SESSION_LIFE)})`;
    return { token };
  }
  async function guarded(check, wrong) {
    const [o] = await sql`select failed_logins, locked_until from cheepjorn.owner`;
    if (o.locked_until && o.locked_until.getTime() > d.now().getTime()) {
      const minutes = Math.ceil((o.locked_until.getTime() - d.now().getTime()) / MINUTE);
      throw new Problem(429, "locked", `ใส่รหัสผิดหลายครั้ง ลองใหม่ได้ในอีก ${minutes} นาที`);
    }
    const result = await check();
    if (result !== null) {
      await sql`update cheepjorn.owner set failed_logins = 0, locked_until = null`;
      return result;
    }
    const [n] = await sql`update cheepjorn.owner set failed_logins = failed_logins + 1 returning failed_logins`;
    const misses = n.failed_logins;
    if (misses >= 5) {
      const wait = Math.min(15 * MINUTE * 2 ** (misses - 5), DAY);
      await sql`update cheepjorn.owner set locked_until = ${new Date(d.now().getTime() + wait)}`;
    }
    throw new Problem(401, "wrong", wrong);
  }
  const passcodeIsRight = (pass) => async () => {
    const [o] = await sql`select passcode_hash from cheepjorn.owner`;
    return o.passcode_hash && await verifyPasscode(pass, o.passcode_hash) ? true : null;
  };
  const open = {
    "GET /status": async () => {
      const [o] = await sql`select claimed_at is not null as claimed from cheepjorn.owner`;
      return { app: "cheepjorn", claimed: o.claimed };
    },
    /** First visit: whoever holds the one-time setup code becomes the owner. */
    "POST /claim": async (c) => {
      const pass = text(c, "passcode", 200), code = text(c, "code", 200), appUrl = text(c, "app_url", 500);
      if (pass.length < MIN_PASSCODE) throw new Problem(400, "short", `รหัสผ่านต้องยาวอย่างน้อย ${MIN_PASSCODE} ตัว`);
      const app2 = new URL(appUrl);
      if (app2.protocol !== "https:" && app2.hostname !== "localhost" && app2.hostname !== "127.0.0.1") {
        throw new Problem(400, "bad_input", "ที่อยู่แอปต้องเป็น https");
      }
      const codeHash = await sha256Hex(code);
      await guarded(async () => {
        const [o] = await sql`select setup_code_hash, claimed_at from cheepjorn.owner`;
        if (o.claimed_at) throw new Problem(409, "claimed", "แอปนี้ตั้งเจ้าของแล้ว ใช้รหัสผ่านเข้าสู่ระบบได้เลย");
        return o.setup_code_hash && safeEqual(codeHash, o.setup_code_hash) ? true : null;
      }, "รหัสตั้งค่าไม่ถูกต้อง");
      const hash = await hashPasscode(pass);
      const [won] = await sql`
        update cheepjorn.owner set passcode_hash = ${hash}, setup_code_hash = null, claimed_at = ${d.now()}, app_url = ${app2.origin + app2.pathname}
        where claimed_at is null and setup_code_hash = ${codeHash} returning 1 as ok`;
      if (!won) throw new Problem(409, "claimed", "แอปนี้ตั้งเจ้าของแล้ว ใช้รหัสผ่านเข้าสู่ระบบได้เลย");
      await sql`
        insert into cheepjorn.secret (name, value) values ('function_url', ${d.publicBase}), ('cron_key', ${randomToken()})
        on conflict (name) do update set value = excluded.value`;
      await service.pushKeys();
      return startSession(c);
    },
    "POST /login": async (c) => {
      await guarded(passcodeIsRight(text(c, "passcode", 200)), "รหัสผ่านไม่ถูกต้อง");
      return startSession(c);
    }
  };
  const owner = {
    "POST /logout": async (c) => {
      await sql`delete from cheepjorn.session where token_hash = ${c.tokenHash}`;
      return { ok: true };
    },
    "GET /dashboard": async () => {
      const [a] = await sql`select status, backfill_done, last_cycle_at from cheepjorn.whoop_account`;
      const stale = a.status === "connected" && a.backfill_done && (!a.last_cycle_at || d.now().getTime() - a.last_cycle_at.getTime() > 5 * MINUTE);
      if (stale) d.background(service.refreshToday().catch((e) => d.log("refresh failed", { reason: message(e) })));
      return { ...await service.dashboard(), refreshing: stale };
    },
    "GET /setup": async () => {
      const [a] = await sql`select client_id, client_secret is not null as has_secret, status from cheepjorn.whoop_account`;
      const [n] = await sql`select count(*)::int as n from cheepjorn.push_subscription`;
      return {
        redirectUrl: redirectUri,
        webhookUrl,
        clientId: a.client_id ? "…" + a.client_id.slice(-4) : null,
        hasSecret: a.has_secret,
        whoop: a.status,
        pushKey: (await service.pushKeys()).publicKey,
        devices: n.n,
        settings: await service.settings()
      };
    },
    "POST /whoop/keys": async (c) => {
      const id = text(c, "client_id", 200).trim(), secret = text(c, "client_secret", 300).trim();
      if (/\s/.test(id + secret) || id.length < 8 || secret.length < 16) {
        throw new Problem(400, "bad_keys", "รหัสไม่ครบ คัดลอกจากหน้า WHOOP มาวางใหม่ทั้งสองช่อง");
      }
      await sql`update cheepjorn.whoop_account set client_id = ${id}, client_secret = ${secret}`;
      return { ok: true };
    },
    "POST /whoop/connect": async () => {
      const [a] = await sql`select client_id, client_secret from cheepjorn.whoop_account`;
      if (!a.client_id || !a.client_secret) throw new Problem(400, "no_keys", "ยังไม่ได้ใส่รหัสจาก WHOOP");
      const state = randomCode(8, "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789");
      await sql`insert into cheepjorn.oauth_state (state, created_at) values (${state}, ${d.now()})`;
      return { url: service.whoop.authorizeUrl(a.client_id, redirectUri, state) };
    },
    "POST /whoop/disconnect": async () => {
      await service.whoop.revoke();
      return { ok: true };
    },
    "POST /whoop/sync": async () => {
      await service.syncBetween(new Date(d.now().getTime() - 7 * DAY));
      await service.review();
      return { ok: true };
    },
    "POST /settings": async (c) => {
      const next = {};
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        if (typeof c.body[k] === "boolean") next[k] = c.body[k];
      }
      await sql`update cheepjorn.owner set settings = settings || ${sql.json(next)}`;
      return service.settings();
    },
    "POST /push/subscribe": async (c) => {
      const endpoint = text(c, "endpoint", 1e3), p256dh = text(c, "p256dh", 200), auth = text(c, "auth", 100);
      if (!isPushEndpoint(endpoint, d.pushTestHost)) throw new Problem(400, "bad_push", "เบราว์เซอร์นี้ใช้ระบบแจ้งเตือนที่ไม่รองรับ");
      await sql`
        insert into cheepjorn.push_subscription (endpoint, p256dh, auth, user_agent, created_at)
        values (${endpoint}, ${p256dh}, ${auth}, ${c.req.headers.get("user-agent")?.slice(0, 200) ?? null}, ${d.now()})
        on conflict (endpoint) do update set p256dh = excluded.p256dh, auth = excluded.auth, failures = 0`;
      return { ok: true };
    },
    "POST /push/unsubscribe": async (c) => {
      await sql`delete from cheepjorn.push_subscription where endpoint = ${text(c, "endpoint", 1e3)}`;
      return { ok: true };
    },
    "POST /push/test": async () => {
      const delivered = await service.push({
        title: "แจ้งเตือนใช้งานได้แล้ว",
        body: "จากนี้ชีพจรจะส่งสรุปเช้าและเตือนเมื่อค่าผิดจากปกติของคุณ",
        tag: "test",
        open: "#/"
      });
      if (!delivered) throw new Problem(502, "push_failed", "ส่งแจ้งเตือนไม่สำเร็จ ปิดแล้วเปิดแจ้งเตือนใหม่อีกครั้ง");
      return { delivered };
    },
    "POST /messages/read": async (c) => {
      const id = c.body.id;
      if (typeof id === "number") await sql`update cheepjorn.message set read_at = ${d.now()} where id = ${id} and read_at is null`;
      else await sql`update cheepjorn.message set read_at = ${d.now()} where read_at is null`;
      return { ok: true };
    },
    /** Everything the app knows, in one file. Tokens and passwords are not included. */
    "GET /export": async () => ({
      exported_at: d.now(),
      cycles: await sql`select * from cheepjorn.cycle order by start_at`,
      sleeps: await sql`select * from cheepjorn.sleep order by start_at`,
      recoveries: await sql`select * from cheepjorn.recovery order by created_at`,
      workouts: await sql`select * from cheepjorn.workout order by start_at`,
      messages: await sql`select kind, level, title, body, detail, for_date, created_at from cheepjorn.message order by created_at`
    }),
    "POST /wipe": async (c) => {
      await guarded(passcodeIsRight(text(c, "passcode", 200)), "รหัสผ่านไม่ถูกต้อง");
      await service.whoop.revoke();
      await sql`truncate cheepjorn.cycle, cheepjorn.sleep, cheepjorn.recovery, cheepjorn.workout, cheepjorn.message, cheepjorn.webhook_event`;
      return { ok: true };
    }
  };
  async function oauthCallback(url) {
    const [o] = await sql`select app_url from cheepjorn.owner`;
    const back = (result) => new Response(null, { status: 302, headers: { Location: `${o.app_url ?? "about:blank"}#/whoop/${result}`, "Cache-Control": "no-store" } });
    const state = url.searchParams.get("state") ?? "", code = url.searchParams.get("code");
    const [known] = await sql`
      delete from cheepjorn.oauth_state where state = ${state} and created_at > ${new Date(d.now().getTime() - 15 * MINUTE)} returning 1 as ok`;
    if (!known) return back("expired");
    if (!code) return back("denied");
    try {
      if (!await service.whoop.exchange(code, redirectUri)) return back("refused");
    } catch (err) {
      d.log("connect failed", { reason: message(err) });
      return back("unavailable");
    }
    d.background(service.backfill().catch((e) => d.log("backfill failed", { reason: message(e) })));
    return back("connected");
  }
  async function webhook(req, raw) {
    const [a] = await sql`select client_secret, whoop_user_id, status from cheepjorn.whoop_account`;
    if (!a.client_secret || !await isFromWhoop(req.headers, raw, a.client_secret)) return json({ error: "signature" }, 401);
    const e = JSON.parse(raw);
    if (a.status !== "connected" || e.user_id !== a.whoop_user_id) return json({ ok: true, ignored: true });
    const fresh = await sql`
      insert into cheepjorn.webhook_event (trace_id, type, object_id, received_at)
      values (${e.trace_id}, ${e.type}, ${String(e.id)}, ${d.now()}) on conflict (trace_id) do nothing returning 1 as ok`;
    if (fresh.length) d.background(service.handleEvent({ trace_id: e.trace_id, type: e.type, id: String(e.id) }));
    return json({ ok: true });
  }
  async function tick(req) {
    const [k] = await sql`select value from cheepjorn.secret where name = 'cron_key'`;
    if (!k || !safeEqual(req.headers.get("x-cron-key") ?? "", k.value)) return json({ error: "key" }, 401);
    return json(await service.tick());
  }
  const SAFE_HEADERS = {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
  };
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...SAFE_HEADERS } });
  let appOrigin = null;
  async function allowedOrigin() {
    if (!appOrigin || appOrigin.until < d.now().getTime()) {
      const [o] = await sql`select app_url from cheepjorn.owner`;
      appOrigin = { value: o.app_url ? new URL(o.app_url).origin : null, until: d.now().getTime() + MINUTE };
    }
    return appOrigin.value;
  }
  async function withCors(req, res) {
    const origin = req.headers.get("origin");
    if (!origin) return res;
    const allowed = await allowedOrigin();
    if (allowed !== null && allowed !== origin) return res;
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Vary", "Origin");
    res.headers.set("Access-Control-Allow-Headers", "authorization, content-type");
    res.headers.set("Access-Control-Allow-Methods", "GET, POST");
    res.headers.set("Access-Control-Max-Age", "3600");
    return res;
  }
  async function signedIn(req) {
    const token = /^Bearer (\S{20,200})$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!token) return null;
    const hash = await sha256Hex(token);
    const [s] = await sql`select last_seen_at from cheepjorn.session where token_hash = ${hash} and expires_at > ${d.now()}`;
    if (!s) return null;
    if (d.now().getTime() - s.last_seen_at.getTime() > HOUR) {
      await sql`update cheepjorn.session set last_seen_at = ${d.now()}, expires_at = ${new Date(d.now().getTime() + SESSION_LIFE)} where token_hash = ${hash}`;
    }
    return hash;
  }
  async function route(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^(\/functions\/v1)?\/cheepjorn(?=\/|$)/, "").replace(/\/+$/, "") || "/status";
    if (req.method === "OPTIONS") return new Response(null, { status: 204 });
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return json({ error: "too_large" }, 413);
    const raw = req.method === "POST" ? await req.text() : "";
    if (raw.length > MAX_BODY) return json({ error: "too_large" }, 413);
    const name = `${req.method} ${path}`;
    if (name === "GET /oauth/callback") return oauthCallback(url);
    if (name === "POST /webhook") return webhook(req, raw);
    if (name === "POST /tick") return tick(req);
    let body = {};
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed;
    }
    if (open[name]) return json(await open[name]({ req, url, body, tokenHash: null }));
    if (!owner[name]) return json({ error: "not_found" }, 404);
    const tokenHash = await signedIn(req);
    if (!tokenHash) return json({ error: "signed_out", message: "เข้าสู่ระบบอีกครั้ง" }, 401);
    return json(await owner[name]({ req, url, body, tokenHash }));
  }
  return async (req) => {
    let res;
    try {
      res = await route(req);
    } catch (err) {
      if (err instanceof Problem) res = json({ error: err.code, message: err.message }, err.status);
      else if (err instanceof ReconnectNeeded) res = json({ error: "reconnect", message: "ต้องเชื่อม WHOOP ใหม่" }, 409);
      else if (err instanceof WhoopUnavailable) res = json({ error: "whoop_down", message: "WHOOP ยังไม่ตอบ ลองใหม่อีกครั้งในไม่กี่นาที" }, 503);
      else if (err instanceof SyntaxError || err instanceof TypeError && /URL/.test(err.message)) res = json({ error: "bad_input", message: "ข้อมูลที่ส่งมาไม่ถูกต้อง" }, 400);
      else {
        d.log("unexpected", { reason: message(err) });
        res = json({ error: "server", message: "ระบบขัดข้อง ลองใหม่อีกครั้ง" }, 500);
      }
    }
    return withCors(req, res);
  };
}

// supabase/functions/cheepjorn/index.ts
var need = (name) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`missing ${name}`);
  return value;
};
var app = createApp({
  sql: createSql(need("SUPABASE_DB_URL")),
  fetch: (input, init) => fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(2e4) }),
  now: () => /* @__PURE__ */ new Date(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  background: (work) => {
    if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work);
  },
  log: (message2, detail) => console.log(JSON.stringify({ message: message2, detail })),
  whoopBase: "https://api.prod.whoop.com",
  publicBase: `${need("SUPABASE_URL")}/functions/v1/cheepjorn`
});
Deno.serve(app);
