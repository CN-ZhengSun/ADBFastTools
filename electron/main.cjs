const { app, BrowserWindow, dialog, ipcMain, safeStorage, screen } = require('electron');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');

const DEFAULT_PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const STARTUP_TIMEOUT_MS = 30000;

let backendProcess = null;
let backendServer = null;
let mainWindow = null;
let floatingWindow = null;
let floatingBallAnchor = null;
let floatingIsExpanded = false;
let floatingAnimationToken = 0;
let currentBackendPort = null;
let shuttingDown = false;

const FLOATING_LAYOUT = {
  collapsed: { width: 190, height: 124, ballCenter: { x: 95, y: 74 } },
  expanded: { width: 430, height: 430, ballCenter: { x: 326, y: 308 } },
};

const logFile = path.join(os.tmpdir(), 'adb-fast-tools-main.log');
const debugEnabled = process.env.ADB_FASTTOOLS_DEBUG === '1';

function writeLog(message) {
  if (!debugEnabled) return;
  try {
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\n`);
  } catch {}
}

function signalWindowReady(port, targetReadyFile) {
  const readyFile = targetReadyFile || process.env.ADB_FASTTOOLS_READY_FILE;
  if (!readyFile) return;
  try {
    fs.mkdirSync(path.dirname(readyFile), { recursive: true });
    fs.writeFileSync(
      readyFile,
      JSON.stringify({
        ready: true,
        port,
        pid: process.pid,
        time: new Date().toISOString(),
      })
    );
  } catch (err) {
    writeLog(`signalWindowReady failed: ${err?.message || err}`);
  }
}

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setSkipTaskbar(false);
  mainWindow.show();
  if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow.hide();
  mainWindow.focus();
  mainWindow.moveTop();
  app.focus({ steal: true });
  mainWindow.setAlwaysOnTop(true, 'normal');
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(false);
    }
  }, 800);
}

function getFloatingBounds(expanded) {
  const display = mainWindow && !mainWindow.isDestroyed()
    ? screen.getDisplayMatching(mainWindow.getBounds())
    : screen.getPrimaryDisplay();
  const { x, y, width, height } = display.workArea;
  const layout = expanded ? FLOATING_LAYOUT.expanded : FLOATING_LAYOUT.collapsed;
  const windowWidth = layout.width;
  const windowHeight = layout.height;
  return {
    x: x + width - windowWidth - 24,
    y: y + Math.round((height - windowHeight) / 2),
    width: windowWidth,
    height: windowHeight,
  };
}

function getSafeFloatingAnchor(anchor) {
  const { workArea } = screen.getDisplayNearestPoint(anchor);
  const { width, height, ballCenter } = FLOATING_LAYOUT.expanded;
  const minX = workArea.x + ballCenter.x;
  const maxX = workArea.x + workArea.width - (width - ballCenter.x);
  const minY = workArea.y + ballCenter.y;
  const maxY = workArea.y + workArea.height - (height - ballCenter.y);
  return {
    x: Math.min(Math.max(anchor.x, minX), Math.max(minX, maxX)),
    y: Math.min(Math.max(anchor.y, minY), Math.max(minY, maxY)),
  };
}

function getFloatingTargetBounds(expanded, anchor) {
  const layout = expanded ? FLOATING_LAYOUT.expanded : FLOATING_LAYOUT.collapsed;
  const safeAnchor = getSafeFloatingAnchor(anchor);
  return {
    x: safeAnchor.x - layout.ballCenter.x,
    y: safeAnchor.y - layout.ballCenter.y,
    width: layout.width,
    height: layout.height,
  };
}

function animateFloatingBounds(expanded) {
  if (!floatingWindow || floatingWindow.isDestroyed() || !floatingBallAnchor) return;
  const token = ++floatingAnimationToken;
  const start = floatingWindow.getBounds();
  const target = getFloatingTargetBounds(expanded, floatingBallAnchor);
  const startedAt = Date.now();
  const duration = 320;

  const step = () => {
    if (token !== floatingAnimationToken || !floatingWindow || floatingWindow.isDestroyed()) return;
    const progress = Math.min((Date.now() - startedAt) / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    const interpolate = (from, to) => Math.round(from + (to - from) * eased);
    floatingWindow.setBounds({
      x: interpolate(start.x, target.x),
      y: interpolate(start.y, target.y),
      width: interpolate(start.width, target.width),
      height: interpolate(start.height, target.height),
    });
    if (progress < 1) setTimeout(step, 16);
  };
  step();
}

function setFloatingExpanded(expanded) {
  if (!floatingWindow || floatingWindow.isDestroyed()) return;
  const current = floatingWindow.getBounds();
  if (!floatingBallAnchor) {
    const localCenter = floatingIsExpanded
      ? FLOATING_LAYOUT.expanded.ballCenter
      : FLOATING_LAYOUT.collapsed.ballCenter;
    floatingBallAnchor = { x: current.x + localCenter.x, y: current.y + localCenter.y };
  }
  floatingBallAnchor = getSafeFloatingAnchor(floatingBallAnchor);
  floatingAnimationToken += 1;
  floatingIsExpanded = expanded;
  animateFloatingBounds(expanded);
}

function moveFloatingWindowTo(desiredX, desiredY) {
  if (!floatingWindow || floatingWindow.isDestroyed()) return;
  const layout = floatingIsExpanded ? FLOATING_LAYOUT.expanded : FLOATING_LAYOUT.collapsed;
  floatingBallAnchor = getSafeFloatingAnchor({
    x: desiredX + layout.ballCenter.x,
    y: desiredY + layout.ballCenter.y,
  });
  floatingWindow.setPosition(
    floatingBallAnchor.x - layout.ballCenter.x,
    floatingBallAnchor.y - layout.ballCenter.y
  );
}

async function createFloatingWindow() {
  if (floatingWindow && !floatingWindow.isDestroyed()) return floatingWindow;
  if (!currentBackendPort) return null;

  floatingWindow = new BrowserWindow({
    ...getFloatingBounds(false),
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    closable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  floatingWindow.setAlwaysOnTop(true, 'floating');
  await floatingWindow.loadURL(`http://127.0.0.1:${currentBackendPort}/?mode=floating`);
  floatingWindow.on('closed', () => {
    floatingWindow = null;
    floatingBallAnchor = null;
  });
  return floatingWindow;
}

async function showFloatingWindow() {
  const target = await createFloatingWindow();
  if (!target || target.isDestroyed()) return;
  const bounds = target.getBounds();
  if (!floatingBallAnchor) {
    const localCenter = floatingIsExpanded
      ? FLOATING_LAYOUT.expanded.ballCenter
      : FLOATING_LAYOUT.collapsed.ballCenter;
    floatingBallAnchor = { x: bounds.x + localCenter.x, y: bounds.y + localCenter.y };
  }
  floatingBallAnchor = getSafeFloatingAnchor(floatingBallAnchor);
  floatingIsExpanded = false;
  floatingAnimationToken += 1;
  target.setBounds(getFloatingTargetBounds(false, floatingBallAnchor));
  target.showInactive();
}

ipcMain.on('floating:set-expanded', (event, expanded) => {
  if (!floatingWindow || event.sender !== floatingWindow.webContents) return;
  setFloatingExpanded(expanded === true);
});

ipcMain.on('floating:restore-main', (event) => {
  if (!floatingWindow || event.sender !== floatingWindow.webContents) return;
  showMainWindow();
});

ipcMain.on('floating:move-to', (event, x, y) => {
  if (!floatingWindow || event.sender !== floatingWindow.webContents) return;
  if (!Number.isInteger(x) || !Number.isInteger(y)) return;
  if (Math.abs(x) > 1000000 || Math.abs(y) > 1000000) return;
  moveFloatingWindowTo(x, y);
});

function getSecureModelStorePath() {
  return path.join(app.getPath('userData'), 'secure-models.bin');
}

function readSecureModels() {
  if (!safeStorage.isEncryptionAvailable()) return null;
  const storePath = getSecureModelStorePath();
  if (!fs.existsSync(storePath)) return null;
  const encrypted = fs.readFileSync(storePath);
  return safeStorage.decryptString(encrypted);
}

function writeSecureModels(rawJson) {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('系统安全存储当前不可用');
  }
  if (typeof rawJson !== 'string' || rawJson.length > 1024 * 1024) {
    throw new Error('模型配置数据非法');
  }
  const storePath = getSecureModelStorePath();
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  const encrypted = safeStorage.encryptString(rawJson);
  fs.writeFileSync(storePath, encrypted);
}

