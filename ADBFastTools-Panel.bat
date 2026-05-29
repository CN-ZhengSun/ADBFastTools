@echo off
setlocal EnableExtensions

set "ROOT=%~dp0"
cd /d "%ROOT%"

if not exist "node_modules" (
  echo [INFO] node_modules not found, running npm install ...
  call npm install
  if errorlevel 1 (
    echo [FAIL] npm install failed.
    pause
    exit /b 1
  )
)

echo [RUN ] Launching ADB Fast Tools Panel...
call npm run panel:dev
