# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 프로젝트

**Sell_China**: 중국 쇼핑·중고 사이트에서 고른 영역의 사진 속 글자를 번역하고, 한국 판매가·마진을 계산하는 크롬 확장(Manifest V3, 사이드 패널).
- 요구사항 원본은 상위 폴더의 `../PRD.md`, 단계별 구현 프롬프트는 `../구현_프롬프트_5단계.md`. **git 저장소 루트는 상위 폴더**(`sidefolder/`)입니다.
- 사용자는 한국어로 소통하고, 화면 문구·주석·커밋 메시지도 모두 한국어입니다.

## 명령

빌드·린트 단계는 없습니다 (번들러 없이 파일을 그대로 로드).

```
node tests/run-all.mjs            # 전체 테스트 (단위 + 헤드리스 크롬, 약 210개, 40초~1분)
node tests/run-all.mjs --unit     # 단위 테스트만 (1초 미만)
node tests/panel.test.mjs         # 테스트 파일 하나만 (PASS/FAIL 줄이 그대로 출력됨)
```
- 크롬 위치가 다르면 `CHROME_PATH` 환경변수. 임시 파일·프로필은 `%TEMP%\resale-helper-tests`.
- **코드를 고친 뒤에는 항상 전체 테스트를 돌리고 결과를 보고합니다.**
- 자동 테스트 훅(`.claude/settings.json` → `.claude/hooks/auto-test.mjs`): 코드 파일(.js/.mjs/.html/.css)을 Edit/Write하면 단위 테스트가 돌고(실패 시 exit 2로 알림), 응답을 마칠 때 코드가 바뀌었으면 전체 테스트가 돕니다(실패 시 계속 작업). 전체 테스트를 직접 돌려 통과하면 `run-all.mjs`가 `%TEMP%\resale-helper-tests\needs-full-test` 표시를 지워 중복 실행을 막습니다.
- 실제 확인은 사용자가 합니다: `chrome://extensions`에서 확장 새로고침(↻) + 대상 탭 F5. 변경을 마치면 이 안내를 함께 줍니다.
- 무료 번역 방식의 OCR 서버: `ocr-server\OCR서버_켜기.bat` (127.0.0.1:8765). `ocr-server/.venv`는 git에서 제외. 이 venv에는 Pillow·scipy·numpy가 있어 이미지 작업(아이콘 자르기 등)에 쓸 수 있습니다.

## 구조 (여러 파일을 봐야 보이는 것)

**스크립트 로딩**: 모듈 시스템이 없습니다. `sidepanel.html`이 `glossary-data.js → glossary.js → shipping-data.js → shipping.js → margin.js → llm.js → free-ocr.js → sidepanel.js` 순서로 `<script>`를 넣고, 모두 전역으로 서로를 부릅니다. 순수 로직 파일은 끝에 `if (typeof module !== "undefined") module.exports = {...}`를 두어 Node 테스트에서 `require`합니다. `unit.test.mjs`는 브라우저용 파일(`llm.js`, `free-ocr.js` 등)을 `vm`으로 읽으면서 이 export 블록을 정규식으로 잘라내므로, 그 형태를 바꾸지 마세요.

**메시지 흐름** (content ↔ background ↔ sidepanel):
- 패널 [영역 선택] → `PING`으로 content.js가 있는지 확인, 없으면 `scripting.executeScript`로 주입 → `START_SELECT`
- content [분석] → `REGION_SELECTED`(박스, dpr, viewport, 박스 안 pageText) → background가 `sidePanel.open`을 **await 없이 먼저** 호출(사용자 제스처 필요) → 열린 패널엔 `PROCESS_REGION`, 막 열린 패널은 `chrome.storage.session`에 보관했다가 `GET_PENDING_REGION`으로 가져감
- 패널은 캡처 직후 `END_SELECT`로 오버레이 제거 → `captureVisibleTab` → dpr을 곱해 박스만 자름 → 번역
- [페이지 번역]: 패널 `PAGE_TRANSLATE{on}` → content가 텍스트 노드를 모아 `TRANSLATE_TEXTS`로 패널에 번역 요청(번역기는 패널에만 있음) → `PAGE_TRANSLATE_DONE`. 원래 글자는 Map에 두고 끄면 복원
- content.js는 확장 새로고침 후 연결이 끊긴 채 남을 수 있습니다: `window.__resaleHelperAlive`로 재주입을 판단하고, 페이지 번역 중이면 `chrome.runtime.id`를 감시해 끊기면 원래 글자로 되돌립니다.