ipcMain.handle('secure-model-store:get', () => {
  try {
    return { success: true, raw: readSecureModels() };
  } catch (err) {
    return { success: false, error: err?.message || '读取模型配置失败' };
  }
});

ipcMain.handle('secure-model-store:set', (_event, rawJson) => {
  try {
    writeSecureModels(rawJson);
    return { success: true };
  } catch (err) {
    return { success: false, error: err?.message || '保存模型配置失败' };
  }
});

ipcMain.handle('app:restart', async () => {
  if (!mainWindow) return { success: false, error: 'Main window is not ready.' };
  try {
    await stopBackendServer();
    const port = await startBackendServer(DEFAULT_PORT);
    currentBackendPort = port;
    await waitForServer(port, STARTUP_TIMEOUT_MS);
    await mainWindow.loadURL(`http://127.0.0.1:${port}`);
    showMainWindow();
    signalWindowReady(port);
    return { success: true };
  } catch (err) {
    return { success: false, error: err?.message || 'Restart failed.' };
  }
});

function resolveNpmCommand() {
  return process.platform === 'win32' ? 'npm.cmd' : 'npm';
}

function waitForServer(port, timeoutMs) {
  const startedAt = Date.now();

  return new Promise((resolve, reject) => {
    const probe = () => {
      const req = http.get(
        {
          hostname: '127.0.0.1',
          port,
          path: '/',
          timeout: 1500,
        },
        (res) => {
          res.resume();
          resolve();
        }
      );

      req.on('error', () => {
        req.destroy();
        if (Date.now() - startedAt >= timeoutMs) {
          reject(new Error(`Backend startup timeout (${timeoutMs}ms)`));
          return;
        }
        setTimeout(probe, 300);
      });

      req.on('timeout', () => {
        req.destroy();
        if (Date.now() - startedAt >= timeoutMs) {
          reject(new Error(`Backend startup timeout (${timeoutMs}ms)`));
          return;
        }
        setTimeout(probe, 300);
      });
    };

    probe();
  });
}

function getServerEntryPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app', 'build-server', 'server.js');
  }
  return path.join(__dirname, '..', 'build-server', 'server.js');
}

function getAppIconPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app', 'build', 'icon.ico');
  }
  return path.join(__dirname, '..', 'build', 'icon.ico');
}

function canListenOnPort(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, '127.0.0.1');
  });
}

async function findAvailablePort(startPort, attempts = 20) {
  for (let i = 0; i < attempts; i += 1) {
    const candidate = startPort + i;
    // eslint-disable-next-line no-await-in-loop
    const available = await canListenOnPort(candidate);
    if (available) return candidate;
  }
  throw new Error(`No available port found in range ${startPort}-${startPort + attempts - 1}`);
}

async function startBackendServer(preferredPort) {
  writeLog(`startBackendServer app.isPackaged=${app.isPackaged}`);

  if (app.isPackaged) {
    const serverEntry = getServerEntryPath();
    const serverModuleUrl = pathToFileURL(serverEntry).href;
    const packagedCwd = path.join(process.resourcesPath, 'app');
    const previousCwd = process.cwd();

    const prevPort = process.env.PORT;
    const prevNodeEnv = process.env.NODE_ENV;

    process.env.PORT = '0';
    process.env.NODE_ENV = 'production';

    try {
      writeLog(`packaged backend import ${serverModuleUrl}`);
      process.chdir(packagedCwd);
      const serverModule = await import(serverModuleUrl);
      if (typeof serverModule.startServer !== 'function') {
        throw new Error('Invalid server entry: startServer export is missing.');
      }

      const started = await serverModule.startServer({
        port: 0,
        host: '127.0.0.1',
        forceProduction: true,
      });
      backendServer = started.server;
      writeLog(`packaged backend started on port=${started.port}`);
      return started.port;
    } finally {
      process.chdir(previousCwd);
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
    }
  }

  const port = await findAvailablePort(preferredPort);
  writeLog(`dev backend port=${port}`);
  const env = {
    ...process.env,
    PORT: String(port),
    NODE_ENV: 'development',
  };
  const cwd = path.join(__dirname, '..');

  if (process.platform === 'win32') {
    // On some Windows environments, spawning npm.cmd directly can throw EINVAL.
    backendProcess = spawn('cmd.exe', ['/d', '/s', '/c', 'npm run dev'], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
  } else {
    const npmCmd = resolveNpmCommand();
    backendProcess = spawn(npmCmd, ['run', 'dev'], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      shell: false,
    });
  }

  backendProcess.stdout.on('data', (chunk) => {
    const message = `[backend] ${chunk.toString()}`;
    writeLog(message.trimEnd());
  });

  backendProcess.stderr.on('data', (chunk) => {
    const message = `[backend] ${chunk.toString()}`;
    writeLog(message.trimEnd());
  });

  backendProcess.on('exit', (code, signal) => {
    writeLog(`[backend] exited code=${code} signal=${signal}`);
  });

  backendProcess.on('error', (err) => {
    writeLog(`[backend] process error: ${err?.stack || err?.message || err}`);
  });

  return port;
}

