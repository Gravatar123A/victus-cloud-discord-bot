const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow = null;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'victus-dashboard-config.json');
}

function readSavedConfig() {
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    return JSON.parse(raw);
  } catch {
    return {
      url: 'http://127.0.0.1:3847',
      token: '',
    };
  }
}

function writeSavedConfig(cfg) {
  const file = getConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), 'utf8');
}

function parseEnvFile(envPath) {
  try {
    const text = fs.readFileSync(envPath, 'utf8');
    const map = {};
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      map[key] = val;
    }
    return map;
  } catch {
    return null;
  }
}

function autoDetectLocalBot() {
  const candidates = [
    path.resolve(__dirname, '..', '..'),
    process.cwd(),
    path.resolve(process.cwd(), '..'),
  ];

  for (const dir of candidates) {
    const tokenFile = path.join(dir, 'data', 'dashboard-token.json');
    const envFile = path.join(dir, '.env');
    const envFallback = path.join(dir, 'env');
    const envMap = parseEnvFile(envFile) || parseEnvFile(envFallback) || {};

    let token = envMap.DASHBOARD_API_TOKEN || '';
    if (!token && fs.existsSync(tokenFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
        if (parsed?.token) token = parsed.token;
      } catch {
        // ignore
      }
    }

    if (token) {
      const host = envMap.DASHBOARD_HOST && envMap.DASHBOARD_HOST !== '0.0.0.0' ? envMap.DASHBOARD_HOST : '127.0.0.1';
      const port = envMap.DASHBOARD_PORT || '3847';
      return {
        found: true,
        url: `http://${host}:${port}`,
        token,
        sourceDir: dir,
      };
    }
  }

  return { found: false };
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    frame: false,
    backgroundColor: '#050507',
    title: 'Victus Cloud — Bot Command Center',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.handle('config:get', () => readSavedConfig());
  ipcMain.handle('config:save', (_e, cfg) => {
    writeSavedConfig(cfg);
    return true;
  });
  ipcMain.handle('bot:autoDetect', () => autoDetectLocalBot());
  ipcMain.handle('shell:openExternal', (_e, url) => shell.openExternal(url));

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
