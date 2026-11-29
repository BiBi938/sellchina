@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo OCR 서버를 준비합니다. 처음 켜질 때까지 30초~1분 걸립니다. 창을 닫지 마세요.
echo Python 환경 확인 중...
set "PY="
call :try "%~dp0.venv\Scripts\python.exe"
if not defined PY call :try "%USERPROFILE%\Desktop\공지함_서버판_소스코드\gongjiham-server\ml\.venv\Scripts\python.exe"
if not defined PY (
  echo EasyOCR이 설치된 Python 환경이 없습니다. 먼저 설치.bat 을 실행하세요.
  pause
  exit /b 1
)
echo 사용하는 Python: %PY%
"%PY%" -u server.py
pause
exit /b 0

:try
if not exist "%~1" exit /b 0
"%~1" -c "import easyocr, fastapi, uvicorn" >nul 2>nul
if not errorlevel 1 set "PY=%~1"
exit /b 0
