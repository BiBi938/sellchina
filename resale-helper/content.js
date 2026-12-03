// 페이지 위 영역 선택: 오버레이, 드래그, 빨간 박스, 크기 입력 툴바
// 오버레이·박스·툴바는 페이지 CSS의 영향을 받지 않도록 Shadow DOM 안에 만든다.
// 좌표는 모두 뷰포트 기준(clientX/clientY, CSS px)이고, 요소는 position: fixed를 쓴다.

(() => {
  // 같은 페이지에 두 번 주입되어도 한 번만 동작하게 한다.
  // 단, 확장을 새로고침하면 예전 스크립트는 연결이 끊긴 채 남으므로, 살아 있을 때만 건너뛴다.
  try {
    if (window.__resaleHelperAlive?.()) return;
  } catch {
    // 예전 스크립트의 확인 함수가 오류를 내면 끊긴 것으로 본다
  }
  window.__resaleHelperAlive = () => {
    try {
      return !!chrome.runtime?.id;
    } catch {
      return false;
    }
  };

  const MIN_SIZE = 10;
  const Z_MAX = 2147483647;

  let host = null; // Shadow DOM을 붙이는 요소 (확장 자신의 UI 전체)
  let ui = null; // { overlay, box, toolbar, inputW, inputH, msg }
  let box = null; // { x, y, w, h } 현재 박스 (뷰포트 기준 CSS px)
  let drag = null; // 드래그 시작점 { x, y }
  let busy = false; // [분석]을 눌러 결과를 기다리는 중

  const STYLE = `
    :host { all: initial; }
    .overlay {
      position: fixed; inset: 0; z-index: ${Z_MAX};
      cursor: crosshair; background: rgba(0, 0, 0, 0.25);
      outline: none; user-select: none;
    }
    .overlay.has-box { background: transparent; }
    .box {
      position: fixed; z-index: ${Z_MAX}; display: none; box-sizing: border-box;
      border: 3px solid #ff0000; pointer-events: none;
      /* 박스 바깥만 어둡게 */
      box-shadow: 0 0 0 99999px rgba(0, 0, 0, 0.25);
    }
    .toolbar {
      position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: ${Z_MAX};
      display: none; align-items: center; gap: 6px; padding: 8px 10px;
      background: #fff; color: #222; border-radius: 8px; box-shadow: 0 2px 12px rgba(0,0,0,.3);
      font: 14px "Malgun Gothic", "Apple SD Gothic Neo", system-ui, sans-serif; cursor: default;
    }
    .toolbar input {
      width: 64px; padding: 4px 6px; border: 1px solid #bbb; border-radius: 4px;
      font: inherit; text-align: right;
    }
    .toolbar button {
      padding: 4px 10px; border: 1px solid #bbb; border-radius: 4px; background: #fff;
      font: inherit; cursor: pointer;
    }
    .toolbar button.primary { background: #d93025; border-color: #d93025; color: #fff; font-weight: bold; }
    .msg { color: #b3261e; font-size: 12px; margin-left: 4px; }
    .msg:empty { display: none; }
    .hint {
      position: fixed; top: 12px; left: 50%; transform: translateX(-50%); z-index: ${Z_MAX};
      padding: 6px 12px; background: rgba(0,0,0,.75); color: #fff; border-radius: 6px;
      font: 14px "Malgun Gothic", system-ui, sans-serif; pointer-events: none;
    }
  `;

  // ---------- UI 만들기 / 없애기 ----------

  function createUi() {
    host = document.createElement("resale-helper-overlay");
    host.style.cssText = `all: initial; position: fixed; inset: 0; z-index: ${Z_MAX};`;
    const shadow = host.attachShadow({ mode: "closed" });
    shadow.innerHTML = `
      <style>${STYLE}</style>
      <div class="overlay" tabindex="-1"></div>
      <div class="box"></div>
      <div class="hint">드래그해서 영역을 선택하세요 (Esc: 취소)</div>
      <div class="toolbar">
        <input class="w" type="number" min="${MIN_SIZE}" step="1" title="가로 (px)">
        <span>x</span>
        <input class="h" type="number" min="${MIN_SIZE}" step="1" title="세로 (px)">
        <button class="primary analyze">분석</button>
        <button class="reselect">다시 선택</button>
        <button class="cancel">취소</button>
        <span class="msg"></span>
      </div>
    `;
    ui = {
      overlay: shadow.querySelector(".overlay"),
      box: shadow.querySelector(".box"),
      hint: shadow.querySelector(".hint"),
      toolbar: shadow.querySelector(".toolbar"),
      inputW: shadow.querySelector(".w"),
      inputH: shadow.querySelector(".h"),
      msg: shadow.querySelector(".msg"),
    };

    ui.overlay.addEventListener("pointerdown", onPointerDown);
    ui.overlay.addEventListener("pointermove", onPointerMove);
    ui.overlay.addEventListener("pointerup", onPointerUp);
    ui.inputW.addEventListener("input", () => onSizeInput(false));
    ui.inputH.addEventListener("input", () => onSizeInput(false));
    ui.inputW.addEventListener("change", () => onSizeInput(true));
    ui.inputH.addEventListener("change", () => onSizeInput(true));
    for (const input of [ui.inputW, ui.inputH]) {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") analyze();
      });
    }
    shadow.querySelector(".analyze").addEventListener("click", analyze);
    shadow.querySelector(".reselect").addEventListener("click", resetBox);
    shadow.querySelector(".cancel").addEventListener("click", () => endSelect(true));

    document.documentElement.append(host);
    window.addEventListener("keydown", onKeyDown, true);
    // Esc를 페이지에서 받을 수 있도록 오버레이에 키보드 포커스를 준다
    // (사이드 패널 버튼을 누른 직후에는 포커스가 패널에 있어 페이지가 키를 못 받는다)
    focusOverlay();
  }

  function focusOverlay() {
    try {
      window.focus();
      ui?.overlay.focus({ preventScroll: true });
    } catch {
      // 포커스를 못 옮겨도 패널의 Esc 처리로 취소할 수 있다
    }
  }

  /** 오버레이를 없앤다. cancelled가 true면 패널에 취소를 알린다. */
  function endSelect(cancelled) {
    window.removeEventListener("keydown", onKeyDown, true);
    host?.remove();
    host = ui = box = drag = null;
    busy = false;
    if (cancelled) chrome.runtime.sendMessage({ type: "SELECT_CANCELLED" }).catch(() => {});
  }

  function startSelect() {
    if (host) endSelect(false);
    createUi();
  }

  // ---------- 박스 그리기 ----------

  function drawBox() {
    if (!box) {
      ui.box.style.display = "none";
      ui.overlay.classList.remove("has-box");
      return;
    }
    Object.assign(ui.box.style, {
      display: "block",
      left: `${box.x}px`,
      top: `${box.y}px`,
      width: `${box.w}px`,
      height: `${box.h}px`,
    });
    ui.overlay.classList.add("has-box");
  }

  function showToolbar() {
    ui.inputW.value = String(box.w);
    ui.inputH.value = String(box.h);
    ui.msg.textContent = "";
    ui.toolbar.style.display = "flex";
    ui.hint.style.display = "none";
  }

  function resetBox() {
    box = null;
    drawBox();
    ui.toolbar.style.display = "none";
    ui.hint.style.display = "block";
  }

  // ---------- 드래그 ----------

  function onPointerDown(e) {
    if (e.button !== 0 || busy) return;
    // preventDefault()를 하면 클릭해도 키보드 포커스가 페이지로 오지 않아 Esc가 안 먹으므로,
    // 대신 오버레이에 직접 포커스를 준다 (글자 선택은 CSS user-select: none으로 막음)
    focusOverlay();
    ui.overlay.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY };
    box = { x: e.clientX, y: e.clientY, w: 0, h: 0 };
    ui.toolbar.style.display = "none";
    ui.hint.style.display = "none";
    drawBox();
  }

  function onPointerMove(e) {
    if (!drag) return;
    // 뷰포트 밖으로 나가지 않게 자른다
    const cx = Math.min(Math.max(e.clientX, 0), window.innerWidth);
    const cy = Math.min(Math.max(e.clientY, 0), window.innerHeight);
    box = {
      x: Math.round(Math.min(drag.x, cx)),
      y: Math.round(Math.min(drag.y, cy)),
      w: Math.round(Math.abs(cx - drag.x)),
      h: Math.round(Math.abs(cy - drag.y)),
    };
    drawBox();
  }

  function onPointerUp(e) {
    if (!drag) return;
    onPointerMove(e);
    drag = null;
    if (box.w === 0 && box.h === 0) {
      // 클릭만 한 경우: 선택 없음
      resetBox();
      return;
    }
    showToolbar();
    if (box.w < MIN_SIZE || box.h < MIN_SIZE) ui.msg.textContent = "영역이 너무 작습니다";
  }

  // ---------- 크기 입력칸 (왼쪽 위 모서리 고정) ----------

  /** @param {boolean} commit true면 입력칸 값도 제한된 값으로 고쳐 쓴다 (입력 중에는 고치지 않음) */
  function onSizeInput(commit) {
    if (!box) return;
    const maxW = Math.floor(window.innerWidth - box.x);
    const maxH = Math.floor(window.innerHeight - box.y);
    const clamp = (v, max, fallback) => {
      const n = Math.round(Number(v));
      if (!Number.isFinite(n)) return fallback;
      return Math.min(Math.max(n, MIN_SIZE), max);
    };
    box.w = clamp(ui.inputW.value, maxW, box.w);
    box.h = clamp(ui.inputH.value, maxH, box.h);
    ui.inputW.max = String(maxW);
    ui.inputH.max = String(maxH);
    if (commit) {
      ui.inputW.value = String(box.w);
      ui.inputH.value = String(box.h);
    }
    ui.msg.textContent = "";
    drawBox();
  }

  // ---------- 키보드 ----------

  function onKeyDown(e) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      endSelect(true);
    }
  }

  // ---------- 박스 안 페이지 글자 (F3) ----------

  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);
  const MAX_TEXT_NODES = 20000; // 아주 큰 페이지에서 멈추지 않도록 상한
  const MAX_PAGE_TEXT = 20000; // 보낼 글자 수 상한

  const overlaps = (r, b) =>
    r.width > 0 && r.height > 0 && r.right > b.x && r.left < b.x + b.w && r.bottom > b.y && r.top < b.y + b.h;

  /** 점 (x, y)가 박스 안에 있는지 */
  const isInside = (x, y, b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;

  /**
   * 점 (x, y)에서 글자의 요소보다 위에 다른 요소가 덮고 있는지 (그림 뒤에 깔린 글자 등).
   * 확장 자신의 오버레이(host)는 건너뛴다. 글자 요소나 그 조상·자손이 먼저 나오면 보이는 것으로 본다.
   */
  function isCovered(elem, x, y) {
    for (const top of document.elementsFromPoint(x, y)) {
      if (host && (top === host || host.contains(top))) continue;
      return !(top === elem || elem.contains(top) || top.contains(elem));
    }
    return false;
  }

  /** 보이지 않는 요소(display:none, visibility:hidden, opacity 0, 숨겨진 조상)인지 */
  function isHidden(elem) {
    if (typeof elem.checkVisibility === "function") {
      return !elem.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
    }
    const cs = getComputedStyle(elem);
    return cs.display === "none" || cs.visibility === "hidden" || elem.getClientRects().length === 0;
  }

  /** 크기가 0이고 넘친 내용을 잘라내는 요소 (글자가 화면에 보이지 않음) */
  function isZeroSizeClipped(elem) {
    const r = elem.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return false;
    const cs = getComputedStyle(elem);
    return cs.overflowX !== "visible" || cs.overflowY !== "visible";
  }

  /**
   * 박스와 겹치는 텍스트 노드의 글자만 모은다. (크롬 번역이 켜져 있으면 번역된 한국어가 읽힌다)
   * @param {{x:number,y:number,w:number,h:number}} b 뷰포트 기준 박스
   */
  function collectPageText(b) {
    if (!document.body) return "";
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const texts = [];
    let total = 0;
    let count = 0;
    for (let node = walker.nextNode(); node && count < MAX_TEXT_NODES; node = walker.nextNode()) {
      count++;
      const text = node.textContent.replace(/\s+/g, " ").trim();
      if (!text) continue; // 빈 문자열은 버린다
      const parent = node.parentElement;
      if (!parent || SKIP_TAGS.has(parent.tagName.toUpperCase())) continue;
      if (host && host.contains(parent)) continue; // 확장 자신의 오버레이 안 글자 제외
      if (isHidden(parent) || isZeroSizeClipped(parent)) continue;

      range.selectNodeContents(node);
      // 전체 범위로 먼저 걸러내고(PRD), 여러 줄로 감긴 글자는 실제 줄 단위로 다시 확인한다
      if (!overlaps(range.getBoundingClientRect(), b)) continue; // 크기 0이면 여기서 빠진다
      // 박스 가장자리에 살짝 걸친 글자(작성자 이름·팔로우 버튼 등)는 빼고,
      // 줄의 가운데 점이 박스 안에 있고 그 점에서 실제로 보이는(다른 요소에 가려지지 않은) 줄이 있을 때만 넣는다
      const visibleLine = [...range.getClientRects()].some((r) => {
        if (!overlaps(r, b)) return false;
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        return isInside(cx, cy, b) && !isCovered(parent, cx, cy);
      });
      if (!visibleLine) continue;

      texts.push(text);
      total += text.length + 1;
      if (total > MAX_PAGE_TEXT) break;
    }
    return texts.join("\n").slice(0, MAX_PAGE_TEXT);
  }

  // ---------- 분석 ----------

  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

  async function analyze() {
    if (!box || busy) return;
    // 입력칸 값(또는 드래그한 크기)이 10보다 작으면 늘리지 않고 막는다
    const typedW = Number(ui.inputW.value);
    const typedH = Number(ui.inputH.value);
    if (!(typedW >= MIN_SIZE && typedH >= MIN_SIZE) || box.w < MIN_SIZE || box.h < MIN_SIZE) {
      console.error("[Sell_China] 영역이 너무 작습니다:", { ...box, typedW, typedH });
      ui.msg.textContent = "영역이 너무 작습니다";
      return;
    }
    onSizeInput(true);
    busy = true;
    const region = { ...box };
    let pageText = "";
    try {
      pageText = collectPageText(region);
    } catch (err) {
      console.error("[Sell_China] 페이지 글자 수집 실패:", err);
    }

    // 빨간 테두리·툴바가 캡처에 찍히지 않도록 숨기고, 화면에 반영될 때까지 두 프레임 기다린다
    host.style.display = "none";
    await nextFrame();
    await nextFrame();

    let res;
    try {
      res = await chrome.runtime.sendMessage({
        type: "REGION_SELECTED",
        box: region,
        // 캡처 이미지는 실제 화면 픽셀 단위라서, 사이드 패널이 이 값을 곱해 박스를 자른다
        dpr: window.devicePixelRatio,
        viewport: { w: window.innerWidth, h: window.innerHeight },
        pageText, // 박스 안 페이지 글자 (LLM에 보내지 않고 패널에 그대로 표시)
      });
    } catch (err) {
      console.error("[Sell_China] REGION_SELECTED 전송 실패:", err);
      res = { ok: false, error: "확장 프로그램과 연결이 끊겼습니다 — 페이지를 새로고침하세요" };
    }

    if (!res?.ok && host) {
      // 패널을 열지 못한 경우 등: 오버레이를 다시 보여주고 안내한다
      host.style.display = "";
      busy = false;
      console.error("[Sell_China] 분석 시작 실패:", res);
      ui.msg.textContent = res?.error || "분석을 시작하지 못했습니다";
    }
    // 성공하면 사이드 패널이 캡처 직후 END_SELECT를 보내 오버레이를 없앤다
  }

  // ---------- [페이지 번역] (패널 버튼으로 켤 때만 동작) ----------
  // 크롬 번역이 안 먹히는 사이트용: 페이지의 중국어 텍스트 노드를 한국어로 바꾸고, 끄면 원래 글자로 되돌린다.
  // 번역 자체는 사이드 패널이 크롬 내장 번역으로 한다 (무료, PC 안에서 처리, LLM 아님).

  const PT_HAN = /[一-鿿]/;
  const PT_SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "INPUT", "SELECT", "OPTION"]);
  const PT_BATCH = 40; // 한 번에 패널로 보내는 문장 수
  const PT_MAX_NODES = 5000; // 한 번에 번역하는 텍스트 노드 상한
  const pt = {
    on: false,
    originals: new Map(), // 텍스트 노드 → 원래 글자
    observer: null,
    queue: new Set(), // 새로 생긴 노드 (무한 스크롤 등)
    timer: null,
    running: false,
    aliveTimer: null, // 확장이 새로고침되어 연결이 끊겼는지 확인
  };

  /**
   * 확장을 새로고침하면 이 스크립트는 연결이 끊긴 채 남고, 새 패널은 버튼을 "꺼짐"으로 보여 준다.
   * 그러면 페이지가 번역된 채로 남아 [페이지 번역]을 누르지 않았는데 번역된 것처럼 보이므로,
   * 켜져 있는 동안 연결을 확인하다가 끊기면 원래 글자로 되돌린다.
   */
  function ptWatchAlive() {
    clearInterval(pt.aliveTimer);
    pt.aliveTimer = setInterval(() => {
      let alive = false;
      try {
        alive = !!chrome.runtime?.id;
      } catch {}
      if (!alive) pageTranslateOff();
    }, 1000);
  }

  function ptCollect(root, out) {
    if (!root) return;
    if (root.nodeType === Node.TEXT_NODE) {
      if (ptAccept(root)) out.push(root);
      return;
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n && out.length < PT_MAX_NODES; n = walker.nextNode()) {
      if (ptAccept(n)) out.push(n);
    }
  }

  function ptAccept(node) {
    if (!PT_HAN.test(node.textContent)) return false;
    const parent = node.parentElement;
    if (!parent || PT_SKIP.has(parent.tagName.toUpperCase())) return false;
    if (parent.isContentEditable) return false;
    if (host && host.contains(parent)) return false;
    return true;
  }

  /** 노드들을 묶음으로 패널에 보내 번역하고, 그 자리의 글자를 바꾼다 */
  async function ptTranslateNodes(nodes) {
    const texts = [...new Set(nodes.map((n) => n.textContent.trim()).filter(Boolean))];
    let done = 0;
    let changed = 0;
    for (let i = 0; i < texts.length && pt.on; i += PT_BATCH) {
      const batch = texts.slice(i, i + PT_BATCH);
      const res = await chrome.runtime.sendMessage({
        type: "TRANSLATE_TEXTS",
        texts: batch,
        progress: { done, total: texts.length },
      });
      if (!res || res.error) throw new Error(res?.error || "사이드 패널이 닫혀 있어 번역할 수 없습니다");
      const map = new Map(batch.map((t, j) => [t, res.ko[j]]));
      for (const node of nodes) {
        if (!pt.on || !node.isConnected) continue;
        const cur = node.textContent;
        const ko = map.get(cur.trim());
        if (ko == null || ko === cur.trim()) continue;
        if (!pt.originals.has(node)) pt.originals.set(node, cur);
        // 앞뒤 공백은 그대로 둔다 (줄바꿈·간격 유지)
        node.textContent = cur.match(/^\s*/)[0] + ko + cur.match(/\s*$/)[0];
        changed++;
      }
      done += batch.length;
    }
    return changed;
  }

  async function ptRun(nodes) {
    pt.running = true;
    try {
      const count = await ptTranslateNodes(nodes);
      chrome.runtime.sendMessage({ type: "PAGE_TRANSLATE_DONE", on: pt.on, count: pt.originals.size, added: count }).catch(() => {});
    } catch (err) {
      console.error("[Sell_China] 페이지 번역 실패:", err);
      chrome.runtime.sendMessage({ type: "PAGE_TRANSLATE_DONE", on: pt.on, error: err?.message || String(err) }).catch(() => {});
    } finally {
      pt.running = false;
      if (pt.on && pt.queue.size) ptScheduleQueue();
    }
  }

  /** 켜져 있는 동안 새로 생긴 글자(무한 스크롤, 더 보기 등)도 번역한다 */
  function ptScheduleQueue() {
    clearTimeout(pt.timer);
    pt.timer = setTimeout(() => {
      if (!pt.on || pt.running) return;
      const nodes = [];
      for (const n of pt.queue) if (n.isConnected) ptCollect(n, nodes);
      pt.queue.clear();
      if (nodes.length) ptRun(nodes);
    }, 500);
  }

  function pageTranslateOn() {
    if (pt.on) return;
    pt.on = true;
    const nodes = [];
    ptCollect(document.body, nodes);
    // 우리가 글자를 바꾸는 것은 characterData 변화라서 childList만 보면 새로 생긴 요소만 잡힌다
    pt.observer = new MutationObserver((mutations) => {
      for (const m of mutations) for (const n of m.addedNodes) pt.queue.add(n);
      ptScheduleQueue();
    });
    pt.observer.observe(document.body, { childList: true, subtree: true });
    ptWatchAlive();
    ptRun(nodes);
  }

  function pageTranslateOff() {
    pt.on = false;
    clearInterval(pt.aliveTimer);
    pt.observer?.disconnect();
    pt.observer = null;
    clearTimeout(pt.timer);
    pt.queue.clear();
    for (const [node, original] of pt.originals) {
      if (node.isConnected) node.textContent = original;
    }
    pt.originals.clear();
  }

  // ---------- 메시지 ----------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "PING") {
      sendResponse({ ok: true });
    } else if (msg?.type === "START_SELECT") {
      startSelect();
      sendResponse({ ok: true });
    } else if (msg?.type === "END_SELECT") {
      endSelect(false);
      sendResponse({ ok: true });
    } else if (msg?.type === "PAGE_TRANSLATE") {
      if (msg.on) pageTranslateOn();
      else pageTranslateOff();
      sendResponse({ on: pt.on });
    } else if (msg?.type === "PAGE_TRANSLATE_STATUS") {
      sendResponse({ on: pt.on });
    }
  });
})();
