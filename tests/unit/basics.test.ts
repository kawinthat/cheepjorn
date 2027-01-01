import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import {
  bytes, fromBase64Url, hashPasscode, hmacSha256Base64, randomCode, randomToken, safeEqual, sha256Hex, toBase64Url, verifyPasscode,
} from "../../supabase/functions/cheepjorn/lib/crypto.ts";
import { encryptPayload, isPushEndpoint } from "../../supabase/functions/cheepjorn/lib/webpush.ts";
import * as t from "../../supabase/functions/cheepjorn/lib/thai.ts";

Deno.test("passcode: right one opens, wrong one doesn't, and the hash differs every time", async () => {
  const a = await hashPasscode("รหัสลับ 123", 1000), b = await hashPasscode("รหัสลับ 123", 1000);
  assertNotEquals(a, b);
  assert(await verifyPasscode("รหัสลับ 123", a));
  assert(!(await verifyPasscode("รหัสลับ 124", a)));
  assert(!(await verifyPasscode("x", "")));
  assert(!(await verifyPasscode("x", "md5$1$a$b")));
  assertEquals((await hashPasscode("long enough")).split("$")[1], "600000");
});

Deno.test("signatures and codes", async () => {
  // Published HMAC-SHA256 example
  assertEquals(await hmacSha256Base64("key", "The quick brown fox jumps over the lazy dog"), "97yD9DBThCSxMpjmqm+xQ+9NWaFJRhdZl0edvC0aPNg=");
  assertEquals(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  assert(safeEqual("same", "same"));
  assert(!safeEqual("same", "samf"));
  assert(!safeEqual("same", "same "));
  assertEquals(randomCode(8, "AB").length, 8);
  assert(/^[AB]{8}$/.test(randomCode(8, "AB")));
  assertEquals(new Set(Array.from({ length: 200 }, () => randomToken())).size, 200);
});

Deno.test("push encryption matches the worked example in RFC 8291", async () => {
  const pub = fromBase64Url("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
  const jwk = { kty: "EC", crv: "P-256", x: toBase64Url(pub.slice(1, 33)), y: toBase64Url(pub.slice(33)) };
  const alg = { name: "ECDH", namedCurve: "P-256" };
  const sender = {
    publicKey: await crypto.subtle.importKey("jwk", jwk, alg, true, []),
    privateKey: await crypto.subtle.importKey("jwk", { ...jwk, d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" }, alg, false, ["deriveBits"]),
  };
  const sealed = await encryptPayload(
    {
      endpoint: "",
      p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
    },
    "When I grow up, I want to be a watermelon",
    { salt: fromBase64Url("DGv6ra1nlYgDCS1FRnbzlw"), sender },
  );
  assertEquals(
    toBase64Url(sealed),
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
  );
});

Deno.test("only real push services are accepted", () => {
  for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/x", "https://updates.push.services.mozilla.com/x", "https://sg2p.notify.windows.com/x"]) {
    assert(isPushEndpoint(ok), ok);
  }
  for (const bad of ["http://fcm.googleapis.com/x", "https://169.254.169.254/latest", "https://push.apple.com.evil.test/x", "https://evilpush.apple.com.test", "nonsense"]) {
    assert(!isPushEndpoint(bad), bad);
  }
});

Deno.test("Thai dates, times and durations", () => {
  assertEquals(t.thaiDay("2026-12-31"), "พฤ. 31 ธ.ค.");
  assertEquals(t.thaiMonth("2026-12-01"), "ธันวาคม 2569");
  assertEquals(t.thaiRange("2026-12-21", "2026-12-27"), "21–27 ธ.ค.");
  assertEquals(t.thaiRange("2026-12-28", "2027-01-03"), "28 ธ.ค. – 3 ม.ค.");
  assertEquals(t.thaiWeekday("2026-12-31"), "พฤหัสบดี");
  assertEquals(t.thaiDuration(6 * t.HOUR + 40 * t.MINUTE), "6 ชม. 40 นาที");
  assertEquals(t.thaiDuration(7 * t.HOUR), "7 ชม.");
  assertEquals(t.thaiDuration(25 * t.MINUTE), "25 นาที");
  assertEquals(t.thaiClock(-75), "22:45 น.");
  assertEquals(t.thaiClock(75), "01:15 น.");
  assertEquals(t.offsetMinutes("-05:30"), -330);
  assertEquals(t.offsetMinutes("Z"), 0);
  assertEquals(t.signed(-3.2, 1), "−3.2");
  assertEquals(t.signed(0.04, 1), "0");
  assertEquals(t.addDays("2026-02-28", 1), "2026-03-01");
  assertEquals(t.previousMonthStart("2027-01-15"), "2026-12-01");
  assertEquals(t.zonedParts(new Date("2026-12-31T17:30:00Z"), "Asia/Bangkok"), { date: "2027-01-01", hour: 0, minute: 30, weekday: 5 });
  assertEquals(bytes("ก").length, 3);
});

Deno.test("lists read like Thai, with a space only around Latin words", () => {
  assertEquals(t.thaiList(["การนอน"]), "การนอน");
  assertEquals(t.thaiList(["การฟื้นตัว", "การนอน"]), "การฟื้นตัวและการนอน");
  assertEquals(t.thaiList(["ชีพจรขณะพัก", "HRV"]), "ชีพจรขณะพักและ HRV");
  assertEquals(t.thaiList(["HRV", "ชีพจรขณะพัก"]), "HRV และชีพจรขณะพัก");
  assertEquals(t.thaiList(["การฟื้นตัว", "การนอน", "HRV"]), "การฟื้นตัว การนอน และ HRV");
  assertEquals(t.glue("HRV", "ออกนอกช่วงปกติ"), "HRV ออกนอกช่วงปกติ");
  assertEquals(t.thaiList([]), "");
});
