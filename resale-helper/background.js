// 확장 아이콘을 누르면 사이드 패널이 열리도록 설정한다.
chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((err) => console.error("사이드 패널 동작 설정 실패:", err));

// content [분석] → background → 사이드 패널
// 패널이 닫혀 있으면 열고, 영역 정보는 패널이 다 열린 뒤 가져가도록 잠시 보관한다.
const PENDING_KEY = "pendingRegion";
const PENDING_MAX_AGE_MS = 15000; // 이보다 오래된 요청은 버린다 (화면이 바뀌었을 수 있음)

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "REGION_SELECTED" && sender.tab) {
    const windowId = sender.tab.windowId;
    // sidePanel.open은 사용자 클릭에 대한 응답으로만 허용되므로, await 없이 가장 먼저 호출한다
    const opening = chrome.sidePanel.open({ windowId });
    const region = {
      id: crypto.randomUUID(),
      at: Date.now(),
      tabId: sender.tab.id,
      windowId,
      box: msg.box,
      dpr: msg.dpr,
      viewport: msg.viewport,
      pageText: msg.pageText || "",
    };
    relayRegion(region, opening).then(sendResponse);
    return true; // 비동기 응답
  }

  if (msg?.type === "GET_PENDING_REGION") {
    // 새로 열린 패널이 보관된 요청을 가져간다
    takePending(msg.windowId).then(sendResponse);
    return true;
  }
});

async function relayRegion(region, opening) {
  try {
    await opening;
  } catch (err) {
    console.error("사이드 패널 열기 실패:", err);
    return { ok: false, error: "사이드 패널을 열 수 없습니다 — 확장 아이콘을 눌러 패널을 연 뒤 다시 [분석]을 누르세요" };
  }

  // 이미 열려 있던 패널이면 바로 전달한다
  try {
    const res = await chrome.runtime.sendMessage({ type: "PROCESS_REGION", region });
    if (res?.accepted) return { ok: true };
    if (res?.accepted === false) return { ok: false, error: res.error || "패널이 다른 작업 중입니다" };
  } catch {
    // 패널이 아직 로딩 중이면 받을 곳이 없다 → 아래에서 보관
  }

  // 막 열린 패널: 로딩이 끝나면 GET_PENDING_REGION으로 가져간다
  await chrome.storage.session.set({ [PENDING_KEY]: region });
  return { ok: true };
}

async function takePending(windowId) {
  const { [PENDING_KEY]: region } = await chrome.storage.session.get(PENDING_KEY);
  if (!region || region.windowId !== windowId) return { region: null };
  await chrome.storage.session.remove(PENDING_KEY);
  if (Date.now() - region.at > PENDING_MAX_AGE_MS) return { region: null };
  return { region };
}
