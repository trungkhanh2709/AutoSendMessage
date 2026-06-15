const fs = require('fs/promises');
const path = require('path');
const { sendMessengerMessage, openMessengerProfile, closeProfileContext } = require('./messengerAutomation');
const {
  hasDiscordWebhook,
  notifyScheduleStarted,
  notifyMessageSent,
  notifyMessageFailed,
  notifyScheduleCompleted,
  notifyReactFailed,
  notifyShutdownWarning,
  notifyShutdownNow
} = require('./discordNotifier');

const STORAGE_FILE = 'scheduler-storage.json';
const STORAGE_KEY = 'schedules';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
const MISSED_SCHEDULE_GRACE_MS = 60 * 1000;
const MISSED_SCHEDULE_REASON = 'Missed scheduled time because the scheduler was offline or paused';

function formatTimeValue(timestamp) {
  const date = new Date(timestamp);
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${hour}:${minute}`;
}

function createTimestampForTime(baseTimestamp, time) {
  const [hour, minute] = String(time || '').split(':').map(Number);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return NaN;
  const date = new Date(baseTimestamp);
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
}

function isSameLocalDate(a, b) {
  const first = new Date(a);
  const second = new Date(b);
  return first.getFullYear() === second.getFullYear()
    && first.getMonth() === second.getMonth()
    && first.getDate() === second.getDate();
}

function normalizeItemStatus(status) {
  return ['pending', 'completed', 'failed'].includes(status) ? status : 'pending';
}

function getAggregateScheduleStatus(items) {
  if (items.some((item) => item.status === 'failed')) return 'partial_failed';
  if (items.length && items.every((item) => item.status === 'completed')) return 'completed';
  return 'pending';
}

function getFinishedScheduleStatus(items) {
  if (items.length && items.every((item) => item.status === 'failed')) return 'failed';
  return getAggregateScheduleStatus(items);
}

function areAllScheduleItemsFinished(items) {
  return items.length > 0 && items.every((item) => item.status === 'completed' || item.status === 'failed');
}

function getScheduleSummary(items) {
  return {
    total: items.length,
    completed: items.filter((item) => item.status === 'completed').length,
    failed: items.filter((item) => item.status === 'failed').length
  };
}

function normalizeSchedule(schedule) {
  const scheduleMode = schedule.scheduleMode === 'multiple' || (!schedule.scheduleMode && Array.isArray(schedule.scheduleItems) && schedule.scheduleItems.length > 1)
    ? 'multiple'
    : 'single';
  const scheduleItems = scheduleMode === 'single' && schedule.scheduleItem
    ? [schedule.scheduleItem]
    : Array.isArray(schedule.scheduleItems) && schedule.scheduleItems.length
    ? schedule.scheduleItems
    : Array.isArray(schedule.scheduleTimes) && schedule.scheduleTimes.length
      ? schedule.scheduleTimes.map((item) => ({ ...item, message: item.message || schedule.message || '' }))
    : [{
        id: 'item_1',
        time: schedule.sendTime || formatTimeValue(schedule.scheduledAt || Date.now()),
        message: schedule.message || '',
        shouldReact: true,
        autoShutdownEnabled: schedule.autoShutdownEnabled === true
      }];

  const normalizedItems = scheduleItems.map((item, index) => ({
    id: item.id || `item_${index + 1}`,
    time: item.time || formatTimeValue(schedule.scheduledAt || Date.now()),
    message: item.message || '',
    shouldReact: item.shouldReact !== false,
    autoShutdownEnabled: item.autoShutdownEnabled === true,
    autoReactEnabled: item.autoReactEnabled === true,
    status: normalizeItemStatus(item.status),
    executedAt: item.executedAt || null,
    error: item.error || null
  })).sort((a, b) => a.time.localeCompare(b.time));

  return {
    ...schedule,
    scheduleMode,
    scheduleItem: scheduleMode === 'single' ? normalizedItems[0] : undefined,
    scheduleItems: normalizedItems,
    currentScheduleItemId: schedule.currentScheduleItemId || schedule.currentScheduleTimeId || normalizedItems.find((item) => (
      item.time === formatTimeValue(schedule.scheduledAt || Date.now())
    ))?.id || normalizedItems[0]?.id
  };
}

function getActiveScheduleItem(schedule) {
  const normalized = normalizeSchedule(schedule);
  return normalized.scheduleItems.find((item) => item.id === normalized.currentScheduleItemId)
    || normalized.scheduleItems.find((item) => item.time === formatTimeValue(normalized.scheduledAt))
    || normalized.scheduleItems[0];
}

function getDueScheduleItems(schedule) {
  const normalized = normalizeSchedule(schedule);
  const dueItems = normalized.scheduleItems.filter((item) => (
    createTimestampForTime(normalized.scheduledAt, item.time) === normalized.scheduledAt
  ));
  return dueItems.length ? dueItems : [getActiveScheduleItem(normalized)].filter(Boolean);
}

function getNextScheduledRun(schedule, fromTimestamp) {
  const normalized = normalizeSchedule(schedule);
  const sortedItems = normalized.scheduleItems;
  const nextSameDay = sortedItems
    .map((item) => ({ item, scheduledAt: createTimestampForTime(fromTimestamp, item.time) }))
    .find((entry) => entry.scheduledAt > fromTimestamp);

  if (nextSameDay) return nextSameDay;
  if (!normalized.repeatDaily) return null;

  const nextDay = fromTimestamp + DAY_MS;
  const firstItem = sortedItems[0];
  return {
    item: firstItem,
    scheduledAt: createTimestampForTime(nextDay, firstItem.time)
  };
}

function getItemScheduledAt(schedule, item) {
  return createTimestampForTime(schedule.scheduledAt, item.time);
}

function getMissedScheduleUpdate(schedule, now = Date.now()) {
  const normalized = normalizeSchedule(schedule);
  if (normalized.status === 'completed' || normalized.status === 'failed') return null;
  if (normalized.scheduledAt > now - MISSED_SCHEDULE_GRACE_MS) return null;

  const markedItems = normalized.scheduleItems.map((item) => {
    const itemScheduledAt = getItemScheduledAt(normalized, item);
    if (item.status !== 'pending' || itemScheduledAt > now - MISSED_SCHEDULE_GRACE_MS) return item;
    return {
      ...item,
      status: 'failed',
      executedAt: null,
      autoReactEnabled: false,
      error: MISSED_SCHEDULE_REASON
    };
  });

  const nextSameDay = markedItems
    .map((item) => ({ item, scheduledAt: getItemScheduledAt(normalized, item) }))
    .filter((entry) => entry.item.status === 'pending' && entry.scheduledAt > now)
    .sort((a, b) => a.scheduledAt - b.scheduledAt)[0] || null;

  if (nextSameDay) {
    return {
      scheduleItem: normalized.scheduleMode === 'single' ? markedItems[0] : undefined,
      scheduleItems: markedItems,
      scheduledAt: nextSameDay.scheduledAt,
      currentScheduleItemId: nextSameDay.item.id,
      status: getAggregateScheduleStatus(markedItems),
      lastError: MISSED_SCHEDULE_REASON,
      lastRunAt: now
    };
  }

  if (normalized.repeatDaily) {
    let nextRun = getNextScheduledRun(normalized, normalized.scheduledAt);
    while (nextRun && nextRun.scheduledAt <= now - MISSED_SCHEDULE_GRACE_MS) {
      nextRun = getNextScheduledRun(
        { ...normalized, scheduledAt: nextRun.scheduledAt, currentScheduleItemId: nextRun.item.id },
        nextRun.scheduledAt
      );
    }

    if (nextRun) {
      const isNextDay = !isSameLocalDate(normalized.scheduledAt, nextRun.scheduledAt);
      const scheduleItems = isNextDay
        ? normalized.scheduleItems.map((item) => ({
            ...item,
            status: 'pending',
            executedAt: null,
            autoReactEnabled: false,
            error: null
          }))
        : markedItems;
      return {
        scheduleItem: normalized.scheduleMode === 'single' ? scheduleItems[0] : undefined,
        scheduleItems,
        scheduledAt: nextRun.scheduledAt,
        currentScheduleItemId: nextRun.item.id,
        status: getAggregateScheduleStatus(scheduleItems),
        lastError: isNextDay ? null : MISSED_SCHEDULE_REASON,
        lastRunAt: now
      };
    }
  }

  return {
    scheduleItem: normalized.scheduleMode === 'single' ? markedItems[0] : undefined,
    scheduleItems: markedItems,
    status: getFinishedScheduleStatus(markedItems),
    lastError: MISSED_SCHEDULE_REASON,
    lastRunAt: now,
    completedAt: now
  };
}

function serializeSchedule(schedule) {
  const normalized = normalizeSchedule(schedule);
  if (normalized.scheduleMode === 'single') {
    const { scheduleItems, ...rest } = normalized;
    return rest;
  }
  const { scheduleItem, ...rest } = normalized;
  return rest;
}

function createSchedulerService({ userDataPath, notifyRenderer }) {
  const storagePath = path.join(userDataPath, STORAGE_FILE);
  const chromeProfilePath = path.join(userDataPath, 'chrome-profile');
  const timers = new Map();
  let storageCache = null;
  let scheduleRunQueue = Promise.resolve();
  let schedulerPaused = false;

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

  async function getAutoReactSettingEnabled() {
    const storage = await ensureStorage();
    const settings = storage.settings || {};
    return settings.autoReactEnabled !== false;
  }

  async function getDiscordNotificationSettingEnabled() {
    const storage = await ensureStorage();
    const settings = storage.settings || {};
    if (settings.discordNotificationsEnabled === undefined) return hasDiscordWebhook();
    return settings.discordNotificationsEnabled === true && hasDiscordWebhook();
  }

  async function notifyDiscord(callback) {
    if (!await getDiscordNotificationSettingEnabled()) return;
    await callback();
  }

  async function getSchedules() {
    const storage = await ensureStorage();
    return Array.isArray(storage[STORAGE_KEY]) ? storage[STORAGE_KEY].map(normalizeSchedule) : [];
  }

  async function saveSchedules(schedules) {
    const storage = await ensureStorage();
    storage[STORAGE_KEY] = schedules.map(serializeSchedule);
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

  async function updateScheduleItemStatus(scheduleId, itemId, patch) {
    const schedules = await getSchedules();
    let updatedSchedule = null;
    const updated = schedules.map((schedule) => {
      if (schedule.id !== scheduleId) return schedule;
      const normalized = normalizeSchedule(schedule);
      const scheduleItems = normalized.scheduleItems.map((item) => (
        item.id === itemId ? { ...item, ...patch } : item
      ));
      const status = getAggregateScheduleStatus(scheduleItems);
      updatedSchedule = {
        ...normalized,
        scheduleItem: normalized.scheduleMode === 'single' ? scheduleItems[0] : undefined,
        scheduleItems,
        status,
        lastError: status === 'partial_failed' ? scheduleItems.find((item) => item.status === 'failed')?.error || null : null,
        lastRunAt: Date.now()
      };
      return updatedSchedule;
    });
    await saveSchedules(updated);
    return updatedSchedule;
  }

  function clearTimer(scheduleId) {
    const timer = timers.get(scheduleId);
    if (timer) {
      clearTimeout(timer);
      timers.delete(scheduleId);
    }
  }

  function createTimer(schedule) {
    if (schedulerPaused) return;
    if (!schedule || !schedule.id || schedule.status === 'completed' || schedule.status === 'failed') return;
    schedule = normalizeSchedule(schedule);
    clearTimer(schedule.id);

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
      const missedUpdate = getMissedScheduleUpdate(schedule, now);
      if (!missedUpdate) return schedule;
      changed = true;
      return {
        ...schedule,
        ...missedUpdate
      };
    });

    if (changed) {
      await saveSchedules(updated);
    }

    updated.forEach((schedule) => {
      if (schedule.status !== 'completed' && schedule.status !== 'failed') createTimer(schedule);
    });
  }

  async function rescheduleNextRunIfNeeded(schedule) {
    if (schedule.sendNow && !schedule.repeatDaily) return false;
    const nextRun = getNextScheduledRun(schedule, schedule.scheduledAt);
    if (!nextRun) return false;
    const normalized = normalizeSchedule(schedule);
    const isNextDay = !isSameLocalDate(schedule.scheduledAt, nextRun.scheduledAt);
    const scheduleItems = isNextDay
      ? normalized.scheduleItems.map((item) => ({
          ...item,
          status: 'pending',
          executedAt: null,
          autoReactEnabled: false,
          error: null
        }))
      : normalized.scheduleItems;

    await updateScheduleStatus(schedule.id, {
      scheduledAt: nextRun.scheduledAt,
      currentScheduleItemId: nextRun.item.id,
      scheduleItem: normalized.scheduleMode === 'single' ? scheduleItems[0] : undefined,
      scheduleItems,
      status: getAggregateScheduleStatus(scheduleItems),
      lastError: null,
      lastRunAt: Date.now()
    });
    createTimer({
      ...schedule,
      scheduledAt: nextRun.scheduledAt,
      currentScheduleItemId: nextRun.item.id,
      scheduleItems,
      status: getAggregateScheduleStatus(scheduleItems)
    });
    return true;
  }

  async function executeSchedule(scheduleId) {
    const schedules = await getSchedules();
    const schedule = schedules.find((item) => item.id === scheduleId);
    if (!schedule || schedule.status === 'completed' || schedule.status === 'failed') return;

    const missedUpdate = getMissedScheduleUpdate(schedule);
    if (missedUpdate) {
      const updatedSchedule = await updateScheduleStatus(schedule.id, missedUpdate);
      if (updatedSchedule?.status !== 'completed' && updatedSchedule?.status !== 'failed') {
        createTimer(updatedSchedule);
      }
      return;
    }

    await updateScheduleStatus(schedule.id, { status: 'opened', lastError: null });

    try {
      const dueItems = getDueScheduleItems(schedule);
      const autoReactSettingEnabled = await getAutoReactSettingEnabled();
      const autoReactEnabled = autoReactSettingEnabled && dueItems.some((item) => item.shouldReact !== false);
      let chatName = schedule.chatName || null;

      await notifyDiscord(() => notifyScheduleStarted({
        scheduleId: schedule.id,
        recipientName: schedule.chatName,
        url: schedule.groupChatUrl,
        time: dueItems[0]?.time || formatTimeValue(schedule.scheduledAt),
        scheduleMode: schedule.scheduleMode,
        totalMessages: schedule.scheduleItems.length,
        status: 'opened'
      }));

      await updateScheduleStatus(schedule.id, { autoReactEnabled });

      for (const item of dueItems) {
        const itemAutoReactEnabled = autoReactSettingEnabled && item.shouldReact !== false;
        const scheduleIndex = schedule.scheduleItems.findIndex((candidate) => candidate.id === item.id) + 1;
        try {
          const result = await sendMessengerMessage({
            url: schedule.groupChatUrl,
            message: item.message,
            profileDir: chromeProfilePath,
            autoReactEnabled: itemAutoReactEnabled
          });

          if (!result || result.status !== 'sent') {
            throw new Error(result?.reason || 'Message was not sent');
          }
          await updateScheduleItemStatus(schedule.id, item.id, {
            status: 'completed',
            executedAt: new Date().toISOString(),
            autoReactEnabled: itemAutoReactEnabled,
            error: null
          });
          if (item.autoShutdownEnabled === true) {
            notifyAutoShutdownReady(itemAutoReactEnabled);
          }
          chatName = result.chatName || chatName;
          const notificationPayload = {
            scheduleId: schedule.id,
            scheduleIndex,
            recipientName: chatName || schedule.chatName,
            url: schedule.groupChatUrl,
            time: item.time,
            message: item.message,
            shouldReact: itemAutoReactEnabled,
            status: 'completed'
          };
          await notifyDiscord(() => notifyMessageSent(notificationPayload));
          if (result.autoReactError) {
            await notifyDiscord(() => notifyReactFailed({
              ...notificationPayload,
              error: result.autoReactError
            }));
          }
        } catch (error) {
          await updateScheduleItemStatus(schedule.id, item.id, {
            status: 'failed',
            error: error.message || 'Unknown failure'
          });
          await notifyDiscord(() => notifyMessageFailed({
            scheduleId: schedule.id,
            scheduleIndex,
            recipientName: chatName || schedule.chatName,
            url: schedule.groupChatUrl,
            time: item.time,
            message: item.message,
            shouldReact: itemAutoReactEnabled,
            error: error.message || String(error)
          }));
          throw error;
        }
      }

      await updateScheduleStatus(schedule.id, {
        status: getAggregateScheduleStatus((await getSchedules()).find((item) => item.id === schedule.id)?.scheduleItems || []),
        chatName,
        lastError: null,
        lastRunAt: Date.now()
      });

      const latestSchedule = (await getSchedules()).find((item) => item.id === schedule.id) || schedule;
      const didReschedule = await rescheduleNextRunIfNeeded(latestSchedule);
      if (!didReschedule) {
        const completedSchedule = await updateScheduleStatus(schedule.id, {
          status: 'completed',
          completedAt: Date.now()
        });
        const completedItems = completedSchedule?.scheduleItems || [];
        if (completedSchedule?.scheduleMode === 'multiple' && areAllScheduleItemsFinished(completedItems)) {
          await notifyDiscord(() => notifyScheduleCompleted({
            scheduleId: schedule.id,
            recipientName: chatName || completedSchedule?.chatName || schedule.chatName,
            url: schedule.groupChatUrl,
            status: 'completed',
            ...getScheduleSummary(completedItems)
          }));
          if (completedSchedule.source === 'discord' && completedSchedule.autoShutdownEnabled === true) {
            notifyAutoShutdownReady(completedSchedule.autoReactEnabled === true);
          }
        }
      }
    } catch (error) {
      const latestSchedule = (await getSchedules()).find((item) => item.id === schedule.id);
      const latestItems = latestSchedule?.scheduleItems || [];
      const aggregateStatus = getAggregateScheduleStatus(latestItems);
      await updateScheduleStatus(schedule.id, {
        status: aggregateStatus === 'pending' ? 'failed' : aggregateStatus,
        lastError: error.message || 'Unknown failure',
        lastRunAt: Date.now()
      });

      const latestForReschedule = (await getSchedules()).find((item) => item.id === schedule.id) || schedule;
      const didReschedule = await rescheduleNextRunIfNeeded(latestForReschedule);
      if (!didReschedule && latestForReschedule.scheduleMode === 'multiple' && areAllScheduleItemsFinished(latestForReschedule.scheduleItems || [])) {
        await notifyDiscord(() => notifyScheduleCompleted({
          scheduleId: schedule.id,
          recipientName: latestForReschedule.chatName || schedule.chatName,
          url: schedule.groupChatUrl,
          status: latestForReschedule.status,
          ...getScheduleSummary(latestForReschedule.scheduleItems || [])
        }));
        if (latestForReschedule.source === 'discord' && latestForReschedule.autoShutdownEnabled === true) {
          notifyAutoShutdownReady(latestForReschedule.autoReactEnabled === true);
        }
      }
    }
  }

  function runSchedule(scheduleId) {
    if (schedulerPaused) return Promise.resolve({ success: false, reason: 'Scheduler is paused' });
    return enqueueScheduleRun(() => executeSchedule(scheduleId));
  }

  function notifyAutoShutdownReady(autoReactEnabled) {
    notifyRenderer({
      type: 'auto-shutdown-ready',
      target: {
        autoShutdownEnabled: true,
        autoReactEnabled: autoReactEnabled === true
      }
    });
  }

  async function saveSchedule(schedule) {
    schedule = normalizeSchedule(schedule);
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

  async function cancelSchedule(scheduleId) {
    const id = String(scheduleId || '').trim();
    if (!id) return { success: false, reason: 'Missing schedule id' };

    const schedules = await getSchedules();
    const schedule = schedules.find((item) => String(item.id) === id);
    if (!schedule || schedule.status !== 'pending') {
      return { success: false, reason: 'Schedule not found' };
    }

    clearTimer(schedule.id);
    await saveSchedules(schedules.filter((item) => String(item.id) !== id));
    return { success: true };
  }

  async function pause() {
    schedulerPaused = true;
    timers.forEach((timer) => clearTimeout(timer));
    timers.clear();
    return { success: true };
  }

  async function resume() {
    schedulerPaused = false;
    await restoreTimers();
    return { success: true };
  }

  function isPaused() {
    return schedulerPaused;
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

    if (message.type === 'NOTIFY_SHUTDOWN_WARNING') {
      await notifyDiscord(() => notifyShutdownWarning(message.payload || {}));
      return { success: true };
    }

    if (message.type === 'NOTIFY_SHUTDOWN_NOW') {
      await notifyDiscord(() => notifyShutdownNow(message.payload || {}));
      return { success: true };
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
    getSchedules,
    cancelSchedule,
    pause,
    resume,
    isPaused,
    getStorage,
    setStorage,
    handleRuntimeMessage
  };
}

module.exports = { createSchedulerService };
