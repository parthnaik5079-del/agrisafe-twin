@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo Creating Python environment...
  python -m venv .venv || goto :failed
)
echo Installing backend dependencies...
.venv\Scripts\python.exe -m pip install -r backend\requirements.txt || goto :failed
echo Starting API at http://127.0.0.1:8000
start "AgriSafe API" /D "%~dp0backend" "%~dp0.venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8000
echo Installing frontend dependencies...
cd frontend
call npm install || goto :failed
echo Starting frontend at http://127.0.0.1:5173
call npm run dev -- --host 127.0.0.1
goto :eof
:failed
echo Setup or startup failed. Review the message above.
exit /b 1
