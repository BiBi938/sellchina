// Claude Code 훅: 코드를 고치면 테스트를 자동으로 돌린다.
//   edit 모드 (PostToolUse, Edit|Write): 확장 코드 파일이면 단위 테스트(1초 미만)를 돌리고,
//                                        "전체 테스트 필요" 표시를 남긴다. 실패하면 Claude에게 알린다(exit 2).
//   stop 모드 (Stop): 표시가 남아 있으면 전체 테스트를 돌린다. 실패하면 Claude가 멈추지 않고 고치게 한다.
// 전체 테스트가 통과하면 tests/run-all.mjs가 표시를 지운다 (Claude가 직접 돌린 경우도 포함).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."); // resale-helper
const MARK_DIR = path.join(os.tmpdir(), "resale-helper-tests");
const MARK = path.join(MARK_DIR, "needs-full-test");
const CODE_RE = /\.(js|mjs|html|css)$/i;

const mode = process.argv[2];
let input = {};
try {
  input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
} catch {}

const runTests = (args, timeout) =>
  spawnSync(process.execPath, [path.join(ROOT, "tests", "run-all.mjs"), ...args], { cwd: ROOT, encoding: "utf8", timeout });
const outputOf = (res) => `${res.stdout || ""}${res.stderr || ""}`.trim();

if (mode === "edit") {
  const file = input.tool_input?.file_path || input.tool_response?.filePath || "";
  const rel = path.relative(ROOT, path.resolve(file));
  // 확장 폴더 밖, 코드가 아닌 파일(README 등), 훅 자신은 건너뛴다
  if (!file || rel.startsWith("..") || path.isAbsolute(rel) || !CODE_RE.test(file) || rel.startsWith(".claude")) process.exit(0);

  fs.mkdirSync(MARK_DIR, { recursive: true });
  fs.writeFileSync(MARK, new Date().toISOString());

  const res = runTests(["--unit"], 60000);
  if (res.status !== 0) {
    process.stderr.write(`[자동 테스트] ${rel} 수정 후 단위 테스트 실패:\n${outputOf(res)}\n`);
    process.exit(2); // Claude에게 실패 내용을 보여 준다
  }
  process.exit(0);
}

if (mode === "stop") {
  // 이미 이 훅 때문에 계속 작업 중이면 다시 막지 않는다 (무한 반복 방지)
  if (input.stop_hook_active || !fs.existsSync(MARK)) process.exit(0);

  const res = runTests([], 240000);
  const out = outputOf(res);
  if (res.status === 0) {
    const summary = out.split("\n").filter((l) => l.startsWith("✅")).length;
    console.log(JSON.stringify({ systemMessage: `자동 테스트: 전체 통과 (테스트 묶음 ${summary}개)` }));
    process.exit(0);
  }
  console.log(
    JSON.stringify({
      decision: "block",
      reason: `[자동 테스트] 코드가 바뀐 뒤 전체 테스트가 실패했습니다. 원인을 고치고 다시 확인하세요.\n${out.slice(-3000)}`,
    })
  );
  process.exit(0);
}
