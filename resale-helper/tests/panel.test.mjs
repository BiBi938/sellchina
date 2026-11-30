import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { R, S, CHROME, profile } from "./lib/setup.mjs";
// 실제 sidepanel.html을 그대로 쓰되, 맨 앞에 확장 API 흉내를 넣는다 (저장소는 sessionStorage로 새로고침 후에도 유지)
const stub = `<script>
window.__store = JSON.parse(sessionStorage.getItem('store') || '{}');
const save = () => sessionStorage.setItem('store', JSON.stringify(window.__store));
const ev0 = { addListener() {} };
window.chrome = {
  storage: { local: {
    get: async (keys) => { const ks = typeof keys === 'string' ? [keys] : keys; const o = {}; for (const k of ks) if (k in __store) o[k] = structuredClone(__store[k]); return o; },
    set: async (obj) => { Object.assign(__store, structuredClone(obj)); save(); } } },
  runtime: { onMessage: ev0, sendMessage: async () => null },
  windows: { getCurrent: async () => ({ id: 1 }) },
  tabs: { query: async () => [], onActivated: ev0, onUpdated: ev0 },
};
</script>`;
const html = fs.readFileSync(`${R}/sidepanel.html`, 'utf8').replace('<head>', '<head>' + stub)
  .replace(/(href|src)="([\w.-]+\.(?:css|js))"/g, (m, a, f) => `${a}="file:///${R}/${f}"`);
fs.writeFileSync(`${S}/panel.html`, html);

