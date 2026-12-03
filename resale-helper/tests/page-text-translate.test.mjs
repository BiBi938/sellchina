import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { R, S, CHROME, profile } from "./lib/setup.mjs";
const sp = fs.readFileSync(`${R}/sidepanel.js`, 'utf8');
const pick = (re) => sp.match(re)[0];
const fns = [/const HAN_RATIO_LIMIT[^\n]*\n/, /function el\([\s\S]*?\n}\n/, /function hanRatio[\s\S]*?\n}\n/,
  /function buildPageTextSection[\s\S]*?\n}\n/, /function addCard[\s\S]*?\n}\n/].map(pick).join('\n');
const html = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="file:///${R}/sidepanel.css"></head>
<body><main><div id="cards" class="cards"></div></main>
<script>
// 크롬 내장 번역 흉내 (테스트용)
const DICT = {'全新未拆封':'새 제품 미개봉','正品保证':'정품 보장','卖家说明：九成新，配件齐全':'판매자 설명: 90% 새것, 구성품 모두 있음'};
window.Translator = { availability: async () => 'available',
  create: async () => ({ translate: async (s) => DICT[s] || ('[번역] ' + s) }) };
</script>
<script src="file:///${R}/glossary-data.js"></script><script src="file:///${R}/glossary.js"></script><script src="file:///${R}/llm.js"></script><script src="file:///${R}/free-ocr.js"></script>
<script>
const ENGINE_LABEL = { free: "무료", claude: "Claude" }; const els = { cards: document.getElementById('cards') };
${fns}
const img = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100"><rect width="400" height="100" fill="#f3e9e0"/></svg>');
window.cardKo = addCard(img, 'free', '상품 설명: 새 제품 미개봉\\n사이즈 M');
window.cardZh = addCard(img, 'claude', '全新未拆封\\n正品保证\\n卖家说明：九成新，配件齐全\\n¥168');
cardZh.showResult({ lines: [{ src: '到手价 ¥168', ko: '실구매가 ¥168' }], prices_yuan: [] });
</script></body></html>`;
fs.writeFileSync(`${S}/f3b.html`, html);

const browser = spawn(CHROME,
  ['--headless=new', '--remote-debugging-port=9335', `--user-data-dir=${profile('profile4')}`, '--allow-file-access-from-files', '--hide-scrollbars', 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) { try { const t = await (await fetch('http://127.0.0.1:9335/json')).json(); const p = t.find((x) => x.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch {} if (!ws) await sleep(200); }
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
let fails = 0; const ok = (c, m) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + m); };

try {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: 'file:///' + S.replace(/\\/g, '/') + '/f3b.html' }); await sleep(1000);
  const cards = await ev(`[...document.querySelectorAll('.card')].map(c => { const s = c.querySelector('.page-text');
    return { body: s.querySelector('.page-text-body')?.textContent, note: s.querySelector('.note,.warn')?.textContent || '', src: s.querySelector('.page-text-src')?.textContent || '' }; })`);
  const [zh, ko] = cards; // 나중에 추가된 카드가 맨 위
  ok(ko.body === '상품 설명: 새 제품 미개봉\n사이즈 M' && ko.note === '' && ko.src === '', `한국어만 있으면 그대로 표시, 번역 안 함 (${JSON.stringify(ko)})`);
  ok(zh.body === '새 상품 미개봉\n정품 보장\n판매자 설명: 90% 새것, 구성품 모두 있음\n¥168', `중국어 줄만 번역, 줄바꿈 유지, 숫자 줄은 그대로 (${JSON.stringify(zh.body)})`);
  ok(zh.note.includes('도우미가 번역했습니다'), `번역 안내 표시 (${zh.note})`);
  ok(zh.src.includes('全新未拆封') && zh.src.includes('¥168'), '원문 보기에 원래 글자 보관');
  const shot = (await cdp('Page.captureScreenshot', { format: 'png' })).result.data;
  fs.writeFileSync(`${S}/f3b.png`, Buffer.from(shot, 'base64'));

  // 크롬 내장 번역을 쓸 수 없는 경우 → 원래 안내(한자 30% 초과)로 대체
  const fb = await ev(`(async () => { delete window.Translator; for (const k in translatorPromises) delete translatorPromises[k];
    const sec = buildPageTextSection('全新未拆封\\n正品保证'); await new Promise(r => setTimeout(r, 300));
    return { cls: sec.querySelector('.warn') ? 'warn' : '', text: sec.querySelector('.warn')?.textContent || '', body: sec.querySelector('.page-text-body').textContent }; })()`);
  ok(fb.cls === 'warn' && fb.text.startsWith('크롬 번역이 아직 끝나지 않았을 수 있음') && fb.body.includes('全新未拆封'),
    `번역기를 못 쓰면 원문 + 한자 비율 안내 (${JSON.stringify(fb)})`);
} catch (e) { fails++; console.log('ERROR', e.message); }
console.log(fails ? `\n${fails}개 실패` : '\n모두 통과');
process.exitCode = fails ? 1 : 0;
ws.close(); browser.kill();