**번역 방식** (설정에서 선택, 기본 무료):
- 무료: `free-ocr.js` → 로컬 OCR 서버(`/ocr`, `/health`) + 크롬 내장 `Translator` API(zh→ko). 가격은 규칙(`¥`/`元`/`块`)으로 추출, OCR이 ¥를 半·羊·Y로 읽는 것 보정.
- Claude: `llm.js`(`MODEL` 상수) → JSON 응답 파싱. 오류 문구는 PRD 6장 기준.
- `translateZhToKo`는 텍스트를 줄바꿈 단위로 나눠 번역하고 줄바꿈·들여쓰기를 보존합니다(크롬 번역기가 줄바꿈을 없앰).

**용어집** (`glossary.js` + 데이터 `glossary-data.js`의 `DEFAULT_GLOSSARY_TEXT`):
- 한 줄 형식 `원문1 / 원문2 : 번역 | 설명`, `[설명만]`(뜻만 보여주고 바꾸지 않음), `出~ : ~ 판매` 같은 `~` 조합 규칙, 긴 원문 우선, 같은 원문은 아래 줄이 우선, 한 글자 한자는 단독일 때만.
- **용어집으로 바꾼 한국어는 번역기에 다시 넣지 않습니다**: `glossarySegments`로 바꾼 조각/나머지를 나눠 나머지 중국어만 번역하고 `joinGlossarySegments`로 붙입니다 (안 그러면 "특육(1/6사이즈)" → "1/6 세이트"처럼 깨짐).
- 사용자 용어집은 `chrome.storage.local`의 `glossaryText`. [기본 용어 합치기]는 **없는 원문만** 추가하므로, 기존 용어의 뜻을 바꾸면 사용자에게 직접 고치라고 안내해야 합니다.
- 용어 추가·수정은 프로젝트 스킬 **`glossary-add`**(`.claude/skills/glossary-add/`)의 순서를 따릅니다: `scripts/term.mjs check`로 기존·겹침 확인 → 일반 단어와 겹치면 `[설명만]` → 분류 안에 넣기 → `term.mjs preview`로 예문 확인 → 사용자에게 [기본 용어 합치기]/직접 수정 안내. `panel.test.mjs`의 용어 개수는 자동 계산이라 고칠 필요 없습니다.

**마진 계산** (`margin.js` 순수 함수 `calcPrice`, `calcCustoms`, `calcSplit`):
- 입력칸은 `data-key` 속성으로 `marginSettings`와 묶이고, 바뀔 때마다 `chrome.storage.local.marginSettings`에 저장됩니다. 프리셋은 `marginPresets`(과세환율 `usdRate`와 무게는 제외).
- 수수료를 먼저 원 단위로 반올림한 뒤 순이익을 계산합니다(PRD 예시 ¥168 → 7,972원). `forwarderFee` 기본값은 0이고 빈칸으로 보여 줍니다. 테스트의 PRD 예시값은 `forwarderFee: 8000`을 명시해서 씁니다.
- 배송비: `shipping.js`가 요금표에서 무게(0.5kg 올림)로 요금을 찾아 `forwarderFee`를 채웁니다. 이렇게 자동으로 채운 값(`shipFeeAuto`)은 무게처럼 저장·프리셋에 넣지 않고, 무게를 지우면 같이 비웁니다. 기본은 **실무게**(실제 영수증 근거), [부피무게 적용] 체크 시 max(실무게, 가로×세로×높이÷나눗수).
- 결과 도장(`#r-stamp`)은 빨간 \* 필수 칸(상품가·환율·실무게·목표 마진율)을 사용자가 모두 채우고, 실제 마진율 줄이 화면에 보일 때(IntersectionObserver, 고정 헤더 높이 제외) 찍힙니다.

## 테스트 작성 방식

- 브라우저 테스트는 헤드리스 크롬을 CDP(WebSocket)로 직접 조종합니다. `panel.test.mjs`는 **실제 `sidepanel.html`**에 `chrome.*` 가짜 객체(저장소는 sessionStorage)를 넣어 임시 폴더에 복사해 씁니다. 크롬 내장 번역기·관세청 API 응답도 가짜로 바꿔 넣습니다.
- 테스트는 화면의 **한국어 문구와 정확한 금액**을 비교합니다. 문구·결과 순서·기본값을 바꾸면 해당 기대값도 같이 고쳐야 합니다.
- 고정 HTML은 `tests/fixtures/`(`{{ROOT}}`가 확장 폴더 주소로 바뀜).

## 주의

- 한글이 든 파일을 셸(Python heredoc 등)로 고칠 때 `\r`, `\n`, `\s` 같은 정규식 이스케이프가 실제 문자로 바뀌어 JS가 깨진 적이 있습니다. 정확한 치환은 Edit 도구를 쓰고, 고친 뒤 `node -e "require('./파일.js')"`로 문법을 확인하세요.
- `.gitattributes`: 저장소는 LF, `.bat`·`.txt`는 CRLF(윈도우 배치 파일이 읽어야 함).
- 커밋·푸시는 사용자가 요청할 때만. 상위 폴더의 이미지·PDF 등 프로젝트와 무관한 파일은 커밋하지 않습니다.