async function stopBackendServer() {
  writeLog('stopBackendServer begin');
  if (backendServer) {
    await new Promise((resolve) => {
      backendServer.close(() => resolve());
    });
    backendServer = null;
  }

  if (!backendProcess) return;

  try {
    if (process.platform === 'win32' && backendProcess.pid) {
      spawnSync('taskkill', ['/pid', String(backendProcess.pid), '/t', '/f'], {
        windowsHide: true,
        stdio: 'ignore',
      });
    } else if (!backendProcess.killed) {
      backendProcess.kill('SIGTERM');
    }
  } catch (err) {
    writeLog(`[backend] kill failed: ${err?.stack || err?.message || err}`);
  } finally {
    backendProcess = null;
  }
}

async function createMainWindow() {
  writeLog('createMainWindow begin');
  const port = await startBackendServer(DEFAULT_PORT);
  currentBackendPort = port;
  writeLog(`waiting backend port=${port}`);
  await waitForServer(port, STARTUP_TIMEOUT_MS);
  writeLog('backend health check passed');

  mainWindow = new BrowserWindow({
    title: 'ADB Fast Tools',
    width: 1400,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    show: true,
    autoHideMenuBar: true,
    icon: getAppIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}`);
  writeLog('mainWindow loadURL done');
  showMainWindow();
  signalWindowReady(port);

  mainWindow.on('closed', () => {
    mainWindow = null;
    if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow.destroy();
  });

  mainWindow.on('minimize', () => {
    mainWindow.setSkipTaskbar(true);
    mainWindow.hide();
    showFloatingWindow().catch((err) => writeLog(`showFloatingWindow failed: ${err?.message || err}`));
  });

  mainWindow.on('restore', () => {
    if (floatingWindow && !floatingWindow.isDestroyed()) floatingWindow.hide();
    mainWindow.setSkipTaskbar(false);
  });
}

const gotLock = app.requestSingleInstanceLock({
  readyFile: process.env.ADB_FASTTOOLS_READY_FILE || '',
});
writeLog(`singleInstanceLock=${gotLock}`);
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, _commandLine, _workingDirectory, additionalData) => {
    showMainWindow();
    if (additionalData?.readyFile) {
      signalWindowReady(currentBackendPort || DEFAULT_PORT, additionalData.readyFile);
    }
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    writeLog('before-quit received');
    if (shuttingDown) return;
    shuttingDown = true;
    event.preventDefault();
    stopBackendServer()
      .catch((err) => writeLog(`Backend stop failed: ${err?.stack || err?.message || err}`))
      .finally(() => app.exit(0));
  });

  app.on('activate', () => {
    if (!mainWindow) {
      createMainWindow().catch((err) => {
        dialog.showErrorBox('窗口初始化失败', err.message);
      });
    }
  });

  app.whenReady().then(() => {
    writeLog('app.whenReady');
    createMainWindow().catch((err) => {
      writeLog(`createMainWindow error: ${err?.stack || err?.message || err}`);
      dialog.showErrorBox('初始化失败', err.message);
      app.quit();
    });
  });
}
