// 무료 번역 방식: 내 PC의 EasyOCR 서버(ocr-server/)로 글자를 읽고, 크롬 내장 번역(Translator API)으로 번역한다.
// 결과 형태는 llm.js의 translateImage와 같다: {lines:[{src,ko}], prices_yuan:[{label,value}]}
// 오류는 llm.js의 LlmError를 그대로 쓴다. (sidepanel.html에서 llm.js를 먼저 불러온다)

const DEFAULT_OCR_URL = "http://127.0.0.1:8765";
const OCR_TIMEOUT_MS = 120000; // CPU에서 큰 이미지는 수십 초 걸릴 수 있다
const HAN_RE = /[一-鿿]/;

const translatorPromises = {}; // 원문 언어별 번역기 ("zh" 간체, "zh-Hant" 번체). 한 번 만들어 계속 쓴다

/**
 * 크롬 내장 번역기(중국어 → 한국어)를 준비한다.
 * 처음에는 번역 모델을 내려받아야 할 수 있는데, 이때는 사용자 클릭 직후에 불러야 한다.
 * 그래서 버튼 클릭 핸들러에서 다른 await보다 먼저 호출한다.
 * @param {(msg: string) => void} [onStatus]
 */
function prepareTranslator(onStatus, source = "zh") {
  if (translatorPromises[source]) return translatorPromises[source];
  const promise = (translatorPromises[source] = (async () => {
    if (!("Translator" in self)) {
      throw new LlmError("TRANSLATOR", "크롬 내장 번역을 쓸 수 없습니다 — PC용 크롬 138 이상이 필요합니다");
    }
    const opts = { sourceLanguage: source, targetLanguage: "ko" };
    const availability = await Translator.availability(opts);
    if (availability === "unavailable") {
      throw new LlmError("TRANSLATOR", "이 PC의 크롬에서는 중국어→한국어 내장 번역을 쓸 수 없습니다");
    }
    return Translator.create({
      ...opts,
      monitor(m) {
        m.addEventListener("downloadprogress", (e) => {
          onStatus?.(`번역 모델 내려받는 중... ${Math.round(e.loaded * 100)}% (처음 한 번만)`);
        });
      },
    });
  })());
  // 실패하면 다음 클릭 때 다시 시도할 수 있게 비운다
  promise.catch(() => {
    if (translatorPromises[source] === promise) delete translatorPromises[source];
  });
  return promise;
}

/**
 * 여러 줄을 중국어 → 한국어로 번역한다. 한자가 없는 줄은 그대로 둔다. (크롬 내장 번역, 무료, PC 안에서 처리)
 * 무료 방식의 사진 글자와 [페이지 글자] 번역에 함께 쓴다.
 * @param {string[]} lines
 * @param {(msg: string) => void} [onStatus]
 */
async function translateZhToKo(lines, onStatus, source = "zh") {
  let translator;
  try {
    translator = await prepareTranslator(onStatus, source);
  } catch (err) {
    // 번체 번역기를 못 쓰면 일반 중국어 번역기로 한다
    if (source === "zh") throw err;
    console.error(`${source} 번역기 준비 실패, zh로 번역:`, err);
    translator = await prepareTranslator(onStatus, "zh");
  }
  const out = [];
  for (const line of lines) {
    // 크롬 번역은 줄바꿈을 없애므로, 한 덩어리 안의 줄바꿈은 그대로 두고 줄마다 따로 번역한다
    const parts = String(line).split(/(\r?\n)/);
    for (let i = 0; i < parts.length; i += 2) {
      // 용어집(glossary.js)으로 은어·업계 용어를 먼저 바꾸고, 남은 중국어 조각만 번역기에 보낸다
      // (바꾼 한국어까지 번역기에 넣으면 망가진다: 특육(1/6사이즈) → "1/6 세이트")
      const segs = typeof glossarySegments === "function" ? glossarySegments(parts[i]) : [{ text: parts[i], fixed: false }];
      for (const seg of segs) {
        if (seg.fixed || !HAN_RE.test(seg.text)) continue;
        // 앞뒤 공백(들여쓰기 등)은 그대로 둔다
        const lead = seg.text.match(/^\s*/)[0];
        const trail = seg.text.match(/\s*$/)[0];
        seg.text = lead + (await translator.translate(seg.text.trim())) + trail;
      }
      parts[i] = typeof joinGlossarySegments === "function" ? joinGlossarySegments(segs) : segs.map((s) => s.text).join("");
    }
    out.push(parts.join(""));
  }
  return out;
}

