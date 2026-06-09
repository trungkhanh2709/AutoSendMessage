const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, desktopCapturer, screen } = require('electron');
const { execFile } = require('child_process');
const fs = require('fs/promises');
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
const { CONFIG_KEY: DISCORD_REMOTE_CONFIG_KEY, startDiscordRemoteControl, stopDiscordRemoteControl } = require('./services/discordRemoteControl');

const APP_ICON_PATH = path.join(__dirname, 'icon.ico');

let mainWindow = null;
let schedulerService = null;
let tray = null;
let isQuitting = false;
let discordRemoteControl = null;

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
}

function createTrayIcon() {
  return nativeImage.createFromPath(APP_ICON_PATH);
}

function enableWindowsAutoStart() {
  if (process.platform !== 'win32') return;

  const loginItemSettings = {
    openAtLogin: true,
    path: process.execPath
  };

  if (!app.isPackaged) {
    loginItemSettings.args = [app.getAppPath()];
  }

  try {
    app.setLoginItemSettings(loginItemSettings);
  } catch (error) {
    console.warn('[AutoStart] Unable to enable Windows auto-start:', error.message);
  }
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

function getScheduleStatusGroup(schedule = {}) {
  const status = String(schedule.status || 'pending').toLowerCase();
  if (schedule.lastError || status === 'failed' || status === 'partial_failed' || status === 'error') return 'failed';
  if (status === 'completed' || status === 'sent') return 'completed';
  return 'pending';
}

function createTimestampForTodayOrTomorrow(timeValue) {
  const [hour, minute] = String(timeValue || '').split(':').map(Number);
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  if (date.getTime() <= Date.now()) {
    date.setDate(date.getDate() + 1);
  }
  return date.getTime();
}

async function getStatus() {
  const schedules = await schedulerService.getSchedules();
  const counts = schedules.reduce((result, schedule) => {
    result[getScheduleStatusGroup(schedule)] += 1;
    return result;
  }, { pending: 0, completed: 0, failed: 0 });

  const nearestPending = schedules
    .filter((schedule) => getScheduleStatusGroup(schedule) === 'pending')
    .sort((a, b) => (a.scheduledAt || 0) - (b.scheduledAt || 0))[0] || null;

  return {
    ...counts,
    running: Boolean(schedulerService) && !schedulerService.isPaused(),
    paused: schedulerService.isPaused(),
    nearestAutoShutdown: nearestPending
      ? nearestPending.autoShutdownEnabled === true || (nearestPending.scheduleItems || []).some((item) => item.autoShutdownEnabled === true)
      : false
  };
}

async function getHistory() {
  return schedulerService.getSchedules();
}

async function pauseScheduler() {
  return schedulerService.pause();
}

async function resumeScheduler() {
  return schedulerService.resume();
}

async function cancelSchedule(scheduleId) {
  return schedulerService.cancelSchedule(scheduleId);
}

async function getPendingSchedules() {
  const schedules = await schedulerService.getSchedules();
  return schedules.filter((schedule) => getScheduleStatusGroup(schedule) === 'pending');
}

async function getAvailableTargets() {
  const storage = await schedulerService.getStorage({ chatLinks: [] });
  const chatLinks = Array.isArray(storage.chatLinks) ? storage.chatLinks : [];
  return chatLinks
    .filter((chatLink) => chatLink && chatLink.url)
    .map((chatLink, index) => ({
      id: `target_${index + 1}`,
      title: chatLink.label || `Target ${index + 1}`,
      url: chatLink.url
    }));
}

async function createScheduleFromDiscord(payload = {}) {
  const targets = await getAvailableTargets();
  const target = targets.find((item) => item.id === payload.targetId && item.url === payload.url);
  if (!target) {
    throw new Error('Target khong ton tai trong danh sach da luu.');
  }

  const scheduleMode = payload.scheduleMode === 'multiple' ? 'multiple' : 'single';
  const scheduleItems = scheduleMode === 'multiple'
    ? (payload.scheduleItems || []).map((item, index) => ({
        id: item.id || `item_${index + 1}`,
        time: item.time,
        message: item.message,
        shouldReact: item.shouldReact === true,
        autoShutdownEnabled: false,
        status: 'pending'
      }))
    : [{
        id: 'item_1',
        time: payload.scheduleItem?.time,
        message: payload.scheduleItem?.message,
        shouldReact: payload.scheduleItem?.shouldReact === true,
        autoShutdownEnabled: payload.autoShutdown === true,
        status: 'pending'
      }];

  const nextRun = scheduleItems
    .map((item) => ({ item, scheduledAt: createTimestampForTodayOrTomorrow(item.time) }))
    .sort((a, b) => a.scheduledAt - b.scheduledAt)[0];
  const nextItem = nextRun.item;
  const scheduledAt = nextRun.scheduledAt;

  const schedule = {
    id: `schedule_${Date.now()}`,
    source: 'discord',
    groupChatUrl: target.url,
    chatName: target.title,
    scheduledAt,
    scheduleMode,
    currentScheduleItemId: nextItem.id,
    repeatDaily: false,
    sendNow: false,
    autoShutdownEnabled: payload.autoShutdown === true,
    autoReactEnabled: scheduleItems.some((item) => item.shouldReact !== false),
    status: 'pending',
    lastError: null,
    createdAt: Date.now()
  };

  if (scheduleMode === 'multiple') {
    schedule.scheduleItems = scheduleItems;
  } else {
    schedule.scheduleItem = scheduleItems[0];
  }

  return schedulerService.handleRuntimeMessage({ type: 'SAVE_SCHEDULE', schedule });
}

async function updateScheduleFromDiscord(scheduleId, updatedSchedule = {}) {
  const schedules = await schedulerService.getSchedules();
  const existing = schedules.find((schedule) => String(schedule.id) === String(scheduleId));
  if (!existing || getScheduleStatusGroup(existing) !== 'pending') {
    throw new Error('Chi co the sua schedule dang Pending.');
  }

  const targets = await getAvailableTargets();
  if (!targets.some((target) => target.url === updatedSchedule.groupChatUrl)) {
    throw new Error('Target khong ton tai trong danh sach da luu.');
  }

  const scheduleMode = updatedSchedule.scheduleMode === 'multiple' ? 'multiple' : 'single';
  const rawItems = scheduleMode === 'multiple'
    ? updatedSchedule.scheduleItems || []
    : [updatedSchedule.scheduleItem].filter(Boolean);
  if (scheduleMode === 'multiple' && rawItems.length < 2) {
    throw new Error('Multiple Schedule phai co toi thieu 2 message.');
  }
  const scheduleItems = rawItems.map((item, index) => ({
    id: item.id || `item_${index + 1}`,
    time: item.time,
    message: item.message,
    shouldReact: item.shouldReact !== false,
    autoShutdownEnabled: scheduleMode === 'single' ? item.autoShutdownEnabled === true : false,
    status: item.status || 'pending',
    executedAt: item.executedAt || null,
    error: item.error || null
  }));
  if (scheduleItems.some((item) => !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.time || '') || !String(item.message || '').trim())) {
    throw new Error('Schedule co gio hoac noi dung khong hop le.');
  }
  const editableItems = scheduleItems.filter((item) => item.status === 'pending');
  if (!editableItems.length) {
    throw new Error('Schedule khong con item pending de sua.');
  }

  const nextRun = editableItems
    .map((item) => ({ item, scheduledAt: createTimestampForTodayOrTomorrow(item.time) }))
    .sort((a, b) => a.scheduledAt - b.scheduledAt)[0];

  const nextSchedule = {
    ...existing,
    ...updatedSchedule,
    id: existing.id,
    status: existing.status,
    scheduledAt: nextRun.scheduledAt,
    currentScheduleItemId: nextRun.item.id,
    autoShutdownEnabled: updatedSchedule.autoShutdownEnabled === true,
    autoReactEnabled: scheduleItems.some((item) => item.shouldReact !== false),
    lastError: existing.lastError || null
  };

  if (scheduleMode === 'multiple') {
    nextSchedule.scheduleItems = scheduleItems;
    delete nextSchedule.scheduleItem;
  } else {
    nextSchedule.scheduleItem = scheduleItems[0];
    delete nextSchedule.scheduleItems;
  }

  return schedulerService.handleRuntimeMessage({ type: 'SAVE_SCHEDULE', schedule: nextSchedule });
}

