import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { R, S, CHROME, profile } from "./lib/setup.mjs";
const SP = `${R}/sidepanel.js`;
const browser = spawn(CHROME,
  ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${profile('profile')}`, '--allow-file-access-from-files', 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) {
  try {
    const t = await (await fetch('http://127.0.0.1:9333/json')).json();
    const p = t.find((x) => x.type === 'page');
    if (p) ws = new WebSocket(p.webSocketDebuggerUrl);
  } catch {}
  if (!ws) await sleep(200);
}
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  return r.result.result.value;
};
const mouse = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
let fails = 0;
const ok = (cond, msg) => { if (!cond) fails++; console.log((cond ? 'PASS ' : 'FAIL ') + msg); };

const spSrc = fs.readFileSync(SP, 'utf8');
const cropSrc = spSrc.match(/function blobToDataUrl[\s\S]*?\n}\n/)[0] + spSrc.match(/async function cropRegion[\s\S]*?\n}\n/)[0];
const Q = (sel) => `__shadow.querySelector('${sel}')`;
const setInput = (sel, v, evt) => ev(`(()=>{const i=${Q(sel)};i.value='${v}';i.dispatchEvent(new Event('${evt}'));})()`);
const boxStyle = () => ev(`(()=>{const s=${Q('.box')}.style;return [s.left,s.top,s.width,s.height].join()})()`);

try {
  for (const dpr of [1, 1.25]) {
    console.log(`=== 배율 ${dpr * 100}% ===`);
    await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: dpr, mobile: false });
    await cdp('Page.navigate', { url: 'file:///' + S.replace(/\\/g, '/') + '/select.html' });
    await sleep(800);

    await ev(`__send({type:'START_SELECT'})`);
    ok(await ev(`!!window.__shadow && getComputedStyle(${Q('.hint')}).display !== 'none'`), 'START_SELECT → 오버레이와 안내 표시');

    ok(await ev(`__shadow.activeElement === __shadow.querySelector('.overlay')`), '선택 시작하면 오버레이가 키보드 포커스를 받음 (Esc 받을 준비)');
    await mouse('mousePressed', 100, 120); await mouse('mouseMoved', 300, 300); await mouse('mouseMoved', 512, 406); await mouse('mouseReleased', 512, 406);
    ok(await ev(`__shadow.activeElement === __shadow.querySelector('.overlay') && document.activeElement.tagName === 'RESALE-HELPER-OVERLAY'`), '드래그 후에도 포커스가 오버레이에 있음');
    ok((await boxStyle()) === '100px,120px,412px,286px', `드래그 → 박스 ${await boxStyle()}`);
    const border = await ev(`(()=>{const c=getComputedStyle(${Q('.box')});return c.borderTopWidth+' '+c.borderTopStyle+' '+c.borderTopColor})()`);
    ok(border === '3px solid rgb(255, 0, 0)', `빨간 3px 실선 (${border})`);
    const tb = await ev(`[${Q('.w')}.value, ${Q('.h')}.value, getComputedStyle(${Q('.toolbar')}).display]`);
    ok(tb[0] === '412' && tb[1] === '286' && tb[2] === 'flex', `툴바 입력칸 ${tb[0]} x ${tb[1]}`);

    await setInput('.w', 300, 'input');
    ok((await boxStyle()) === '100px,120px,300px,286px', `가로 300 입력 → 왼쪽 위 고정 ${await boxStyle()}`);
    await setInput('.w', 5000, 'change'); await setInput('.h', 3, 'change');
    const lim = await ev(`[${Q('.w')}.value, ${Q('.h')}.value].join()`);
    ok(lim === '900,10', `최대(뷰포트)·최소 10 제한 → ${lim} (기대 900,10)`);
    await setInput('.w', 412, 'change'); await setInput('.h', 286, 'change');

    await ev(`${Q('.analyze')}.click()`); await sleep(300);
    const sent = await ev(`__sent.at(-1)`);
    ok(sent?.type === 'REGION_SELECTED' && JSON.stringify(sent.box) === '{"x":100,"y":120,"w":412,"h":286}' && sent.dpr === dpr,
      `[분석] → REGION_SELECTED box=${JSON.stringify(sent?.box)} dpr=${sent?.dpr}`);
    ok(await ev(`document.querySelector('resale-helper-overlay').style.display === 'none'`), '캡처 전에 오버레이 숨김');

    // captureVisibleTab과 같은 '실제 화면 픽셀' 스크린샷 → sidepanel.js의 cropRegion으로 자르기
    const shot = (await cdp('Page.captureScreenshot', { format: 'png' })).result.data;
    const res = await ev(`(async()=>{const MAX_IMAGE_SIDE=1568;${cropSrc}
      const c = await cropRegion('data:image/png;base64,${shot}', {box:${JSON.stringify(sent.box)},dpr:${dpr},viewport:${JSON.stringify(sent.viewport)}});
      const bm = await createImageBitmap(await (await fetch(c.dataUrl)).blob());
      const cv = new OffscreenCanvas(bm.width,bm.height); const g=cv.getContext('2d'); g.drawImage(bm,0,0);
      const d = g.getImageData(0,0,bm.width,bm.height).data; let red=0, innerOther=0;
      for(let y=0;y<bm.height;y++) for(let x=0;x<bm.width;x++){ const i=(y*bm.width+x)*4;
        if (d[i]>150 && d[i+2]<100) red++;                                  // 빨간 테두리 픽셀
        const edge = x===0||y===0||x===bm.width-1||y===bm.height-1;          // 소수점 경계 한 줄은 반쯤 섞일 수 있음
        if (!edge && !(d[i]<10&&d[i+1]<10&&d[i+2]>245)) innerOther++; }
      return {w:bm.width,h:bm.height,red,innerOther};})()`);
    ok(res.w === Math.round(412 * dpr) && res.h === Math.round(286 * dpr), `잘라낸 크기 ${res.w}x${res.h} (= 412x286 × ${dpr})`);
    ok(res.red === 0, `빨간 테두리가 찍히지 않음 (빨간 픽셀 ${res.red}개)`);
    ok(res.innerOther === 0, `가장자리 한 줄을 뺀 전부가 파란 목표 영역 = 위치 정확 (어긋난 픽셀 ${res.innerOther}개)`);

    await ev(`__send({type:'END_SELECT'})`);
    ok(await ev(`!document.querySelector('resale-helper-overlay')`), 'END_SELECT → 오버레이 제거');

    await ev(`__send({type:'START_SELECT'})`);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    ok(await ev(`!document.querySelector('resale-helper-overlay') && __sent.at(-1).type==='SELECT_CANCELLED'`), 'Esc → 취소 + SELECT_CANCELLED');
    await ev(`__send({type:'START_SELECT'})`); await mouse('mousePressed', 200, 200); await mouse('mouseMoved', 300, 300); await mouse('mouseReleased', 300, 300);
    await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    ok(await ev(`!document.querySelector('resale-helper-overlay')`), '드래그해서 박스를 그린 뒤 Esc → 취소 (실제 키 입력)');

    await ev(`__send({type:'START_SELECT'})`);
    await mouse('mousePressed', 50, 50); await mouse('mouseMoved', 55, 54); await mouse('mouseReleased', 55, 54);
    const n = await ev(`__sent.length`);
    await ev(`${Q('.analyze')}.click()`); await sleep(100);
    ok((await ev(`${Q('.msg')}.textContent`)) === '영역이 너무 작습니다' && (await ev(`__sent.length`)) === n, '10px 미만 → "영역이 너무 작습니다", 전송 안 함');
    await ev(`__send({type:'END_SELECT'})`);
  }
  console.log('=== 다시 주입 ===');
  const contentSrc = JSON.stringify(fs.readFileSync(R + '/content.js', 'utf8'));
  await cdp('Page.navigate', { url: 'file:///' + S.replace(/\\/g, '/') + '/select.html' }); await sleep(800);
  await ev(`chrome.runtime.id = 'ext'; window.__resaleHelperAlive = undefined; __listeners.length = 0; (0,eval)(${contentSrc}); (0,eval)(${contentSrc}); __listeners.length`).then((n) =>
    ok(n === 1, `살아 있는 스크립트가 있으면 두 번째 주입은 건너뜀 (리스너 ${n}개)`));
  const n2 = await ev(`delete chrome.runtime.id; (0,eval)(${contentSrc}); __listeners.length`);
  ok(n2 === 2, `확장 새로고침으로 끊긴 뒤 다시 주입하면 새로 동작 (리스너 ${n2}개)`);
} catch (e) {
  fails++; console.log('ERROR', e.message);
} finally {
  console.log(fails ? `\n${fails}개 실패` : '\n모두 통과');
process.exitCode = fails ? 1 : 0;
  ws.close(); browser.kill();
}
