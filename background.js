const STORAGE_KEY = 'schedules';
const DAY_MS = 24 * 60 * 60 * 1000;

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
        shouldReact: true
      }];
  const normalizedItems = scheduleItems.map((item, index) => ({
    id: item.id || `item_${index + 1}`,
    time: item.time || formatTimeValue(schedule.scheduledAt || Date.now()),
    message: item.message || '',
    shouldReact: item.shouldReact !== false,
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
  const nextSameDay = normalized.scheduleItems
    .map((item) => ({ item, scheduledAt: createTimestampForTime(fromTimestamp, item.time) }))
    .find((entry) => entry.scheduledAt > fromTimestamp);
  if (nextSameDay) return nextSameDay;
  if (!normalized.repeatDaily) return null;

  const firstTime = normalized.scheduleItems[0];
  return {
    item: firstTime,
    scheduledAt: createTimestampForTime(fromTimestamp + DAY_MS, firstTime.time)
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

function getSchedules() {
  return new Promise((resolve) => {
    chrome.storage.local.get([STORAGE_KEY], (result) => {
      resolve(Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY].map(normalizeSchedule) : []);
    });
  });
}

function saveSchedules(schedules) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [STORAGE_KEY]: schedules.map(serializeSchedule) }, () => {
      resolve();
    });
  });
}

async function updateScheduleStatus(scheduleId, patch) {
  const schedules = await getSchedules();
  const updated = schedules.map((item) => {
    if (item.id !== scheduleId) return item;
    return { ...item, ...patch };
  });
  await saveSchedules(updated);
  return updated.find((item) => item.id === scheduleId);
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

function createAlarmForSchedule(schedule) {
  if (!schedule || !schedule.id || !schedule.scheduledAt) return;
  chrome.alarms.create(schedule.id, { when: schedule.scheduledAt });
}

function clearAlarm(scheduleId) {
  chrome.alarms.clear(scheduleId);
}

async function restoreAlarms() {
  const schedules = await getSchedules();
  const now = Date.now();
  const updatedSchedules = schedules.map((schedule) => {
    if (schedule.status === 'completed') return schedule;

    if (schedule.repeatDaily && schedule.scheduledAt <= now) {
      let nextRun = getNextScheduledRun(schedule, schedule.scheduledAt);
      while (nextRun && nextRun.scheduledAt <= now) {
        nextRun = getNextScheduledRun(
          { ...schedule, scheduledAt: nextRun.scheduledAt, currentScheduleItemId: nextRun.item.id },
          nextRun.scheduledAt
        );
      }
      if (!nextRun) return schedule;
      const isNextDay = !isSameLocalDate(schedule.scheduledAt, nextRun.scheduledAt);
      const scheduleItems = isNextDay
        ? schedule.scheduleItems.map((item) => ({
            ...item,
            status: 'pending',
            executedAt: null,
            error: null
          }))
        : schedule.scheduleItems;
      return {
        ...schedule,
        scheduleItem: schedule.scheduleMode === 'single' ? scheduleItems[0] : undefined,
        scheduleItems,
        scheduledAt: nextRun.scheduledAt,
        currentScheduleItemId: nextRun.item.id,
        status: getAggregateScheduleStatus(scheduleItems),
        lastError: null
      };
    }

    return schedule;
  });

  await saveSchedules(updatedSchedules);
  updatedSchedules.forEach((schedule) => {
    if (schedule.status !== 'completed' && schedule.scheduledAt > now) {
      createAlarmForSchedule(schedule);
    }
  });
}

function waitForTabComplete(tabId, timeoutMs = 30000) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId !== tabId) return;
      if (changeInfo.status === 'complete') {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(true);
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    const poll = () => {
      if (Date.now() >= deadline) {
        chrome.tabs.onUpdated.removeListener(listener);
        resolve(false);
      }
    };
    setTimeout(poll, timeoutMs + 100);
  });
}

function sendMessageToTab(tabId, payload) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, payload, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ error: chrome.runtime.lastError.message });
        return;
      }
      resolve({ response });
    });
  });
}

async function handleScheduleStatusUpdate(scheduleId, status, reason) {
  const patch = { status };
  if (reason) patch.lastError = reason;
  if (status === 'failed' || status === 'sent') patch.lastRunAt = Date.now();
  await updateScheduleStatus(scheduleId, patch);
}

