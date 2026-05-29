const { app, BrowserWindow, dialog } = require('electron');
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
let shuttingDown = false;

const logFile = path.join(os.tmpdir(), 'adb-fast-tools-main.log');
const debugEnabled = process.env.ADB_FASTTOOLS_DEBUG === '1';

function writeLog(message) {
  if (!debugEnabled) return;
  try {
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${message}\n`);
  } catch {}
}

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
    process.stdout.write(`[backend] ${chunk.toString()}`);
  });

  backendProcess.stderr.on('data', (chunk) => {
    process.stderr.write(`[backend] ${chunk.toString()}`);
  });

  backendProcess.on('exit', (code, signal) => {
    console.log(`[backend] exited code=${code} signal=${signal}`);
  });

  backendProcess.on('error', (err) => {
    console.error('[backend] process error:', err);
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
    console.error('[backend] kill failed:', err);
  } finally {
    backendProcess = null;
  }
}

async function createMainWindow() {
  writeLog('createMainWindow begin');
  const port = await startBackendServer(DEFAULT_PORT);
  writeLog(`waiting backend port=${port}`);
  await waitForServer(port, STARTUP_TIMEOUT_MS);
  writeLog('backend health check passed');

  mainWindow = new BrowserWindow({
    title: 'ADB Fast Tools',
    width: 1400,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}`);
  writeLog('mainWindow loadURL done');

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
writeLog(`singleInstanceLock=${gotLock}`);
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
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
      .catch((err) => console.error('Backend stop failed:', err))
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
