// LLM API 호출만 담당하는 파일.
// 다른 LLM으로 바꿀 때는 이 파일만 고치면 된다. (translateImage의 입력·출력 형태만 유지)

const MODEL = "claude-sonnet-5-5"; // 바꾸기 쉽게 상수로 둔다
const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const MAX_TOKENS = 2000;

// PRD F2 프롬프트 (그대로 사용)
const TRANSLATE_PROMPT = `이 이미지는 중국 쇼핑/중고 사이트 상품 페이지의 일부다.
이미지 안의 글자를 빠짐없이 읽고 한국어로 번역하라.
상품 분야의 전문 용어는 직역하지 말고 한국에서 그 분야 사람들이 실제로 쓰는 용어로 번역하라.
가격(¥, 元), 사이즈, 구성품, 상태 정보는 절대 빠뜨리지 마라.
반드시 아래 JSON만 출력하라. 설명이나 코드블록 표시는 쓰지 마라.
{"lines":[{"src":"원문","ko":"번역"}],"prices_yuan":[{"label":"가격이 붙은 항목 이름(한국어)","value":숫자}]}
글자가 없으면 {"lines":[],"prices_yuan":[]}를 출력하라.`;

// 패널에서 종류별로 문구를 고를 수 있도록 오류에 kind를 붙인다.
class LlmError extends Error {
  /**
   * @param {"NO_KEY"|"AUTH"|"HTTP"|"NETWORK"|"FORMAT"|"REFUSAL"} kind
   * @param {string} message 패널에 보여줄 문구
   * @param {{status?: number, raw?: string}} [extra]
   */
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = "LlmError";
    this.kind = kind;
    this.status = extra.status;
    this.raw = extra.raw;
  }
}

/**
 * 이미지 속 글자를 읽어 한국어로 번역한다.
 * @param {string} base64Png "data:" 접두어가 없는 base64 PNG
 * @param {string} apiKey
 * @returns {Promise<{lines: {src: string, ko: string}[], prices_yuan: {label: string, value: number}[]}>}
 */
async function translateImage(base64Png, apiKey) {
  if (!apiKey) {
    throw new LlmError("NO_KEY", "설정에서 API 키를 입력하세요");
  }

  const body = {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    // 글자 읽기·번역에는 깊은 사고가 필요 없으므로 사고를 끈다.
    // (사고 토큰이 max_tokens를 먹어 JSON이 잘리는 것을 막는다)
    thinking: { type: "between_tools" },
    // 안전 분류기가 거절하면 서버가 다른 모델로 자동 재시도한다.
    fallbacks: "default",
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: base64Png } },
          // PRD F2 프롬프트 + 용어집(glossary.js, 있을 때만)
          { type: "text", text: TRANSLATE_PROMPT + (typeof glossaryPromptSection === "function" ? glossaryPromptSection() : "") },
        ],
      },
    ],
  };

  let res;
  try {
    res = await fetch(API_URL, {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": API_VERSION,
        "anthropic-beta": "server-side-fallback-2026-07-01",
        "anthropic-dangerous-direct-browser-access": "true",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    // 인터넷 끊김, DNS 실패 등
    console.error("LLM 네트워크 오류:", err);
    throw new LlmError("NETWORK", "요청 실패 (네트워크) — 잠시 후 다시 시도하세요");
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error(`LLM HTTP 오류 ${res.status}:`, errText);
    if (res.status === 401 || res.status === 403) {
      throw new LlmError("AUTH", "API 키가 올바르지 않습니다", { status: res.status });
    }
    throw new LlmError("HTTP", `요청 실패 (${res.status}) — 잠시 후 다시 시도하세요`, {
      status: res.status,
      raw: errText,
    });
  }

  const data = await res.json();

  // 거절은 HTTP 200으로 오므로 content를 읽기 전에 확인한다.
  if (data.stop_reason === "refusal") {
    console.error("LLM 거절:", data.stop_details);
    throw new LlmError("REFUSAL", "모델이 이 이미지 처리를 거절했습니다 — 다른 영역으로 다시 시도하세요");
  }

  // 응답에는 thinking 블록 등이 섞일 수 있으므로 text 블록만 모은다.
  const text = (data.content || [])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");

  return parseTranslation(text);
}

/**
 * LLM 응답 문자열을 {lines, prices_yuan}으로 바꾼다. 실패하면 FORMAT 오류를 던진다.
 * @param {string} text
 */
function parseTranslation(text) {
  // 앞뒤 ```json 같은 코드블록 표시 제거
  let cleaned = text.trim().replace(/^```[a-zA-Z]*\s*/, "").replace(/\s*```$/, "");
  // 앞뒤에 설명이 붙어 와도 첫 { 부터 마지막 } 까지만 사용
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start !== -1 && end > start) cleaned = cleaned.slice(start, end + 1);

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    console.error("LLM 응답 JSON 파싱 실패:", err, text);
    throw new LlmError("FORMAT", "형식 오류", { raw: text });
  }

  if (!parsed || !Array.isArray(parsed.lines)) {
    console.error("LLM 응답에 lines 배열이 없음:", text);
    throw new LlmError("FORMAT", "형식 오류", { raw: text });
  }

  const lines = parsed.lines
    .filter((l) => l && (l.src || l.ko))
    .map((l) => ({ src: String(l.src ?? ""), ko: String(l.ko ?? "") }));

  const prices_yuan = (Array.isArray(parsed.prices_yuan) ? parsed.prices_yuan : [])
    .map((p) => ({ label: String(p?.label ?? ""), value: Number(p?.value) }))
    .filter((p) => Number.isFinite(p.value));

  return { lines, prices_yuan };
}
