  @echo off
setlocal
cd /d "%~dp0"

if not exist "node_modules" (
  echo Installing dependencies with pnpm...
  call pnpm install
  if errorlevel 1 (
    echo Failed to install dependencies. Make sure Node.js and pnpm are installed.
    pause
    exit /b 1
  )
)

powershell -NoProfile -Command "try { $null = Invoke-WebRequest -Uri 'http://127.0.0.1:5173' -UseBasicParsing -TimeoutSec 1; exit 0 } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (
  start "Video Player & Downloader" /min cmd /c "pnpm dev"
  powershell -NoProfile -Command "$deadline = (Get-Date).AddSeconds(30); while ((Get-Date) -lt $deadline) { try { $null = Invoke-WebRequest -Uri 'http://127.0.0.1:5173' -UseBasicParsing -TimeoutSec 1; exit 0 } catch { Start-Sleep -Milliseconds 500 } }; exit 1" >nul 2>&1
)

start "" "http://127.0.0.1:5173"
