// 배송 요금표: 읽기와 무게로 요금 찾기 (DOM과 분리된 순수 함수)

// Node 테스트용: 브라우저에서는 shipping-data.js가 먼저 로드되어 있다
if (typeof DEFAULT_SHIP_TABLES === "undefined" && typeof require === "function") {
  globalThis.DEFAULT_SHIP_TABLES = require("./shipping-data.js").DEFAULT_SHIP_TABLES;
}

/**
 * 배대지 사이트에서 복사한 요금표 글을 읽는다.
 * 숫자로 시작하는 줄만 쓰고(머리글 줄은 건너뜀), "무게 요금1 요금2 ..." 순서로 본다. 쉼표는 무시한다.
 * @param {string} text
 * @returns {{rows: {kg: number, fees: number[]}[], colCount: number, errors: {line: number, text: string}[]}}
 */
function parseRateTable(text) {
  const rows = [];
  const errors = [];
  (text || "").split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!/^\d+(\.\d+)?(\s|$)/.test(line)) return; // 머리글·빈 줄
    const nums = line.split(/[\s\t]+/).map((t) => Number(t.replace(/,/g, "")));
    if (nums.length < 2 || nums.some((n) => !Number.isFinite(n))) {
      errors.push({ line: i + 1, text: line });
      return;
    }
    rows.push({ kg: nums[0], fees: nums.slice(1) });
  });
  rows.sort((a, b) => a.kg - b.kg);
  const colCount = rows.length ? Math.min(...rows.map((r) => r.fees.length)) : 0;
  return { rows, colCount, errors };
}

/**
 * 무게(kg)에 맞는 요금을 찾는다. 표의 무게 단위(예: 0.5kg)로 올려서 그 이상인 첫 줄의 요금.
 * @param {{kg:number, fees:number[]}[]} rows
 * @param {number} kg 실제 무게 (또는 부피무게 중 큰 값)
 * @param {number} col 요금 종류 (0부터)
 */
function lookupShipping(rows, kg, col) {
  const w = Number(kg);
  if (!(w > 0)) return { ok: false, error: "무게를 입력하세요" };
  if (!rows.length) return { ok: false, error: "요금표가 비어 있습니다" };
  const row = rows.find((r) => r.kg >= w - 1e-9);
  if (!row) return { ok: false, error: `요금표 최대 무게(${rows[rows.length - 1].kg}kg)를 넘습니다 — 배송비를 직접 입력하세요` };
  const fee = row.fees[col];
  if (!Number.isFinite(fee)) return { ok: false, error: "요금 종류를 확인하세요" };
  return { ok: true, fee, billedKg: row.kg };
}

/**
 * 요금을 매길 무게: 실무게와 부피무게 중 큰 값 (배대지 요금 정책)
 * 부피무게 = 가로 × 세로 × 높이(cm) ÷ 나눗수 (훗타운 해상: 5000)
 * @param {number} actualKg 실무게 (없으면 0)
 * @param {{w:number,l:number,h:number}} dims 가로·세로·높이 cm (하나라도 없으면 부피무게 없음)
 * @param {number} divisor 부피무게 나눗수 (없거나 0이면 부피무게를 쓰지 않음)
 * @returns {{kg: number, actualKg: number, volumeKg: number|null, by: "actual"|"volume"|null}}
 */
function billableWeight(actualKg, dims, divisor) {
  const actual = Number(actualKg) > 0 ? Number(actualKg) : 0;
  const { w, l, h } = dims || {};
  const hasDims = [w, l, h].every((v) => Number(v) > 0);
  const volumeKg = hasDims && Number(divisor) > 0 ? (Number(w) * Number(l) * Number(h)) / Number(divisor) : null;
  if (volumeKg != null && volumeKg > actual) return { kg: volumeKg, actualKg: actual, volumeKg, by: "volume" };
  return { kg: actual, actualKg: actual, volumeKg, by: actual > 0 ? "actual" : null };
}

/** 요금 종류 이름: 기본 표는 정해진 이름, 붙여 넣은 표는 열 개수에 따라 */
function rateColumns(table, colCount) {
  if (Array.isArray(table.columns) && table.columns.length >= colCount) return table.columns.slice(0, colCount);
  if (colCount === 4) return ["일반 · 기본", "일반 · 할인", "빠른 · 기본", "빠른 · 할인"];
  if (colCount === 2) return ["기본", "할인"];
  return Array.from({ length: colCount }, (_, i) => `요금 ${i + 1}`);
}

if (typeof module !== "undefined") module.exports = { parseRateTable, lookupShipping, billableWeight, rateColumns, DEFAULT_SHIP_TABLES };
