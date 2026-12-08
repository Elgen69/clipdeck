@echo off
setlocal
cd /d "%~dp0"

powershell -NoProfile -Command "try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8765/api/health' -UseBasicParsing -TimeoutSec 1; exit 0 } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (
  start "Video Player & Downloader Server" /min python "%~dp0server.py"
  timeout /t 1 /nobreak >nul
)

start "" "http://127.0.0.1:8765"
