const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..');
const startupDir = path.join(os.tmpdir(), 'adb-fast-tools-startup');
const readyFile = path.join(startupDir, `ready-${process.pid}.json`);
const errorLog = path.join(startupDir, `electron-${process.pid}.log`);
const electronExecutable =
  process.platform === 'win32'
    ? path.join(projectRoot, 'node_modules', 'electron', 'dist', 'electron.exe')
    : path.join(projectRoot, 'node_modules', 'electron', 'dist', 'electron');

if (!fs.existsSync(electronExecutable)) {
  console.error(`Electron executable not found: ${electronExecutable}`);
  process.exit(1);
}

fs.mkdirSync(startupDir, { recursive: true });
fs.rmSync(readyFile, { force: true });
fs.rmSync(errorLog, { force: true });

console.log('Starting ADB Fast Tools window...');

const child = spawn(electronExecutable, ['.'], {
  cwd: projectRoot,
  detached: true,
  env: {
    ...process.env,
    PORT: process.env.PORT || '3000',
    ADB_FASTTOOLS_READY_FILE: readyFile,
  },
  stdio: ['ignore', 'ignore', 'pipe'],
  windowsHide: true,
});

const logStream = fs.createWriteStream(errorLog, { flags: 'a' });
child.stderr.pipe(logStream);

const timeoutMs = Number.parseInt(process.env.ADB_FASTTOOLS_START_TIMEOUT || '45000', 10);
const startedAt = Date.now();
let childExited = false;

console.log('Waiting for the application window to finish loading...');

child.on('exit', (code, signal) => {
  childExited = true;
  logStream.write(`\nElectron exited before ready. code=${code} signal=${signal}\n`);
});

child.on('error', (err) => {
  childExited = true;
  logStream.write(`\nElectron failed to start: ${err.message}\n`);
});

function finish(success, message) {
  try {
    child.stderr.destroy();
  } catch {}
  logStream.end();

  if (success) {
    child.unref();
    process.exit(0);
  }

  console.error(message);
  console.error(`Startup log: ${errorLog}`);
  process.exit(1);
}

function waitForReady() {
  if (fs.existsSync(readyFile)) {
    try {
      const ready = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
      if (Number.isInteger(ready.port) && ready.port > 0) {
        finish(true);
        return;
      }
      fs.rmSync(readyFile, { force: true });
      finish(false, 'The application reported an invalid startup state before the window was ready.');
    } catch (err) {
      finish(false, `Unable to read startup ready state: ${err.message}`);
    }
    return;
  }

  if (childExited) {
    finish(false, 'Electron exited before the application window was ready.');
    return;
  }

  if (Date.now() - startedAt > timeoutMs) {
    finish(false, `Application window was not ready within ${timeoutMs}ms.`);
    return;
  }

  setTimeout(waitForReady, 250);
}

waitForReady();
