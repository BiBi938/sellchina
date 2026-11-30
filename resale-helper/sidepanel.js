// 사이드 패널: [영역 선택], 메시지 수신, 캡처·자르기, 결과 카드, 설정

const MAX_IMAGE_SIDE = 1568; // 잘라낸 이미지의 긴 변이 이보다 크면 비율을 유지해 줄인다
const MIN_BOX = 10;
const ENGINE_LABEL = { free: "무료", claude: "Claude" };

const $ = (id) => document.getElementById(id);
const els = {
  btnSelect: $("btn-select"),
  btnPageTranslate: $("btn-page-translate"),
  status: $("status"),
  topError: $("top-error"),
  cards: $("cards"),
  settings: $("settings"),
  engineRadios: document.querySelectorAll('input[name="engine"]'),
  freeSettings: $("free-settings"),
  claudeSettings: $("claude-settings"),
  ocrUrl: $("ocr-url"),
  btnCheckOcr: $("btn-check-ocr"),
  ocrMsg: $("ocr-msg"),
  apiKey: $("api-key"),
  btnSaveKey: $("btn-save-key"),
  keyMsg: $("key-msg"),
};

// ---------- 탭 (마진 계산 / 영역 해석) ----------

const tabs = {
  margin: { btn: $("tab-margin"), panel: $("margin") },
  cards: { btn: $("tab-cards"), panel: $("cards-panel") },
};

/** @param {"margin"|"cards"} name */
function showTab(name) {
  for (const [key, t] of Object.entries(tabs)) {
    const on = key === name;
    t.btn.setAttribute("aria-selected", String(on));
    t.panel.hidden = !on;
  }
  window.scrollTo({ top: 0 });
}
tabs.margin.btn.addEventListener("click", () => showTab("margin"));
tabs.cards.btn.addEventListener("click", () => showTab("cards"));

// 카드 수를 탭에 표시하고, 카드가 없으면 안내 문구를 보인다
function updateCardCount() {
  const n = els.cards.children.length;
  $("card-count").hidden = n === 0;
  $("card-count").textContent = String(n);
  $("cards-empty").hidden = n > 0;
}
new MutationObserver(updateCardCount).observe(els.cards, { childList: true });

let myWindowId = null; // 이 패널이 열린 창
let busy = false; // 분석 중 (중복 요청 방지)

// ---------- 설정 ----------

const DEFAULTS = { engine: "free", ocrUrl: DEFAULT_OCR_URL, apiKey: "" };

async function getSettings() {
  return { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
}

function selectedEngine() {
  return [...els.engineRadios].find((r) => r.checked)?.value || "free";
}

/** 고른 번역 방식에 맞는 설정 칸만 보여준다 */
function showEngineSettings(engine) {
  els.freeSettings.hidden = engine !== "free";
  els.claudeSettings.hidden = engine !== "claude";
}

async function loadSettings() {
  const s = await getSettings();
  for (const r of els.engineRadios) r.checked = r.value === s.engine;
  showEngineSettings(s.engine);
  els.ocrUrl.value = s.ocrUrl;
  els.apiKey.value = s.apiKey;
  // Claude를 골랐는데 키가 없으면 설정을 펼쳐서 바로 입력하게 한다
  if (s.engine === "claude" && !s.apiKey) els.settings.open = true;
}

async function onEngineChange() {
  const engine = selectedEngine();
  showEngineSettings(engine);
  await chrome.storage.local.set({ engine });
}

async function saveOcrUrl() {
  const ocrUrl = els.ocrUrl.value.trim() || DEFAULT_OCR_URL;
  els.ocrUrl.value = ocrUrl;
  await chrome.storage.local.set({ ocrUrl });
  return ocrUrl;
}

function setHint(el, text, kind) {
  el.textContent = text;
  el.classList.toggle("ok", kind === "ok");
  el.classList.toggle("bad", kind === "bad");
}

async function checkOcr() {
  const url = await saveOcrUrl();
  setHint(els.ocrMsg, "확인 중...");
  const ok = await checkOcrServer(url.replace(/\/+$/, ""));
  if (ok) setHint(els.ocrMsg, "연결됨 ✅", "ok");
  else setHint(els.ocrMsg, "서버가 꺼져 있습니다 — OCR서버_켜기.bat을 실행하세요", "bad");
}

async function saveApiKey() {
  const apiKey = els.apiKey.value.trim();
  await chrome.storage.local.set({ apiKey });
  setHint(els.keyMsg, apiKey ? "저장했습니다" : "API 키를 지웠습니다", "ok");
  setTimeout(() => setHint(els.keyMsg, ""), 2000);
}

// ---------- 상태 표시 ----------

function setStatus(text) {
  els.status.textContent = text;
}

function showTopError(message) {
  els.topError.hidden = !message;
  els.topError.textContent = message || "";
}

function setBusy(value) {
  busy = value;
  els.btnSelect.disabled = value;
}

// ---------- [영역 선택] ----------

/** 크롬이 확장 실행을 막아 둔 페이지인지 (chrome://, 웹스토어, PDF 뷰어 등) */
function isRestrictedUrl(url) {
  try {
    const u = new URL(url);
    if (!["http:", "https:", "file:"].includes(u.protocol)) return true;
    return u.hostname === "chromewebstore.google.com" || (u.hostname === "chrome.google.com" && u.pathname.startsWith("/webstore"));
  } catch {
    return true;
  }
}

/**
 * 현재 탭에 content.js가 동작 중인지 확인하고, 없으면 넣는다. (대상 사이트가 아니어도 동작)
 * @returns {Promise<chrome.tabs.Tab>} 준비된 탭
 */
async function ensureContentScript() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) throw new Error("열린 탭이 없습니다");
  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: "PING" });
    if (res?.ok) return tab;
  } catch {
    // content script가 없음 (대상 외 사이트, 확장 설치·새로고침 전에 열려 있던 탭 등) → 아래에서 넣는다
  }
  if (isRestrictedUrl(tab.url)) {
    console.error("확장을 실행할 수 없는 페이지:", tab.url);
    throw new Error("이 페이지에서는 영역 선택을 할 수 없습니다 (크롬 설정·웹스토어·새 탭·PDF 등은 크롬이 확장 실행을 막습니다)");
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
  } catch (err) {
    console.error("content script 주입 실패:", tab.url, err);
    throw new Error(`이 페이지에서는 영역 선택을 할 수 없습니다 — 페이지를 새로고침(F5)한 뒤 다시 시도하세요 (원인: ${err?.message || err})`);
  }
  return tab;
}

async function startSelect() {
  // 크롬 내장 번역기(무료 방식의 사진 글자, 모든 방식의 [페이지 글자])는
  // 모델 내려받기가 사용자 클릭 직후에만 허용되므로 여기서 미리 준비한다
  prepareTranslator(setStatus).catch(() => {});
  showTopError("");
  let tab;
  try {
    tab = await ensureContentScript();
    await chrome.tabs.sendMessage(tab.id, { type: "START_SELECT" });
  } catch (err) {
    showTopError(err.message);
    setStatus("실패");
    return;
  }
  selectingTabId = tab.id;
  setStatus("영역을 드래그하세요 (Esc: 취소)");
}

let selectingTabId = null; // 영역 선택 중인 탭 (패널에서 Esc를 눌러도 취소되게)

/** 포커스가 사이드 패널에 있을 때 Esc를 누르면 페이지의 영역 선택을 취소한다 */
function onPanelKeyDown(e) {
  if (e.key !== "Escape" || selectingTabId == null) return;
  const tabId = selectingTabId;
  selectingTabId = null;
  chrome.tabs.sendMessage(tabId, { type: "END_SELECT" }).catch(() => {});
  setStatus("선택을 취소했습니다");
}

// ---------- [페이지 번역] (기본 꺼짐, 누를 때만 켜짐) ----------

const pageTranslateCache = new Map(); // 같은 문장은 다시 번역하지 않는다

function setPageTranslateButton(on) {
  els.btnPageTranslate.setAttribute("aria-pressed", on ? "true" : "false");
  els.btnPageTranslate.textContent = on ? "페이지 번역 끄기" : "페이지 번역";
}

async function togglePageTranslate() {
  const turningOn = els.btnPageTranslate.getAttribute("aria-pressed") !== "true";
  // 번역 모델 내려받기는 클릭 직후에만 허용되므로 먼저 준비를 시작한다
  if (turningOn) prepareTranslator(setStatus).catch(() => {});
  showTopError("");
  try {
    const tab = await ensureContentScript();
    const res = await chrome.tabs.sendMessage(tab.id, { type: "PAGE_TRANSLATE", on: turningOn });
    setPageTranslateButton(!!res?.on);
    setStatus(res?.on ? "페이지 번역 중..." : "페이지를 원래 글자로 되돌렸습니다");
  } catch (err) {
    console.error("페이지 번역 전환 실패:", err);
    showTopError(err.message.replace("영역 선택을", "페이지 번역을"));
    setPageTranslateButton(false);
  }
}

