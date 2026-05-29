const fs = require('fs/promises');
const path = require('path');
const { sendMessengerMessage, openMessengerProfile, closeProfileContext } = require('./messengerAutomation');

const STORAGE_FILE = 'scheduler-storage.json';
const STORAGE_KEY = 'schedules';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

function createSchedulerService({ userDataPath, notifyRenderer }) {
  const storagePath = path.join(userDataPath, STORAGE_FILE);
  const chromeProfilePath = path.join(userDataPath, 'chrome-profile');
  const timers = new Map();
  let storageCache = null;
  let scheduleRunQueue = Promise.resolve();

  function enqueueScheduleRun(task) {
    const queuedRun = scheduleRunQueue.catch(() => {}).then(task);
    scheduleRunQueue = queuedRun.catch(() => {});
    return queuedRun;
  }

  async function ensureStorage() {
    if (storageCache) return storageCache;

    try {
      const raw = await fs.readFile(storagePath, 'utf8');
      storageCache = JSON.parse(raw);
    } catch (error) {
      storageCache = {};
    }

    if (!Array.isArray(storageCache[STORAGE_KEY])) {
      storageCache[STORAGE_KEY] = [];
    }
    return storageCache;
  }

  async function writeStorage() {
    await fs.mkdir(path.dirname(storagePath), { recursive: true });
    await fs.writeFile(storagePath, JSON.stringify(storageCache || {}, null, 2), 'utf8');
    notifyRenderer({ type: 'storage-changed' });
  }

  async function getStorage(keys) {
    const storage = await ensureStorage();
    if (keys == null) return { ...storage };
    if (typeof keys === 'string') return { [keys]: storage[keys] };
    if (Array.isArray(keys)) {
      return keys.reduce((result, key) => {
        result[key] = storage[key];
        return result;
      }, {});
    }
    if (typeof keys === 'object') {
      return Object.keys(keys).reduce((result, key) => {
        result[key] = storage[key] === undefined ? keys[key] : storage[key];
        return result;
      }, {});
    }
    return {};
  }

  async function setStorage(values) {
    const storage = await ensureStorage();
    storageCache = { ...storage, ...(values || {}) };
    await writeStorage();
    await restoreTimers();
  }

  async function getSchedules() {
    const storage = await ensureStorage();
    return Array.isArray(storage[STORAGE_KEY]) ? storage[STORAGE_KEY] : [];
  }

  async function saveSchedules(schedules) {
    const storage = await ensureStorage();
    storage[STORAGE_KEY] = schedules;
    await writeStorage();
  }

  async function updateScheduleStatus(scheduleId, patch) {
    const schedules = await getSchedules();
    const updated = schedules.map((schedule) => (
      schedule.id === scheduleId ? { ...schedule, ...patch } : schedule
    ));
    await saveSchedules(updated);
    return updated.find((schedule) => schedule.id === scheduleId);
  }

  function clearTimer(scheduleId) {
    const timer = timers.get(scheduleId);
    if (timer) {
      clearTimeout(timer);
      timers.delete(scheduleId);
    }
  }

  function createTimer(schedule) {
    clearTimer(schedule.id);
    if (!schedule || !schedule.id || schedule.status === 'completed') return;

    const delay = schedule.scheduledAt - Date.now();
    if (delay <= 0) {
      setImmediate(() => runSchedule(schedule.id));
      return;
    }

    const timer = setTimeout(() => {
      timers.delete(schedule.id);
      if (delay > MAX_TIMEOUT_MS) {
        createTimer(schedule);
        return;
      }
      runSchedule(schedule.id);
    }, Math.min(delay, MAX_TIMEOUT_MS));
    timers.set(schedule.id, timer);
  }

  async function restoreTimers() {
    timers.forEach((timer) => clearTimeout(timer));
    timers.clear();

    const schedules = await getSchedules();
    const now = Date.now();
    let changed = false;
    const updated = schedules.map((schedule) => {
      if (schedule.status === 'completed') return schedule;
      if (!schedule.repeatDaily || schedule.scheduledAt > now) return schedule;

      let nextAt = schedule.scheduledAt;
      while (nextAt <= now) nextAt += DAY_MS;
      changed = true;
      return {
        ...schedule,
        scheduledAt: nextAt,
        status: 'pending',
        lastError: null
      };
    });

    if (changed) {
      await saveSchedules(updated);
    }

    updated.forEach((schedule) => {
      if (schedule.status !== 'completed') createTimer(schedule);
    });
  }

  async function rescheduleDailyIfNeeded(schedule) {
    if (!schedule.repeatDaily) return;

    const nextAt = schedule.scheduledAt + DAY_MS;
    await updateScheduleStatus(schedule.id, {
      scheduledAt: nextAt,
      status: 'pending',
      lastError: null,
      lastRunAt: Date.now()
    });
    createTimer({ ...schedule, scheduledAt: nextAt, status: 'pending' });
  }

  async function executeSchedule(scheduleId) {
    const schedules = await getSchedules();
    const schedule = schedules.find((item) => item.id === scheduleId);
    if (!schedule || schedule.status === 'completed') return;

    await updateScheduleStatus(schedule.id, { status: 'opened', lastError: null });

    try {
      const storage = await ensureStorage();
      const settings = storage.settings || {};
      const result = await sendMessengerMessage({
        url: schedule.groupChatUrl,
        message: schedule.message,
        profileDir: chromeProfilePath,
        autoReactEnabled: settings.autoReactEnabled !== false
      });

      if (!result || result.status !== 'sent') {
        throw new Error(result?.reason || 'Message was not sent');
      }

      await updateScheduleStatus(schedule.id, {
        status: 'sent',
        chatName: result.chatName || schedule.chatName || null,
        lastError: null,
        lastRunAt: Date.now()
      });

      if (schedule.repeatDaily) {
        await rescheduleDailyIfNeeded(schedule);
      } else {
        await updateScheduleStatus(schedule.id, {
          status: 'completed',
          completedAt: Date.now()
        });
      }
    } catch (error) {
      await updateScheduleStatus(schedule.id, {
        status: 'failed',
        lastError: error.message || 'Unknown failure',
        lastRunAt: Date.now()
      });

      if (schedule.repeatDaily) {
        await rescheduleDailyIfNeeded(schedule);
      }
    }
  }

  function runSchedule(scheduleId) {
    return enqueueScheduleRun(() => executeSchedule(scheduleId));
  }

  async function saveSchedule(schedule) {
    const schedules = await getSchedules();
    const exists = schedules.some((item) => item.id === schedule.id);
    const nextSchedules = exists
      ? schedules.map((item) => (item.id === schedule.id ? schedule : item))
      : [...schedules, schedule];

    await saveSchedules(nextSchedules);
    createTimer(schedule);
    return { success: true };
  }

  async function clearSchedule(scheduleId) {
    clearTimer(scheduleId);
    const schedules = await getSchedules();
    await saveSchedules(schedules.filter((schedule) => schedule.id !== scheduleId));
    return { success: true };
  }

  async function handleRuntimeMessage(message) {
    if (!message || !message.type) return { success: false };

    if (message.type === 'SAVE_SCHEDULE') {
      return saveSchedule(message.schedule);
    }

    if (message.type === 'CLEAR_SCHEDULE') {
      return clearSchedule(message.scheduleId);
    }

    if (message.type === 'SCHEDULE_STATUS_UPDATE') {
      await updateScheduleStatus(message.scheduleId, {
        status: message.status,
        lastError: message.reason || null
      });
      return { success: true };
    }

    if (message.type === 'OPEN_PROFILE') {
      return openMessengerProfile({ profileDir: chromeProfilePath });
    }

    return { success: false };
  }

  async function start() {
    await ensureStorage();
    await restoreTimers();
  }

  async function stop() {
    timers.forEach((timer) => clearTimeout(timer));
    timers.clear();
    await closeProfileContext();
  }

  return {
    start,
    stop,
    getStorage,
    setStorage,
    handleRuntimeMessage
  };
}

module.exports = { createSchedulerService };
