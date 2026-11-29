@echo off
chcp 65001 >nul
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo Python이 없습니다. https://www.python.org 에서 설치하고 "Add python.exe to PATH" 를 체크하세요.
  pause
  exit /b 1
)
echo [1/2] Python 가상환경 만드는 중...
python -m venv .venv
echo [2/2] EasyOCR 설치 중... 1~2GB를 내려받아 10~20분 걸릴 수 있습니다.
".venv\Scripts\python.exe" -m pip install --upgrade pip
".venv\Scripts\python.exe" -m pip install -r requirements.txt
if errorlevel 1 (
  echo 설치 중 오류가 났습니다. 위 메시지를 확인하세요.
  pause
  exit /b 1
)
echo 설치 완료. 이제 OCR서버_켜기.bat 을 실행하세요.
pause