/** content.js가 보낸 문장들을 번역해 돌려준다 (크롬 내장 번역, 무료, PC 안에서 처리) */
async function translateTextsForPage(texts) {
  const todo = texts.filter((t) => !pageTranslateCache.has(t));
  if (todo.length) {
    const ko = await translateZhToKo(todo);
    todo.forEach((t, i) => pageTranslateCache.set(t, ko[i]));
  }
  return texts.map((t) => pageTranslateCache.get(t));
}

/** 탭을 바꾸거나 페이지를 새로 불러오면 버튼 상태를 그 탭에 맞춘다 */
async function refreshPageTranslateButton() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const res = tab ? await chrome.tabs.sendMessage(tab.id, { type: "PAGE_TRANSLATE_STATUS" }) : null;
    setPageTranslateButton(!!res?.on);
  } catch {
    setPageTranslateButton(false); // content script가 없으면 꺼진 상태
  }
}

// ---------- 캡처·자르기 ----------

/** Blob → data URL */
function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/**
 * 화면 캡처에서 박스 영역만 잘라낸다.
 * @returns {Promise<{dataUrl: string, base64: string}>}
 */
async function cropRegion(captureDataUrl, region) {
  const blob = await (await fetch(captureDataUrl)).blob();
  const bitmap = await createImageBitmap(blob);
  const { box, dpr, viewport } = region;

  // 왜 dpr을 곱하는가:
  // 박스 좌표는 CSS px(뷰포트 기준)인데, captureVisibleTab 이미지는 실제 화면 픽셀 단위다.
  // 화면 배율 150%나 브라우저 확대 125%이면 CSS 1px이 화면 1.5px, 1.25px로 그려지므로
  // devicePixelRatio(=화면 배율 x 브라우저 확대)를 곱해야 이미지 위의 같은 위치가 된다.
  const measured = viewport?.w ? bitmap.width / viewport.w : dpr;
  if (Math.abs(measured - dpr) > 0.02) {
    console.warn(`dpr(${dpr})과 실제 캡처 배율(${measured.toFixed(3)})이 다릅니다`);
  }
  // 시작점과 끝점을 각각 반올림해야 소수점 오차가 한쪽으로 쌓이지 않는다 (예: 125%에서 286px → 357.5px)
  const clampX = (v) => Math.min(Math.max(Math.round(v), 0), bitmap.width);
  const clampY = (v) => Math.min(Math.max(Math.round(v), 0), bitmap.height);
  const sx = Math.min(clampX(box.x * dpr), bitmap.width - 1);
  const sy = Math.min(clampY(box.y * dpr), bitmap.height - 1);
  const sw = Math.max(1, clampX((box.x + box.w) * dpr) - sx);
  const sh = Math.max(1, clampY((box.y + box.h) * dpr) - sy);

  // 긴 변이 MAX_IMAGE_SIDE를 넘으면 비율을 유지해 줄인다
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(sw, sh));
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));

  const canvas = new OffscreenCanvas(dw, dh);
  canvas.getContext("2d").drawImage(bitmap, sx, sy, sw, sh, 0, 0, dw, dh);
  bitmap.close();
  const dataUrl = await blobToDataUrl(await canvas.convertToBlob({ type: "image/png" }));
  return { dataUrl, base64: dataUrl.slice(dataUrl.indexOf(",") + 1) };
}

/** 선택이 끝났으니 페이지의 오버레이를 없앤다 */
function endSelect(tabId) {
  chrome.tabs.sendMessage(tabId, { type: "END_SELECT" }).catch(() => {});
}

// ---------- 결과 카드 ----------

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

const HAN_RATIO_LIMIT = 0.3;

/**
 * 한자 비율: 한자 수 ÷ (공백·기호를 뺀 글자 수). 문자와 숫자만 센다.
 * @param {string} text
 */
function hanRatio(text) {
  const counted = text.match(/[\p{L}\p{N}]/gu) || [];
  if (counted.length === 0) return 0;
  const han = text.match(/[一-鿿]/g) || []; // PRD: 一-鿿
  return han.length / counted.length;
}

/**
 * 카드의 [페이지 글자] 구역 (LLM 호출 없음)
 * content.js가 읽은 글자를 보여주고, 중국어가 남은 줄은 크롬 내장 번역(무료, PC 안)으로 한국어로 바꾼다.
 */
function buildPageTextSection(pageText) {
  const section = el("section", "page-text");
  section.append(el("h3", null, "페이지 글자"));
  const text = (pageText || "").trim();
  if (!text) {
    section.append(el("p", "page-text-empty", "박스 안에 페이지 글자가 없습니다 (사진 속 글자만 있음)"));
    return section;
  }

  const body = el("div", "page-text-body", text);
  const lines = text.split("\n");
  const hasHan = lines.some((line) => HAN_RE.test(line));
  if (!hasHan && findGlossaryTerms(text).length === 0) {
    // 이미 크롬 번역으로 한국어가 된 글자: 그대로 보여준다
    section.append(body);
    return section;
  }
  if (!hasHan) {
    // 한국어지만 이모티콘 은어(🍑 등)가 있음 → 용어집으로 뜻만 붙인다
    body.textContent = lines.map((line) => applyGlossary(line)).join("\n");
    section.append(body);
    return section;
  }

  // 중국어가 남아 있음 (크롬 번역을 안 켰거나 아직 덜 됨) → 박스 안 글자만 번역한다
  const note = el("div", "note", "중국어를 번역하는 중...");
  section.append(note, body);
  translateZhToKo(lines)
    .then((ko) => {
      body.textContent = ko.join("\n");
      note.textContent = "중국어가 남아 있어 도우미가 번역했습니다 (크롬 내장 번역)";
      const original = el("details", "compare");
      original.append(el("summary", null, "원문 보기"), el("div", "page-text-src", text));
      section.append(original);
    })
    .catch((err) => {
      console.error("페이지 글자 번역 실패:", err);
      // 번역할 수 없으면 원래 안내를 보여준다 (한자 비율 30% 초과 시)
      if (hanRatio(text) > HAN_RATIO_LIMIT) {
        note.className = "warn";
        note.textContent = "크롬 번역이 아직 끝나지 않았을 수 있음 — 번역 완료 후 다시 선택하세요";
      } else {
        note.remove();
      }
    });
  return section;
}

/** 썸네일이 있는 빈 카드를 맨 위에 추가하고, 내용을 채울 함수들을 돌려준다 */
function addCard(thumbDataUrl, engine, pageText) {
  const card = el("article", "card");
  const head = el("header", "card-head");
  const time = el("span", "card-time", new Date().toLocaleTimeString("ko-KR"));
  const tag = el("span", "engine-tag", ENGINE_LABEL[engine]);
  const del = el("button", "card-del", "×");
  del.title = "카드 삭제";
  del.addEventListener("click", () => card.remove());
  head.append(time, tag, del);

  const img = el("img", "thumb");
  img.src = thumbDataUrl;
  img.alt = "선택한 영역";

  const photoTitle = el("h3", null, "사진 속 글자");
  const status = el("p", "card-status", "분석 중...");
  // 한국어 번역 전체: 줄바꿈을 그대로 살려 한 덩어리로 보여준다
  const koText = el("div", "ko-text");
  koText.hidden = true;
  // 원문 대조: 필요할 때만 펼친다 (줄마다 한국어 위, 중국어 아래)
  const compare = el("details", "compare");
  compare.hidden = true;
  const lines = el("ul", "lines");
  compare.append(el("summary", null, "원문과 함께 보기"), lines);
  const prices = el("div", "prices");
  prices.hidden = true;
  const error = el("div", "error");
  error.hidden = true;
  const raw = el("pre", "raw");
  raw.hidden = true;

  // 이 카드에 나온 용어집 단어와 뜻 (은어 익히기용)
  const terms = el("details", "terms");
  terms.hidden = true;

  card.append(head, img, photoTitle, status, error, raw, koText, compare, prices, buildPageTextSection(pageText), terms);
  els.cards.prepend(card);

  /** 사진 글자 원문 + 페이지 글자에서 용어집 단어를 찾아 보여준다 */
  function showTerms(srcText) {
    const found = findGlossaryTerms(`${srcText}\n${pageText || ""}`);
    terms.replaceChildren(el("summary", null, `용어 설명 ${found.length}개`));
    const list = el("ul", "term-list");
    for (const t of found) {
      const li = el("li");
      li.append(el("b", null, t.matched), ` → ${t.ko}`);
      if (t.note) li.append(el("span", "term-note", ` · ${t.note}`));
      list.append(li);
    }
    terms.append(list);
    terms.hidden = found.length === 0;
    terms.open = found.length > 0 && found.length <= 5;
  }
  showTerms("");

  return {
    showResult({ lines: rows, prices_yuan }) {
      showTerms(rows.map((row) => row.src).join("\n"));
      status.remove();
      koText.hidden = false;
      if (rows.length === 0) {
        koText.classList.add("empty");
        koText.textContent = "이미지에서 글자를 찾지 못했습니다";
      } else {
        koText.textContent = rows.map((row) => row.ko).join("\n");
        compare.hidden = false;
      }
      for (const row of rows) {
        const li = el("li");
        li.append(el("div", "ko", row.ko), el("div", "src", row.src));
        lines.append(li);
      }
      if (prices_yuan.length > 0) {
        prices.hidden = false;
        prices.textContent = "가격: " + prices_yuan.map((p) => `${p.label} ¥${p.value}`).join(", ");
        const calcBtn = el("button", "card-calc", "이 가격으로 계산");
        calcBtn.addEventListener("click", () => offerPrices(prices_yuan, true));
        prices.after(calcBtn);
      }
    },
    showError(message, rawText) {
      status.remove();
      error.hidden = false;
      error.textContent = message;
      if (rawText) {
        raw.hidden = false;
        raw.textContent = rawText;
      }
    },
  };
}

