// 용어집 (은어·업계 용어 사전): 읽기·바꾸기·찾기
// - 기본 용어 데이터는 glossary-data.js의 DEFAULT_GLOSSARY_TEXT에 있다. 새 단어는 그 파일에 줄만 추가한다.
// - 사용자는 사이드 패널 설정 > 용어집에서 같은 형식으로 추가·수정한다. (chrome.storage.local "glossaryText")
//
// 한 줄 형식:   원문1 / 원문2 : 번역 | 설명
//   - 원문은 여러 개를 / 로 나눠 적을 수 있다 (같은 뜻의 별칭, 이모티콘 변형 등)
//   - | 뒤 설명은 없어도 된다.  # 으로 시작하는 줄은 메모(무시)
//   - 줄 어딘가에 [설명만] 이 있으면 번역문은 바꾸지 않고, 카드의 [용어 설명]과 Claude 참고용으로만 쓴다
//     (皮肤 = 게임 스킨 / 피부 처럼 일반 단어와 겹쳐 무조건 바꾸면 번역이 망가지는 말)
//   - 원문에 ~ 가 있으면 조합 규칙: ~ 자리에 다른 용어가 들어간다
//     예) "出~ : ~ 판매" + "娃衣 : 인형 옷"  →  出娃衣 = 인형 옷 판매  (직접 적은 항목이 있으면 그쪽이 우선)
//   - 영문 원문은 대소문자를 가리지 않고, 다른 영어 단어 안에 들어 있으면 바꾸지 않는다 (예: bjd ≠ abjdx)
//   - 원문이 겹치면 긴 것부터 바꾼다 (예: 大隐藏 이 隐藏 보다 먼저)
//   - 한 글자 중국어 원문(예: 收, 蹲)은 앞뒤에 다른 한자가 없을 때만 바꾼다
//     (收到·收藏·收纳 같은 다른 단어를 망가뜨리지 않도록. 필요하면 "蹲一个 : 구함"처럼 붙은 형태를 따로 적는다)

// Node 테스트용: 브라우저에서는 glossary-data.js가 먼저 로드되어 있다
if (typeof DEFAULT_GLOSSARY_TEXT === "undefined" && typeof require === "function") {
  globalThis.DEFAULT_GLOSSARY_TEXT = require("./glossary-data.js").DEFAULT_GLOSSARY_TEXT;
}

const GLOSSARY_MAX_IN_PROMPT = 500; // Claude 프롬프트에 넣는 최대 항목 수
const NOTE_ONLY_TAG = "[설명만]";

/**
 * 용어집 글을 항목 목록으로 바꾼다.
 * @param {string} text
 * @returns {{entries: {terms: string[], ko: string, note: string, noteOnly: boolean, line: number}[], errors: {line: number, text: string}[]}}
 */
