// 모든 테스트 실행: node tests/run-all.mjs   (브라우저 테스트 빼기: --unit)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const unitOnly = process.argv.includes("--unit");
const tests = [
  ["단위 (계산·용어집·요금표·응답 처리)", "unit.test.mjs"],
  ...(unitOnly
    ? []
    : [
        ["영역 선택·자르기 (100%·125%)", "select.test.mjs"],
        ["박스 안 페이지 글자", "page-text.test.mjs"],
        ["페이지 글자 번역", "page-text-translate.test.mjs"],
        ["페이지 번역 버튼", "page-translate.test.mjs"],
        ["사이드 패널 (마진·관부가세·배송·용어집)", "panel.test.mjs"],
      ]),
];

let failed = 0;
for (const [name, file] of tests) {
  const started = Date.now();
  const res = spawnSync(process.execPath, [path.join(HERE, file)], { encoding: "utf8", timeout: 180000 });
  const out = `${res.stdout || ""}${res.stderr || ""}`;
  const passCount = (out.match(/^PASS /gm) || []).length;
  const failLines = out.split("\n").filter((l) => /^(FAIL|ERROR) /.test(l));
  const okRun = res.status === 0 && failLines.length === 0;
  if (!okRun) failed++;
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`${okRun ? "✅" : "❌"} ${name} — 통과 ${passCount}개${failLines.length ? `, 실패 ${failLines.length}개` : ""} (${secs}초)`);
  for (const l of failLines) console.log(`    ${l}`);
  if (!okRun && failLines.length === 0) console.log(out.split("\n").slice(-15).map((l) => `    ${l}`).join("\n"));
}
console.log(failed ? `\n${failed}개 테스트 묶음 실패` : "\n전체 통과");
process.exitCode = failed ? 1 : 0;

// 전체 테스트가 통과하면, 자동 테스트 훅(.claude/hooks/auto-test.mjs)의 "전체 테스트 필요" 표시를 지운다
if (!failed && !unitOnly) {
  try {
    fs.rmSync(path.join(os.tmpdir(), "resale-helper-tests", "needs-full-test"), { force: true });
  } catch {}
}