// ---------- 영역 분석 (REGION_SELECTED → 캡처 → 자르기 → 번역 → 카드) ----------

async function processRegion(region) {
  selectingTabId = null; // 선택이 끝남
  setBusy(true);
  showTopError("");
  try {
    const { box } = region;
    if (!box || box.w < MIN_BOX || box.h < MIN_BOX) {
      endSelect(region.tabId);
      console.error("영역이 너무 작습니다:", box);
      showTopError("영역이 너무 작습니다");
      setStatus("실패");
      return;
    }

    // 1) 화면 캡처 (오버레이는 content.js가 이미 숨겨 둠)
    setStatus("화면 캡처 중...");
    let capture;
    try {
      const [active] = await chrome.tabs.query({ active: true, windowId: region.windowId });
      if (active?.id !== region.tabId) throw new Error("선택한 탭이 아닌 다른 탭이 열려 있습니다");
      capture = await chrome.tabs.captureVisibleTab(region.windowId, { format: "png" });
    } catch (err) {
      console.error("화면 캡처 실패:", err);
      showTopError(`이 페이지는 캡처할 수 없습니다 (원인: ${err?.message || err})`);
      setStatus("실패");
      return;
    } finally {
      // 캡처가 끝나면 바로 오버레이를 없앤다 (LLM 응답을 기다리는 동안 페이지를 막지 않음)
      endSelect(region.tabId);
    }

    // 2) 박스만 자르기 (dpr 반영) + 크기 줄이기
    const crop = await cropRegion(capture, region);

    // 3) 번역
    const s = await getSettings();
    const engine = s.engine;
    const card = addCard(crop.dataUrl, engine, region.pageText);
    showTab("cards");
    try {
      let result;
      if (engine === "free") {
        result = await translateImageFree(crop.base64, s.ocrUrl, setStatus);
      } else {
        setStatus("분석 중...");
        result = await translateImage(crop.base64, s.apiKey);
      }
      card.showResult(result);
      offerPrices(result.prices_yuan, false); // 1개면 자동 입력, 여러 개면 선택 버튼
      setStatus("완료");
    } catch (err) {
      console.error("번역 실패:", err);
      if (err instanceof LlmError) {
        card.showError(err.message, err.kind === "FORMAT" ? err.raw : undefined);
        if (err.kind === "NO_KEY") els.settings.open = true;
      } else {
        card.showError("알 수 없는 오류: " + (err?.message || err));
      }
      setStatus("실패");
    }
  } catch (err) {
    console.error("영역 분석 실패:", err);
    showTopError("알 수 없는 오류: " + (err?.message || err));
    setStatus("실패");
  } finally {
    setBusy(false);
  }
}

// ---------- 마진 계산 (F4) ----------

const marginEls = {
  section: $("margin"),
  yuan: $("yuan"),
  choices: $("price-choices"),
  error: $("margin-error"),
  warning: $("margin-warning"),
  result: $("margin-result"),
  total: $("r-total"),
  totalDetail: $("r-total-detail"),
  fee: $("r-fee"),
  profit: $("r-profit"),
  salePrice: $("sale-price"),
  recommend: $("r-recommend"),
  margin: $("r-margin"),
  costInputs: document.querySelectorAll(".cost-inputs input[data-key]"),
  reset: $("btn-margin-reset"),
  presetSelect: $("preset-select"),
  presetName: $("preset-name"),
  presetSave: $("btn-preset-save"),
  presetDelete: $("btn-preset-delete"),
  presetMsg: $("preset-msg"),
};
let marginSettings = { ...MARGIN_DEFAULTS };
let salePriceOverride = null; // 사용자가 판매가를 직접 고친 값 (없으면 추천 판매가 사용)
let presets = []; // [{ name, settings }]

const won = (n) => `${Math.round(n).toLocaleString("ko-KR")}원`;

// ---------- 결과 도장 ----------
// 사용자가 입력을 마치고 스크롤해서 실제 마진율이 보이면 그 숫자 위에 도장을 "쾅" 찍는다.
const stampEl = $("r-stamp");
let lastStampKey = null; // 마지막으로 도장을 찍은 결과 (같은 결과면 다시 찍지 않음)
let stampArmed = false; // 결과가 바뀌어 새로 찍어야 함
let marginRowVisible = false; // 실제 마진율이 지금 화면에 보이는지
let stampTimer = null;
const STAMP_IDLE_MS = 700; // 이미 보이는 상태에서 입력 중이면, 입력을 멈추고 이만큼 지나 찍는다

function armStamp() {
  stampEl.classList.remove("stamped");
  stampArmed = true;
  clearTimeout(stampTimer);
  stampTimer = setTimeout(tryStamp, STAMP_IDLE_MS);
}

/** 꼭 넣어야 하는 칸(*)을 사용자가 모두 채웠는지 — 기본값만으로 계산된 결과에는 도장을 찍지 않는다 */
function requiredFilled() {
  const filled = (sel) => Number(document.querySelector(sel).value) > 0;
  return filled("#yuan") && filled('[data-key="rate"]') && filled("#ship-weight") && document.querySelector('[data-key="marginRate"]').value.trim() !== "";
}

function tryStamp() {
  if (!stampArmed || !marginRowVisible || marginEls.result.hidden || !requiredFilled()) return;
  stampArmed = false;
  void stampEl.offsetWidth; // 애니메이션 다시 시작
  stampEl.classList.add("stamped");
}

// 위에 고정된 머리(영역 선택·탭)에 가려진 부분은 안 보이는 것으로 친다
new IntersectionObserver(
  ([entry]) => {
    marginRowVisible = entry.isIntersecting;
    if (marginRowVisible) tryStamp();
  },
  { rootMargin: `-${document.querySelector(".top").offsetHeight}px 0px 0px 0px`, threshold: 1 }
).observe($("r-margin").closest("dd"));

/**
 * 입력칸 왼쪽에 계산된 금액을 보여 준다.
 * 환율 → 상품가를 원화로 (상품가 × 환율), 카드 수수료 → 수수료 금액 (결제 금액 × 수수료율)
 */
function renderInputCalcs(r, yuan) {
  $("c-yuan-won").textContent = r ? `≈ ${won(yuan * Number(marginSettings.rate))}` : "";
  $("c-card-fee").textContent = r && r.cardFee ? won(r.cardFee) : "";
}

/** 영수증 머리의 출력 시각 (예: 2026.11.30 14:05) */
function updateReceiptTime() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  $("receipt-time").textContent = `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}  ${p(d.getHours())}:${p(d.getMinutes())}`;
}
updateReceiptTime();

