// 마진 계산: DOM과 분리된 순수 함수 (같은 입력이면 항상 같은 결과)

/** 마진 계산 설정 기본값 */
const MARGIN_DEFAULTS = {
  rate: 195, // 환율 (원/위안)
  cardFeeRate: 0, // 카드 수수료율 (%): 결제 금액((상품가 + 중국 내 배송비) × 환율)에 붙는 비율
  cnShipping: 0, // 중국 내 배송비 (위안)
  forwarderFee: 0, // 배대지 → 국내 배송비 (원) — 처음엔 비워 두고, 실무게를 넣으면 요금표에서 채운다
  otherCost: 0, // 기타 비용 (원)
  customsOn: 1, // 관부가세 예상액을 총원가에 넣을지 (1/0)
  customsRate: 8, // 관세율 (%) — 품목에 따라 다름, 사용자가 고칠 수 있음
  usdRate: 0, // 달러 환율 (원/달러) — 관세청 과세환율. 0이면 관부가세를 계산하지 않음
  dutyFreeUsd: 150, // 면세 한도 (달러, 물품가격 기준. 중국발 150, 미국발 특송 200)
  feeRate: 3.5, // 판매 사이트 수수료율 (%)
  marginRate: 15, // 목표 마진율 (%): 추천 판매가 계산과 빨간 글자 기준
  roundUnit: 500, // 판매가 올림 단위 (원)
};

/** 관부가세 품목 (관세율은 예상치 — 실제는 HS 코드·원산지·FTA에 따라 다름) */
const CUSTOMS_CATEGORIES = [
  { id: "toy", name: "인형·완구·피규어", rate: 8 },
  { id: "clothes", name: "의류", rate: 13 },
  { id: "shoes", name: "신발", rate: 13 },
  { id: "bag", name: "가방", rate: 8 },
  { id: "cosmetics", name: "화장품·향수", rate: 8 },
  { id: "etc", name: "기타", rate: 8 },
];
const VAT_RATE = 10; // 부가가치세 (%)

/**
 * 관부가세 예상액 (순수 함수)
 * - 면세 판단: 물품가격(상품가 + 중국 내 배송비, 달러)이 면세 한도 이하면 0원
 * - 넘으면 초과분이 아니라 전체에 부과: 과세가격 = 물품가격 + 배대지(국제) 배송비
 *   관세 = 과세가격 × 관세율, 부가세 = (과세가격 + 관세) × 10%
 * @param {number} goodsWon 물품가격 (원) = (상품가 + 중국 내 배송비) × 원/위안
 * @param {number} freightWon 배대지 → 국내 배송비 (원)
 * @param {{customsRate:number, usdRate:number, dutyFreeUsd:number}} s
 */
function calcCustoms(goodsWon, freightWon, s) {
  const usdRate = Number(s.usdRate);
  if (!(usdRate > 0)) return { ok: false, reason: "달러 환율이 없어 관부가세를 계산하지 않았습니다" };
  const goodsUsd = goodsWon / usdRate;
  const limit = Number(s.dutyFreeUsd);
  if (goodsUsd <= limit) return { ok: true, dutyFree: true, goodsUsd, duty: 0, vat: 0, total: 0 };
  const taxBase = goodsWon + freightWon;
  const duty = roundWon((taxBase * Number(s.customsRate)) / 100);
  const vat = roundWon(((taxBase + duty) * VAT_RATE) / 100);
  return { ok: true, dutyFree: false, goodsUsd, taxBase, duty, vat, total: duty + vat };
}

/** 부동소수점 오차(예: 1767.4999999)를 정리한 뒤 원 단위로 반올림 */
function roundWon(v) {
  return Math.round(Math.round(v * 1e6) / 1e6);
}

/**
 * 상품가(위안)와 설정으로 판매가와 마진을 계산한다.
 *
 * 결제 금액 = (상품가 + 중국 내 배송비) × 환율
 * 카드 수수료 = 결제 금액 × 카드 수수료율
 * 관부가세 = calcCustoms(결제 금액, 배대지 배송비) — 면세 한도 이하면 0, 달러 환율이 없거나 꺼 두면 넣지 않음
 * 총원가 = 결제 금액 + 카드 수수료 + 배대지→국내 배송비 + 기타 비용 + 관부가세
 * 추천 판매가 = 올림(총원가 ÷ (1 − 판매 수수료율 − 목표마진율), 올림 단위)
 * 판매가 = 직접 입력한 판매가가 있으면 그 값, 없으면 추천 판매가
 * 판매 수수료 = 판매가 × 판매 수수료율 (원 단위 반올림)
 * 순이익 = 판매가 − 판매 수수료 − 총원가
 * 실제 마진율 = 순이익 ÷ 판매가
 *
 * @param {number} yuan 상품가 (위안)
 * @param {Partial<typeof MARGIN_DEFAULTS>} settings
 * @param {number} [salePriceOverride] 사용자가 직접 정한 판매가 (원). 없으면 추천 판매가를 쓴다
 */