function parseGlossary(text) {
  const entries = [];
  const errors = [];
  (text || "").split(/\r?\n/).forEach((raw, i) => {
    let line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const noteOnly = line.includes(NOTE_ONLY_TAG);
    if (noteOnly) line = line.replace(NOTE_ONLY_TAG, "").trim();
    // 첫 번째 : (또는 전각 ：) 를 기준으로 원문과 뜻을 나눈다
    const m = line.match(/^(.+?)\s*[:：]\s*(.+)$/);
    if (!m) {
      errors.push({ line: i + 1, text: raw.trim() });
      return;
    }
    const terms = m[1].split("/").map((t) => t.trim()).filter(Boolean);
    const [ko, ...noteParts] = m[2].split("|");
    if (terms.length === 0 || !ko.trim()) {
      errors.push({ line: i + 1, text: raw.trim() });
      return;
    }
    entries.push({ terms, ko: ko.trim(), note: noteParts.join("|").trim(), noteOnly, line: i + 1 });
  });
  // 같은 원문이 여러 줄에 있으면 알려준다 (아래 줄이 우선 적용됨)
  const seen = new Map();
  const duplicates = [];
  for (const e of entries) {
    for (const t of e.terms) {
      const k = t.toLowerCase();
      if (seen.has(k)) duplicates.push({ term: t, lines: [seen.get(k), e.line] });
      seen.set(k, e.line);
    }
  }
  return { entries, errors, duplicates };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isLatin = (s) => /^[\x20-\x7e]+$/.test(s);
const isEmojiOnly = (s) => /^[\p{Extended_Pictographic}️‍\s]+$/u.test(s);
const isSingleHan = (s) => /^[一-鿿]$/.test(s);
const isPattern = (e) => e.terms.some((t) => t.includes("~"));

/** 조합 규칙(出~ 등)을 다른 용어들에 적용해 조합 항목을 만든다 */
function expandPatterns(patterns, normal) {
  const explicit = new Set(normal.flatMap((e) => e.terms.map((t) => t.toLowerCase())));
  const generated = [];
  for (const p of patterns) {
    for (const pt of p.terms.filter((t) => t.includes("~"))) {
      for (const n of normal) {
        if (n.noteOnly) continue;
        for (const t of n.terms) {
          // 이모티콘, 한 글자 한자(收·蹲 등)는 조합하지 않는다
          if (isEmojiOnly(t) || isSingleHan(t)) continue;
          const term = pt.replace("~", t);
          if (explicit.has(term.toLowerCase())) continue; // 직접 적은 항목이 우선
          explicit.add(term.toLowerCase());
          generated.push({
            terms: [term],
            ko: p.ko.replace("~", n.ko),
            note: `${p.note ? `${p.note} + ` : ""}${t} = ${n.ko}`,
            noteOnly: false,
            generated: true,
          });
        }
      }
    }
  }
  return generated;
}

/** 항목 목록으로 한 번에 찾는 정규식을 만든다 (긴 원문 우선) */
function buildGlossaryMatcher(entries) {
  const normal = entries.filter((e) => !isPattern(e));
  const all = [...normal, ...expandPatterns(entries.filter(isPattern), normal)];
  const pairs = [];
  for (const e of all) for (const t of e.terms) pairs.push({ term: t, entry: e });
  pairs.sort((a, b) => b.term.length - a.term.length);
  if (pairs.length === 0) return null;
  // 같은 원문이 여러 번 나오면 아래쪽(나중에 적은) 줄이 이긴다 — 기본 용어 뒤에 내가 적은 뜻이 우선
  const byKey = new Map();
  for (const p of pairs) byKey.set(p.term.toLowerCase().replace(/\s+/g, " "), p.entry);
  const source = pairs
    .map(({ term }) => {
      const t = escapeRe(term).replace(/\s+/g, "\\s+");
      // 영문은 다른 영어 단어 안에 들어 있으면 건너뛴다
      if (isLatin(term)) return `(?<![A-Za-z])${t}(?![A-Za-z])`;
      // 한 글자 한자는 다른 한자와 붙어 있으면 건너뛴다 (收 ≠ 收到·收藏)
      if (isSingleHan(term)) return `(?<![\\u4e00-\\u9fff])${t}(?![\\u4e00-\\u9fff])`;
      return t;
    })
    .join("|");
  return { re: new RegExp(source, "giu"), byKey, size: all.length };
}

let glossaryEntries = [];
let glossaryMatcher = null;

/** 사용할 용어집을 바꾼다 (사이드 패널이 시작할 때와 저장할 때 부른다) */
function setGlossary(entries) {
  glossaryEntries = entries || [];
  glossaryMatcher = buildGlossaryMatcher(glossaryEntries);
}

function lookupEntry(matched) {
  return glossaryMatcher.byKey.get(matched.toLowerCase().replace(/\s+/g, " "));
}

/**
 * 번역 전에 용어를 바꿔 둔다. 중국어 용어는 한국어로, 이모티콘은 뜻을 괄호로 붙인다.
 * [설명만] 항목은 바꾸지 않는다. (예: "隐藏款 🍑" → "히든 상품 🍑(타오바오)")
 */
function applyGlossary(text) {
  if (!glossaryMatcher || !text) return text;
  const replaced = text.replace(glossaryMatcher.re, (matched) => {
    const e = lookupEntry(matched);
    if (!e || e.noteOnly) return matched;
    // \u0001 … \u0002 로 바꾼 자리를 표시해 두었다가, 바꾼 말끼리 바로 붙으면 띄어 쓴다
    return isEmojiOnly(matched) ? `${matched}(${e.ko})` : `\u0001${e.ko}\u0002`;
  });
  return replaced.replace(/\u0002\u0001/g, " ").replace(/[\u0001\u0002]/g, "");
}

/**
 * 글을 [용어집으로 바꾼 조각]과 [나머지 조각]으로 나눈다.
 * 바꾼 한국어를 크롬 번역기에 다시 넣으면 "1/6 세이트"처럼 망가지므로,
 * 번역기에는 나머지 조각만 보내고 바꾼 조각은 그대로 붙인다.
 * @returns {{text: string, fixed: boolean}[]}
 */
function glossarySegments(text) {
  if (!glossaryMatcher || !text) return [{ text: text || "", fixed: false }];
  const out = [];
  let last = 0;
  for (const m of text.matchAll(glossaryMatcher.re)) {
    const e = lookupEntry(m[0]);
    if (!e || e.noteOnly) continue;
    if (m.index > last) out.push({ text: text.slice(last, m.index), fixed: false });
    out.push({ text: isEmojiOnly(m[0]) ? `${m[0]}(${e.ko})` : e.ko, fixed: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), fixed: false });
  return out;
}

/**
 * 조각들을 이어 붙인다. 용어집 조각이 글자와 바로 붙으면 띄어 쓴다 (문장부호 앞에서는 붙인다).
 * @param {{text: string, fixed: boolean}[]} segs
 */
function joinGlossarySegments(segs) {
  let out = "";
  let prevFixed = false;
  for (const seg of segs) {
    if (!seg.text) continue;
    if (out && (seg.fixed || prevFixed) && /[\p{L}\p{N})\]]$/u.test(out) && /^[^\s,.!?;:，。！？；：、）)\]】」』…~～]/u.test(seg.text)) out += " ";
    out += seg.text;
    prevFixed = seg.fixed;
  }
  return out;
}

