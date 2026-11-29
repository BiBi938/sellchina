// 브라우저 테스트 공통 설정: 경로, 크롬 위치, 임시 폴더, 고정 HTML(fixtures) 준비
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const toSlash = (p) => p.split(path.sep).join("/");

/** tests 폴더 */
export const TESTS = toSlash(path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."));
/** 확장 프로그램 폴더 (resale-helper) */
export const R = toSlash(path.resolve(TESTS, ".."));
/** 테스트가 만드는 파일·크롬 프로필을 두는 임시 폴더 (확장 폴더 밖, 시스템 임시 폴더) */
export const S = toSlash(path.join(os.tmpdir(), "resale-helper-tests"));
/** 크롬 실행 파일 (다른 위치면 환경변수 CHROME_PATH로 지정) */
export const CHROME = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

fs.mkdirSync(S, { recursive: true });

// fixtures/*.html 의 {{ROOT}} 를 확장 폴더 주소로 바꿔 임시 폴더에 복사한다
for (const f of fs.readdirSync(`${TESTS}/fixtures`)) {
  const html = fs.readFileSync(`${TESTS}/fixtures/${f}`, "utf8").replaceAll("{{ROOT}}", `file:///${R}`);
  fs.writeFileSync(`${S}/${f}`, html);
}

/** 테스트마다 깨끗한 크롬 프로필 폴더 */
export function profile(name) {
  const dir = `${S}/${name}`;
  fs.rmSync(dir, { recursive: true, force: true });
  return dir;
}

if (!fs.existsSync(CHROME)) {
  console.error(`크롬을 찾을 수 없습니다: ${CHROME}\n환경변수 CHROME_PATH에 chrome.exe 경로를 지정하세요.`);
  process.exit(2);
}