function calcPrice(yuan, settings, salePriceOverride) {
  const s = { ...MARGIN_DEFAULTS, ...settings };
  const keys = ["rate", "cardFeeRate", "cnShipping", "forwarderFee", "otherCost", "feeRate", "marginRate", "roundUnit", "customsOn", "customsRate", "usdRate", "dutyFreeUsd"];
  const v = Object.fromEntries(keys.map((k) => [k, Number(s[k])]));
  const y = Number(yuan);
  if (!Number.isFinite(y) || keys.some((k) => !Number.isFinite(v[k]))) return { ok: false, error: "숫자를 확인하세요" };
  if (y <= 0) return { ok: false, error: "상품가(위안)를 입력하세요" };
  if (keys.some((k) => v[k] < 0)) return { ok: false, error: "음수는 넣을 수 없습니다" };
  if (v.rate === 0) return { ok: false, error: "환율을 입력하세요" };

  const purchase = roundWon((y + v.cnShipping) * v.rate);
  const cardFee = roundWon((purchase * v.cardFeeRate) / 100);
  const customs = v.customsOn ? calcCustoms(purchase, roundWon(v.forwarderFee), v) : { ok: false, off: true };
  const customsTotal = customs.ok ? customs.total : 0;
  const totalCost = purchase + cardFee + roundWon(v.forwarderFee) + roundWon(v.otherCost) + customsTotal;

  const fee01 = v.feeRate / 100;
  const margin01 = v.marginRate / 100;
  let recommendedPrice = null;
  let warning = null;
  if (fee01 + margin01 >= 1) {
    warning = "수수료율 + 목표 마진율이 100% 이상이면 판매가를 계산할 수 없습니다";
  } else {
    const unit = v.roundUnit > 0 ? v.roundUnit : 1;
    // 오차로 50000.0000001처럼 되어 한 단위 더 올라가지 않게 아주 작은 값을 뺀다
    recommendedPrice = Math.ceil(totalCost / (1 - fee01 - margin01) / unit - 1e-9) * unit;
  }

  const override = Number(salePriceOverride);
  const hasOverride = salePriceOverride != null && salePriceOverride !== "" && Number.isFinite(override) && override > 0;
  if (!hasOverride && recommendedPrice == null) return { ok: false, error: warning };
  const salePrice = hasOverride ? roundWon(override) : recommendedPrice;

  const fee = roundWon((salePrice * v.feeRate) / 100);
  const profit = salePrice - fee - totalCost;
  const marginRate = profit / salePrice;
  return {
    ok: true,
    purchase,
    cardFee,
    customs,
    customsTotal,
    totalCost,
    recommendedPrice,
    salePrice,
    isOverride: hasOverride,
    fee,
    profit,
    marginRate,
    belowTarget: marginRate < margin01, // 목표 마진율보다 낮으면 빨간 글자
    warning,
  };
}

/**
 * 공동구매: 한 박스의 총 금액을 개수로 똑같이 나눈다.
 *
 * 개당 원가 = 총 금액 ÷ 개수 (원 단위 반올림)
 * 개당 추천 판매가 = 올림(개당 원가 ÷ (1 − 사이트 수수료율 − 목표마진율), 올림 단위)
 * 개당 판매가 = 직접 입력한 값이 있으면 그 값, 없으면 추천 판매가
 * 개당 사이트 수수료 = 개당 판매가 × 사이트 수수료율
 * 개당 순이익 = 개당 판매가 − 개당 사이트 수수료 − 개당 원가
 *
 * @param {number} total 나눌 총 금액 (원) — 보통 총원가
 * @param {number} count 나눌 개수
 * @param {Partial<typeof MARGIN_DEFAULTS>} settings 사이트 수수료율·목표 마진율·올림 단위
 * @param {number} [priceOverride] 사용자가 직접 정한 개당 판매가 (원)
 */
function calcSplit(total, count, settings, priceOverride) {
  const s = { ...MARGIN_DEFAULTS, ...settings };
  const t = Number(total);
  const n = Number(count);
  if (!Number.isFinite(t) || t <= 0) return { ok: false, error: "나눌 총 금액을 입력하세요" };
  if (!Number.isInteger(n) || n < 1) return { ok: false, error: "개수는 1 이상의 정수로 입력하세요" };
  const perCost = roundWon(t / n);
  const fee01 = Number(s.feeRate) / 100;
  const margin01 = Number(s.marginRate) / 100;
  let recommendedPrice = null;
  if (fee01 + margin01 < 1) {
    const unit = Number(s.roundUnit) > 0 ? Number(s.roundUnit) : 1;
    recommendedPrice = Math.ceil(perCost / (1 - fee01 - margin01) / unit - 1e-9) * unit;
  }
  const o = Number(priceOverride);
  const isOverride = priceOverride != null && priceOverride !== "" && Number.isFinite(o) && o > 0;
  const perPrice = isOverride ? roundWon(o) : recommendedPrice;
  if (perPrice == null) return { ok: true, perCost, recommendedPrice, perPrice: null, isOverride, perFee: null, perProfit: null, marginRate: null };
  const perFee = roundWon((perPrice * Number(s.feeRate)) / 100);
  const perProfit = perPrice - perFee - perCost;
  return { ok: true, perCost, recommendedPrice, perPrice, isOverride, perFee, perProfit, marginRate: perProfit / perPrice };
}

// Node에서 테스트할 수 있게 내보낸다 (브라우저에서는 무시됨)
if (typeof module !== "undefined") module.exports = { calcPrice, calcCustoms, calcSplit, MARGIN_DEFAULTS, CUSTOMS_CATEGORIES };
