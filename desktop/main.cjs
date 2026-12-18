const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const { fork } = require('child_process');
const http = require('http');
const net = require('net');
const path = require('path');

let mainWindow = null;
let serverProcess = null;
let isQuitting = false;

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 3000;
      srv.close(() => resolve(port));
    });
  });
}

function waitForServerHealth(port, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (Date.now() > deadline) {
        reject(new Error('Local StemForge backend did not respond in time.'));
        return;
      }
      const req = http.get(
        { host: '127.0.0.1', port, path: '/api/health', timeout: 2000 },
        (res) => {
          res.resume();
          if (res.statusCode === 200) {
            resolve();
          } else {
            setTimeout(poll, 250);
          }
        }
      );
      req.on('error', () => setTimeout(poll, 250));
      req.on('timeout', () => {
        req.destroy();
        setTimeout(poll, 250);
      });
    };
    poll();
  });
}

function resolveBundledFfmpeg() {
  try {
    const ffmpegPath = require('ffmpeg-static');
    if (typeof ffmpegPath === 'string' && ffmpegPath.length > 0) {
      return ffmpegPath;
    }
  } catch {
    // Fallback to PATH ffmpeg
  }
  return '';
}

function startBackendServer(port) {
  const serverScript = path.join(__dirname, 'server-bundle.mjs');
  const modelsDir = path.join(app.getPath('userData'), 'models');
  const distDir = path.join(__dirname, 'dist');
  const ffmpegPath = resolveBundledFfmpeg();

  const child = fork(serverScript, [], {
    cwd: __dirname,
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      FFMPEG_PATH: ffmpegPath,
      STEMFORGE_MODELS_DIR: modelsDir,
      STEMFORGE_DIST_DIR: distDir,
    },
  });

  let stderrTail = '';
  child.stdout?.on('data', (chunk) => {
    process.stdout.write(`[backend] ${chunk}`);
  });
  child.stderr?.on('data', (chunk) => {
    const text = chunk.toString();
    stderrTail = (stderrTail + text).slice(-2000);
    process.stderr.write(`[backend] ${text}`);
  });
  child.on('exit', (code) => {
    if (!isQuitting && code !== 0 && code !== null) {
      dialog.showErrorBox(
        'StemForge_by__Susovan Backend Stopped',
        `The local audio separation engine exited unexpectedly (code ${code}).\n\n${stderrTail}`
      );
      app.quit();
    }
  });

  return child;
}

function getSplashHtml() {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>StemForge_by__Susovan</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      background: linear-gradient(148deg, #ecfbf2 0%, #d4f2e1 52%, #e6f9ee 100%);
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
      color: #0b110e;
    }
    .card {
      padding: 36px 44px;
      border-radius: 26px;
      background: rgba(255, 255, 255, 0.45);
      border: 1.5px solid rgba(255, 255, 255, 0.9);
      box-shadow: 0 20px 45px -16px rgba(10, 40, 24, 0.22);
      text-align: center;
      max-width: 420px;
    }
    h1 { font-family: Georgia, serif; font-size: 22px; margin-bottom: 10px; }
    p { font-size: 13px; color: #243b2f; line-height: 1.5; }
    .bar {
      margin: 22px auto 0;
      height: 5px;
      width: 180px;
      border-radius: 999px;
      background: rgba(11, 17, 14, 0.12);
      overflow: hidden;
    }
    .bar::after {
      content: "";
      display: block;
      height: 100%;
      width: 45%;
      border-radius: 999px;
      background: #0b110e;
      animation: slide 1.1s ease-in-out infinite;
    }
    @keyframes slide {
      0% { transform: translateX(-100%); }
      100% { transform: translateX(300%); }
    }
  </style>
</head>
<body>
  <div class="card">
    <h1>StemForge_by__Susovan</h1>
    <p>Starting local AI 3-stem audio separation engine...</p>
    <div class="bar"></div>
  </div>
</body>
</html>`;
}

async function createMainWindow() {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'StemForge_by__Susovan',
    backgroundColor: '#e7f7ee',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  await mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(getSplashHtml())}`);

  const port = await findFreePort();
  serverProcess = startBackendServer(port);

  try {
    await waitForServerHealth(port);
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`http://127.0.0.1:${port}`);
    }
  } catch (err) {
    dialog.showErrorBox(
      'Unable to Start StemForge_by__Susovan',
      err instanceof Error ? err.message : String(err)
    );
    app.quit();
  }
}

app.whenReady().then(() => {
  void createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  if (serverProcess && !serverProcess.killed) {
    serverProcess.kill();
    serverProcess = null;
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