async function sendToTabWithRetry(tabId, payload, attempts = 5, delayMs = 1200) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = await sendMessageToTab(tabId, payload);
    if (result.error) {
      lastError = result.error;
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      return { success: false, reason: lastError };
    }
    if (!result.response) {
      lastError = 'No response from content script';
      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      return { success: false, reason: lastError };
    }
    return { success: true, response: result.response };
  }
  return { success: false, reason: lastError || 'Unknown send error' };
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
  createAlarmForSchedule({
    ...schedule,
    scheduledAt: nextRun.scheduledAt,
    currentScheduleItemId: nextRun.item.id,
    scheduleItems,
    status: getAggregateScheduleStatus(scheduleItems)
  });
  return true;
}

async function openChatAndSendMessage(schedule) {
  await updateScheduleStatus(schedule.id, { status: 'pending' });

  try {
    const tab = await new Promise((resolve, reject) => {
      chrome.tabs.create({ url: schedule.groupChatUrl, active: true }, (newTab) => {
        if (chrome.runtime.lastError || !newTab) {
          reject(chrome.runtime.lastError?.message || 'Unable to open tab');
          return;
        }
        resolve(newTab);
      });
    });

    await updateScheduleStatus(schedule.id, { status: 'opened' });

    const tabReady = await waitForTabComplete(tab.id, 30000);
    if (!tabReady) {
      throw new Error('Tab did not finish loading in time');
    }

    const dueItems = getDueScheduleItems(schedule);
    for (const item of dueItems) {
      try {
        const payload = {
          type: 'AUTO_SEND_MESSAGE',
          scheduleId: schedule.id,
          message: item.message,
          autoReactEnabled: item.shouldReact !== false
        };

        const result = await sendToTabWithRetry(tab.id, payload, 6, 1500);
        if (!result.success) {
          throw new Error(result.reason);
        }

        const response = result.response;
        if (response && response.status === 'failed') {
          throw new Error(response.reason || 'Content script failed to send the message');
        }
        if (!response || response.status !== 'sent') {
          throw new Error('Unexpected response from content script');
        }
        await updateScheduleItemStatus(schedule.id, item.id, {
          status: 'completed',
          executedAt: new Date().toISOString(),
          error: null
        });
      } catch (error) {
        await updateScheduleItemStatus(schedule.id, item.id, {
          status: 'failed',
          error: error.message || 'Unknown failure'
        });
        throw error;
      }
    }

    const latestSchedule = (await getSchedules()).find((item) => item.id === schedule.id) || schedule;
    await updateScheduleStatus(schedule.id, {
      status: getAggregateScheduleStatus(latestSchedule.scheduleItems || []),
      lastError: null,
      lastRunAt: Date.now()
    });

    const didReschedule = await rescheduleNextRunIfNeeded(latestSchedule);
    if (!didReschedule) {
      await updateScheduleStatus(schedule.id, { status: 'completed', completedAt: Date.now() });
    }
  } catch (error) {
    const failureReason = error?.message || 'Unknown failure';
    const latestSchedule = (await getSchedules()).find((item) => item.id === schedule.id);
    const latestItems = latestSchedule?.scheduleItems || [];
    const aggregateStatus = getAggregateScheduleStatus(latestItems);
    await updateScheduleStatus(schedule.id, {
      status: aggregateStatus === 'pending' ? 'failed' : aggregateStatus,
      lastError: failureReason,
      lastRunAt: Date.now()
    });

    const latestForReschedule = (await getSchedules()).find((item) => item.id === schedule.id) || schedule;
    await rescheduleNextRunIfNeeded(latestForReschedule);
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  const scheduleId = alarm.name;
  const schedules = await getSchedules();
  const schedule = schedules.find((item) => item.id === scheduleId);
  if (!schedule) return;
  openChatAndSendMessage(schedule);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'SCHEDULE_STATUS_UPDATE') {
    handleScheduleStatusUpdate(message.scheduleId, message.status, message.reason).then(() => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (message && message.type === 'SAVE_SCHEDULE') {
    getSchedules().then((schedules) => {
      const nextSchedule = normalizeSchedule(message.schedule);
      const exists = schedules.some((item) => item.id === nextSchedule.id);
      const nextSchedules = exists
        ? schedules.map((item) => (item.id === nextSchedule.id ? nextSchedule : item))
        : [...schedules, nextSchedule];
      saveSchedules(nextSchedules).then(() => {
        createAlarmForSchedule(nextSchedule);
        sendResponse({ success: true });
      });
    });
    return true;
  }

  if (message && message.type === 'CLEAR_SCHEDULE') {
    clearAlarm(message.scheduleId);
    getSchedules().then((schedules) => {
      const nextSchedules = schedules.filter((item) => item.id !== message.scheduleId);
      saveSchedules(nextSchedules).then(() => sendResponse({ success: true }));
    });
    return true;
  }

  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  restoreAlarms();
});

chrome.runtime.onStartup.addListener(() => {
  restoreAlarms();
});
