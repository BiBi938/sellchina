import { spawn } from 'node:child_process';
import { R, S, CHROME, profile } from "./lib/setup.mjs";
const browser = spawn(CHROME,
  ['--headless=new', '--remote-debugging-port=9337', `--user-data-dir=${profile('profile6')}`, '--allow-file-access-from-files', 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) { try { const t = await (await fetch('http://127.0.0.1:9337/json')).json(); const p = t.find((x) => x.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch {} if (!ws) await sleep(200); }
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
let fails = 0; const ok = (c, m) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + m); };
const snap = () => ev(`({h1: document.querySelector('h1').textContent, p: document.querySelectorAll('p')[0].textContent,
  ko: document.querySelectorAll('p')[1].textContent, script: x, inp: document.getElementById('inp').value, ta: document.getElementById('ta').value,
  list: document.getElementById('list').textContent})`);

try {
  await cdp('Page.navigate', { url: 'file:///' + S.replace(/\\/g, '/') + '/page-translate.html' }); await sleep(800);
  const before = await snap();
  ok((await ev(`__send({type:'PAGE_TRANSLATE_STATUS'})`)).on === false, '처음에는 꺼져 있음 (기본 비활성)');

  const r = await ev(`__send({type:'PAGE_TRANSLATE', on:true})`);
  await sleep(300);
  const on = await snap();
  ok(r.on === true, '켜기 → on');
  ok(on.h1 === '[KO]全新未拆封', `중국어 제목 번역 (${on.h1})`);
  ok(on.p === '  [KO]价格 ¥168  ', `앞뒤 공백 유지 (${JSON.stringify(on.p)})`);
  ok(on.ko === 'Korean 한국어 only', '한자 없는 글자는 그대로');
  ok(on.script === before.script && on.inp === '输入框' && on.ta === '文本框', 'script·입력칸·textarea는 건드리지 않음');
  const done = await ev(`__sent.filter(m=>m.type==='PAGE_TRANSLATE_DONE').at(-1)`);
  ok(done && done.on && done.count === 2, `완료 알림 (${JSON.stringify(done)})`);

  // 켜져 있는 동안 새로 생긴 글자 (무한 스크롤 흉내)
  await ev(`document.getElementById('list').append(Object.assign(document.createElement('span'), {textContent: '新到的商品'}))`);
  await sleep(1000);
  ok((await snap()).list === '[KO]新到的商品', '켜진 동안 새로 생긴 글자도 번역');

  await ev(`__send({type:'PAGE_TRANSLATE', on:false})`);
  const off = await snap();
  ok(off.h1 === before.h1 && off.p === before.p && off.list === '新到的商品', '끄기 → 원래 글자로 되돌림');
  ok((await ev(`__send({type:'PAGE_TRANSLATE_STATUS'})`)).on === false, '끈 뒤 상태 off');

  // 꺼진 상태에서는 새 글자를 번역하지 않음
  await ev(`document.getElementById('list').append(Object.assign(document.createElement('span'), {textContent: '再来一个'}))`);
  await sleep(800);
  ok((await snap()).list === '新到的商品再来一个', '꺼진 상태에서는 번역하지 않음');

  // 확장을 새로고침해서 연결이 끊기면 (chrome.runtime.id가 사라짐) 번역을 스스로 되돌림
  await ev(`__send({type:'PAGE_TRANSLATE', on:true})`); await sleep(300);
  ok((await snap()).h1 === '[KO]全新未拆封', '다시 켜기 → 번역됨');
  await ev(`chrome.runtime.id = undefined`); await sleep(1300);
  const orphan = await snap();
  ok(orphan.h1 === before.h1 && orphan.p === before.p, `확장 새로고침(연결 끊김) → 원래 글자로 되돌림 (${orphan.h1})`);
  await ev(`chrome.runtime.id = 'ext'`);

  // 패널이 닫혀 응답이 없을 때
  await ev(`chrome.runtime.sendMessage = async (m) => { __sent.push(m); return m.type==='TRANSLATE_TEXTS' ? undefined : {ok:true}; }`);
  await ev(`__send({type:'PAGE_TRANSLATE', on:true})`); await sleep(300);
  const fail = await ev(`__sent.filter(m=>m.type==='PAGE_TRANSLATE_DONE').at(-1)`);
  ok(fail.error && fail.error.includes('사이드 패널'), `패널 응답 없음 → 오류 알림 (${fail.error})`);
} catch (e) { fails++; console.log('ERROR', e.message); }
console.log(fails ? `\n${fails}개 실패` : '\n모두 통과');
process.exitCode = fails ? 1 : 0;
ws.close(); browser.kill();
