// 용어 추가 도우미 (glossary-add 스킬용)
//
//   node term.mjs check 特六 蹲 ...
//       이미 있는 용어인지(몇 번째 줄, 지금 뜻), 겹치는 다른 용어, 한 글자 주의, 자동으로 생기는 조합(出~ 등),
//       그리고 용어를 넣을 분류(# ----- 줄) 목록을 보여 준다.
//
//   node term.mjs preview [--line "새 줄"]... -- "예문1" "예문2" ...
//       기본 용어집(+ 아직 파일에 넣지 않은 새 줄)으로 예문을 바꿔 본다.
//       번역기로 가는 부분은 ⟨…⟩로 표시한다 (실제로는 이 부분만 크롬 번역기가 번역).
//       --line 은 맨 뒤에 붙으므로, 같은 원문이면 기존 뜻을 덮어쓴 결과가 나온다.
//
//   node term.mjs count
//       기본 용어 수
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".."); // resale-helper
const require = createRequire(import.meta.url);
const g = require(path.join(ROOT, "glossary.js"));
const DATA_FILE = path.join(ROOT, "glossary-data.js");
const fileLines = fs.readFileSync(DATA_FILE, "utf8").split(/\r?\n/);

const HAN = /[一-鿿]/;
const [cmd, ...args] = process.argv.slice(2);

/** glossary-data.js의 각 줄을 따로 읽어, 원문 → [{줄 번호, 줄}] */
function indexFile() {
  const byTerm = new Map();
  fileLines.forEach((raw, i) => {
    const { entries } = g.parseGlossary(raw);
    if (entries.length !== 1) return;
    for (const t of entries[0].terms) {
      const key = t.toLowerCase();
      if (!byTerm.has(key)) byTerm.set(key, []);
      byTerm.get(key).push({ line: i + 1, text: raw.trim(), entry: entries[0] });
    }
  });
  return byTerm;
}

if (cmd === "check") {
  if (!args.length) {
    console.log("사용법: node term.mjs check 원문1 원문2 ...");
    process.exit(1);
  }
  const byTerm = indexFile();
  const allTerms = [...byTerm.keys()];
  const patterns = g.parseGlossary(g.DEFAULT_GLOSSARY_TEXT).entries.filter((e) => e.terms.some((t) => t.includes("~")));

  for (const term of args) {
    const key = term.toLowerCase();
    console.log(`\n■ ${term}`);
    const found = byTerm.get(key);
    if (found) {
      for (const f of found) console.log(`  이미 있음: ${f.line}번째 줄  →  ${f.text}`);
    } else {
      console.log("  새 용어 (기본 용어집에 없음)");
    }
    // 긴 원문이 먼저 바뀌므로, 서로 포함하는 용어는 결과에 영향을 준다
    const longer = allTerms.filter((t) => t !== key && !t.includes("~") && t.includes(key));
    const shorter = allTerms.filter((t) => t !== key && !t.includes("~") && key.includes(t));
    if (longer.length) console.log(`  이 말을 포함하는 더 긴 용어 (그쪽이 먼저 바뀜): ${longer.join(", ")}`);
    if (shorter.length) console.log(`  이 말 안에 들어 있는 짧은 용어 (이 말이 있으면 대신 이 말이 바뀜): ${shorter.join(", ")}`);
    if ([...term].length === 1 && HAN.test(term)) {
      console.log("  주의: 한 글자 한자 → 앞뒤에 다른 한자가 없을 때만 바뀜 (붙어 쓰는 형태가 흔하면 그 형태도 따로 적기)");
    }
    if (patterns.length && HAN.test(term)) {
      const made = patterns.map((p) => `${p.terms[0].replace("~", term)} = ${p.ko.replace("~", "(이 말의 번역)")}`);
      console.log(`  자동 조합: ${made.join(" / ")}`);
    }
  }

  console.log("\n■ 분류 (넣을 위치)");
  fileLines.forEach((raw, i) => {
    if (/^#\s*-{3,}/.test(raw.trim())) console.log(`  ${i + 1}: ${raw.trim()}`);
  });
  process.exit(0);
}

if (cmd === "preview") {
  const sep = args.indexOf("--");
  const opts = sep === -1 ? args : args.slice(0, sep);
  const samples = sep === -1 ? [] : args.slice(sep + 1);
  const extra = [];
  for (let i = 0; i < opts.length; i++) if (opts[i] === "--line") extra.push(opts[++i]);

  const text = [g.DEFAULT_GLOSSARY_TEXT, ...extra].join("\n");
  const { entries, errors } = g.parseGlossary(text);
  if (errors.length) {
    console.log("형식이 틀린 줄:");
    for (const e of errors) console.log(`  ${e.text}`);
  }
  g.setGlossary(entries);
  if (!samples.length) console.log('예문이 없습니다: node term.mjs preview --line "..." -- "예문"');
  for (const s of samples) {
    const segs = g.glossarySegments(s);
    const shown = segs.map((x) => (x.fixed || !HAN.test(x.text) ? x.text : `⟨${x.text}⟩`));
    console.log(`\n예문: ${s}`);
    console.log(`  결과: ${g.joinGlossarySegments(segs.map((x, i) => ({ ...x, text: shown[i] })))}`);
    const terms = g.findGlossaryTerms(s);
    if (terms.length) console.log(`  용어 설명: ${terms.map((t) => `${t.matched}=${t.ko}${t.noteOnly ? "[설명만]" : ""}`).join(", ")}`);
  }
  console.log("\n(⟨…⟩ 부분만 크롬 번역기로 감)");
  process.exit(0);
}

if (cmd === "count") {
  console.log(g.parseGlossary(g.DEFAULT_GLOSSARY_TEXT).entries.length);
  process.exit(0);
}

console.log("명령: check | preview | count  (파일 맨 위 설명 참고)");
process.exit(1);