/** OCR 서버가 켜져 있는지 확인한다. */
async function checkOcrServer(serverUrl) {
  try {
    const res = await fetch(`${serverUrl}/health`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return false;
    const data = await res.json();
    return data.ocr === true;
  } catch {
    return false;
  }
}

/** OCR 서버로 이미지를 보내 줄 단위 글자를 받는다. */
async function ocrImage(base64Png, serverUrl) {
  let res;
  try {
    res = await fetch(`${serverUrl}/ocr`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ image: base64Png }),
      signal: AbortSignal.timeout(OCR_TIMEOUT_MS),
    });
  } catch (err) {
    console.error("OCR 서버 연결 실패:", err);
    if (err?.name === "TimeoutError") {
      throw new LlmError("OCR_SERVER", "OCR이 너무 오래 걸립니다 — 더 작은 영역으로 다시 시도하세요");
    }
    throw new LlmError("OCR_SERVER", "OCR 서버가 꺼져 있습니다 — ocr-server 폴더의 OCR서버_켜기.bat을 실행하세요");
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`OCR 서버 오류 ${res.status}:`, text);
    throw new LlmError("OCR_SERVER", `OCR 실패 (${res.status}) — 잠시 후 다시 시도하세요`, { status: res.status });
  }
  const data = await res.json();
  return {
    lines: Array.isArray(data.lines) ? data.lines.map(String) : [],
    script: data.script === "tra" ? "tra" : "sim", // 번체로 읽었으면 "tra"
  };
}

/**
 * OCR이 ¥를 비슷한 글자(半, 羊, Y)로 잘못 읽는 경우가 많아, 숫자 바로 앞에 있으면 ¥로 고친다.
 * (예: "到手价 半168" → "到手价 ¥168")
 */
function fixYuanSign(line) {
  return line.replace(/(^|[\s价:：])[半羊Yy]\s*(?=\d)/g, "$1¥");
}

// 가격 숫자 자리에서 OCR이 숫자 대신 잘못 고르는 비슷한 모양의 글자 (명조체 6→G, 0→O 등)
const DIGIT_LOOKALIKE = { G: "6", b: "6", O: "0", o: "0", D: "0", Q: "0", I: "1", l: "1", "|": "1", Z: "2", z: "2", S: "5", s: "5", B: "8" };

/**
 * "RMB" 가격의 OCR 오인식을 바로잡는다. 단위가 RNB·RVB·RWB로 읽히거나 숫자가 G3O처럼 읽힌 경우.
 * 숫자 자리에 진짜 숫자가 하나 이상 있을 때만 고친다 (ALLIN 같은 영어 단어는 건드리지 않음).
 * 예: "G3ORNB" → "630RMB", "109RVB/盒" → "109RMB/盒", "G98RMB" → "698RMB"
 */
function fixRmbPrice(line) {
  return line.replace(/(^|[^A-Za-z0-9])([0-9GbOoDQIl|ZzSsB]{1,7}(?:\.[0-9GbOoDQIl|ZzSsB]{1,2})?)\s*R\s*[MNVW]\s*B(?![A-Za-z])/gi, (all, pre, num) => {
    if (!/\d/.test(num)) return all;
    const digits = num.replace(/[^0-9.]/g, (c) => DIGIT_LOOKALIKE[c] ?? c);
    return /^\d+(\.\d+)?$/.test(digits) ? `${pre}${digits}RMB` : all;
  });
}

/**
 * 줄에서 위안화 가격을 찾는다. "¥168", "￥168.5", "168元", "168块", "168RMB" 형태.
 * 항목 이름은 그 줄의 번역문에서 가격 부분을 뺀 것으로 한다.
 */
function extractPrices(lines) {
  const prices = [];
  const priceRe = /[¥￥]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*(?:元|块|RMB|rmb)/g;
  for (const { src, ko } of lines) {
    for (const m of src.matchAll(priceRe)) {
      const value = Number(m[1] ?? m[2]);
      if (!Number.isFinite(value) || value <= 0) continue;
      const label =
        ko
          .replace(/[¥￥]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*(?:元|위안|块|RMB|rmb)/g, "")
          .replace(/[\s:：,，]+$/g, "")
          .trim() || "가격";
      prices.push({ label, value });
    }
  }
  return prices;
}

/**
 * 무료 방식으로 이미지 속 글자를 읽고 번역한다.
 * @param {string} base64Png
 * @param {string} serverUrl
 * @param {(msg: string) => void} [onStatus]
 */
async function translateImageFree(base64Png, serverUrl, onStatus) {
  const url = (serverUrl || DEFAULT_OCR_URL).replace(/\/+$/, "");
  // 번역기 준비를 먼저 시작해 둔다 (클릭 직후여야 모델 내려받기가 허용됨)
  const translatorReady = prepareTranslator(onStatus);
  translatorReady.catch(() => {}); // 처리하지 않은 거부 경고 방지 (아래에서 await로 처리)
  prepareTranslator(undefined, "zh-Hant").catch(() => {}); // 번체로 읽힐 때를 대비해 같이 준비 (실패하면 zh로 번역)

  onStatus?.("글자 읽는 중... (OCR)");
  const ocr = await ocrImage(base64Png, url);
  const rawLines = ocr.lines.map(fixYuanSign).map(fixRmbPrice);
  const source = ocr.script === "tra" ? "zh-Hant" : "zh";

  const lines = [];
  if (rawLines.length > 0) {
    await translatorReady;
    onStatus?.("번역 중...");
    const ko = await translateZhToKo(rawLines, onStatus, source);
    rawLines.forEach((src, i) => lines.push({ src, ko: ko[i] }));
  }
  return { lines, prices_yuan: extractPrices(lines) };
}
