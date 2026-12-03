// 계산·용어집·요금표·응답 파싱 단위 테스트 (브라우저 없이 Node로 실행)
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { calcPrice, calcCustoms, calcSplit, MARGIN_DEFAULTS } = require(`${R}/margin.js`);
// PRD 예시 값은 배대지→국내 배송비 8,000원 기준 (기본값은 이제 빈칸 = 0)
const D = { ...MARGIN_DEFAULTS, forwarderFee: 8000 };
const g = require(`${R}/glossary.js`);
const sh = require(`${R}/shipping.js`);

let fails = 0;
const ok = (cond, msg, info) => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"} ${msg}${info === undefined ? "" : " " + JSON.stringify(info)}`);
};

// ---------- 마진 (PRD 4단계 완료 기준) ----------
console.log("=== 마진 계산 ===");
ok(MARGIN_DEFAULTS.forwarderFee === 0, "배대지→국내 배송비 기본값은 비어 있음 (0)");
let r = calcPrice(168, D);
ok(r.totalCost === 40760 && r.salePrice === 50500 && r.fee === 1768 && r.profit === 7972 && (r.marginRate * 100).toFixed(1) === "15.8",
  "PRD 기준: ¥168 → 40,760 / 50,500 / 1,768 / 7,972 / 15.8%");
ok(!calcPrice(168, { ...D, feeRate: 90, marginRate: 10 }).ok, "수수료율 + 마진율 100% 이상 → 오류");
r = calcPrice(168, { ...D, cardFeeRate: 1.5 });
ok(r.cardFee === 491 && r.totalCost === 41251, "카드 수수료 1.5% → 491원 추가", r.totalCost);
r = calcPrice(168, D, 48000);
ok(r.salePrice === 48000 && r.fee === 1680 && r.profit === 5560 && r.belowTarget, "판매가 직접 48,000 → 마진 11.6%, 목표 미달(빨강)");
ok(calcPrice(100, { ...D, rate: 100, forwarderFee: 0, feeRate: 0, marginRate: 20 }).salePrice === 12500, "올림 단위 배수면 그대로 (12,500)");

// ---------- 관부가세 ----------
console.log("=== 관부가세 ===");
ok(!calcPrice(168, D).customs.ok, "달러 환율 없으면 관부가세 계산 안 함 (PRD 값 유지)");
ok(calcPrice(168, { ...D, usdRate: 1400 }).customs.dutyFree, "¥168 = $23.4 → 면세");
r = calcPrice(1200, { ...D, usdRate: 1400 });
ok(r.customs.taxBase === 242000 && r.customs.duty === 19360 && r.customs.vat === 26136 && r.totalCost === 287496,
  "¥1200 = $167 → 과세가격 242,000, 관세 8% 19,360, 부가세 26,136", r.customs);
ok(calcPrice(1200, { ...D, usdRate: 1400, customsOn: 0 }).totalCost === 242000, "관부가세 끄면 총원가에서 빠짐");
ok(calcCustoms(1076.9 * 195, 0, { customsRate: 8, usdRate: 1400, dutyFreeUsd: 150 }).dutyFree, "면세 한도 경계 ($149.997 → 면세)");