/** 마진 계산 결과를 그린다. 성공하면 계산 결과, 아니면 null */
function recalcMargin() {
  const yuanText = marginEls.yuan.value.trim();
  marginEls.error.hidden = true;
  marginEls.warning.hidden = true;
  if (!yuanText) {
    marginEls.result.hidden = true;
    renderCustoms(null);
    renderInputCalcs(null);
    return null;
  }
  const r = calcPrice(Number(yuanText), marginSettings, salePriceOverride);
  if (!r.ok) {
    renderCustoms(null);
    renderInputCalcs(null);
    marginEls.result.hidden = true;
    marginEls.error.hidden = false;
    marginEls.error.textContent = r.error;
    return null;
  }
  if (r.warning) {
    marginEls.warning.hidden = false;
    marginEls.warning.textContent = r.warning;
  }
  marginEls.result.hidden = false;
  updateReceiptTime();
  marginEls.total.textContent = won(r.totalCost);
  const parts = [`결제 ${won(r.purchase)}`];
  if (r.cardFee) parts.push(`카드 ${won(r.cardFee)}`);
  parts.push(`배송 ${won(Number(marginSettings.forwarderFee) || 0)}`);
  if (Number(marginSettings.otherCost)) parts.push(`기타 ${won(Number(marginSettings.otherCost))}`);
  if (r.customsTotal) parts.push(`관부가세 ${won(r.customsTotal)}`);
  marginEls.totalDetail.textContent = parts.join(" + ");
  renderCustoms(r.customs);
  marginEls.fee.textContent = won(r.fee);
  marginEls.profit.textContent = won(r.profit);
  marginEls.profit.classList.toggle("red", r.profit < 0);
  // 판매가: 직접 입력 중이면 그 칸을 덮어쓰지 않는다
  if (document.activeElement !== marginEls.salePrice) marginEls.salePrice.value = String(r.salePrice);
  marginEls.salePrice.classList.toggle("override", r.isOverride);
  marginEls.recommend.replaceChildren();
  if (r.recommendedPrice != null) {
    marginEls.recommend.append(`추천가 ${won(r.recommendedPrice)} (목표 ${marginSettings.marginRate}%)`);
    if (r.isOverride) {
      const back = el("button", "mini", "추천가로");
      back.addEventListener("click", () => {
        salePriceOverride = null;
        recalc();
      });
      marginEls.recommend.append(back);
    }
  }
  // 실제 마진율이 목표 마진율보다 낮으면 빨간 글자
  marginEls.margin.textContent = `${(r.marginRate * 100).toFixed(1)}%`;
  marginEls.margin.classList.toggle("red", r.belowTarget);
  // 결과가 바뀌면 도장을 떼어 두었다가, 마진율이 화면에 보일 때 다시 찍는다
  renderInputCalcs(r, Number(yuanText));
  const stampKey = `${r.totalCost}|${r.salePrice}|${marginEls.margin.textContent}|${requiredFilled()}`;
  if (stampKey !== lastStampKey) {
    lastStampKey = stampKey;
    armStamp();
  }
  return r;
}

/** 입력값이 바뀔 때마다 즉시 다시 계산한다 (마진 계산 + 공동구매) */
function recalc() {
  const r = recalcMargin();
  lastTotalCost = r ? r.totalCost : null;
  renderSplit();
}

// ---------- 공동구매 ----------

const splitEls = {
  count: $("split-count"),
  error: $("split-error"),
  result: $("split-result"),
  cost: $("s-cost"),
  price: $("split-price"),
  recommend: $("s-recommend"),
  fee: $("s-fee"),
  profit: $("s-profit"),
  margin: $("s-margin"),
};
let lastTotalCost = null; // 마진 계산의 총원가 (없으면 null)
let splitPriceOverride = null; // 개당 판매가를 직접 고친 값 (없으면 추천 판매가)

/** 총원가 ÷ 나눌 개수 */
function renderSplit() {
  splitEls.error.hidden = true;
  splitEls.result.hidden = true;
  if (!splitEls.count.value.trim()) return;
  if (lastTotalCost == null) {
    splitEls.error.hidden = false;
    splitEls.error.textContent = "위에서 상품가를 먼저 넣으세요";
    return;
  }
  const sp = calcSplit(lastTotalCost, Number(splitEls.count.value), marginSettings, splitPriceOverride);
  if (!sp.ok) {
    splitEls.error.hidden = false;
    splitEls.error.textContent = sp.error;
    return;
  }
  splitEls.result.hidden = false;
  splitEls.cost.textContent = won(sp.perCost);
  // 개당 판매가: 직접 입력 중이면 그 칸을 덮어쓰지 않는다
  if (document.activeElement !== splitEls.price) splitEls.price.value = sp.perPrice == null ? "" : String(sp.perPrice);
  splitEls.price.classList.toggle("override", sp.isOverride);
  splitEls.recommend.replaceChildren();
  if (sp.recommendedPrice != null) {
    splitEls.recommend.append(`추천가 ${won(sp.recommendedPrice)} (목표 ${marginSettings.marginRate}%)`);
    if (sp.isOverride) {
      const back = el("button", "mini", "추천가로");
      back.addEventListener("click", () => {
        splitPriceOverride = null;
        renderSplit();
      });
      splitEls.recommend.append(back);
    }
  }
  splitEls.fee.textContent = sp.perFee == null ? "-" : won(sp.perFee);
  splitEls.profit.textContent = sp.perProfit == null ? "-" : won(sp.perProfit);
  splitEls.profit.classList.toggle("red", sp.perProfit != null && sp.perProfit < 0);
  splitEls.margin.textContent = sp.marginRate == null ? "-" : `${(sp.marginRate * 100).toFixed(1)}%`;
  // 목표 마진율보다 낮으면 빨간 글자
  splitEls.margin.classList.toggle("red", sp.marginRate != null && sp.marginRate < Number(marginSettings.marginRate) / 100);
}

splitEls.price.addEventListener("input", () => {
  const v = splitEls.price.value.trim();
  splitPriceOverride = v === "" ? null : Number(v);
  renderSplit();
});
splitEls.price.addEventListener("blur", renderSplit);
splitEls.count.addEventListener("input", renderSplit);


/** 새 상품가가 들어오면 판매가는 다시 추천가로 계산한다 */
function setYuan(value) {
  marginEls.yuan.value = String(value);
  salePriceOverride = null;
  splitPriceOverride = null;
  marginEls.yuan.classList.remove("flash");
  void marginEls.yuan.offsetWidth; // 애니메이션 다시 시작
  marginEls.yuan.classList.add("flash");
  recalc();
}

/**
 * 분석 결과의 가격을 마진 계산에 넘긴다.
 * 1개면 바로 채우고, 2개 이상이면 "항목 이름 ¥값" 버튼을 보여준다.
 * @param {{label: string, value: number}[]} prices
 * @param {boolean} scroll 카드의 [이 가격으로 계산]을 누른 경우 마진 계산 영역으로 이동
 */
function offerPrices(prices, scroll) {
  marginEls.choices.replaceChildren();
  marginEls.choices.hidden = true;
  if (!prices || prices.length === 0) return;
  if (prices.length === 1) {
    setYuan(prices[0].value);
  } else {
    marginEls.choices.hidden = false;
    marginEls.choices.append(el("span", "label", "찾은 가격 중 하나를 고르세요"));
    for (const p of prices) {
      const btn = el("button", null, `${p.label} ¥${p.value}`);
      btn.addEventListener("click", () => {
        for (const b of marginEls.choices.querySelectorAll("button")) b.classList.remove("selected");
        btn.classList.add("selected");
        setYuan(p.value);
      });
      marginEls.choices.append(btn);
    }
  }
  if (scroll) showTab("margin"); // 카드의 [이 가격으로 계산] → 마진 계산 탭으로
}

function fillCostInputs() {
  for (const input of marginEls.costInputs) {
    const v = marginSettings[input.dataset.key];
    if (input.type === "checkbox") input.checked = !!Number(v);
    else if ((input.dataset.key === "usdRate" || input.dataset.key === "forwarderFee") && !Number(v)) input.value = ""; // 0 = 아직 없음 (빈칸으로 보여 줌)
    else input.value = String(v);
  }
  syncCustomsCategory();
  syncShipRateSelect();
}

// ---------- 배송 요금표 (무게 → 배대지 배송비) ----------

const shipEls = {
  weight: $("ship-weight"),
  dimW: $("ship-w"),
  dimL: $("ship-l"),
  dimH: $("ship-h"),
  volumeOn: $("ship-volume-on"),
  divisor: $("ship-table-divisor"),
  rate: $("ship-rate"),
  msg: $("ship-msg"),
  fee: document.querySelector('.cost-inputs [data-key="forwarderFee"]'),
  list: $("ship-table-list"),
  del: $("btn-ship-table-delete"),
  name: $("ship-table-name"),
  text: $("ship-table-text"),
  add: $("btn-ship-table-add"),
  tableMsg: $("ship-table-msg"),
};
let userShipTables = []; // [{ name, text }]
// 배대지 배송비를 무게로 자동으로 채웠는지. 자동 값은 무게처럼 상품마다 다르므로 저장하지 않고,
// 무게를 지우면 같이 비운다 (안 그러면 패널을 다시 열었을 때 무게 없이 배송비만 남는다)
let shipFeeAuto = false;
const shipParsed = new Map(); // 요금표 이름 → parseRateTable 결과

function allShipTables() {
  return [...DEFAULT_SHIP_TABLES.map((t) => ({ ...t, builtin: true })), ...userShipTables];
}

