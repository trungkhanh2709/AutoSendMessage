const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage } = require('electron');
const { execFile } = require('child_process');
const path = require('path');

function loadEnvFiles(extraPaths = []) {
  [
    path.join(process.cwd(), '.env'),
    path.join(path.dirname(process.execPath), '.env'),
    path.join(path.dirname(process.execPath), '..', '.env'),
    process.resourcesPath ? path.join(process.resourcesPath, '.env') : null,
    path.join(__dirname, '.env'),
    ...extraPaths
  ].filter(Boolean).forEach((envPath) => {
    require('dotenv').config({ path: envPath, quiet: true });
  });
}

loadEnvFiles();

const { createSchedulerService } = require('./schedulerService');

const APP_ICON_PATH = path.join(__dirname, 'icon.ico');

let mainWindow = null;
let schedulerService = null;
let tray = null;
let isQuitting = false;

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
}

function createTrayIcon() {
  return nativeImage.createFromPath(APP_ICON_PATH);
}

function showWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createTray() {
  if (tray) return;

  tray = new Tray(createTrayIcon());
  tray.setToolTip('Messenger Scheduler dang chay nen');
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: 'Mo ung dung',
      click: showWindow
    },
    {
      label: 'Thoat han',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]));
  tray.on('double-click', showWindow);
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    showWindow();
    return;
  }

  mainWindow = new BrowserWindow({
    width: 500,
    height: 700,
    minWidth: 420,
    minHeight: 560,
    show: false,
    icon: APP_ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'popup.html'));
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });
  mainWindow.on('close', (event) => {
    if (isQuitting) return;
    event.preventDefault();
    mainWindow.destroy();
    mainWindow = null;
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function requestSystemShutdown() {
  return new Promise((resolve) => {
    const commands = {
      win32: ['shutdown.exe', ['/s', '/f', '/t', '0']],
      darwin: ['osascript', ['-e', 'tell application "System Events" to shut down']],
      linux: ['shutdown', ['now']]
    };
    const command = commands[process.platform];
    if (!command) {
      resolve({ success: false, reason: `Unsupported platform: ${process.platform}` });
      return;
    }

    execFile(command[0], command[1], (error) => {
      if (error) {
        resolve({ success: false, reason: error.message || 'Unable to request system shutdown' });
        return;
      }
      resolve({ success: true });
    });
  });
}

if (hasSingleInstanceLock) {
  app.whenReady().then(async () => {
    loadEnvFiles([path.join(app.getPath('userData'), '.env')]);

    schedulerService = createSchedulerService({
      userDataPath: app.getPath('userData'),
      notifyRenderer: (payload) => {
        if (payload?.type === 'auto-shutdown-ready') {
          showWindow();
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          const sendUpdate = () => mainWindow?.webContents.send('scheduler:update', payload);
          if (mainWindow.webContents.isLoading()) {
            mainWindow.webContents.once('did-finish-load', sendUpdate);
          } else {
            sendUpdate();
          }
        }
      }
    });

    await schedulerService.start();
    createTray();
    createWindow();
  });

  app.on('second-instance', () => {
    showWindow();
  });

  app.on('window-all-closed', () => {
    if (isQuitting && process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (schedulerService) {
      schedulerService.stop();
    }
  });

  ipcMain.handle('storage:get', async (_event, keys) => {
    return schedulerService.getStorage(keys);
  });

  ipcMain.handle('storage:set', async (_event, values) => {
    await schedulerService.setStorage(values);
    return { success: true };
  });

  ipcMain.handle('runtime:message', async (_event, message) => {
    try {
      return await schedulerService.handleRuntimeMessage(message);
    } catch (error) {
      return {
        success: false,
        reason: error.message || 'Unknown runtime error'
      };
    }
  });

  ipcMain.handle('system:shutdown', async () => {
    return requestSystemShutdown();
  });

  ipcMain.handle('config:get', async () => ({
    hasDiscordWebhook: Boolean(process.env.DISCORD_WEBHOOK_URL)
  }));
}