console.log("=== 공동구매 ===");
let sp = calcSplit(42000, 10, D);
ok(sp.ok && sp.perCost === 4200 && sp.perPrice === 5500 && sp.perFee === 193 && sp.perProfit === 1107, "42,000원 ÷ 10개 → 1개 4,200원, 추천 5,500원, 순이익 1,107원", sp);
ok(calcSplit(10000, 3, D).perCost === 3333, "나누어떨어지지 않으면 원 단위 반올림 (3,333)");
ok(!calcSplit(10000, 0, D).ok && !calcSplit(10000, 2.5, D).ok, "개수 0·소수 → 오류");
ok(!calcSplit(0, 3, D).ok, "총 금액 0 → 오류");
ok(calcSplit(10000, 2, { ...D, feeRate: 90, marginRate: 10 }).perPrice === null, "수수료율 + 마진율 100% 이상 → 개당 원가만");
sp = calcSplit(42000, 10, D, 6000);
ok(sp.isOverride && sp.perPrice === 6000 && sp.recommendedPrice === 5500 && sp.perFee === 210 && sp.perProfit === 1590, "개당 판매가 직접 입력 6,000원 → 수수료 210원, 순이익 1,590원 (추천가 5,500원은 그대로)", sp);
ok(calcSplit(10000, 2, { ...D, feeRate: 90, marginRate: 10 }, 9000).perProfit === 9000 - 8100 - 5000, "추천가를 못 구해도 직접 입력한 판매가로 계산");

// ---------- 용어집 ----------
console.log("=== 용어집 ===");
const parsed = g.parseGlossary(g.DEFAULT_GLOSSARY_TEXT);
ok(parsed.errors.length === 0 && parsed.duplicates.length === 0, "기본 용어집: 형식 오류·중복 원문 없음", { entries: parsed.entries.length });
for (const [src, exp] of [
  ["隐藏款", "히든 상품"],
  ["大隐藏 小隐藏 隐藏", "대히든 소히든 히든"],
  ["🍑下单 🐟出", "🍑(타오바오)下单 🐟(시엔위)出"],
  ["BJD娃 abjdx All In", "BJD(구체관절인형)娃 abjdx 올인 구성"],
  ["自出 全新未拆封 包邮", "본인 소장품 판매 새 상품 미개봉 배송비 포함"],
  ["收：bjd娃头", "구매：BJD(구체관절인형) 인형 헤드"],
  ["收到货了 收藏 收纳", "收到货了 收藏 收纳"],
  ["出娃衣 出设定集 收谷子", "인형 옷 판매 설정집 판매 굿즈 구매"],
  ["皮肤很好 正装香水", "皮肤很好 正装香水"],
  ["OP不错 JSK", "OP不错 JSK(점퍼 스커트)"],
  ["周边 游戏周边", "굿즈 게임 굿즈"],
]) {
  const out = g.applyGlossary(src);
  ok(out === exp, `${src} → ${out}`, out === exp ? undefined : { expected: exp });
}
const found = g.findGlossaryTerms("皮肤 出娃衣");
ok(found.some((t) => t.noteOnly && t.matched === "皮肤") && found.some((t) => t.matched === "出娃衣"), "[설명만]·조합 용어도 용어 설명에 나옴");
const prompt = g.glossaryPromptSection();
ok(prompt.includes("- 出~ → ~ 판매") && prompt.includes("참고 뜻") && !prompt.includes("wá quān"), "Claude 프롬프트: 조합 규칙·참고 뜻 포함, 병음 제외", { length: prompt.length });
const merged = g.mergeDefaultGlossary("隐藏 : 시크릿");
ok(merged.text.startsWith("隐藏 : 시크릿") && !/^隐藏 : 히든/m.test(merged.text), "기본 용어 합치기: 내 뜻 유지, 없는 것만 추가", { added: merged.added });
const later = g.parseGlossary(g.DEFAULT_GLOSSARY_TEXT + "\n现货 : 즉시배송");
g.setGlossary(later.entries);
ok(g.applyGlossary("现货") === "즉시배송" && later.duplicates.length === 1, "같은 원문은 아래 줄이 우선 + 겹침 알림");
g.setGlossary(parsed.entries);