const browser = spawn(CHROME,
  ['--headless=new', '--remote-debugging-port=9336', `--user-data-dir=${profile('profile5')}`, '--allow-file-access-from-files', '--hide-scrollbars', 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) { try { const t = await (await fetch('http://127.0.0.1:9336/json')).json(); const p = t.find((x) => x.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); } catch {} if (!ws) await sleep(200); }
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pend = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => { const r = await cdp('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
let fails = 0; const ok = (c, m) => { if (!c) fails++; console.log((c ? 'PASS ' : 'FAIL ') + m); };

const val = (sel) => ev(`document.querySelector('${sel}').value`);
const txt = (sel) => ev(`document.querySelector('${sel}').textContent`);
const isRed = (sel) => ev(`document.querySelector('${sel}').classList.contains('red')`);
const type = (sel, v) => ev(`(()=>{const i=document.querySelector('${sel}'); i.focus(); i.value='${v}'; i.dispatchEvent(new Event('input')); i.blur();})()`);
const costs = () => ev(`[...document.querySelectorAll('.cost-inputs input[data-key]')].map(i=>i.dataset.key+'='+i.value).join(',')`);

try {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 1500, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: 'file:///' + S.replace(/\\/g, '/') + '/panel.html' }); await sleep(1000);

  ok((await ev(`document.getElementById('btn-page-translate').getAttribute('aria-pressed')`)) === 'false', '[페이지 번역] 버튼 기본 꺼짐');
  ok((await costs()) === 'rate=195,cardFeeRate=0,cnShipping=0,forwarderFee=,otherCost=0,feeRate=3.5,marginRate=15,roundUnit=500,customsOn=on,customsRate=8,usdRate=,dutyFreeUsd=150', `입력칸 기본값 (${await costs()})`);
  // 아래 계산 확인은 PRD 예시(배대지→국내 배송비 8,000원) 기준
  await type('[data-key="forwarderFee"]', 8000);
  ok((await ev(`document.querySelector('[data-key="customsOn"]').checked`)) && (await val('#customs-category')) === 'toy', '관부가세 포함 체크 + 품목 기본 인형·완구 8%');
  const order = await ev(`[...document.querySelectorAll('#margin-result dt')].map(d=>d.textContent).join(' > ')`);
  ok(order === '총원가 > 사이트 수수료 > 순이익 > 판매가 > 실제 마진율', `결과 순서: ${order}`);

  await type('#yuan', 168);
  ok((await txt('#r-total')) === '40,760원' && (await txt('#r-fee')) === '1,768원' && (await txt('#r-profit')) === '7,972원'
    && (await val('#sale-price')) === '50500' && (await txt('#r-margin')) === '15.8%', '¥168 → 40,760 / 1,768 / 7,972 / 50,500 / 15.8%');
  ok(!(await isRed('#r-margin')), '15.8% ≥ 목표 15% → 기본 글자색');
  ok((await txt('#customs-result')).includes('달러 환율이 없어'), `달러 환율 없음 → 관부가세 미계산 안내 (${await txt('#customs-result')})`);

  // ---- 패널에서 Esc → 영역 선택 취소 ----
  await ev(`window.__tabMsgs = []; chrome.tabs.sendMessage = async (id, m) => { __tabMsgs.push([id, m.type]); return {ok:true}; }; selectingTabId = 7;`);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  ok(JSON.stringify(await ev(`__tabMsgs`)) === '[[7,"END_SELECT"]]' && (await txt('#status')) === '선택을 취소했습니다', `패널에 포커스가 있을 때 Esc → 페이지에 END_SELECT (${JSON.stringify(await ev('__tabMsgs'))})`);
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  ok((await ev(`__tabMsgs.length`)) === 1, '선택 중이 아닐 때 Esc는 아무것도 안 함');

  // ---- 관부가세 ----
  await type('[data-key="usdRate"]', 1400);
  ok((await txt('#customs-result')).includes('$23.4') && (await txt('#customs-result')).includes('면세') && (await txt('#r-total')) === '40,760원', `¥168 = $23.4 → 면세, 총원가 그대로 (${await txt('#customs-result')})`);
  await type('#yuan', 1200);
  const cr = await txt('#customs-result');
  ok(cr.includes('$167.1') && cr.includes('관부가세 약 45,496원') && cr.includes('과세가격 242,000원') && (await txt('#r-total')) === '287,496원'
    && (await txt('#r-total-detail')).includes('관부가세 45,496원'), `¥1200 → 과세 45,496원이 총원가에 포함 (${cr})`);
  await ev(`(()=>{const s=document.getElementById('customs-category'); s.value='clothes'; s.dispatchEvent(new Event('change'));})()`);
  ok((await val('[data-key="customsRate"]')) === '13' && (await txt('#customs-result')).includes('관세 13%'), '품목 의류 → 관세율 13%로 바뀌고 재계산');
  await type('[data-key="customsRate"]', 5);
  ok((await val('#customs-category')) === 'custom', '관세율을 직접 고치면 품목은 "직접 입력"');
  await ev(`(()=>{const c=document.querySelector('[data-key="customsOn"]'); c.checked=false; c.dispatchEvent(new Event('input'));})()`);
  ok((await txt('#r-total')) === '242,000원' && (await txt('#customs-result')).includes('넣지 않음'), '체크 해제 → 총원가에서 빠짐');
  await ev(`(()=>{const c=document.querySelector('[data-key="customsOn"]'); c.checked=true; c.dispatchEvent(new Event('input'));})()`);
  await ev(`(()=>{const s=document.getElementById('customs-category'); s.value='toy'; s.dispatchEvent(new Event('change'));})()`);

  // 관세청 과세환율 API (응답은 흉내)
  await ev(`document.getElementById('btn-usd-fetch').click()`); await sleep(200);
  ok((await txt('#usd-msg')).includes('API 키를 먼저'), `키 없이 불러오기 → 안내 (${await txt('#usd-msg')})`);
  await ev(`window.__fetchCalls = []; const realFetch = window.fetch; window.fetch = async (u, o) => { if (String(u).includes('apis.data.go.kr')) { __fetchCalls.push(String(u)); return new Response(window.__apiXml, {status: 200}); } return realFetch(u, o); }`);
  await ev(`window.__apiXml = '<response><header><resultCode>00</resultCode><resultMsg>NORMAL SERVICE.</resultMsg></header><body><items><item><cntySgn>JP</cntySgn><currSgn>JPY</currSgn><fxrt>905.12</fxrt><aplyBgnDt>20261122</aplyBgnDt></item><item><cntySgn>US</cntySgn><mtryUtNm>미국 달러</mtryUtNm><fxrt>1388.5</fxrt><currSgn>USD</currSgn><aplyBgnDt>20261122</aplyBgnDt><imexTp>2</imexTp></item></items></body></response>'`);
  await ev(`document.getElementById('customs-key').value='abc%2Bdef%3D%3D'; document.getElementById('btn-customs-key-save').click()`); await sleep(400);
  const call = await ev(`__fetchCalls[0] || ''`);
  ok((await val('[data-key="usdRate"]')) === '1388.5' && (await txt('#usd-msg')).includes('2026-11-22 적용'), `키 저장 → 과세환율 자동 입력 (${await txt('#usd-msg')})`);
  ok(call.includes('serviceKey=abc%2Bdef%3D%3D') && call.includes('weekFxrtTpcd=2') && /aplyBgnDt=20\d{6}/.test(call), `요청 주소: 인코딩 키는 한 번만 인코딩 (${call.slice(call.indexOf('?'))})`);
  // UNI-PASS 형식처럼 이름이 다른 응답도 USD를 찾아냄
  await ev(`window.__apiXml = '<trifFxrtInfoQryRtnVo><tCnt>2</tCnt><trifFxrtInfoQryRsltVo><cntySgn>US</cntySgn><fxrt>1401.2</fxrt><currSgn>USD</currSgn><aplyBgnDt>20261129</aplyBgnDt></trifFxrtInfoQryRsltVo></trifFxrtInfoQryRtnVo>'; document.getElementById('btn-usd-fetch').click()`); await sleep(300);
  ok((await val('[data-key="usdRate"]')) === '1401.2', '항목 이름이 달라도 USD 환율을 찾음');
  await ev(`window.__apiXml = '<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</errMsg><returnAuthMsg>등록되지 않은 서비스키</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>'; __fetchCalls.length = 0; document.getElementById('btn-usd-fetch').click()`); await sleep(300);
  ok((await txt('#usd-msg')).includes('API 키를 확인하세요') && (await ev(`__fetchCalls.length`)) === 1 && (await val('[data-key="usdRate"]')) === '1401.2',
    `잘못된 키 → 안내, 날짜 바꿔 재시도 안 함, 기존 환율 유지 (${await txt('#usd-msg')})`);
  // 설정 저장에는 달러 환율이 들어가지 않음
  await ev(`document.getElementById('preset-name').value='환율테스트'; document.getElementById('btn-preset-save').click()`); await sleep(200);
  ok(!('usdRate' in (await ev(`__store.marginPresets.find(p=>p.name==='환율테스트').settings`))), '설정 저장에는 매주 바뀌는 달러 환율을 넣지 않음');
  await ev(`document.getElementById('preset-select').value='환율테스트'; document.getElementById('btn-preset-delete').click()`); await sleep(100);
  await ev(`(()=>{const i=document.querySelector('[data-key="usdRate"]'); i.value=''; i.dispatchEvent(new Event('input'));})()`);
  await type('#yuan', 168);

  await type('[data-key="cardFeeRate"]', 1.5);
  ok((await txt('#r-total')) === '41,251원' && (await txt('#r-total-detail')).includes('카드 491원'), `카드 수수료 1.5% → 총원가 ${await txt('#r-total')} (${await txt('#r-total-detail')})`);
  await type('[data-key="cardFeeRate"]', 0);

  await type('#sale-price', 48000);
  ok((await txt('#r-fee')) === '1,680원' && (await txt('#r-profit')) === '5,560원' && (await txt('#r-margin')) === '11.6%', `판매가 48,000 직접 입력 → 수수료·순이익·마진율 재계산 (${await txt('#r-margin')})`);
  ok(await isRed('#r-margin'), '11.6% < 15% → 빨간 글자');
  ok((await txt('#r-recommend')).includes('추천가 50,500원'), `추천가 함께 표시 (${await txt('#r-recommend')})`);
  await type('[data-key="forwarderFee"]', 7000);
  ok((await val('#sale-price')) === '48000' && (await txt('#r-profit')) === '6,560원', '직접 정한 판매가는 비용을 바꿔도 유지, 순이익만 재계산');
  await ev(`document.querySelector('#r-recommend button').click()`);
  ok((await val('#sale-price')) === '49000', `[추천가로] → 추천 판매가로 복귀 (${await val('#sale-price')})`);
  await type('#sale-price', 60000);
  ok(!(await isRed('#r-margin')), '판매가 60,000 → 목표 이상 → 기본 글자색');

  // 설정 저장 → 바꾸기 → 불러오기
  await type('[data-key="feeRate"]', 6); await type('[data-key="cardFeeRate"]', 1.2);
  await ev(`document.getElementById('preset-name').value='번개장터 + 배대지A'; document.getElementById('btn-preset-save').click()`); await sleep(200);
  const opts = await ev(`[...document.querySelectorAll('#preset-select option')].map(o=>o.textContent)`);
  ok(opts.includes('번개장터 + 배대지A'), `설정 저장 → 목록에 추가 (${opts.join(' / ')})`);
  await type('[data-key="feeRate"]', 3.5); await type('[data-key="cardFeeRate"]', 0); await type('[data-key="forwarderFee"]', 8000);
  await ev(`(()=>{const s=document.getElementById('preset-select'); s.value='번개장터 + 배대지A'; s.dispatchEvent(new Event('change'));})()`);
  const loaded = await costs();
  ok(loaded.includes('feeRate=6') && loaded.includes('cardFeeRate=1.2') && loaded.includes('forwarderFee=7000'), `저장한 설정 불러오기 → ${loaded}`);

  // 패널을 다시 열어도(새로고침) 저장한 설정과 마지막 입력값 유지
  await sleep(200); await cdp('Page.reload'); await sleep(1000);
  const opts2 = await ev(`[...document.querySelectorAll('#preset-select option')].map(o=>o.textContent)`);
  ok(opts2.includes('번개장터 + 배대지A') && (await costs()).includes('feeRate=6'), '패널을 다시 열어도 저장한 설정·입력값 유지');

  // 같은 이름으로 저장하면 덮어쓰기, 삭제
  await type('[data-key="forwarderFee"]', 9000);
  await ev(`document.getElementById('preset-name').value='번개장터 + 배대지A'; document.getElementById('btn-preset-save').click()`); await sleep(200);
  const n = await ev(`[...document.querySelectorAll('#preset-select option')].filter(o=>o.textContent==='번개장터 + 배대지A').length`);
  ok(n === 1 && (await txt('#preset-msg')).includes('덮어썼습니다'), '같은 이름 → 덮어쓰기 (중복 없음)');
  await ev(`document.getElementById('btn-preset-delete').click()`); await sleep(200);
  ok(!(await ev(`[...document.querySelectorAll('#preset-select option')].some(o=>o.textContent==='번개장터 + 배대지A')`)), '선택한 설정 삭제');
  await ev(`document.getElementById('preset-name').value=''; document.getElementById('btn-preset-save').click()`); await sleep(100);
  ok((await txt('#preset-msg')) === '저장 이름을 입력하세요', '이름 없이 저장 → 안내');

  // 수수료율 + 마진율 100% 이상
  await ev(`document.getElementById('btn-margin-reset').click()`); await sleep(100);
  await type('#yuan', 168);
  await type('[data-key="feeRate"]', 90); await type('[data-key="marginRate"]', 10);
  ok((await ev(`document.getElementById('margin-error').hidden ? '' : document.getElementById('margin-error').textContent`)).includes('100% 이상'), '수수료율+마진율 100% 이상 → 오류 문구');
  await ev(`document.getElementById('btn-margin-reset').click()`); await sleep(100);
  ok((await val('[data-key="forwarderFee"]')) === '', '기본값으로 되돌리면 배대지→국내 배송비는 빈칸');
  await type('[data-key="forwarderFee"]', 8000);

  // 분석 결과 가격 자동 입력
  await ev(`offerPrices([{label:'실구매가', value:168}], false)`);
  ok((await val('#yuan')) === '168' && (await val('#sale-price')) === '50500', '가격 1개 → 상품가 자동 입력 + 추천 판매가');
  await ev(`document.getElementById('yuan').value=''; offerPrices([{label:'본품',value:168},{label:'배송비 포함',value:178}], false)`);
  ok((await ev(`[...document.querySelectorAll('#price-choices button')].map(b=>b.textContent).join()`)) === '본품 ¥168,배송비 포함 ¥178', '가격 여러 개 → 선택 버튼');
  await ev(`document.querySelectorAll('#price-choices button')[1].click()`);
  ok((await val('#yuan')) === '178', '버튼 → 그 가격 입력');
  await ev(`window.__c = addCard('data:image/gif;base64,R0lGODlhAQABAAAAACw=', 'free', ''); __c.showResult({ lines:[{src:'到手价 ¥99', ko:'실구매가 ¥99'}], prices_yuan:[{label:'실구매가', value:99}] }); document.querySelector('.card .card-calc').click()`);
  ok((await val('#yuan')) === '99', '카드 [이 가격으로 계산] → 상품가 99');

  // ---- 결과 도장: 마진율이 화면에 보일 때만 찍힘 ----
  const stamped = () => ev(`document.getElementById('r-stamp').classList.contains('stamped')`);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 600, deviceScaleFactor: 1, mobile: false });
  await ev(`window.scrollTo(0, 0)`); await sleep(200);
  await type('#yuan', 150); await sleep(900);
  ok(!(await stamped()), '입력했지만 마진율이 화면 밖 → 도장 안 찍힘');
  await ev(`document.getElementById('r-margin').scrollIntoView({block:'center'})`); await sleep(300);
  ok(!(await stamped()), '실무게(*)를 안 넣었으면 → 기본값만으로 계산된 것이라 도장 안 찍힘');
  ok((await txt('#c-yuan-won')) === '≈ 29,250원', `환율 옆 상품가 원화 (${await txt('#c-yuan-won')})`);
  await ev(`window.scrollTo(0, 0)`); await sleep(200);
  await type('#ship-weight', 1); await sleep(900);
  ok(!(await stamped()), '실무게를 넣어도 마진율이 화면 밖이면 아직 안 찍힘');
  await ev(`document.getElementById('r-margin').scrollIntoView({block:'center'})`); await sleep(300);
  ok(await stamped(), '꼭 넣을 칸을 다 채우고 스크롤해서 마진율이 보이면 → 도장 쾅');
  const op = await ev(`getComputedStyle(document.getElementById('r-stamp')).animationName`);
  ok(op === 'stamp-in', `찍힐 때 애니메이션 (${op})`);
  // 화면이 움직이지 않게 포커스 없이 값만 바꾼다 (마진율이 계속 보이는 상태)
  await ev(`(()=>{const i=document.getElementById('yuan'); i.value='151'; i.dispatchEvent(new Event('input'));})()`);
  ok(!(await stamped()), '결과가 바뀌면 도장을 뗌');
  await sleep(900);
  ok(await stamped(), '보이는 상태에서 입력을 멈추면 다시 찍힘');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 380, height: 1500, deviceScaleFactor: 1, mobile: false });
  await ev(`window.scrollTo(0, 0)`);
  ok((await txt('#c-card-fee')) === '', '카드 수수료 0% → 금액 표시 안 함');
  await type('[data-key="cardFeeRate"]', 2);
  ok((await txt('#c-card-fee')) === Math.round(151 * 195 * 0.02).toLocaleString('ko-KR') + '원', `카드 수수료 옆 수수료 금액 (${await txt('#c-card-fee')})`);
  await type('[data-key="cardFeeRate"]', 0);
  await type('#ship-weight', ''); await ev(`document.querySelector('[data-key="forwarderFee"]').value='8000'; document.querySelector('[data-key="forwarderFee"]').dispatchEvent(new Event('input'))`);

  // ---- 공동구매 ----
  const vis = (sel) => ev(`getComputedStyle(document.querySelector('${sel}')).display !== 'none'`);
  ok(!(await vis('.split-body')), '공동구매는 처음에 접혀 있음');
  await ev(`document.getElementById('split-on').click()`);
  ok(await vis('.split-body'), '체크 → 펼쳐짐');
  const total = Number((await txt('#r-total')).replace(/[^0-9]/g, ''));
  await type('#split-count', 3);
  ok((await txt('#s-cost')) === Math.round(total / 3).toLocaleString('ko-KR') + '원' && !(await ev(`document.getElementById('split-result').hidden`)), `총원가 ${total} ÷ 3 → 개당 원가`);
  ok((await ev(`[...document.querySelectorAll('#split-result dt')].map(d=>d.textContent).join(' > ')`)) === '개당 원가 > 개당 사이트 수수료 > 개당 순이익 > 개당 판매가 > 개당 마진율', '순서: 원가 > 수수료 > 순이익 > 판매가 > 마진율');
  const rec = await val('#split-price');
  ok(Number(rec) > 0 && (await txt('#s-recommend')).startsWith('추천가 ' + Number(rec).toLocaleString('ko-KR') + '원'), `개당 판매가 칸 = 추천가 (${rec})`);
  await type('#split-price', 20000);
  ok((await ev(`document.getElementById('split-price').classList.contains('override')`)) && (await txt('#s-fee')) === '700원'
    && (await txt('#s-profit')) === (20000 - 700 - Math.round(total / 3)).toLocaleString('ko-KR') + '원', '개당 판매가 직접 수정 → 수수료·순이익 다시 계산');
  await ev(`document.querySelector('#s-recommend button').click()`);
  ok((await val('#split-price')) === rec, '[추천가로] → 추천 판매가로 돌아감');
  await type('#yuan', 120);
  const total2 = Number((await txt('#r-total')).replace(/[^0-9]/g, ''));
  ok((await txt('#s-cost')) === Math.round(total2 / 3).toLocaleString('ko-KR') + '원', '상품가가 바뀌면 개당 원가도 다시 계산');
  await type('#split-count', 0);
  ok((await txt('#split-error')).includes('1 이상'), '개수 0 → 안내');
  await type('#yuan', '');
  await type('#split-count', 2);
  ok((await txt('#split-error')).includes('상품가'), '상품가가 없으면 → 상품가 먼저 안내');
  await ev(`document.getElementById('split-on').click()`);
  ok(!(await vis('.split-body')), '체크 해제 → 다시 접힘');
  await type('#split-count', '');

  // ---- 배송 요금표 ----
  await ev(`document.getElementById('btn-margin-reset').click()`); await sleep(100);
  await type('#yuan', 168);
  const sel = await ev(`document.getElementById('ship-rate').selectedOptions[0].textContent`);
  ok(sel === '훗타운 해상 · 일반 · 나의 배송비', `기본 요금 종류: ${sel}`);
  ok((await ev(`document.getElementById('ship-rate').options.length`)) === 4, '요금 종류 4개 (일반/빠른 × 기본/나의)');
  await type('#ship-weight', 1.2);
  ok((await val('[data-key="forwarderFee"]')) === '14351' && (await txt('#ship-msg')) === '실무게 1.2kg → 1.5kg 요금 (훗타운 해상)' && (await txt('#r-total')) === '47,111원',
    `무게 1.2kg → 1.5kg 요금 14,351원, 총원가 32,760+14,351 (${await txt('#ship-msg')}, ${await txt('#r-total')})`);
  // 부피무게: 기본은 꺼짐 → 실무게로 계산하고, 부피무게 요금은 참고로만
  await type('#ship-w', 30); await type('#ship-l', 20);
  ok((await val('[data-key="forwarderFee"]')) === '14351' && (await txt('#ship-msg')).startsWith('실무게 1.2kg'), `박스 크기 일부만 → 실무게로 계속 계산 (${await txt('#ship-msg')})`);
  await type('#ship-h', 15);
  ok((await ev(`getComputedStyle(document.querySelector('.vol-body')).display`)) === 'none', '부피무게 꺼짐 → 박스 크기 칸 접힘');
  ok(!(await ev(`document.getElementById('ship-volume-on').checked`)), '[부피무게 적용] 기본 꺼짐');
  ok((await val('[data-key="forwarderFee"]')) === '14351' && (await txt('#ship-msg')).startsWith('실무게 1.2kg → 1.5kg 요금 (훗타운 해상)')
    && (await txt('#ship-msg')).includes('부피무게 적용 시 2kg 15,655원 (+1,304원)'),
    `기본(꺼짐): 실무게 요금 + 부피무게 요금은 참고 (${await txt('#ship-msg')})`);
  const toggle = (on) => ev(`(()=>{const c=document.getElementById('ship-volume-on'); c.checked=${on}; c.dispatchEvent(new Event('change'));})()`);
  await toggle(true); ok((await ev(`getComputedStyle(document.querySelector('.vol-body')).display`)) !== 'none', '부피무게 체크 → 박스 크기 칸 펼쳐짐'); await toggle(false);
  await toggle(true);
  ok((await val('[data-key="forwarderFee"]')) === '15655' && (await txt('#ship-msg')) === '부피 1.8kg(30×20×15÷5000) > 실무게 1.2kg → 2kg 요금 (훗타운 해상)',
    `적용 켜면 부피무게가 더 크니 2kg 15,655원 (${await txt('#ship-msg')})`);
  await type('#ship-weight', 3);
  ok((await val('[data-key="forwarderFee"]')) === '17754' && (await txt('#ship-msg')) === '실무게 3kg ≥ 부피 1.8kg → 3kg 요금 (훗타운 해상)',
    `적용 켜도 실무게가 더 크면 실무게 → 3kg 17,754원 (${await txt('#ship-msg')})`);
  await type('#ship-weight', '');
  ok((await val('[data-key="forwarderFee"]')) === '15655' && (await txt('#ship-msg')).startsWith('부피 1.8kg('), '적용 켜면 박스 크기만으로도 계산');
  await toggle(false);
  ok((await txt('#ship-msg')) === '실무게를 넣으세요 (부피무게 적용 시 2kg 15,655원)', `적용 끄고 박스 크기만 → 실무게 안내 (${await txt('#ship-msg')})`);

  // 실제 영수증 재현 (2026-09, 해상): 둘 다 실무게 구간으로 청구됐음
  await ev(`(()=>{const s=document.getElementById('ship-rate'); s.selectedIndex=2; s.dispatchEvent(new Event('change'));})()`); // 빠른·기본
  await type('#ship-weight', 6.3); await type('#ship-w', 41); await type('#ship-l', 33); await type('#ship-h', 58);
  ok((await val('[data-key="forwarderFee"]')) === '20578' && (await txt('#ship-msg')).includes('부피 15.69kg(41×33×58÷5000)') && (await txt('#ship-msg')).includes('16kg 34,970원'),
    `영수증 1 (실 6.3 / 부피 15.6, 더빠른): 6.5kg 20,578원 ≈ 실제 21,121원, 부피 적용 시 34,970원 참고 (${await txt('#ship-msg')})`);
  await ev(`(()=>{const s=document.getElementById('ship-rate'); s.selectedIndex=0; s.dispatchEvent(new Event('change'));})()`); // 일반·기본
  await type('#ship-weight', 1.2); await type('#ship-w', 34); await type('#ship-l', 15); await type('#ship-h', 18);
  ok((await val('[data-key="forwarderFee"]')) === '14795', `영수증 2 (실 1.2 / 부피 1.8, 일반): 1.5kg 14,795원 ≈ 실제 14,844원 (${await txt('#ship-msg')})`);
  await type('#ship-w', ''); await type('#ship-l', ''); await type('#ship-h', '');
  await ev(`(()=>{const s=document.getElementById('ship-rate'); s.selectedIndex=1; s.dispatchEvent(new Event('change'));})()`);
  await type('#ship-weight', 1.2);
  await ev(`(()=>{const s=document.getElementById('ship-rate'); s.selectedIndex=3; s.dispatchEvent(new Event('change'));})()`);
  ok((await val('[data-key="forwarderFee"]')) === '12535', 'The빠른·나의 배송비로 바꾸면 12,535원');
  await type('#ship-weight', 300);
  ok((await txt('#ship-msg')).includes('최대 무게(250kg)'), `250kg 초과 → 안내 (${await txt('#ship-msg')})`);
  await type('#ship-weight', 20);
  ok((await val('[data-key="forwarderFee"]')) === '43847', '20kg → 43,847원 (구간이 바뀌는 무게)');
  await type('#ship-w', 10); await type('#ship-l', 10); await type('#ship-h', 10);
  await type('[data-key="forwarderFee"]', 9000);
  ok((await val('#ship-weight')) === '' && (await val('#ship-w')) === '' && (await txt('#ship-msg')).includes('직접 입력') && (await txt('#r-total')).startsWith('41,760'),
    '배송비를 직접 고치면 무게·박스 크기는 비워지고 그 값을 씀');
  await type('#ship-w', 30); await type('#ship-l', 20); await type('#ship-h', 15);
  // 다른 배대지 요금표 붙여넣기
  await ev(`document.getElementById('ship-table-name').value='테스트 항공'; document.getElementById('ship-table-text').value='무게  기본  할인\\n0.5  9,000  8,500\\n1.0  10,000  9,500\\n'; document.getElementById('btn-ship-table-add').click()`); await sleep(200);
  ok((await txt('#ship-table-msg')).includes('2줄, 요금 2종류, 최대 1kg') && (await ev(`document.getElementById('ship-rate').selectedOptions[0].textContent`)) === '테스트 항공 · 기본',
    `요금표 추가 → 선택됨 (${await txt('#ship-table-msg')})`);
  ok((await txt('#ship-msg')).includes('부피무게 나눗수가 없어'), `나눗수 없이 추가한 표 → 박스 크기는 안 씀 (${await txt('#ship-msg')})`);
  await type('#ship-weight', 0.7);
  ok((await val('[data-key="forwarderFee"]')) === '10000', '추가한 표로 0.7kg → 1kg 요금 10,000원');
  await ev(`document.getElementById('preset-name').value='배송테스트'; document.getElementById('btn-preset-save').click()`); await sleep(150);
  const ps = await ev(`__store.marginPresets.find(p=>p.name==='배송테스트').settings`);
  ok(ps.shipTable === '테스트 항공' && ps.shipCol === 0 && ps.shipVolumeOn === 0 && !('shipWeight' in ps), '설정 저장에 요금표·요금 종류 포함 (무게는 제외)');
  await ev(`(()=>{const s=document.getElementById('ship-rate'); s.selectedIndex=1; s.dispatchEvent(new Event('change'));})()`);
  await ev(`(()=>{const s=document.getElementById('preset-select'); s.value='배송테스트'; s.dispatchEvent(new Event('change'));})()`); await sleep(100);
  ok((await ev(`document.getElementById('ship-rate').selectedOptions[0].textContent`)) === '테스트 항공 · 기본' && (await val('[data-key="forwarderFee"]')) === '10000',
    '저장한 설정을 불러오면 요금표도 돌아오고 배송비 다시 계산');
  await ev(`document.getElementById('btn-preset-delete').click()`); await sleep(100);
  await ev(`document.getElementById('ship-table-list').value='테스트 항공'; document.getElementById('btn-ship-table-delete').click()`); await sleep(150);
  ok((await ev(`document.getElementById('ship-rate').selectedOptions[0].textContent`)) === '훗타운 해상 · 일반 · 나의 배송비'
    && (await val('[data-key="forwarderFee"]')) === '13046', `쓰던 요금표를 지우면 기본 표로 돌아가 재계산: 실무게 0.7kg → 1kg ${await val('[data-key="forwarderFee"]')}`);
  await ev(`document.getElementById('ship-table-list').value='훗타운 해상'; document.getElementById('btn-ship-table-delete').click()`); await sleep(100);
  ok((await txt('#ship-table-msg')).includes('기본 요금표는 삭제할 수 없습니다'), '기본 요금표는 삭제 불가');
  await type('#ship-weight', ''); await ev(`document.getElementById('btn-margin-reset').click()`); await sleep(100);

  // ---- 용어집 ----
  const gtext = await val('#glossary-text');
  ok(gtext.includes('隐藏 : 히든') && gtext.includes('🍑 : 타오바오'), '처음에는 기본 용어집이 들어 있음');
  // 카드의 용어 설명
  await ev(`window.__g = addCard('data:image/gif;base64,R0lGODlhAQABAAAAACw=', 'claude', '🍑 下单');
    __g.showResult({ lines:[{src:'大隐藏款 盲盒', ko:'대히든 블라인드박스'}], prices_yuan:[] })`);
  const terms = await ev(`[...document.querySelector('.card .terms').querySelectorAll('li')].map(l=>l.textContent)`);
  ok(terms.length === 3 && terms.some((t) => t.startsWith('大隐藏 → 대히든')) && terms.some((t) => t.startsWith('🍑 → 타오바오')),
    `카드에 용어 설명 표시 (${terms.join(' / ')})`);
  // 내 용어 추가 + 형식 틀린 줄
  await ev(`(()=>{const t=document.getElementById('glossary-text'); t.value = t.value + '\\n现货 : 즉시배송 | 재고 있음\\n콜론 없는 줄'; document.getElementById('btn-glossary-save').click();})()`);
  await sleep(200);
  const gmsg = await txt('#glossary-msg');
  // 기본 용어 수 + 방금 넣은 现货 1개 (기본 용어를 추가해도 이 테스트는 고칠 필요 없음)
  const expectTerms = (await ev(`parseGlossary(DEFAULT_GLOSSARY_TEXT).entries.length`)) + 1;
  ok(gmsg.includes(`용어 ${expectTerms}개`) && gmsg.includes('형식이 틀린 줄 1개'), `저장 + 틀린 줄 알림 (${gmsg})`);
  ok((await ev(`applyGlossary('现货 隐藏')`)) === '즉시배송 히든', '저장한 새 용어가 바로 번역에 적용');
  await cdp('Page.reload'); await sleep(1000);
  ok((await val('#glossary-text')).includes('现货 : 즉시배송') && (await ev(`applyGlossary('现货')`)) === '즉시배송', '패널을 다시 열어도 내 용어집 유지');
  // 기본 용어 합치기: 내가 지운 기본 단어만 다시 들어옴
  await ev(`(()=>{const t=document.getElementById('glossary-text'); t.value='现货 : 즉시배송\\n隐藏 : 시크릿'; document.getElementById('btn-glossary-save').click();})()`); await sleep(200);
  await ev(`document.getElementById('btn-glossary-merge').click()`); await sleep(300);
  const merged = await val('#glossary-text');
  ok(merged.startsWith('现货 : 즉시배송\n隐藏 : 시크릿') && merged.includes('盲盒 : 블라인드박스') && !merged.includes('隐藏 : 히든'),
    `기본 용어 합치기 → 없는 것만 추가, 내 뜻(隐藏=시크릿) 유지 (${await txt('#glossary-msg')})`);

  await type('#yuan', 168); await type('[data-key="cardFeeRate"]', 1.5); await type('#sale-price', 48000);
  const shot =(await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 380, height: 760, scale: 1 } })).result.data;
  fs.writeFileSync(`${S}/panel.png`, Buffer.from(shot, 'base64'));

  // 예전 기본값(배대지→국내 배송비 8,000원)이 저장된 사용자: 한 번만 비운다
  await ev(`__store.marginSettings.forwarderFee = 8000; delete __store.forwarderDefaultCleared; sessionStorage.setItem('store', JSON.stringify(__store))`);
  await cdp('Page.reload'); await sleep(1000);
  ok((await val('[data-key="forwarderFee"]')) === '', '예전 기본값 8,000원이 저장돼 있으면 → 빈칸으로');
  await type('[data-key="forwarderFee"]', 8000); await sleep(100);
  await cdp('Page.reload'); await sleep(1000);
  ok((await val('[data-key="forwarderFee"]')) === '8000', '그 뒤에 직접 넣은 8,000원은 그대로 유지');

  // 무게로 자동으로 채운 배송비: 무게처럼 저장하지 않고, 무게를 지우면 같이 비운다
  await type('[data-key="forwarderFee"]', ''); await type('#ship-weight', 1.2);
  ok((await val('[data-key="forwarderFee"]')) === '14351', '무게 1.2kg → 배송비 자동 14,351원');
  await type('#ship-weight', '');
  ok((await val('[data-key="forwarderFee"]')) === '', '무게를 지우면 자동으로 채운 배송비도 비움');
  await type('#ship-weight', 1.2); await sleep(100);
  await cdp('Page.reload'); await sleep(1000);
  ok((await val('#ship-weight')) === '' && (await val('[data-key="forwarderFee"]')) === '', '패널을 다시 열면 무게 없이 배송비만 남지 않음');
  await type('[data-key="forwarderFee"]', 9000); await type('#ship-weight', '');
  ok((await val('[data-key="forwarderFee"]')) === '9000', '직접 넣은 배송비는 무게 칸을 비워도 그대로');
  await sleep(100); await cdp('Page.reload'); await sleep(1000);
  ok((await val('[data-key="forwarderFee"]')) === '9000', '직접 넣은 배송비는 다시 열어도 그대로');
  // 예전 버전이 저장해 둔 자동 배송비(요금표 금액과 같음): 한 번만 비운다
  await ev(`__store.marginSettings.forwarderFee = 14351; delete __store.forwarderAutoCleared; sessionStorage.setItem('store', JSON.stringify(__store))`);
  await cdp('Page.reload'); await sleep(1000);
  ok((await val('[data-key="forwarderFee"]')) === '', '예전에 저장된 자동 배송비(요금표 금액) → 빈칸으로');
} catch (e) { fails++; console.log('ERROR', e.message); }
console.log(fails ? `\n${fails}개 실패` : '\n모두 통과');
process.exitCode = fails ? 1 : 0;
ws.close(); browser.kill();