/** 글에 나온 용어 항목들 (카드의 "용어 설명"에 쓴다, 중복 없음, [설명만] 포함) */
function findGlossaryTerms(text) {
  if (!glossaryMatcher || !text) return [];
  const found = new Map();
  for (const m of text.matchAll(glossaryMatcher.re)) {
    const e = lookupEntry(m[0]);
    if (e && !found.has(e)) found.set(e, m[0]);
  }
  return [...found].map(([entry, matched]) => ({ ...entry, matched }));
}

/** 설명에서 병음(예: "wá quān · ")을 뺀다 — Claude 번역에는 필요 없고 요청 비용만 늘린다 */
function stripPinyin(note) {
  return note.replace(/^[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜü\s]+(·\s*|$)/i, "").trim();
}

/** Claude 프롬프트에 덧붙일 용어집 안내 */
function glossaryPromptSection() {
  if (glossaryEntries.length === 0) return "";
  const line = (e) => {
    const note = stripPinyin(e.note);
    return `- ${e.terms.join(" / ")} → ${e.ko}${note ? ` (${note})` : ""}`;
  };
  const list = glossaryEntries.slice(0, GLOSSARY_MAX_IN_PROMPT);
  const fixed = list.filter((e) => !e.noteOnly).map(line);
  const ref = list.filter((e) => e.noteOnly).map(line);
  let out =
    "\n\n아래 용어집에 있는 말은 반드시 용어집의 번역을 써라. 이모티콘은 뜻을 괄호로 붙여라. 예: 🍑 → 🍑(타오바오)" +
    "\n~ 는 다른 말이 들어가는 자리다. 예: 出~ → ~ 판매 이면 出娃衣 → 인형 옷 판매\n" +
    fixed.join("\n");
  if (ref.length) out += "\n\n아래는 문맥에 맞을 때만 쓰는 참고 뜻이다 (일반적인 뜻일 수도 있다):\n" + ref.join("\n");
  return out;
}

/** 기본 용어집 중 내 용어집에 없는 항목만 골라 뒤에 붙인다 (앞으로 기본 용어가 늘었을 때) */
function mergeDefaultGlossary(userText) {
  const have = new Set(parseGlossary(userText).entries.flatMap((e) => e.terms.map((t) => t.toLowerCase())));
  const add = DEFAULT_GLOSSARY_TEXT.split(/\r?\n/).filter((raw) => {
    const { entries } = parseGlossary(raw);
    return entries.length === 1 && !entries[0].terms.some((t) => have.has(t.toLowerCase()));
  });
  return { text: add.length ? `${userText.replace(/\s*$/, "")}\n${add.join("\n")}\n` : userText, added: add.length };
}

setGlossary(parseGlossary(DEFAULT_GLOSSARY_TEXT).entries);

// Node에서 테스트할 수 있게 내보낸다 (브라우저에서는 무시됨)
if (typeof module !== "undefined") {
  module.exports = {
    DEFAULT_GLOSSARY_TEXT,
    parseGlossary,
    setGlossary,
    applyGlossary,
    glossarySegments,
    joinGlossarySegments,
    findGlossaryTerms,
    glossaryPromptSection,
    mergeDefaultGlossary,
    get matcherSize() {
      return glossaryMatcher?.size || 0;
    },
  };
}