function parsedTable(t) {
  if (!shipParsed.has(t.name)) shipParsed.set(t.name, parseRateTable(t.text));
  return shipParsed.get(t.name);
}

/** 지금 고른 요금표와 요금 종류 (없으면 기본 표의 기본 종류) */
function currentShipChoice() {
  const tables = allShipTables();
  const t = tables.find((x) => x.name === marginSettings.shipTable) || tables[0];
  const cols = parsedTable(t).colCount;
  const col = Number.isInteger(marginSettings.shipCol) && marginSettings.shipCol < cols ? marginSettings.shipCol : t.defaultColumn || 0;
  return { table: t, col };
}

function renderShipSelects() {
  shipEls.rate.replaceChildren();
  shipEls.list.replaceChildren();
  for (const t of allShipTables()) {
    const p = parsedTable(t);
    rateColumns(t, p.colCount).forEach((label, col) => {
      const opt = el("option", null, `${t.name} · ${label}`);
      opt.value = `${t.name}\u0000${col}`;
      shipEls.rate.append(opt);
    });
    const vol = t.volumeDivisor ? `, 부피÷${t.volumeDivisor}` : ", 부피무게 없음";
    const item = el("option", null, `${t.name}${t.builtin ? " (기본)" : ""} — ${p.rows.length}줄, 최대 ${p.rows.at(-1)?.kg ?? 0}kg${vol}`);
    item.value = t.name;
    shipEls.list.append(item);
  }
  syncShipRateSelect();
}

function syncShipRateSelect() {
  shipEls.volumeOn.checked = !!marginSettings.shipVolumeOn;
  if (!shipEls.rate.options.length) return; // 요금표를 아직 안 불러옴
  const { table, col } = currentShipChoice();
  shipEls.rate.value = `${table.name}\u0000${col}`;
}

const fmtKg = (n) => `${Math.round(n * 100) / 100}kg`;

/**
 * 실무게·박스 크기가 있으면 요금표에서 배대지 배송비를 찾아 넣는다. 표 단위(0.5kg)로 올린다.
 * - 기본: 실무게로 계산 (훗타운 해상 실제 청구가 실무게 기준이었음, 2026-09 영수증 2건)
 * - [부피무게 적용]을 켜면 실무게와 부피무게(가로×세로×높이 ÷ 요금표의 나눗수) 중 큰 값으로 계산
 * - 꺼져 있어도 부피무게가 더 크면 "부피무게 적용 시 ○○원"을 참고로 보여준다
 */
function applyShipping() {
  const { table, col } = currentShipChoice();
  const rows = parsedTable(table).rows;
  const volumeOn = !!marginSettings.shipVolumeOn;
  const dims = { w: shipEls.dimW.value, l: shipEls.dimL.value, h: shipEls.dimH.value };
  const bw = billableWeight(shipEls.weight.value, dims, table.volumeDivisor);
  const anyDim = [dims.w, dims.l, dims.h].some((v) => String(v).trim() !== "");
  const formula = `${dims.w}×${dims.l}×${dims.h}÷${table.volumeDivisor}`;
  const fail = (text, kind) => {
    shipEls.fee.classList.remove("auto");
    setHint(shipEls.msg, text, kind);
    if (shipFeeAuto) {
      // 무게로 채웠던 배송비는 무게가 없어지면 같이 비운다
      shipFeeAuto = false;
      marginSettings.forwarderFee = 0;
      shipEls.fee.value = "";
      saveCurrentMarginSettings();
      recalc();
    }
  };

  // 요금을 매길 무게: 적용이 켜져 있으면 큰 값, 꺼져 있으면 실무게
  const useKg = volumeOn ? bw.kg : bw.actualKg;
  if (!(useKg > 0)) {
    if (anyDim && !table.volumeDivisor) return fail(`"${table.name}" 요금표는 부피무게 나눗수가 없어 박스 크기를 쓰지 않습니다`, "bad");
    if (anyDim && bw.volumeKg == null) return fail("가로·세로·높이를 모두 넣으세요");
    if (bw.volumeKg != null) {
      // 적용이 꺼져 있고 박스 크기만 있음 → 실무게를 넣도록 안내하고 부피무게 요금은 참고로
      const ref = lookupShipping(rows, bw.volumeKg, col);
      return fail(`실무게를 넣으세요${ref.ok ? ` (부피무게 적용 시 ${ref.billedKg}kg ${won(ref.fee)})` : ""}`);
    }
    return fail("무게나 박스 크기를 넣으면 요금표에서 배송비를 찾아 넣습니다");
  }
  const r = lookupShipping(rows, useKg, col);
  if (!r.ok) return fail(r.error, "bad");

  marginSettings.forwarderFee = r.fee;
  shipFeeAuto = true;
  shipEls.fee.value = String(r.fee);
  shipEls.fee.classList.add("auto");

  // 어떤 무게로 계산했는지 보여준다
  let basis;
  if (volumeOn && bw.by === "volume") {
    basis = bw.actualKg ? `부피 ${fmtKg(bw.volumeKg)}(${formula}) > 실무게 ${fmtKg(bw.actualKg)}` : `부피 ${fmtKg(bw.volumeKg)}(${formula})`;
  } else if (volumeOn && bw.volumeKg != null) {
    basis = `실무게 ${fmtKg(bw.actualKg)} ≥ 부피 ${fmtKg(bw.volumeKg)}`;
  } else {
    basis = `실무게 ${fmtKg(bw.actualKg)}`;
  }
  shipEls.msg.replaceChildren(`${basis} → ${r.billedKg}kg 요금 (${table.name})`);
  shipEls.msg.className = "ship-msg ok";
  // 적용이 꺼져 있는데 부피무게가 더 크면 참고 금액
  if (!volumeOn && bw.volumeKg != null && bw.volumeKg > bw.actualKg) {
    const ref = lookupShipping(rows, bw.volumeKg, col);
    if (ref.ok && ref.fee !== r.fee) {
      shipEls.msg.append(
        el("span", "ref", `부피 ${fmtKg(bw.volumeKg)}(${formula}) — 부피무게 적용 시 ${ref.billedKg}kg ${won(ref.fee)} (+${won(ref.fee - r.fee)})`)
      );
    }
  }
  saveCurrentMarginSettings();
  recalc();
}

function onVolumeToggle() {
  marginSettings.shipVolumeOn = shipEls.volumeOn.checked ? 1 : 0;
  saveCurrentMarginSettings();
  applyShipping();
}

function clearShipInputs() {
  for (const i of [shipEls.weight, shipEls.dimW, shipEls.dimL, shipEls.dimH]) i.value = "";
}

function onShipRateChange() {
  const [name, col] = shipEls.rate.value.split("\u0000");
  marginSettings.shipTable = name;
  marginSettings.shipCol = Number(col);
  saveCurrentMarginSettings();
  applyShipping();
}

async function loadShipTables() {
  const { shipTables } = await chrome.storage.local.get("shipTables");
  userShipTables = Array.isArray(shipTables) ? shipTables : [];
  renderShipSelects();
}

async function addShipTable() {
  const name = shipEls.name.value.trim();
  const text = shipEls.text.value;
  if (!name) return setHint(shipEls.tableMsg, "요금표 이름을 입력하세요", "bad");
  if (DEFAULT_SHIP_TABLES.some((t) => t.name === name)) return setHint(shipEls.tableMsg, "기본 요금표와 다른 이름을 쓰세요", "bad");
  const p = parseRateTable(text);
  if (p.rows.length === 0) return setHint(shipEls.tableMsg, "숫자로 시작하는 줄(무게 요금 …)을 찾지 못했습니다", "bad");
  const divisor = Number(shipEls.divisor.value);
  const entry = { name, text, ...(divisor > 0 ? { volumeDivisor: divisor } : {}) };
  const i = userShipTables.findIndex((t) => t.name === name);
  if (i >= 0) userShipTables[i] = entry;
  else userShipTables.push(entry);
  shipParsed.delete(name);
  await chrome.storage.local.set({ shipTables: userShipTables });
  marginSettings.shipTable = name;
  marginSettings.shipCol = 0;
  saveCurrentMarginSettings();
  renderShipSelects();
  applyShipping();
  shipEls.name.value = "";
  shipEls.text.value = "";
  shipEls.divisor.value = "";
  const skipped = p.errors.length ? ` · 읽지 못한 줄 ${p.errors.length}개` : "";
  setHint(shipEls.tableMsg, `"${name}" ${i >= 0 ? "덮어씀" : "추가"}: ${p.rows.length}줄, 요금 ${p.colCount}종류, 최대 ${p.rows.at(-1).kg}kg${skipped}`, p.errors.length ? "bad" : "ok");
}