async function restartApp() {
  await schedulerService.getStorage(null);
  setTimeout(() => {
    isQuitting = true;
    app.relaunch();
    app.exit(0);
  }, 1000);
  return { success: true };
}

async function takeScreenshot() {
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.size;
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width, height }
  });
  const source = sources[0];
  if (!source || source.thumbnail.isEmpty()) {
    throw new Error('Unable to capture desktop screenshot');
  }

  const tempDir = path.join(app.getPath('userData'), 'temp');
  const screenshotPath = path.join(tempDir, 'screenshot.png');
  await fs.mkdir(tempDir, { recursive: true });
  await fs.writeFile(screenshotPath, source.thumbnail.toPNG());
  return screenshotPath;
}

async function getRemoteConfig() {
  const storage = await schedulerService.getStorage({ [DISCORD_REMOTE_CONFIG_KEY]: {} });
  return storage[DISCORD_REMOTE_CONFIG_KEY] || {};
}

async function setRemoteConfig(config) {
  await schedulerService.setStorage({ [DISCORD_REMOTE_CONFIG_KEY]: config || {} });
  return { success: true };
}

if (hasSingleInstanceLock) {
  app.whenReady().then(async () => {
    loadEnvFiles([path.join(app.getPath('userData'), '.env')]);
    enableWindowsAutoStart();

    schedulerService = createSchedulerService({
      userDataPath: app.getPath('userData'),
      notifyRenderer: (payload) => {
        if (payload?.type === 'auto-shutdown-ready') {
          showWindow();
        }
        if (payload?.type === 'storage-changed') {
          discordRemoteControl?.refreshPanel?.();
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
    discordRemoteControl = startDiscordRemoteControl({
      getStatus,
      getHistory,
      pauseScheduler,
      resumeScheduler,
      cancelSchedule,
      deleteSchedule: cancelSchedule,
      getPendingSchedules,
      getAvailableTargets,
      createScheduleFromDiscord,
      updateScheduleFromDiscord,
      restartApp,
      takeScreenshot,
      getRemoteConfig,
      setRemoteConfig
    });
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
    if (discordRemoteControl?.enabled) {
      discordRemoteControl.markShuttingDown?.();
      stopDiscordRemoteControl({
        getStatus,
        getRemoteConfig,
        setRemoteConfig
      });
    }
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