// ---------- 배송 요금표 ----------
console.log("=== 배송 요금표 ===");
const table = sh.DEFAULT_SHIP_TABLES[0];
const rows = sh.parseRateTable(table.text).rows;
ok(rows.length === 500 && rows.every((row, i) => Math.abs(row.kg - 0.5 * (i + 1)) < 1e-9), "훗타운 해상: 0.5~250kg 500줄, 빠짐 없음");
ok(rows.every((row, i) => !i || row.fees.every((f, j) => f >= rows[i - 1].fees[j])), "무게가 늘수록 요금이 줄지 않음");
ok(rows.every((row) => row.fees[1] < row.fees[0] && row.fees[3] < row.fees[2] && row.fees[2] < row.fees[0]), "나의 배송비 < 기본, 빠른 < 일반");
ok(sh.lookupShipping(rows, 1.2, 1).fee === 14351 && sh.lookupShipping(rows, 2.2, 0).billedKg === 2.5, "1.2kg → 1.5kg 14,351원, 2.2kg → 2.5kg");
ok(!sh.lookupShipping(rows, 250.1, 1).ok, "250kg 초과 → 안내");
const bw = sh.billableWeight(1.2, { w: 30, l: 20, h: 15 }, table.volumeDivisor);
ok(bw.by === "volume" && Math.abs(bw.kg - 1.8) < 1e-9, "부피무게 30×20×15÷5000 = 1.8kg");
// 실제 해상 영수증(2026-09): 실무게 구간으로 청구됨
ok(sh.lookupShipping(rows, 6.3, 2).fee === 20578 && sh.lookupShipping(rows, 1.2, 0).fee === 14795, "영수증 재현: 6.3kg 빠른·기본 20,578원(실제 21,121) / 1.2kg 일반·기본 14,795원(실제 14,844)");
ok(sh.parseRateTable("무게 요금\n0.5\t9,000\t8,500\n1.0  10,000  9,500\n").colCount === 2, "다른 배대지 표(2열) 붙여넣기");

// ---------- Claude 응답 파싱 · 무료 방식 (llm.js, free-ocr.js) ----------
console.log("=== 번역 응답 처리 ===");
const ctx = {
  console: { log() {}, error() {}, warn() {} },
  AbortSignal,
  self: {},
  Translator: {
    availability: async (o) => (o.sourceLanguage === "zh-Hant" && ctx.__noHant ? "unavailable" : "available"),
    create: async (o) => ({ translate: async (s) => (o.sourceLanguage === "zh-Hant" ? `[번체]${s}` : `[번역]${s}`) }),
  },
  fetch: async () => ({ ok: true, json: async () => ({ lines: ["隐藏款 半168", "🍑下单", "M 52cm"], ocr: true }) }),
};
ctx.self = ctx;
vm.createContext(ctx);
for (const f of ["glossary-data.js", "glossary.js", "llm.js", "free-ocr.js"]) {
  vm.runInContext(fs.readFileSync(`${R}/${f}`, "utf8").replace(/if \(typeof (module|DEFAULT_GLOSSARY_TEXT)[\s\S]*?\n\}\n?/g, ""), ctx, { filename: f });
}
vm.runInContext("globalThis.__t = { parseTranslation, translateImageFree, translateZhToKo, applyGlossary, LlmError, fixRmbPrice, extractPrices };", ctx);
const t = ctx.__t;
const pr = t.parseTranslation('```json\n{"lines":[{"src":"价格","ko":"가격"}],"prices_yuan":[{"label":"본품","value":168}]}\n```');
ok(pr.prices_yuan[0].value === 168, "Claude 응답: 코드블록 표시 제거 후 파싱");
let fmtErr = null;
try {
  t.parseTranslation("죄송합니다");
} catch (e) {
  fmtErr = e;
}
ok(fmtErr?.kind === "FORMAT" && fmtErr.message === "형식 오류", "JSON이 아니면 '형식 오류'");
const free = await t.translateImageFree("x", "http://127.0.0.1:8765");
ok(free.lines[0].src === "隐藏款 ¥168" && free.lines[0].ko === "히든 상품 ¥168" && free.prices_yuan[0].value === 168,
  "무료 방식: ¥ 오인식 보정 → 용어집으로 중국어가 다 바뀌면 번역기 안 부름 → 가격 추출", free.lines[0]);
