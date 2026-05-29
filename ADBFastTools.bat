@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "ROOT=%~dp0"
cd /d "%ROOT%"

set "MISSING=0"
set "NODE_URL=https://nodejs.org/zh-cn/download"
set "ADB_URL=https://developer.android.google.cn/tools/releases/platform-tools?hl=zh-cn"
set "ADB_ZIP_URL=https://dl.google.com/android/repository/platform-tools-latest-windows.zip"
set "LOCAL_ADB_DIR=%ROOT%tools\platform-tools"
set "APP_PORT=3000"

echo ==========================================
echo ADB Fast Tools - Preflight Check
echo ==========================================

call :check_or_install_node
call :check_or_install_adb

where node >nul 2>&1
if errorlevel 1 set "MISSING=1"
where npm >nul 2>&1
if errorlevel 1 set "MISSING=1"
where adb >nul 2>&1
if errorlevel 1 set "MISSING=1"

if not exist "node_modules" (
  echo [INFO] node_modules not found.
  set /p INSTALL_DEPS=Install dependencies now with npm install? [Y/N]: 
  if /I "!INSTALL_DEPS!"=="Y" (
    echo [RUN ] npm install ...
    call npm install
    if errorlevel 1 (
      echo [FAIL] npm install failed.
      set "MISSING=1"
    )
  )
)

if not "!MISSING!"=="0" (
  echo.
  echo [STOP] Environment is not ready. Startup aborted.
  pause
  exit /b 1
)

call :pick_available_port
if errorlevel 1 (
  echo [STOP] No available port found in 3000-3010.
  pause
  exit /b 1
)

echo.
echo [RUN ] Starting dev server on port !APP_PORT! in background...
start "" start-dev.vbs !APP_PORT!

powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Sleep -Seconds 3" >nul 2>&1
start "" http://localhost:!APP_PORT!

echo [DONE] Browser open requested.
exit /b 0

:check_or_install_node
where node >nul 2>&1
if not errorlevel 1 (
  echo [OK  ] Node.js detected.
  where npm >nul 2>&1
  if not errorlevel 1 (
    echo [OK  ] npm detected.
    exit /b 0
  )
)

echo [MISS] Node.js/npm not found.
set /p NODE_MODE=Auto install Node.js with winget? [Y/N]: 
if /I "!NODE_MODE!"=="Y" (
  where winget >nul 2>&1
  if errorlevel 1 (
    echo [INFO] winget not available. Opening Node.js download page...
    start "" "%NODE_URL%"
  ) else (
    echo [RUN ] winget install OpenJS.NodeJS.LTS ...
    winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
    if exist "%ProgramFiles%\nodejs" set "PATH=%ProgramFiles%\nodejs;%PATH%"
  )
) else (
  set /p OPEN_NODE_DL=Open Node.js download page? [Y/N]: 
  if /I "!OPEN_NODE_DL!"=="Y" start "" "%NODE_URL%"
)

where node >nul 2>&1
if not errorlevel 1 echo [OK  ] Node.js detected.
where npm >nul 2>&1
if not errorlevel 1 echo [OK  ] npm detected.
exit /b 0

:check_or_install_adb
where adb >nul 2>&1
if not errorlevel 1 (
  echo [OK  ] adb detected.
  exit /b 0
)

echo [MISS] adb not found.
set /p ADB_MODE=Auto download and configure adb now? [Y/N]: 
if /I "!ADB_MODE!"=="Y" (
  call :install_adb_local
) else (
  set /p OPEN_ADB_DL=Open adb download page? [Y/N]: 
  if /I "!OPEN_ADB_DL!"=="Y" start "" "%ADB_URL%"
)

where adb >nul 2>&1
if not errorlevel 1 echo [OK  ] adb detected.
exit /b 0

:install_adb_local
set "TOOLS_DIR=%ROOT%tools"
set "ZIP_PATH=%TOOLS_DIR%\platform-tools.zip"

if not exist "%TOOLS_DIR%" mkdir "%TOOLS_DIR%"

echo [RUN ] Downloading platform-tools...
powershell -NoProfile -ExecutionPolicy Bypass -Command "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '%ADB_ZIP_URL%' -OutFile '%ZIP_PATH%'"
if errorlevel 1 (
  echo [FAIL] adb download failed.
  start "" "%ADB_URL%"
  exit /b 0
)

echo [RUN ] Extracting platform-tools...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -Path '%ZIP_PATH%' -DestinationPath '%TOOLS_DIR%' -Force"
if errorlevel 1 (
  echo [FAIL] adb extraction failed.
  start "" "%ADB_URL%"
  exit /b 0
)

if exist "%LOCAL_ADB_DIR%\adb.exe" (
  set "PATH=%LOCAL_ADB_DIR%;%PATH%"
  call :ensure_user_path "%LOCAL_ADB_DIR%"
  echo [OK  ] adb installed and user PATH updated.
) else (
  echo [FAIL] adb.exe not found after extraction.
  start "" "%ADB_URL%"
)
exit /b 0

:ensure_user_path
set "TARGET_PATH=%~1"
if "%TARGET_PATH%"=="" exit /b 0

for /f "usebackq delims=" %%P in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "[Environment]::GetEnvironmentVariable('Path','User')"`) do set "USER_PATH=%%P"

set "NEED_ADD=1"
if defined USER_PATH (
  echo;!USER_PATH!; | find /I ";%TARGET_PATH%;" >nul && set "NEED_ADD=0"
)
if "!NEED_ADD!"=="0" exit /b 0

if defined USER_PATH (
  set "NEW_USER_PATH=!USER_PATH!;%TARGET_PATH%"
) else (
  set "NEW_USER_PATH=%TARGET_PATH%"
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "[Environment]::SetEnvironmentVariable('Path', $env:NEW_USER_PATH, 'User')" >nul 2>&1
exit /b 0

:pick_available_port
for /f "usebackq delims=" %%P in (`powershell -NoProfile -ExecutionPolicy Bypass -Command "$ports = 3000..3010; $used = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort -Unique); $free = $ports | Where-Object { $_ -notin $used } | Select-Object -First 1; if ($null -ne $free) { $free }"`) do (
  set "APP_PORT=%%P"
  exit /b 0
)
exit /b 1

