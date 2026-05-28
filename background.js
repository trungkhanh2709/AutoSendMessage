const STORAGE_KEY = 'schedules';

function getSchedules() {
  return new Promise((resolve) => {
    chrome.storage.local.get([STORAGE_KEY], (result) => {
      resolve(Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY] : []);
    });
  });
}

function saveSchedules(schedules) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ [STORAGE_KEY]: schedules }, () => {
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

    if (schedule.repeatDaily) {
      let nextAt = schedule.scheduledAt;
      while (nextAt <= now) {
        nextAt += 24 * 60 * 60 * 1000;
      }
      if (nextAt !== schedule.scheduledAt) {
        return {
          ...schedule,
          scheduledAt: nextAt,
          status: 'pending',
          lastError: null
        };
      }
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

async function rescheduleDailyIfNeeded(schedule) {
  if (!schedule.repeatDaily) return;
  const nextAt = schedule.scheduledAt + 24 * 60 * 60 * 1000;
  await updateScheduleStatus(schedule.id, {
    scheduledAt: nextAt,
    status: 'pending',
    lastError: null,
    lastRunAt: Date.now()
  });
  createAlarmForSchedule({ ...schedule, scheduledAt: nextAt });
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

    const payload = {
      type: 'AUTO_SEND_MESSAGE',
      scheduleId: schedule.id,
      message: schedule.message
    };

    const result = await sendToTabWithRetry(tab.id, payload, 6, 1500);
    if (!result.success) {
      throw new Error(result.reason);
    }

    const response = result.response;
    if (response && response.status === 'sent') {
      await updateScheduleStatus(schedule.id, {
        status: 'sent',
        lastError: null,
        lastRunAt: Date.now()
      });
    } else if (response && response.status === 'failed') {
      throw new Error(response.reason || 'Content script failed to send the message');
    } else {
      throw new Error('Unexpected response from content script');
    }

    if (schedule.repeatDaily) {
      await rescheduleDailyIfNeeded(schedule);
    } else {
      await updateScheduleStatus(schedule.id, { status: 'completed', completedAt: Date.now() });
    }
  } catch (error) {
    const failureReason = error?.message || 'Unknown failure';
    await updateScheduleStatus(schedule.id, {
      status: 'failed',
      lastError: failureReason,
      lastRunAt: Date.now()
    });

    if (schedule.repeatDaily) {
      await rescheduleDailyIfNeeded(schedule);
    }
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
      const exists = schedules.some((item) => item.id === message.schedule.id);
      const nextSchedules = exists
        ? schedules.map((item) => (item.id === message.schedule.id ? message.schedule : item))
        : [...schedules, message.schedule];
      saveSchedules(nextSchedules).then(() => {
        createAlarmForSchedule(message.schedule);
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