ok(free.lines[1].ko === "🍑(타오바오) [번역]下单" && free.lines[2].ko === "M 52cm", "이모티콘 뜻 붙이기 (뜻은 번역기에 안 보냄), 한자 없는 줄은 그대로", free.lines[1].ko);
const seg = await t.translateZhToKo(["特六娃头，很新", "出特六", "特六娃衣"]);
ok(seg[0] === "특육(1/6사이즈) 인형 헤드 [번역]，很新" && seg[1] === "특육(1/6사이즈) 판매" && seg[2] === "특육(1/6사이즈) 인형 옷",
  "용어집으로 바꾼 한국어는 번역기에 안 넣음 (1/6 세이트 방지), 나머지 중국어만 번역", seg);
const nl = await t.translateZhToKo(["第一行\n\n  第二行\r\nabc"]);
ok(nl[0] === "[번역]第一行\n\n  [번역]第二行\r\nabc", "한 덩어리 안의 줄바꿈·들여쓰기는 그대로 두고 줄마다 번역", nl[0]);
ok(t.applyGlossary("特六 企划 款式 指路官号 隐藏") === "특육(1/6사이즈) 제작 예정 구성 공식계정 안내 히든", "새 용어 (特六·企划·款式·指路官号·隐藏)", t.applyGlossary("特六 企划 款式 指路官号 隐藏"));

// 번체로 읽힌 사진은 번체 번역기로, 번체 번역기가 없으면 일반 중국어로
ctx.fetch = async () => ({ ok: true, json: async () => ({ lines: ["喚名歸來"], script: "tra" }) });
const tra = await t.translateImageFree("x", "http://127.0.0.1:8765");
ok(tra.lines[0].ko === "[번체]喚名歸來", "OCR이 번체로 읽으면 번체(zh-Hant) 번역기 사용", tra.lines[0].ko);
ctx.__noHant = true;
vm.runInContext("for (const k in translatorPromises) delete translatorPromises[k];", ctx);
const tra2 = await t.translateImageFree("x", "http://127.0.0.1:8765");
ok(tra2.lines[0].ko === "[번역]喚名歸來", "번체 번역기를 못 쓰면 일반 중국어 번역기로", tra2.lines[0].ko);

// RMB 가격 OCR 오인식 보정 (명조체 숫자·단위)
const rmbCases = [
  ["随机单盒 99RNB", "随机单盒 99RMB"],
  ["三天后恢复109RVB/盒。", "三天后恢复109RMB/盒。"],
  ["端盒 G3ORNB", "端盒 630RMB"],
  ["ALLIN全套 G98RMB", "ALLIN全套 698RMB"],
  ["ALLIN全套", "ALLIN全套"],
  ["SALE RMB", "SALE RMB"],
  ["12.5 rmb", "12.5RMB"],
];
for (const [src, want] of rmbCases) ok(t.fixRmbPrice(src) === want, `RMB 보정: ${src} → ${want}`, t.fixRmbPrice(src));
const rp = t.extractPrices([{ src: "端盒 630RMB", ko: "엔드박스 630RMB" }, { src: "单盒 ¥99", ko: "단품 ¥99" }]);
ok(rp.length === 2 && rp[0].value === 630 && rp[0].label === "엔드박스" && rp[1].value === 99, "RMB 가격도 위안 가격으로 추출", rp);
ok(t.applyGlossary("随机单盒 明盒 端盒 原价 常规 ALLIN全套") === "랜덤 단품 지정 단품 엔드박스 정가 일반 올인 구성 풀세트", "블라인드박스 판매 용어", t.applyGlossary("随机单盒 明盒 端盒 原价 常规 ALLIN全套"));

console.log(fails ? `\n${fails}개 실패` : "\n모두 통과");
process.exitCode = fails ? 1 : 0;