async function deleteShipTable() {
  const name = shipEls.list.value;
  if (!name) return setHint(shipEls.tableMsg, "삭제할 요금표를 목록에서 고르세요", "bad");
  if (DEFAULT_SHIP_TABLES.some((t) => t.name === name)) return setHint(shipEls.tableMsg, "기본 요금표는 삭제할 수 없습니다", "bad");
  userShipTables = userShipTables.filter((t) => t.name !== name);
  shipParsed.delete(name);
  await chrome.storage.local.set({ shipTables: userShipTables });
  if (marginSettings.shipTable === name) {
    delete marginSettings.shipTable;
    delete marginSettings.shipCol;
    saveCurrentMarginSettings();
  }
  renderShipSelects();
  applyShipping();
  setHint(shipEls.tableMsg, `"${name}" 요금표를 삭제했습니다`, "ok");
}

// ---------- 관부가세 (예상) ----------

const customsEls = {
  category: $("customs-category"),
  result: $("customs-result"),
  fetch: $("btn-usd-fetch"),
  usdMsg: $("usd-msg"),
  key: $("customs-key"),
  keySave: $("btn-customs-key-save"),
  keyMsg: $("customs-key-msg"),
};

function fillCustomsCategories() {
  customsEls.category.replaceChildren();
  for (const c of CUSTOMS_CATEGORIES) {
    const opt = el("option", null, `${c.name} (${c.rate}%)`);
    opt.value = c.id;
    customsEls.category.append(opt);
  }
  const custom = el("option", null, "직접 입력");
  custom.value = "custom";
  customsEls.category.append(custom);
}

/** 관세율이 품목 기본값과 같으면 그 품목을, 다르면 "직접 입력"을 보여준다 */
function syncCustomsCategory() {
  const rate = Number(marginSettings.customsRate);
  const saved = CUSTOMS_CATEGORIES.find((c) => c.id === marginSettings.customsCategory && c.rate === rate);
  const match = saved || CUSTOMS_CATEGORIES.find((c) => c.rate === rate);
  customsEls.category.value = match ? match.id : "custom";
}

function onCustomsCategoryChange() {
  const c = CUSTOMS_CATEGORIES.find((x) => x.id === customsEls.category.value);
  marginSettings.customsCategory = customsEls.category.value;
  if (c) {
    marginSettings.customsRate = c.rate;
    marginEls.section.querySelector('[data-key="customsRate"]').value = String(c.rate);
  }
  saveCurrentMarginSettings();
  recalc();
}

/** 관부가세 결과 한 줄 */
function renderCustoms(c) {
  const box = customsEls.result;
  box.replaceChildren();
  if (!c) return;
  if (c.off) {
    box.append("관부가세는 총원가에 넣지 않음");
    return;
  }
  if (!c.ok) {
    box.append(c.reason);
    return;
  }
  const usd = `$${c.goodsUsd.toFixed(1)}`;
  const limit = Number(marginSettings.dutyFreeUsd);
  if (c.dutyFree) {
    box.append(`물품가 ${usd} ≤ ${limit}달러 → `, el("span", "free", "면세 (0원)"));
    return;
  }
  box.append(
    `물품가 ${usd} > ${limit}달러 → `,
    el("span", "taxed", `관부가세 약 ${won(c.total)}`),
    el("br"),
    `과세가격 ${won(c.taxBase)} × 관세 ${marginSettings.customsRate}% = ${won(c.duty)} + 부가세 10% ${won(c.vat)}`
  );
}

/** 오늘 날짜를 YYYYMMDD로 (과세환율은 주 단위로 고시되므로 지난 일요일·그 전주도 시도) */
function ymd(d) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * 관세청 과세환율 응답(XML)에서 달러 환율을 찾는다.
 * 항목 이름에 기대지 않고, 글자가 "USD"인 항목이 있는 묶음에서 환율로 보이는 숫자를 찾는다.
 */
function parseUsdRate(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const errMsg = doc.querySelector("errMsg, returnAuthMsg")?.textContent;
  const resultCode = doc.querySelector("resultCode")?.textContent;
  if (errMsg) throw new Error(errMsg);
  if (resultCode && resultCode !== "00") throw new Error(doc.querySelector("resultMsg")?.textContent || `오류 코드 ${resultCode}`);
  for (const node of doc.querySelectorAll("*")) {
    if (node.children.length || node.textContent.trim() !== "USD") continue;
    const item = node.parentElement;
    let rate = null;
    let date = null;
    for (const child of item.children) {
      const t = child.textContent.trim();
      const name = child.tagName.toLowerCase();
      if (/^20\d{6}$/.test(t)) date = date || t;
      else if (/^\d+(\.\d+)?$/.test(t)) {
        const n = Number(t);
        // 환율 항목 이름(fxrt 등)을 우선, 없으면 원/달러로 그럴듯한 숫자
        if (/fxrt|rate|exch/.test(name) || (rate == null && n > 500 && n < 5000)) rate = n;
      }
    }
    if (rate) return { rate, date };
  }
  return null;
}

async function fetchUsdRate({ silent } = {}) {
  const { customsApiKey } = await chrome.storage.local.get("customsApiKey");
  if (!customsApiKey) {
    if (!silent) {
      setHint(customsEls.usdMsg, "설정에서 관세청 API 키를 먼저 넣으세요", "bad");
      els.settings.open = true;
    }
    return;
  }
  // 공공데이터포털 키는 인코딩된 것(%)과 안 된 것이 있어, 한 번 풀었다가 다시 인코딩한다
  let key = customsApiKey.trim();
  try {
    if (key.includes("%")) key = decodeURIComponent(key);
  } catch {
    // 그대로 사용
  }
  setHint(customsEls.usdMsg, "불러오는 중...");
  const today = new Date();
  const sunday = new Date(today);
  sunday.setDate(today.getDate() - today.getDay());
  const prevSunday = new Date(sunday);
  prevSunday.setDate(sunday.getDate() - 7);
  let lastErr = null;
  for (const d of [today, sunday, prevSunday]) {
    const url =
      "https://apis.data.go.kr/1220000/retrieveTrifFxrtInfo/getRetrieveTrifFxrtInfo" +
      `?serviceKey=${encodeURIComponent(key)}&aplyBgnDt=${ymd(d)}&weekFxrtTpcd=2`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const found = parseUsdRate(text);
      if (found) {
        marginSettings.usdRate = found.rate;
        marginEls.section.querySelector('[data-key="usdRate"]').value = String(found.rate);
        const when = found.date ? `${found.date.slice(0, 4)}-${found.date.slice(4, 6)}-${found.date.slice(6)} 적용` : "";
        await chrome.storage.local.set({ marginSettings, usdRateInfo: { rate: found.rate, date: found.date, fetchedAt: Date.now() } });
        setHint(customsEls.usdMsg, `관세청 과세환율 ${found.rate}원/$ ${when}`, "ok");
        recalc();
        return;
      }
    } catch (err) {
      lastErr = err;
      if (/KEY|키|인증|접근거부/i.test(err.message)) break; // 키 문제는 날짜를 바꿔도 같다
    }
  }
  console.error("관세청 과세환율 불러오기 실패:", lastErr);
  const msg = lastErr
    ? /KEY|키|인증|접근거부/i.test(lastErr.message)
      ? `API 키를 확인하세요 (${lastErr.message}) — 활용신청 승인 후 1~2시간 뒤부터 쓸 수 있습니다`
      : `불러오지 못했습니다 (${lastErr.message})`
    : "응답에서 달러 환율을 찾지 못했습니다";
  setHint(customsEls.usdMsg, msg + " — 달러 환율은 직접 입력해도 됩니다", "bad");
}

/** 키가 있고 이번 주 환율을 아직 안 불러왔으면 패널을 열 때 자동으로 불러온다 */
async function autoFetchUsdRate() {
  const { customsApiKey, usdRateInfo } = await chrome.storage.local.get(["customsApiKey", "usdRateInfo"]);
  if (usdRateInfo?.rate) {
    const d = usdRateInfo.date;
    setHint(customsEls.usdMsg, `관세청 과세환율 ${usdRateInfo.rate}원/$${d ? ` (${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)} 적용)` : ""}`, "ok");
  }
  if (!customsApiKey) return;
  const fresh = usdRateInfo?.fetchedAt && Date.now() - usdRateInfo.fetchedAt < 12 * 3600 * 1000;
  if (!fresh) await fetchUsdRate({ silent: true });
}

async function loadCustomsKey() {
  const { customsApiKey = "" } = await chrome.storage.local.get("customsApiKey");
  customsEls.key.value = customsApiKey;
}

async function saveCustomsKey() {
  const customsApiKey = customsEls.key.value.trim();
  await chrome.storage.local.set({ customsApiKey });
  setHint(customsEls.keyMsg, customsApiKey ? "저장했습니다 — 과세환율을 불러옵니다" : "키를 지웠습니다", "ok");
  if (customsApiKey) await fetchUsdRate();
}

