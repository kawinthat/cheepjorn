// Copies the app into a folder that can be shown as a stand-alone sample page, with no server behind it.
//   deno run -A scripts/build-preview.ts <empty folder>

const out = Deno.args[0];
if (!out) {
  console.error("give a folder to write to");
  Deno.exit(1);
}
const docs = new URL("../docs/", import.meta.url);
const FILES = [
  "styles.css", "demo.json", "privacy.html", "fonts/anuphan-thai.woff2", "fonts/anuphan-latin.woff2", "icons/icon-192.png",
  ...["account", "api", "app", "charts", "config", "dom", "format", "views"].map((n) => `js/${n}.js`),
];
for (const f of FILES) {
  await Deno.mkdir(`${out}/${f}`.replace(/\/[^/]*$/, ""), { recursive: true });
  await Deno.copyFile(new URL(f, docs), `${out}/${f}`);
}

// The sample never talks to a server, whatever address the real app uses.
await Deno.writeTextFile(`${out}/js/config.js`, `// Empty on purpose: this copy only shows sample data.\nexport const API = "";\n`);

const about = "ตัวอย่างแอปชีพจร แอปมือถือที่อ่านผลจากสายรัดข้อมือ WHOOP แล้วสรุปสุขภาพทุกเช้า รายสัปดาห์ และรายเดือน ทุกตัวเลขในหน้านี้เป็นข้อมูลตัวอย่าง " +
  "สลับดูเช้าปกติกับเช้าที่มีแจ้งเตือน และเปิดดูแนวโน้ม รายงาน กับตั้งค่าได้ หน้าตาสีขาวตัวอักษรกรมท่า ใช้สีเฉพาะเมื่อร่างกายมีสัญญาณ (health dashboard, recovery and sleep tracker)";
let html = await Deno.readTextFile(new URL("index.html", docs));
const drop = (re: RegExp) => {
  if (!re.test(html)) throw new Error(`index.html changed: ${re}`);
  html = html.replace(re, "");
};
drop(/ *<meta http-equiv="Content-Security-Policy"[^\n]*\n/);
drop(/ *<link rel="manifest"[^\n]*\n/);
drop(/ *<link rel="apple-touch-icon"[^\n]*\n/);
drop(/ *<meta name="apple-mobile-web-app-title"[^\n]*\n/);
drop(/ *<meta name="description"[^\n]*\n/);
html = html.replace("<title>ชีพจร</title>", `<title>ตัวอย่างแอปชีพจร</title>\n  <meta name="claude:search" content="${about}">`);
await Deno.writeTextFile(`${out}/index.html`, html);
console.log(`${FILES.length + 1} files in ${out}, description ${about.length} characters`);
