@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "ROOT=%~dp0"
cd /d "%ROOT%"

set "MISSING=0"
set "APP_PORT=3000"

echo ==========================================
echo ADB Fast Tools - Startup Check
echo ==========================================

where node >nul 2>&1
if errorlevel 1 (
  echo [MISS] Node.js not found.
  echo        Install Node.js LTS from: https://nodejs.org/
  set "MISSING=1"
) else (
  echo [OK  ] Node.js detected.
)

where npm >nul 2>&1
if errorlevel 1 (
  echo [MISS] npm not found.
  echo        Reinstall Node.js LTS and include npm.
  set "MISSING=1"
) else (
  echo [OK  ] npm detected.
)

where adb >nul 2>&1
if errorlevel 1 (
  if exist "%ROOT%tools\platform-tools\adb.exe" (
    set "PATH=%ROOT%tools\platform-tools;%PATH%"
    echo [OK  ] Local adb detected.
  ) else (
    echo [MISS] adb not found.
    echo        Install Android platform-tools and add adb to PATH.
    echo        Download: https://developer.android.com/tools/releases/platform-tools
    set "MISSING=1"
  )
) else (
  echo [OK  ] adb detected.
)

if not exist "node_modules" (
  echo [MISS] node_modules not found.
  set /p INSTALL_DEPS=Run npm install now? [Y/N]:
  if /I "!INSTALL_DEPS!"=="Y" (
    call npm install
    if errorlevel 1 set "MISSING=1"
  ) else (
    set "MISSING=1"
  )
)

if not "%MISSING%"=="0" (
  echo.
  echo [STOP] Environment is not ready. Fix the items above and run again.
  pause
  exit /b 1
)

echo.
echo [RUN ] Starting ADB Fast Tools window...
set "PORT=%APP_PORT%"
node "%ROOT%scripts\start-panel-hidden.cjs"
if errorlevel 1 (
  echo [FAIL] Failed to start ADB Fast Tools window.
  pause
  exit /b 1
)

exit /b 0
