import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { R, S, CHROME, profile } from "./lib/setup.mjs";
const browser = spawn(CHROME,
  ['--headless=new', '--remote-debugging-port=9334', `--user-data-dir=${profile('profile3')}`, '--allow-file-access-from-files', 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) {
  try { const t = await (await fetch('http://127.0.0.1:9334/json')).json(); const p = t.find((x) => x.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch {}
  if (!ws) await sleep(200);
}
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
const mouse = (type, x, y) => cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
let fails = 0; const ok = (c, m) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + m); };

try {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 700, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: 'file:///' + S.replace(/\\/g, '/') + '/page-text.html' }); await sleep(800);
  await ev(`__send({type:'START_SELECT'})`);
  await mouse('mousePressed', 100, 100); await mouse('mouseMoved', 300, 250); await mouse('mouseMoved', 500, 400); await mouse('mouseReleased', 500, 400);
  await ev(`__shadow.querySelector('.analyze').click()`); await sleep(300);
  const sent = await ev(`__sent.at(-1)`);
  console.log('pageText =', JSON.stringify(sent.pageText));
  const t = sent.pageText;
  ok(t.includes('상품 설명: 새 제품 미개봉'), '박스 안 글자 포함');
  ok(t.includes('사이즈 M, 가슴둘레 52cm'), '박스 안 여러 줄 글자 포함 (공백 정리)');
  ok(!t.includes('경계에 걸친 글자'), '박스 경계에 살짝 걸친 글자 제외 (가운데가 박스 밖)');
  ok(t.includes('대부분 안쪽 글자'), '박스 경계를 조금 넘지만 가운데가 안쪽인 글자 포함');
  ok(!t.includes('팔로우'), '박스 위쪽 가장자리에 걸친 글자 제외');
  ok(!t.includes('가려진 글자'), '다른 요소(그림)에 가려진 글자 제외');
  ok(!t.includes('댓글') && !t.includes('메뉴'), '박스 밖 댓글·메뉴 제외');
  ok(!t.includes('숨김') && !t.includes('크기 0'), 'display:none / visibility:hidden / opacity 0 / 크기 0 제외');
  ok(!t.includes('스크립트') && !t.includes('.x{}'), 'script·style 글자 제외');
  ok(!t.includes('드래그해서') && !t.includes('분석'), '확장 자신의 오버레이 글자 제외');
  ok(t.split('\n').every((l) => l.trim() !== ''), '빈 줄 없음, 줄바꿈으로 합침');
} catch (e) { fails++; console.log('ERROR', e.message); }

// 한자 비율 (sidepanel.js의 hanRatio)
const sp = fs.readFileSync(R + '/sidepanel.js', 'utf8');
const hanRatio = new Function(sp.match(/function hanRatio[\s\S]*?\n}\n/)[0] + 'return hanRatio;')();
const cases = [
  ['새 제품 미개봉 정품 보장', 0, false],
  ['全新未拆封 正品保证', 1, true],
  ['到手价 ¥168 !!!', 3 / 6, true],         // 한자 3 / (한자3+숫자3), 기호·공백 제외
  ['사이즈 M 胸围 52cm', 2 / 10, false],   // 사이즈M胸围52cm = 10글자 중 한자 2
  ['¥¥¥ ... !!!', 0, false],
];
for (const [text, expect, warn] of cases) {
  const r = hanRatio(text);
  ok(Math.abs(r - expect) < 1e-9 && (r > 0.3) === warn, `hanRatio("${text}") = ${r.toFixed(3)} → 안내 ${r > 0.3 ? '표시' : '없음'}`);
}
console.log(fails ? `\n${fails}개 실패` : '\n모두 통과');
process.exitCode = fails ? 1 : 0;
ws.close(); browser.kill();