/** 지금 입력값은 다음에 패널을 열 때도 그대로 나오도록 저장해 둔다 */
function saveCurrentMarginSettings() {
  // 무게로 자동으로 채운 배송비는 저장하지 않는다 (무게도 저장하지 않으므로)
  const toSave = shipFeeAuto ? { ...marginSettings, forwarderFee: 0 } : marginSettings;
  chrome.storage.local.set({ marginSettings: toSave }).catch((err) => console.error("마진 입력값 저장 실패:", err));
}

/**
 * 예전 버전은 무게로 자동으로 채운 배송비까지 저장했다. 저장된 배송비가 요금표에 있는 금액과
 * 똑같으면 자동 값으로 보고 한 번만 비운다 (직접 넣은 값은 보통 요금표 금액과 다르다).
 */
async function clearStaleAutoShipFee() {
  const { forwarderAutoCleared } = await chrome.storage.local.get("forwarderAutoCleared");
  if (forwarderAutoCleared) return;
  const fee = Number(marginSettings.forwarderFee);
  const inTable = fee > 0 && allShipTables().some((t) => parsedTable(t).rows.some((row) => row.fees.includes(fee)));
  if (inTable && !shipFeeAuto) {
    marginSettings.forwarderFee = 0;
    fillCostInputs();
    recalc();
  }
  await chrome.storage.local.set({ forwarderAutoCleared: true });
  if (inTable) saveCurrentMarginSettings();
}

async function loadMarginSettings() {
  const { marginSettings: saved, marginPresets } = await chrome.storage.local.get(["marginSettings", "marginPresets"]);
  marginSettings = { ...MARGIN_DEFAULTS, ...(saved || {}) };
  // 예전 기본값(배대지→국내 배송비 8,000원)이 저장돼 있으면 한 번만 비운다
  const { forwarderDefaultCleared } = await chrome.storage.local.get("forwarderDefaultCleared");
  if (!forwarderDefaultCleared) {
    if (Number(marginSettings.forwarderFee) === 8000) marginSettings.forwarderFee = 0;
    chrome.storage.local.set({ forwarderDefaultCleared: true, marginSettings }).catch(() => {});
  }
  presets = Array.isArray(marginPresets) ? marginPresets : [];
  fillCostInputs();
  renderPresets();
}

function onCostInput(e) {
  const key = e.target.dataset.key;
  const v = e.target.value.trim();
  if (e.target.type === "checkbox") marginSettings[key] = e.target.checked ? 1 : 0;
  else if (key === "usdRate") marginSettings[key] = v === "" ? 0 : Number(v); // 비우면 관부가세 계산 안 함
  else if (key === "forwarderFee") marginSettings[key] = v === "" ? 0 : Number(v); // 비우면 배송비 0 (기본도 빈칸)
  else marginSettings[key] = v === "" ? NaN : Number(v); // 비우면 계산에서 "숫자를 확인하세요"
  if (key === "customsRate") syncCustomsCategory();
  if (key === "forwarderFee") shipFeeAuto = false; // 직접 넣은 값은 저장한다
  if (key === "forwarderFee" && shipEls.fee.classList.contains("auto")) {
    // 배송비를 직접 고치면 무게로 찾은 값 대신 그 값을 쓴다
    clearShipInputs();
    shipEls.fee.classList.remove("auto");
    setHint(shipEls.msg, "배송비를 직접 입력했습니다 (무게를 넣으면 다시 요금표로 계산)");
  }
  marginEls.presetSelect.value = ""; // 불러온 설정에서 값이 바뀜
  updatePresetDeleteButton();
  recalc();
  if (Number.isFinite(marginSettings[key])) saveCurrentMarginSettings();
}

function onSalePriceInput() {
  const v = marginEls.salePrice.value.trim();
  salePriceOverride = v === "" ? null : Number(v);
  recalc();
}

async function resetMarginSettings() {
  marginSettings = { ...MARGIN_DEFAULTS, usdRate: marginSettings.usdRate }; // 불러온 과세환율은 유지
  shipFeeAuto = false;
  salePriceOverride = null;
  splitPriceOverride = null;
  saveCurrentMarginSettings();
  fillCostInputs();
  marginEls.presetSelect.value = "";
  updatePresetDeleteButton();
  applyShipping();
  recalc();
}

// ---------- 저장한 설정 (프리셋) ----------

function setPresetMsg(text, kind) {
  setHint(marginEls.presetMsg, text, kind);
  if (text) setTimeout(() => setHint(marginEls.presetMsg, ""), 2500);
}

function renderPresets() {
  const selected = marginEls.presetSelect.value;
  marginEls.presetSelect.replaceChildren(el("option", null, presets.length ? "설정 불러오기" : "저장한 설정 없음"));
  marginEls.presetSelect.firstChild.value = "";
  for (const p of presets) {
    const opt = el("option", null, p.name);
    opt.value = p.name;
    marginEls.presetSelect.append(opt);
  }
  marginEls.presetSelect.value = presets.some((p) => p.name === selected) ? selected : "";
  updatePresetDeleteButton();
}

function updatePresetDeleteButton() {
  marginEls.presetDelete.hidden = !marginEls.presetSelect.value;
}

async function savePresets() {
  await chrome.storage.local.set({ marginPresets: presets });
}

/** 지금 입력한 수수료·배송비 등을 이름을 붙여 저장한다 (상품가·판매가는 상품마다 다르므로 저장하지 않음) */
async function saveCurrentAsPreset() {
  const name = marginEls.presetName.value.trim();
  if (!name) {
    setPresetMsg("저장 이름을 입력하세요", "bad");
    marginEls.presetName.focus();
    return;
  }
  const bad = Object.keys(MARGIN_DEFAULTS).find((k) => !Number.isFinite(Number(marginSettings[k])));
  if (bad) {
    setPresetMsg("빈 칸이나 잘못된 숫자가 있어 저장할 수 없습니다", "bad");
    return;
  }
  // 달러 환율은 매주 바뀌므로 저장하지 않는다 (불러올 때 지금 환율을 그대로 씀)
  const settings = Object.fromEntries(
    Object.keys(MARGIN_DEFAULTS)
      .filter((k) => k !== "usdRate")
      .map((k) => [k, Number(marginSettings[k])])
  );
  if (marginSettings.customsCategory) settings.customsCategory = marginSettings.customsCategory;
  // 배송 요금표와 요금 종류도 함께 저장 (무게는 상품마다 다르므로 저장하지 않음)
  const ship = currentShipChoice();
  settings.shipTable = ship.table.name;
  settings.shipCol = ship.col;
  settings.shipVolumeOn = marginSettings.shipVolumeOn ? 1 : 0;
  if (shipFeeAuto) settings.forwarderFee = 0; // 무게로 찾은 배송비는 상품마다 다르므로 저장하지 않음
  const i = presets.findIndex((p) => p.name === name);
  if (i >= 0) presets[i] = { name, settings };
  else presets.push({ name, settings });
  await savePresets();
  renderPresets();
  marginEls.presetSelect.value = name;
  updatePresetDeleteButton();
  marginEls.presetName.value = "";
  setPresetMsg(i >= 0 ? `"${name}" 설정을 덮어썼습니다` : `"${name}" 설정을 저장했습니다`, "ok");
}

function loadPreset(name) {
  const p = presets.find((x) => x.name === name);
  if (!p) return;
  marginSettings = { ...MARGIN_DEFAULTS, ...p.settings, usdRate: marginSettings.usdRate };
  shipFeeAuto = false; // 불러온 배송비는 설정에 저장된 값 (무게가 없으면 그대로 둔다)
  fillCostInputs();
  applyShipping(); // 무게가 있으면 불러온 요금표로 배송비를 다시 계산
  saveCurrentMarginSettings();
  updatePresetDeleteButton();
  recalc();
  setPresetMsg(`"${name}" 설정을 불러왔습니다`, "ok");
}

async function deleteSelectedPreset() {
  const name = marginEls.presetSelect.value;
  if (!name) return;
  presets = presets.filter((p) => p.name !== name);
  await savePresets();
  marginEls.presetSelect.value = "";
  renderPresets();
  setPresetMsg(`"${name}" 설정을 삭제했습니다`, "ok");
}

// ---------- 용어집 (은어·업계 용어) ----------

const glossaryEls = {
  text: $("glossary-text"),
  save: $("btn-glossary-save"),
  merge: $("btn-glossary-merge"),
  msg: $("glossary-msg"),
};

/** 용어집 글을 적용하고, 잘못된 줄을 알려준다 */
function applyGlossaryText(text) {
  const result = parseGlossary(text);
  setGlossary(result.entries);
  pageTranslateCache.clear(); // 용어가 바뀌었으니 페이지 번역을 새로 한다
  return result;
}

