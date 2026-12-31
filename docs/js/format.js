// Dates and numbers for display. Mirrors the server's wording.

const DAYS = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];
const MONTHS = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];

const utc = (date) => new Date(date + "T00:00:00Z");
export const shortDate = (date) => `${utc(date).getUTCDate()} ${MONTHS[utc(date).getUTCMonth()]}`;
export const dayDate = (date) => `${DAYS[utc(date).getUTCDay()]} ${shortDate(date)}`;
export const num = (x, digits = 0) =>
  x === null || x === undefined ? "–" : x.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export function duration(ms) {
  const total = Math.round(ms / 60000), hours = Math.floor(total / 60), minutes = total % 60;
  if (!hours) return `${minutes} นาที`;
  return minutes ? `${hours} ชม. ${minutes} นาที` : `${hours} ชม.`;
}
export const clock = (min) => {
  const t = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

const SPORTS = {
  walking: "เดิน", running: "วิ่ง", cycling: "ปั่นจักรยาน", weightlifting: "เวทเทรนนิง", weightlifting_msk: "เวทเทรนนิง", powerlifting: "พาวเวอร์ลิฟติง",
  functional_fitness: "ฟังก์ชันนัลฟิตเนส", hiit: "HIIT", yoga: "โยคะ", pilates: "พิลาทิส", swimming: "ว่ายน้ำ", badminton: "แบดมินตัน", tennis: "เทนนิส",
  soccer: "ฟุตบอล", basketball: "บาสเกตบอล", golf: "กอล์ฟ", boxing: "ชกมวย", kickboxing: "คิกบ็อกซิง", muay_thai: "มวยไทย", elliptical: "เดินวงรี",
  stairmaster: "เดินขึ้นบันได", hiking: "เดินป่า", rowing: "กรรเชียงบก", stretching: "ยืดเหยียด", dance: "เต้น", padel: "พาเดล", pickleball: "พิกเคิลบอล",
};
export const sport = (name) => SPORTS[String(name).toLowerCase().replace(/[\s-]+/g, "_")] ?? String(name).replaceAll("_", " ");