function glossaryResultMessage({ entries, errors, duplicates = [] }, prefix) {
  let msg = `${prefix} 용어 ${entries.length}개`;
  if (duplicates.length) {
    const shown = duplicates.slice(0, 3).map((d) => `${d.term}(${d.lines.join("·")}번째 줄)`).join(", ");
    msg += ` · 겹치는 원문 ${duplicates.length}개는 아래 줄이 우선: ${shown}${duplicates.length > 3 ? " 등" : ""}`;
  }
  if (errors.length === 0) return [msg, "ok"];
  const lines = errors.slice(0, 5).map((e) => e.line).join(", ");
  console.error("용어집 형식 오류:", errors);
  return [`${msg} — 형식이 틀린 줄 ${errors.length}개는 빼고 적용 (${lines}번째 줄${errors.length > 5 ? " 등" : ""}: "원문 : 번역" 형식인지 확인)`, "bad"];
}

async function loadGlossary() {
  const { glossaryText } = await chrome.storage.local.get("glossaryText");
  const text = typeof glossaryText === "string" ? glossaryText : DEFAULT_GLOSSARY_TEXT;
  glossaryEls.text.value = text;
  const result = applyGlossaryText(text);
  if (result.errors.length) setHint(glossaryEls.msg, ...glossaryResultMessage(result, "적용 중인"));
}

async function saveGlossary() {
  const text = glossaryEls.text.value;
  const result = applyGlossaryText(text);
  await chrome.storage.local.set({ glossaryText: text });
  setHint(glossaryEls.msg, ...glossaryResultMessage(result, "저장했습니다:"));
}

async function mergeGlossary() {
  const { text, added } = mergeDefaultGlossary(glossaryEls.text.value);
  if (added === 0) {
    setHint(glossaryEls.msg, "기본 용어가 이미 모두 들어 있습니다", "ok");
    return;
  }
  glossaryEls.text.value = text;
  await saveGlossary();
  setHint(glossaryEls.msg, `기본 용어 ${added}개를 추가하고 저장했습니다`, "ok");
}

// ---------- 메시지 ----------

function onMessage(msg, sender, sendResponse) {
  if (msg?.type === "PROCESS_REGION") {
    if (msg.region?.windowId !== myWindowId) return; // 다른 창의 패널이 처리한다
    if (busy) {
      sendResponse({ accepted: false, error: "이전 분석이 끝난 뒤 다시 시도하세요" });
      return;
    }
    sendResponse({ accepted: true });
    processRegion(msg.region);
  } else if (msg?.type === "SELECT_CANCELLED") {
    if (sender.tab?.windowId === myWindowId) {
      selectingTabId = null;
      setStatus("선택을 취소했습니다");
    }
  } else if (msg?.type === "TRANSLATE_TEXTS") {
    // [페이지 번역]: content.js가 보낸 문장 묶음을 번역해 돌려준다
    if (sender.tab?.windowId !== myWindowId) return;
    if (msg.progress) setStatus(`페이지 번역 중... ${msg.progress.done}/${msg.progress.total}`);
    translateTextsForPage(msg.texts)
      .then((ko) => sendResponse({ ko }))
      .catch((err) => {
        console.error("페이지 번역 실패:", err);
        sendResponse({ error: err?.message || String(err) });
      });
    return true; // 비동기 응답
  } else if (msg?.type === "PAGE_TRANSLATE_DONE") {
    if (sender.tab?.windowId !== myWindowId) return;
    if (msg.error) {
      showTopError(`페이지 번역 실패: ${msg.error}`);
      setStatus("페이지 번역 실패");
    } else {
      setStatus(msg.count ? `페이지 번역 완료 (${msg.count}곳)` : "번역할 중국어가 없습니다");
    }
    setPageTranslateButton(!!msg.on);
  }
}

/** [분석]으로 패널이 새로 열린 경우: background에 보관된 요청을 가져온다 */
async function pickUpPendingRegion() {
  // 패널이 열리는 것과 background가 보관하는 순서가 엇갈릴 수 있어 잠시 몇 번 확인한다
  for (let i = 0; i < 10; i++) {
    const res = await chrome.runtime.sendMessage({ type: "GET_PENDING_REGION", windowId: myWindowId }).catch(() => null);
    if (res?.region) {
      if (!busy) processRegion(res.region);
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

// ---------- 시작 ----------

for (const r of els.engineRadios) r.addEventListener("change", onEngineChange);
els.btnCheckOcr.addEventListener("click", checkOcr);
els.ocrUrl.addEventListener("change", saveOcrUrl);
els.btnSaveKey.addEventListener("click", saveApiKey);
els.apiKey.addEventListener("keydown", (e) => {
  if (e.key === "Enter") saveApiKey();
});
marginEls.yuan.addEventListener("input", () => {
  for (const b of marginEls.choices.querySelectorAll("button")) b.classList.remove("selected");
  salePriceOverride = null; // 다른 상품가 → 추천가부터 다시
  splitPriceOverride = null;
  recalc();
});
for (const input of marginEls.costInputs) input.addEventListener("input", onCostInput);
customsEls.category.addEventListener("change", onCustomsCategoryChange);
customsEls.fetch.addEventListener("click", () => fetchUsdRate().catch((err) => console.error("과세환율 불러오기 실패:", err)));
customsEls.keySave.addEventListener("click", () => saveCustomsKey().catch((err) => console.error("관세청 키 저장 실패:", err)));
for (const i of [shipEls.weight, shipEls.dimW, shipEls.dimL, shipEls.dimH]) i.addEventListener("input", applyShipping);
shipEls.weight.addEventListener("input", recalc); // 실무게를 넣어야 도장이 찍히므로 요금이 같아도 다시 확인
shipEls.volumeOn.addEventListener("change", onVolumeToggle);
shipEls.rate.addEventListener("change", onShipRateChange);
shipEls.add.addEventListener("click", () =>
  addShipTable().catch((err) => {
    console.error("요금표 추가 실패:", err);
    setHint(shipEls.tableMsg, "요금표를 추가하지 못했습니다", "bad");
  })
);
shipEls.del.addEventListener("click", () => deleteShipTable().catch((err) => console.error("요금표 삭제 실패:", err)));
marginEls.salePrice.addEventListener("input", onSalePriceInput);
marginEls.salePrice.addEventListener("blur", recalc);
marginEls.reset.addEventListener("click", () => resetMarginSettings().catch((err) => console.error(err)));
marginEls.presetSave.addEventListener("click", () =>
  saveCurrentAsPreset().catch((err) => {
    console.error("설정 저장 실패:", err);
    setPresetMsg("저장하지 못했습니다", "bad");
  })
);
marginEls.presetName.addEventListener("keydown", (e) => {
  if (e.key === "Enter") marginEls.presetSave.click();
});
marginEls.presetSelect.addEventListener("change", () => loadPreset(marginEls.presetSelect.value));
marginEls.presetDelete.addEventListener("click", () => deleteSelectedPreset().catch((err) => console.error(err)));
els.btnSelect.addEventListener("click", () =>
  startSelect().catch((err) => {
    console.error("영역 선택 시작 실패:", err);
    showTopError(`영역 선택을 시작하지 못했습니다 (원인: ${err?.message || err})`);
  })
);
els.btnPageTranslate.addEventListener("click", () => togglePageTranslate());
document.addEventListener("keydown", onPanelKeyDown);
glossaryEls.save.addEventListener("click", () =>
  saveGlossary().catch((err) => {
    console.error("용어집 저장 실패:", err);
    setHint(glossaryEls.msg, "저장하지 못했습니다", "bad");
  })
);
glossaryEls.merge.addEventListener("click", () => mergeGlossary().catch((err) => console.error("기본 용어 합치기 실패:", err)));
// 탭을 바꾸거나 페이지가 새로 열리면 [페이지 번역] 버튼을 그 탭 상태(기본 꺼짐)에 맞춘다
chrome.tabs.onActivated.addListener(({ windowId }) => {
  if (windowId === myWindowId) refreshPageTranslateButton();
});
chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (tab.active && tab.windowId === myWindowId && info.status) refreshPageTranslateButton();
});

(async () => {
  myWindowId = (await chrome.windows.getCurrent()).id;
  chrome.runtime.onMessage.addListener(onMessage);
  await loadSettings();
  await loadGlossary();
  fillCustomsCategories();
  await loadMarginSettings();
  await loadShipTables();
  await clearStaleAutoShipFee();
  await loadCustomsKey();
  autoFetchUsdRate().catch((err) => console.error("과세환율 자동 불러오기 실패:", err));
  await refreshPageTranslateButton();
  await pickUpPendingRegion();
})().catch((err) => console.error("패널 시작 실패:", err));
