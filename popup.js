const form = document.getElementById('scheduleForm');
const groupChatUrlInput = document.getElementById('groupChatUrl');
const savedChatSelect = document.getElementById('savedChatSelect');
const chatLinkNameInput = document.getElementById('chatLinkName');
const chatLinkUrlInput = document.getElementById('chatLinkUrl');
const saveChatLinkButton = document.getElementById('saveChatLink');
const openChatLinksModalButton = document.getElementById('openChatLinksModal');
const closeChatLinksModalButton = document.getElementById('closeChatLinksModal');
const chatLinksModal = document.getElementById('chatLinksModal');
const chatLinkModalStatus = document.getElementById('chatLinkModalStatus');
const savedChatList = document.getElementById('savedChatList');
const savedChatCount = document.getElementById('savedChatCount');
const sendNowButton = document.getElementById('sendNow');
const scheduledAtInput = document.getElementById('scheduledAt');
const repeatDailyInput = document.getElementById('repeatDaily');
const statusMessage = document.getElementById('statusMessage');
const schedulesList = document.getElementById('schedulesList');
const cancelEditButton = document.getElementById('cancelEdit');
const historyDateFilterInput = document.getElementById('historyDateFilter');
const clearDateFilterButton = document.getElementById('clearDateFilter');
const nearestScheduleText = document.getElementById('nearestSchedule');
const toggleHistoryButton = document.getElementById('toggleHistory');
const historyContent = document.getElementById('historyContent');
const singleScheduleTimeInput = document.getElementById('singleScheduleTime');
const singleScheduleMessageInput = document.getElementById('singleScheduleMessage');
const singleShouldReactInput = document.getElementById('singleShouldReact');
const singleShouldReactOption = singleShouldReactInput.closest('.option-row');
const singleAutoShutdownOption = document.getElementById('singleAutoShutdownOption');
const autoShutdownEnabledInput = document.getElementById('autoShutdownEnabled');
const openMultipleScheduleModalButton = document.getElementById('openMultipleScheduleModal');
const closeMultipleScheduleModalButton = document.getElementById('closeMultipleScheduleModal');
const multipleScheduleModal = document.getElementById('multipleScheduleModal');
const multipleScheduleSummary = document.getElementById('multipleScheduleSummary');
const multipleScheduleWarning = document.getElementById('multipleScheduleWarning');
const saveMultipleScheduleButton = document.getElementById('saveMultipleSchedule');
const cancelMultipleScheduleButton = document.getElementById('cancelMultipleSchedule');
const scheduleItemsList = document.getElementById('scheduleItemsList');
const addScheduleTimeButton = document.getElementById('addScheduleTime');
const tabButtons = document.querySelectorAll('.tab-button');
const tabPanels = document.querySelectorAll('.tab-panel');
const autoReactEnabledInput = document.getElementById('autoReactEnabled');
const discordNotificationsEnabledInput = document.getElementById('discordNotificationsEnabled');
const settingsStatus = document.getElementById('settingsStatus');
const openProfileButton = document.getElementById('openProfile');
const autoShutdownModal = document.getElementById('autoShutdownModal');
const autoShutdownCountdown = document.getElementById('autoShutdownCountdown');
const keepMachineOnButton = document.getElementById('keepMachineOn');
const shutdownNowButton = document.getElementById('shutdownNow');
const appApi = window.messengerScheduler || window.chrome;

let editingId = null;
let cachedSchedules = [];
let cachedChatLinks = [];
let isHistoryCollapsed = true;
let scheduleMode = 'single';
let currentScheduleItems = [];
let isAutoReactGloballyEnabled = true;
let hasDiscordWebhook = false;
const autoShutdownHandledScheduleIds = new Set();
const autoShutdownHandledItemIds = new Set();
let autoShutdownDelayTimer = null;
let autoShutdownCountdownTimer = null;
let autoShutdownSecondsLeft = 30;
let autoShutdownFinalNoticeSent = false;

const DEFAULT_SCHEDULE_TIMES = ['14:00', '21:00'];
const QUICK_SCHEDULE_TIMES = ['09:00', '14:00', '21:00'];
const AUTO_REACT_SHUTDOWN_DELAY_MS = 5 * 60 * 1000;
const AUTO_SHUTDOWN_COUNTDOWN_SECONDS = 30;

function formatDateTime(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleString('vi-VN', { hour12: false });
}

function formatDateOnly(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleDateString('vi-VN', {
    weekday: 'short',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
}

function getDateKey(timestamp) {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatDateTimeLocalValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

function formatDateInputValue(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatTimeValue(date) {
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  return `${hour}:${minute}`;
}

function isValidTimeValue(time) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
}

function createScheduleTimestamp(dateValue, timeValue) {
  if (!dateValue || !isValidTimeValue(timeValue)) return NaN;
  const [year, month, day] = dateValue.split('-').map(Number);
  const [hour, minute] = timeValue.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
}

function formatQuickTimeLabel(hour, minute) {
  const hour12 = hour % 12 || 12;
  const suffix = hour < 12 ? 'AM' : 'PM';
  return `${hour12}:${String(minute).padStart(2, '0')} ${suffix}`;
}

function setQuickTimeToday(hour, minute = 0) {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);

  scheduledAtInput.disabled = false;
  scheduledAtInput.setAttribute('required', 'required');
  scheduledAtInput.value = formatDateTimeLocalValue(date);

  const label = formatQuickTimeLabel(hour, minute);
  if (date.getTime() <= Date.now()) {
    showStatus(`${label} hôm nay đã qua. Chọn giờ khác nếu muốn lưu lịch.`, true);
    return;
  }

  showStatus(`Đã chọn ${label} hôm nay.`, false);
}

function getStatusLabel(status) {
  const labels = {
    pending: 'Đang chờ',
    opened: 'Đã mở chat',
    sent: 'Đã gửi',
    completed: 'Hoàn tất',
    failed: 'Thất bại'
  };
  return labels[status] || status || 'Đang chờ';
}

function getScheduleChatName(schedule) {
  if (schedule.chatName) return schedule.chatName;
  const savedChat = cachedChatLinks.find((chatLink) => chatLink.url === schedule.groupChatUrl);
  if (savedChat && savedChat.label) return savedChat.label;
  return getChatLinkLabel(schedule.groupChatUrl);
}

function getScheduleSortTime(schedule) {
  return schedule.createdAt || schedule.scheduledAt || schedule.lastRunAt || 0;
}

function getScheduleItemsText(schedule) {
  return normalizeScheduleItems(schedule)
    .map((item) => `${item.time} - ${item.message || '(empty)'}${item.shouldReact === false ? ' (no react)' : ' (react)'}`)
    .join(', ');
}

function isMultipleSchedule(schedule) {
  return normalizeScheduleMode(schedule) === 'multiple';
}

function getScheduleItemStatusLabel(item) {
  if (item.status === 'completed') return '✅ Completed';
  if (item.status === 'failed') return '❌ Failed';
  return '⏳ Pending';
}

function getScheduleItemStatsText(_schedule, items) {
  const total = items.length;
  const completed = items.filter((item) => item.status === 'completed').length;
  const failed = items.filter((item) => item.status === 'failed').length;
  const pending = total - completed - failed;
  const parts = [`${total} Messages`];
  if (completed) parts.push(`${completed} Completed`);
  if (failed) parts.push(`${failed} Failed`);
  if (pending) parts.push(`${pending} Pending`);
  return parts.join(' · ');
}

function getScheduleStatsText(schedule, items) {
  const total = items.length;
  if (schedule.status === 'completed' || schedule.status === 'sent') return `${total} / ${total} Sent`;
  if (schedule.status === 'failed' || schedule.status === 'error') return `${total} Messages · Failed`;
  const pending = schedule.status === 'pending' ? total : 0;
  if (pending) return `${total} Messages · ${pending} Pending`;
  return `${total} Messages · ${getStatusLabel(schedule.status)}`;
}

function getHistoryGroupKey(schedule) {
  if (schedule.lastError || schedule.status === 'failed' || schedule.status === 'partial_failed' || schedule.status === 'error') return 'failed';
  if (schedule.status === 'completed' || schedule.status === 'sent') return 'completed';
  return 'pending';
}

function getSortedSchedules(schedules) {
  const now = Date.now();
  return [...schedules].sort((a, b) => {
    const aFuture = a.scheduledAt >= now;
    const bFuture = b.scheduledAt >= now;
    if (aFuture !== bFuture) return aFuture ? -1 : 1;
    return aFuture ? a.scheduledAt - b.scheduledAt : b.scheduledAt - a.scheduledAt;
  });
}

function getNearestSchedule(schedules) {
  const now = Date.now();
  const upcoming = schedules
    .filter((schedule) => schedule.scheduledAt >= now && schedule.status !== 'completed')
    .sort((a, b) => a.scheduledAt - b.scheduledAt);
  if (upcoming.length) return upcoming[0];

  return [...schedules].sort((a, b) => b.scheduledAt - a.scheduledAt)[0] || null;
}

function updateNearestSchedule(schedules) {
  const nearest = getNearestSchedule(schedules);
  if (!nearest) {
    nearestScheduleText.textContent = 'Chưa có lịch gần nhất.';
    return;
  }

  nearestScheduleText.textContent = `Gần nhất: ${formatDateTime(nearest.scheduledAt)} · ${getStatusLabel(nearest.status)}`;
}

function setHistoryCollapsed(isCollapsed) {
  isHistoryCollapsed = isCollapsed;
  historyContent.classList.toggle('hidden', isHistoryCollapsed);
  toggleHistoryButton.textContent = isHistoryCollapsed ? 'Hiện' : 'Ẩn';
  toggleHistoryButton.setAttribute('aria-expanded', String(!isHistoryCollapsed));
  toggleHistoryButton.title = isHistoryCollapsed ? 'Hiện lịch' : 'Thu gọn lịch';
}

function showStatus(text, isError = false) {
  statusMessage.textContent = text;
  statusMessage.className = isError ? 'status error' : 'status';
}

function clearStatus() {
  statusMessage.textContent = '';
  statusMessage.className = 'status';
}

function syncAutoShutdownCheckboxes(sourceInput) {
  const checked = Boolean(sourceInput?.checked);
  autoShutdownEnabledInput.checked = checked;
}

function clearAutoShutdownTimers() {
  if (autoShutdownDelayTimer) {
    clearTimeout(autoShutdownDelayTimer);
    autoShutdownDelayTimer = null;
  }
  if (autoShutdownCountdownTimer) {
    clearInterval(autoShutdownCountdownTimer);
    autoShutdownCountdownTimer = null;
  }
  autoShutdownFinalNoticeSent = false;
}

function closeAutoShutdownModal() {
  autoShutdownModal.classList.add('hidden');
  clearAutoShutdownTimers();
}

function updateAutoShutdownCountdown() {
  autoShutdownCountdown.textContent = `Máy sẽ tự động tắt sau ${autoShutdownSecondsLeft} giây nếu bạn không chọn giữ máy bật.`;
  console.log('[AutoShutdown] countdown', autoShutdownSecondsLeft);
}

function requestSystemShutdown() {
  if (appApi?.system?.requestShutdown) {
    return appApi.system.requestShutdown();
  }

  return Promise.resolve({ success: false, reason: 'System shutdown API is not available.' });
}

function notifyShutdownWarning() {
  appApi.runtime.sendMessage({
    type: 'NOTIFY_SHUTDOWN_WARNING',
    payload: {
      message: 'Schedule completed.',
      seconds: AUTO_SHUTDOWN_COUNTDOWN_SECONDS
    }
  });
}

function notifyShutdownNow() {
  appApi.runtime.sendMessage({
    type: 'NOTIFY_SHUTDOWN_NOW',
    payload: {
      message: 'Da tat nguon.'
    }
  });
}

function shutdownFromAutoShutdown(reasonLog) {
  console.log(reasonLog);
  closeAutoShutdownModal();
  requestSystemShutdown().then((response) => {
    if (response && response.success === false) {
      showStatus(`Không thể tắt nguồn máy: ${response.reason || 'lỗi không xác định'}`, true);
    }
  });
}

function showAutoShutdownConfirmationModal() {
  console.log('[AutoShutdown] showing confirmation modal');
  clearAutoShutdownTimers();
  autoShutdownSecondsLeft = AUTO_SHUTDOWN_COUNTDOWN_SECONDS;
  autoShutdownFinalNoticeSent = false;
  updateAutoShutdownCountdown();
  autoShutdownModal.classList.remove('hidden');
  notifyShutdownWarning();

  autoShutdownCountdownTimer = setInterval(() => {
    autoShutdownSecondsLeft -= 1;
    updateAutoShutdownCountdown();

    if (autoShutdownSecondsLeft === 1 && !autoShutdownFinalNoticeSent) {
      autoShutdownFinalNoticeSent = true;
      notifyShutdownNow();
    }

    if (autoShutdownSecondsLeft <= 0) {
      shutdownFromAutoShutdown('[AutoShutdown] timeout reached, shutting down');
    }
  }, 1000);
}

function scheduleAutoShutdownConfirmation(target) {
  const autoShutdownEnabled = target?.autoShutdownEnabled === true;
  const autoReactEnabled = target?.autoReactEnabled === true;
  console.log('[AutoShutdown] enabled', autoShutdownEnabled);
  console.log('[AutoShutdown] autoReactEnabled', autoReactEnabled);
  if (!autoShutdownEnabled) return;

  console.log('[AutoShutdown] message send completed');
  if (autoReactEnabled) {
    console.log('[AutoShutdown] waiting 5 minutes for auto react');
    clearAutoShutdownTimers();
    autoShutdownDelayTimer = setTimeout(showAutoShutdownConfirmationModal, AUTO_REACT_SHUTDOWN_DELAY_MS);
    return;
  }

  showAutoShutdownConfirmationModal();
}

function handleAutoShutdownCompletedSchedules(schedules) {
  schedules.forEach((schedule) => {
    const items = normalizeScheduleItems(schedule);
    if (isMultipleSchedule(schedule)) {
      items.forEach((item) => {
        const itemKey = `${schedule.id}:${item.id}`;
        if (item.status !== 'completed') return;
        if (!schedule.lastRunAt || !item.executedAt || Date.parse(item.executedAt) > schedule.lastRunAt) return;
        if (autoShutdownHandledItemIds.has(itemKey)) return;
        autoShutdownHandledItemIds.add(itemKey);
        scheduleAutoShutdownConfirmation(item);
      });
      return;
    }

    if (schedule.status !== 'completed') return;
    if (autoShutdownHandledScheduleIds.has(schedule.id)) return;
    autoShutdownHandledScheduleIds.add(schedule.id);
    scheduleAutoShutdownConfirmation({
      autoShutdownEnabled: schedule.autoShutdownEnabled === true || items[0]?.autoShutdownEnabled === true,
      autoReactEnabled: schedule.autoReactEnabled === true || items[0]?.autoReactEnabled === true
    });
  });
}

function makeScheduleItem(time = '', message = '', shouldReact = true, autoShutdownEnabled = false) {
  return {
    id: `item_${Date.now()}_${Math.random().toString(16).slice(2)}`,
    time,
    message,
    shouldReact,
    autoShutdownEnabled
  };
}

function normalizeScheduleItems(schedule) {
  const source = schedule?.scheduleMode === 'single' && schedule.scheduleItem
    ? [schedule.scheduleItem]
    : Array.isArray(schedule?.scheduleItems) && schedule.scheduleItems.length
    ? schedule.scheduleItems
    : Array.isArray(schedule?.scheduleTimes) && schedule.scheduleTimes.length
      ? schedule.scheduleTimes.map((item) => ({ ...item, message: item.message || schedule?.message || '' }))
    : [{
        id: 'item_1',
        time: schedule?.sendTime || (schedule?.scheduledAt ? formatTimeValue(new Date(schedule.scheduledAt)) : '09:00'),
        message: schedule?.message || '',
        shouldReact: true,
        autoShutdownEnabled: schedule?.autoShutdownEnabled === true
      }];

  return source.map((item, index) => ({
    id: item.id || `item_${index + 1}`,
    time: item.time || '',
    message: item.message || '',
    shouldReact: item.shouldReact !== false,
    autoShutdownEnabled: item.autoShutdownEnabled === true,
    autoReactEnabled: item.autoReactEnabled === true,
    status: item.status || 'pending',
    executedAt: item.executedAt || null,
    error: item.error || null
  }));
}

function normalizeScheduleMode(schedule) {
  if (schedule?.scheduleMode === 'multiple') return 'multiple';
  if (!schedule?.scheduleMode && Array.isArray(schedule?.scheduleItems) && schedule.scheduleItems.length > 1) return 'multiple';
  return 'single';
}

function normalizeSingleScheduleItem(schedule) {
  const firstItem = normalizeScheduleItems(schedule)[0] || makeScheduleItem('09:00', '', true);
  return {
    id: firstItem.id || 'item_1',
    time: firstItem.time || '',
    message: firstItem.message || '',
    shouldReact: firstItem.shouldReact !== false,
    autoShutdownEnabled: firstItem.autoShutdownEnabled === true
  };
}

function setDefaultScheduleDate() {
  if (scheduledAtInput.value) return;
  scheduledAtInput.value = formatDateInputValue(new Date());
}

function setScheduleItems(items) {
  currentScheduleItems = items.map((item, index) => ({
    id: item.id || `item_${index + 1}`,
    time: item.time || '',
    message: item.message || '',
    shouldReact: item.shouldReact !== false,
    autoShutdownEnabled: item.autoShutdownEnabled === true
  }));
  renderScheduleItems();
  updateMultipleScheduleSummary();
}

function applyAutoReactAvailability() {
  if (singleShouldReactOption) {
    singleShouldReactOption.classList.toggle('hidden', !isAutoReactGloballyEnabled);
  }
  renderScheduleItems();
  updateMultipleScheduleSummary();
}

function renderScheduleItems() {
  scheduleItemsList.innerHTML = '';

  currentScheduleItems.forEach((item, index) => {
    const row = document.createElement('div');
    row.className = 'schedule-time-item';

    const header = document.createElement('div');
    header.className = 'schedule-time-header';

    const label = document.createElement('strong');
    label.textContent = `Message #${index + 1}`;

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'secondary danger-text';
    removeButton.textContent = '🗑 Remove';
    removeButton.disabled = currentScheduleItems.length <= 2;
    removeButton.addEventListener('click', () => {
      if (currentScheduleItems.length <= 2) return;
      currentScheduleItems = currentScheduleItems.filter((scheduleItem) => scheduleItem.id !== item.id);
      renderScheduleItems();
      updateMultipleScheduleSummary();
    });

    header.appendChild(label);
    header.appendChild(removeButton);

    const timeField = document.createElement('label');
    timeField.className = 'schedule-item-field';
    const timeLabel = document.createElement('span');
    timeLabel.textContent = '🕒 Time';
    const timeInput = document.createElement('input');
    timeInput.type = 'time';
    timeInput.required = true;
    timeInput.value = item.time;
    timeInput.addEventListener('input', () => {
      item.time = timeInput.value;
      updateMultipleScheduleSummary();
    });
    timeField.appendChild(timeLabel);
    timeField.appendChild(timeInput);

    const quickButtons = document.createElement('div');
    quickButtons.className = 'quick-time-buttons';
    QUICK_SCHEDULE_TIMES.forEach((time) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary quick-time';
      button.textContent = time;
      button.addEventListener('click', () => {
        item.time = time;
        timeInput.value = time;
        updateMultipleScheduleSummary();
      });
      quickButtons.appendChild(button);
    });

    const messageField = document.createElement('label');
    messageField.className = 'schedule-item-field';
    const messageLabel = document.createElement('span');
    messageLabel.textContent = '💬 Message';
    const messageInput = document.createElement('textarea');
    messageInput.rows = 3;
    messageInput.required = true;
    messageInput.placeholder = 'Nhap noi dung tin nhan cho khung gio nay...';
    messageInput.value = item.message;
    messageInput.addEventListener('input', () => {
      item.message = messageInput.value;
      updateMultipleScheduleSummary();
    });
    messageField.appendChild(messageLabel);
    messageField.appendChild(messageInput);

    const reactOption = document.createElement('label');
    reactOption.className = 'row option-row schedule-time-react';
    reactOption.classList.toggle('hidden', !isAutoReactGloballyEnabled);
    const reactInput = document.createElement('input');
    reactInput.type = 'checkbox';
    reactInput.checked = item.shouldReact !== false;
    reactInput.addEventListener('change', () => {
      item.shouldReact = reactInput.checked;
      updateMultipleScheduleSummary();
    });
    const reactText = document.createElement('span');
    reactText.textContent = '👍 React before send';
    reactOption.appendChild(reactInput);
    reactOption.appendChild(reactText);

    const shutdownOption = document.createElement('label');
    shutdownOption.className = 'row option-row schedule-time-react';
    const shutdownInput = document.createElement('input');
    shutdownInput.type = 'checkbox';
    shutdownInput.checked = item.autoShutdownEnabled === true;
    shutdownInput.addEventListener('change', () => {
      item.autoShutdownEnabled = shutdownInput.checked;
      updateMultipleScheduleSummary();
    });
    const shutdownText = document.createElement('span');
    shutdownText.textContent = 'Auto tắt nguồn máy sau khi hoàn tất';
    shutdownOption.appendChild(shutdownInput);
    shutdownOption.appendChild(shutdownText);

    row.appendChild(header);
    row.appendChild(timeField);
    row.appendChild(quickButtons);
    row.appendChild(messageField);
    row.appendChild(reactOption);
    row.appendChild(shutdownOption);
    scheduleItemsList.appendChild(row);
  });
}

function setScheduleMode(mode) {
  scheduleMode = mode === 'multiple' ? 'multiple' : 'single';
  multipleScheduleSummary.classList.toggle('hidden', scheduleMode !== 'multiple');
  singleAutoShutdownOption.classList.toggle('hidden', scheduleMode === 'multiple');
  updateMultipleModeButton();
  updateMultipleScheduleSummary();
}

function setSingleScheduleItem(item) {
  singleScheduleTimeInput.value = item.time || '09:00';
  singleScheduleMessageInput.value = item.message || '';
  singleShouldReactInput.checked = item.shouldReact !== false;
  autoShutdownEnabledInput.checked = item.autoShutdownEnabled === true;
}

function getSingleScheduleItem() {
  return {
    id: 'item_1',
    time: singleScheduleTimeInput.value,
    message: singleScheduleMessageInput.value.trim(),
    shouldReact: isAutoReactGloballyEnabled && singleShouldReactInput.checked,
    autoShutdownEnabled: autoShutdownEnabledInput.checked === true
  };
}

function ensureMultipleScheduleItems() {
  if (currentScheduleItems.length >= 2) return;
  const singleItem = getSingleScheduleItem();
  setScheduleItems(DEFAULT_SCHEDULE_TIMES.map((time, index) => (
    makeScheduleItem(
      time,
      index === 0 ? singleItem.message : '',
      index === 0 ? singleItem.shouldReact : true,
      index === 0 ? singleItem.autoShutdownEnabled === true : false
    )
  )));
}

function updateMultipleScheduleSummary() {
  if (!multipleScheduleSummary) return;
  multipleScheduleSummary.innerHTML = '';
  updateMultipleModeButton();
  if (scheduleMode !== 'multiple') return;

  const heading = document.createElement('strong');
  heading.textContent = '📅 Multiple Schedule Configured';
  multipleScheduleSummary.appendChild(heading);

  const list = document.createElement('div');
  list.className = 'multiple-summary-list';
  currentScheduleItems.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'multiple-summary-item';

    const meta = document.createElement('div');
    meta.className = 'multiple-summary-meta';
    meta.textContent = isAutoReactGloballyEnabled
      ? `${item.time || '--:--'}  ${item.shouldReact !== false ? '✓ React' : '✗ React'}  ${item.autoShutdownEnabled === true ? 'Shutdown' : 'No shutdown'}`
      : `${item.time || '--:--'}  ${item.autoShutdownEnabled === true ? 'Shutdown' : 'No shutdown'}`;

    const message = document.createElement('div');
    message.className = 'multiple-summary-message';
    const preview = item.message ? item.message.trim() : 'No message yet';
    message.textContent = `"${preview.length > 80 ? `${preview.slice(0, 77)}...` : preview}"`;

    row.appendChild(meta);
    row.appendChild(message);
    list.appendChild(row);
  });
  multipleScheduleSummary.appendChild(list);

  const count = document.createElement('div');
  count.className = 'multiple-summary-count';
  count.textContent = `${currentScheduleItems.length} messages scheduled`;
  multipleScheduleSummary.appendChild(count);

  if (hasDuplicateScheduleItemTimes(currentScheduleItems)) {
    const warning = document.createElement('div');
    warning.className = 'multiple-summary-warning';
    warning.textContent = 'Warning: some messages share the same time and will be sent separately.';
    multipleScheduleSummary.appendChild(warning);
  }
}

function updateMultipleModeButton() {
  if (scheduleMode === 'multiple') {
    openMultipleScheduleModalButton.textContent = `✏️ Edit Multiple Messages (${currentScheduleItems.length})`;
    openMultipleScheduleModalButton.classList.add('multiple-mode-button--active');
    return;
  }

  openMultipleScheduleModalButton.textContent = '+ Multiple Messages';
  openMultipleScheduleModalButton.classList.remove('multiple-mode-button--active');
}

function openMultipleScheduleModal() {
  ensureMultipleScheduleItems();
  syncAutoShutdownCheckboxes(autoShutdownEnabledInput);
  multipleScheduleWarning.textContent = '';
  multipleScheduleWarning.className = 'status';
  multipleScheduleModal.classList.remove('hidden');
}

function closeMultipleScheduleModal() {
  multipleScheduleModal.classList.add('hidden');
}

function showSettingsStatus(text, isError = false) {
  settingsStatus.textContent = text;
  settingsStatus.className = isError ? 'status error' : 'status';
}

function setActiveTab(panelId) {
  tabButtons.forEach((button) => {
    const isActive = button.dataset.tab === panelId;
    button.classList.toggle('tab-button--active', isActive);
    button.setAttribute('aria-selected', String(isActive));
  });

  tabPanels.forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== panelId);
  });
}

function loadSettings() {
  const configPromise = appApi?.config?.get ? appApi.config.get() : Promise.resolve({ hasDiscordWebhook: false });
  configPromise.then((config) => {
    hasDiscordWebhook = Boolean(config?.hasDiscordWebhook);
    appApi.storage.local.get(['settings'], (result) => {
      const settings = result.settings || {};
      isAutoReactGloballyEnabled = settings.autoReactEnabled !== false;
      autoReactEnabledInput.checked = isAutoReactGloballyEnabled;
      discordNotificationsEnabledInput.checked = settings.discordNotificationsEnabled === undefined
        ? hasDiscordWebhook
        : settings.discordNotificationsEnabled === true;
      discordNotificationsEnabledInput.disabled = false;
      applyAutoReactAvailability();
    });
  });
}

function saveSettings() {
  isAutoReactGloballyEnabled = autoReactEnabledInput.checked;
  applyAutoReactAvailability();
  appApi.storage.local.get(['settings'], (result) => {
    const settings = {
      ...(result.settings || {}),
      autoReactEnabled: isAutoReactGloballyEnabled,
      discordNotificationsEnabled: discordNotificationsEnabledInput.checked
    };

    appApi.storage.local.set({ settings }, () => {
      const discordWarning = discordNotificationsEnabledInput.checked && !hasDiscordWebhook
        ? ' Chua tim thay DISCORD_WEBHOOK_URL.'
        : '';
      showSettingsStatus(`Đã lưu cài đặt.${discordWarning}`, false);
    });
  });
}

function validateUrl(urlString) {
  try {
    const url = new URL(urlString);
    const host = url.hostname.toLowerCase();
    const path = url.pathname.toLowerCase();
    const isFacebook = host.endsWith('facebook.com') && (path.startsWith('/messages') || path.startsWith('/t/') || path.includes('/messages/'));
    const isMessenger = host.endsWith('messenger.com');
    const isShortMessenger = host === 'm.me' || host.endsWith('.m.me');
    return isFacebook || isMessenger || isShortMessenger;
  } catch (error) {
    return false;
  }
}

function getChatLinkLabel(urlString) {
  try {
    const url = new URL(urlString);
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.hostname}${path}`;
  } catch (error) {
    return urlString;
  }
}

function getSavedChatLinkText(chatLink) {
  const label = chatLink.label || getChatLinkLabel(chatLink.url);
  const fallbackLabel = getChatLinkLabel(chatLink.url);
  return label === fallbackLabel ? label : `${label} - ${fallbackLabel}`;
}

function showChatLinkStatus(text, isError = false) {
  chatLinkModalStatus.textContent = text;
  chatLinkModalStatus.className = isError ? 'status error' : 'status';
}

function clearChatLinkStatus() {
  chatLinkModalStatus.textContent = '';
  chatLinkModalStatus.className = 'status';
}

function fillChatLinkModalForm(chatLink) {
  if (!chatLink) {
    chatLinkNameInput.value = '';
    chatLinkUrlInput.value = '';
    return;
  }

  chatLinkNameInput.value = chatLink.label || '';
  chatLinkUrlInput.value = chatLink.url;
}

function selectChatLink(url, shouldFillModal = true) {
  const selected = cachedChatLinks.find((chatLink) => chatLink.url === url);
  savedChatSelect.value = selected ? selected.url : '';
  groupChatUrlInput.value = selected ? selected.url : '';

  if (shouldFillModal) {
    fillChatLinkModalForm(selected || null);
  }
}

function renderSavedChatList() {
  savedChatList.innerHTML = '';
  savedChatCount.textContent = String(cachedChatLinks.length);

  if (!cachedChatLinks.length) {
    const empty = document.createElement('div');
    empty.className = 'saved-chat-empty';
    empty.textContent = 'Chưa có link nào. Thêm link đầu tiên ở phía trên.';
    savedChatList.appendChild(empty);
    return;
  }

  cachedChatLinks.forEach((chatLink) => {
    const item = document.createElement('div');
    item.className = 'saved-chat-item';

    const info = document.createElement('div');
    info.className = 'saved-chat-info';
    info.title = 'Bấm để chọn và sửa link này';
    info.addEventListener('click', () => {
      selectChatLink(chatLink.url);
      clearChatLinkStatus();
    });

    const title = document.createElement('span');
    title.className = 'saved-chat-title';
    title.textContent = chatLink.label || getChatLinkLabel(chatLink.url);

    const urlText = document.createElement('span');
    urlText.className = 'saved-chat-url';
    urlText.textContent = chatLink.url;

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'trash-button';
    deleteButton.textContent = '🗑';
    deleteButton.setAttribute('aria-label', `Xóa ${title.textContent}`);
    deleteButton.addEventListener('click', () => {
      deleteChatLink(chatLink.url);
    });

    info.appendChild(title);
    info.appendChild(urlText);
    item.appendChild(info);
    item.appendChild(deleteButton);
    savedChatList.appendChild(item);
  });
}

function renderSavedChatLinks() {
  const currentValue = savedChatSelect.value;
  savedChatSelect.innerHTML = '<option value="">Chọn link đã lưu</option>';

  cachedChatLinks.forEach((chatLink) => {
    const option = document.createElement('option');
    option.value = chatLink.url;
    option.textContent = getSavedChatLinkText(chatLink);
    savedChatSelect.appendChild(option);
  });

  if (cachedChatLinks.some((chatLink) => chatLink.url === currentValue)) {
    savedChatSelect.value = currentValue;
  }

  renderSavedChatList();
}

function applyDefaultChatLink() {
  if (groupChatUrlInput.value.trim() || !cachedChatLinks.length) return;
  selectChatLink(cachedChatLinks[0].url, false);
}

function loadChatLinks() {
  appApi.storage.local.get(['chatLinks'], (result) => {
    cachedChatLinks = Array.isArray(result.chatLinks) ? result.chatLinks : [];
    renderSavedChatLinks();
    applyDefaultChatLink();
    renderSchedules(cachedSchedules);
  });
}

function persistChatLinks(nextLinks, statusText, selectedUrl = '') {
  cachedChatLinks = nextLinks;
  appApi.storage.local.set({ chatLinks: cachedChatLinks }, () => {
    renderSavedChatLinks();
    if (selectedUrl) {
      selectChatLink(selectedUrl);
    } else {
      applyDefaultChatLink();
    }
    if (statusText) showChatLinkStatus(statusText, false);
  });
}

function saveCurrentChatLink() {
  const url = chatLinkUrlInput.value.trim();
  const label = chatLinkNameInput.value.trim() || getChatLinkLabel(url);
  if (!validateUrl(url)) {
    showChatLinkStatus('Link chat không hợp lệ. Hãy dùng link Facebook Messenger hoặc messenger.com.', true);
    return;
  }

  const existing = cachedChatLinks.find((chatLink) => chatLink.url === url);
  if (existing) {
    const nextLinks = cachedChatLinks.map((chatLink) => (
      chatLink.url === url ? { ...chatLink, label, updatedAt: Date.now() } : chatLink
    ));
    persistChatLinks(nextLinks, 'Đã cập nhật link chat.', url);
    return;
  }

  const nextLinks = [
    ...cachedChatLinks,
    {
      id: `chat_${Date.now()}`,
      url,
      label,
      createdAt: Date.now()
    }
  ];
  persistChatLinks(nextLinks, 'Đã lưu link chat.', url);
}

function deleteChatLink(url) {
  if (!url) {
    showChatLinkStatus('Chọn link đã lưu trước khi xóa.', true);
    return;
  }

  const nextLinks = cachedChatLinks.filter((chatLink) => chatLink.url !== url);
  if (savedChatSelect.value === url || groupChatUrlInput.value === url) {
    groupChatUrlInput.value = '';
    savedChatSelect.value = '';
  }
  if (chatLinkUrlInput.value === url) {
    fillChatLinkModalForm(null);
  }
  persistChatLinks(nextLinks, 'Đã xóa link chat.');
}

function openChatLinksModal() {
  clearChatLinkStatus();
  fillChatLinkModalForm(null);
  chatLinksModal.classList.remove('hidden');
  setTimeout(() => chatLinkNameInput.focus(), 0);
}

function closeChatLinksModal() {
  chatLinksModal.classList.add('hidden');
  clearChatLinkStatus();
}

function getFormData(sendNow = false) {
  const groupChatUrl = groupChatUrlInput.value.trim();
  const scheduleDate = scheduledAtInput.value;
  const scheduleItem = getSingleScheduleItem();
  const scheduleItems = scheduleMode === 'multiple'
    ? currentScheduleItems.map((item, index) => ({
        id: item.id || `item_${index + 1}`,
        time: item.time,
        message: item.message.trim(),
        shouldReact: isAutoReactGloballyEnabled && item.shouldReact !== false,
        autoShutdownEnabled: item.autoShutdownEnabled === true
      }))
    : [scheduleItem];
  const sortedScheduleItems = [...scheduleItems].sort((a, b) => a.time.localeCompare(b.time));
  let nextItem = sortedScheduleItems.find((item) => createScheduleTimestamp(scheduleDate, item.time) > Date.now())
    || sortedScheduleItems[0];
  let scheduledAtValue = nextItem ? createScheduleTimestamp(scheduleDate, nextItem.time) : NaN;
  const repeatDaily = repeatDailyInput.checked;
  if (!sendNow && repeatDaily && scheduledAtValue <= Date.now() && sortedScheduleItems.length) {
    const nextDate = new Date(createScheduleTimestamp(scheduleDate, sortedScheduleItems[0].time));
    nextDate.setDate(nextDate.getDate() + 1);
    scheduledAtValue = nextDate.getTime();
    nextItem = sortedScheduleItems[0];
  }
  const scheduledAt = sendNow ? Date.now() + 1000 : scheduledAtValue;
  const autoShutdownEnabled = scheduleItems.some((item) => item.autoShutdownEnabled === true);
  const autoReactEnabled = scheduleItems.some((item) => item.shouldReact !== false);
  return { groupChatUrl, scheduleMode, scheduleDate, scheduleItem, scheduleItems, scheduledAt, repeatDaily, sendNow, autoShutdownEnabled, autoReactEnabled };
}

function validateForm(data) {
  if (!validateUrl(data.groupChatUrl)) {
    return 'Chọn nơi gửi trước khi tạo lịch. Bấm + để thêm link chat nếu danh sách đang trống.';
  }
  if (!data.scheduleDate) {
    return 'Chon ngay bat dau truoc khi luu lich.';
  }
  if (data.scheduleMode === 'single') {
    if (!isValidTimeValue(data.scheduleItem.time)) {
      return 'Gio gui khong hop le. Dung dinh dang HH:MM.';
    }
    if (!data.scheduleItem.message) {
      return 'Noi dung tin nhan khong duoc de trong.';
    }
  } else {
    if (data.scheduleItems.length < 2) {
      return 'Multiple mode can toi thieu 2 item.';
    }
    const invalidItem = data.scheduleItems.find((item) => !isValidTimeValue(item.time) || !item.message);
    if (invalidItem) {
      return 'Moi item phai co gio va noi dung tin nhan.';
    }
  }
  if (!data.sendNow) {
    if (Number.isNaN(data.scheduledAt) || data.scheduledAt <= Date.now()) {
      return 'Thời gian gửi phải lớn hơn thời gian hiện tại.';
    }
  }
  return '';
}

function hasDuplicateScheduleItemTimes(items) {
  return items.some((item, index) => (
    items.findIndex((other) => other.time === item.time) !== index
  ));
}

function createHistoryScheduleItemsBlock(schedule) {
  const items = normalizeScheduleItems(schedule);
  const isMultiple = isMultipleSchedule(schedule);

  const block = document.createElement('div');
  block.className = 'history-items-block';

  const header = document.createElement('div');
  header.className = 'history-items-heading';

  const title = document.createElement('strong');
  title.textContent = isMultiple ? 'Multiple Schedule' : 'Single Schedule';

  const stats = document.createElement('span');
  stats.textContent = getScheduleItemStatsText(schedule, items);

  header.appendChild(title);
  header.appendChild(stats);
  block.appendChild(header);

  const grid = document.createElement('div');
  grid.className = 'history-item-grid';
  if (isMultiple) {
    grid.classList.add('history-item-grid--stacked');
  }

  items.forEach((scheduleItem, index) => {
    const itemCard = document.createElement('div');
    itemCard.className = `history-item-card history-item-card--${(index % 4) + 1}`;

    const itemHeader = document.createElement('div');
    itemHeader.className = 'history-item-card-header';

    const tag = document.createElement('span');
    tag.className = `history-schedule-tag history-schedule-tag--${(index % 4) + 1}`;
    tag.textContent = `Schedule #${index + 1}`;

    const react = document.createElement('span');
    react.className = scheduleItem.shouldReact === false ? 'history-react history-react--off' : 'history-react history-react--on';
    react.textContent = scheduleItem.shouldReact === false ? '❌ No React' : '✅ React';

    itemHeader.appendChild(tag);
    itemHeader.appendChild(react);
    const shutdown = document.createElement('span');
    shutdown.className = scheduleItem.autoShutdownEnabled === true ? 'history-react history-react--on' : 'history-react history-react--off';
    shutdown.textContent = scheduleItem.autoShutdownEnabled === true ? 'Shutdown' : 'No Shutdown';
    itemHeader.appendChild(shutdown);

    const time = document.createElement('div');
    time.className = 'history-item-time';
    time.textContent = scheduleItem.time || '--:--';

    const message = document.createElement('div');
    message.className = 'history-item-message';
    message.textContent = scheduleItem.message || '(empty message)';

    const status = document.createElement('div');
    status.className = 'history-item-status';
    status.textContent = `Status: ${getScheduleItemStatusLabel(scheduleItem)}`;

    if (scheduleItem.executedAt) {
      const executedAt = document.createElement('div');
      executedAt.className = 'history-item-executed-at';
      executedAt.textContent = `Sent at: ${new Date(scheduleItem.executedAt).toLocaleTimeString('vi-VN', { hour12: false })}`;
      status.appendChild(executedAt);
    }

    if (scheduleItem.error) {
      const error = document.createElement('div');
      error.className = 'history-item-error';
      error.textContent = `Error: ${scheduleItem.error}`;
      status.appendChild(error);
    }

    itemCard.appendChild(itemHeader);
    itemCard.appendChild(time);
    itemCard.appendChild(message);
    itemCard.appendChild(status);
    grid.appendChild(itemCard);
  });

  block.appendChild(grid);
  return block;
}

function createScheduleCard(schedule, nearest) {
  const item = document.createElement('div');
  item.className = 'schedule-card';
  if (nearest && nearest.id === schedule.id) {
    item.classList.add('schedule-card--nearest');
  }

  const header = document.createElement('div');
  header.className = 'card-header';

  const headerMain = document.createElement('div');
  headerMain.className = 'card-date';

  const titleText = document.createElement('strong');
  titleText.textContent = getScheduleChatName(schedule);

  const timeText = document.createElement('span');
  timeText.textContent = formatDateTime(schedule.scheduledAt);

  headerMain.appendChild(titleText);
  headerMain.appendChild(timeText);

  const badges = document.createElement('div');
  badges.className = 'card-badges';

  const repeatBadge = document.createElement('span');
  repeatBadge.className = 'badge';
  repeatBadge.textContent = schedule.repeatDaily ? 'Hằng ngày' : 'Một lần';

  const statusBadge = document.createElement('span');
  statusBadge.className = `badge status-badge status-badge--${schedule.status || 'pending'}`;
  statusBadge.textContent = getStatusLabel(schedule.status);

  const modeBadge = document.createElement('span');
  modeBadge.className = isMultipleSchedule(schedule) ? 'badge mode-badge mode-badge--multiple' : 'badge mode-badge mode-badge--single';
  modeBadge.textContent = isMultipleSchedule(schedule) ? 'Multiple Schedule' : 'Single Schedule';

  badges.appendChild(repeatBadge);
  badges.appendChild(modeBadge);
  badges.appendChild(statusBadge);
  header.appendChild(headerMain);
  header.appendChild(badges);

  const body = document.createElement('div');
  body.className = 'card-body';

  const nameRow = document.createElement('div');
  nameRow.className = 'card-line';
  nameRow.innerHTML = '<strong>Tên:</strong> ';
  const nameText = document.createElement('span');
  nameText.textContent = getScheduleChatName(schedule);
  nameRow.appendChild(nameText);

  const urlRow = document.createElement('div');
  urlRow.className = 'card-line';
  urlRow.innerHTML = '<strong>URL:</strong> ';
  const urlLink = document.createElement('a');
  urlLink.href = schedule.groupChatUrl;
  urlLink.target = '_blank';
  urlLink.rel = 'noopener noreferrer';
  urlLink.textContent = schedule.groupChatUrl;
  urlRow.appendChild(urlLink);

  const timeRow = document.createElement('div');
  timeRow.className = 'card-line';
  timeRow.innerHTML = '<strong>Thời gian:</strong> ';
  const scheduleTimeText = document.createElement('span');
  scheduleTimeText.textContent = formatDateTime(schedule.scheduledAt);
  timeRow.appendChild(scheduleTimeText);

  const itemsBlock = createHistoryScheduleItemsBlock(schedule);

  const statusRow = document.createElement('div');
  statusRow.className = 'card-line';
  statusRow.innerHTML = '<strong>Trạng thái:</strong> ';
  const statusText = document.createElement('span');
  statusText.textContent = getStatusLabel(schedule.status);
  statusRow.appendChild(statusText);

  body.appendChild(nameRow);
  body.appendChild(urlRow);
  body.appendChild(timeRow);
  body.appendChild(itemsBlock);
  body.appendChild(statusRow);

  if (schedule.lastRunAt) {
    const lastRunRow = document.createElement('div');
    lastRunRow.className = 'card-line';
    lastRunRow.innerHTML = '<strong>Lần chạy gần nhất:</strong> ';
    const lastRunText = document.createElement('span');
    lastRunText.textContent = formatDateTime(schedule.lastRunAt);
    lastRunRow.appendChild(lastRunText);
    body.appendChild(lastRunRow);
  }

  if (schedule.lastError) {
    const errorRow = document.createElement('div');
    errorRow.className = 'error';
    errorRow.textContent = `Lỗi: ${schedule.lastError}`;
    body.appendChild(errorRow);
  }

  const actions = document.createElement('div');
  actions.className = 'card-actions';

  const editButton = document.createElement('button');
  editButton.textContent = 'Sửa';
  editButton.addEventListener('click', () => startEdit(schedule));

  const deleteButton = document.createElement('button');
  deleteButton.textContent = 'Xóa';
  deleteButton.className = 'danger';
  deleteButton.addEventListener('click', () => deleteSchedule(schedule.id));

  actions.appendChild(editButton);
  actions.appendChild(deleteButton);

  item.appendChild(header);
  item.appendChild(body);
  item.appendChild(actions);
  return item;
}

function createHistoryGroup({ title, schedules, isOpen, nearest }) {
  const group = document.createElement('details');
  group.className = 'history-group';
  group.open = isOpen;

  const summary = document.createElement('summary');
  summary.className = 'history-group-summary';

  const titleText = document.createElement('span');
  titleText.textContent = `${title} (${schedules.length})`;

  const toggleText = document.createElement('span');
  toggleText.className = 'history-group-toggle';
  toggleText.textContent = 'Đóng/mở';

  summary.appendChild(titleText);
  summary.appendChild(toggleText);
  group.appendChild(summary);

  const list = document.createElement('div');
  list.className = 'history-group-list';

  if (!schedules.length) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = 'Không có bản ghi.';
    list.appendChild(empty);
  } else {
    schedules
      .sort((a, b) => getScheduleSortTime(b) - getScheduleSortTime(a))
      .forEach((schedule) => {
        list.appendChild(createScheduleCard(schedule, nearest));
      });
  }

  group.appendChild(list);
  return group;
}

function renderSchedules(schedules) {
  schedulesList.innerHTML = '';
  updateNearestSchedule(cachedSchedules);

  const selectedDate = historyDateFilterInput.value;
  const filteredSchedules = selectedDate
    ? schedules.filter((schedule) => getDateKey(schedule.scheduledAt) === selectedDate)
    : schedules;

  if (!filteredSchedules.length) {
    schedulesList.textContent = selectedDate ? 'Không có lịch gửi trong ngày đã chọn.' : 'Chưa có lịch gửi nào.';
    return;
  }

  const nearest = getNearestSchedule(cachedSchedules);
  const groups = {
    pending: [],
    completed: [],
    failed: []
  };

  filteredSchedules.forEach((schedule) => {
    groups[getHistoryGroupKey(schedule)].push(schedule);
  });

  schedulesList.appendChild(createHistoryGroup({
    title: 'Đang chờ',
    schedules: groups.pending,
    isOpen: true,
    nearest
  }));
  schedulesList.appendChild(createHistoryGroup({
    title: 'Hoàn tất',
    schedules: groups.completed,
    isOpen: false,
    nearest
  }));
  schedulesList.appendChild(createHistoryGroup({
    title: 'Thất bại',
    schedules: groups.failed,
    isOpen: false,
    nearest
  }));
}

function loadSchedules(options = {}) {
  appApi.storage.local.get(['schedules'], (result) => {
    cachedSchedules = Array.isArray(result.schedules)
      ? result.schedules.map((schedule) => ({ ...schedule, scheduleItems: normalizeScheduleItems(schedule) }))
      : [];
    if (options.detectAutoShutdown) {
      handleAutoShutdownCompletedSchedules(cachedSchedules);
    } else if (options.markCompletedAsHandled) {
      cachedSchedules.forEach((schedule) => {
        if (isMultipleSchedule(schedule)) {
          normalizeScheduleItems(schedule).forEach((item) => {
            if (item.status === 'completed') autoShutdownHandledItemIds.add(`${schedule.id}:${item.id}`);
          });
          return;
        }
        if (schedule.status === 'completed') autoShutdownHandledScheduleIds.add(schedule.id);
      });
    }
    renderSchedules(cachedSchedules);
  });
}

function postScheduleMessage(schedule) {
  return new Promise((resolve) => {
    appApi.runtime.sendMessage({ type: 'SAVE_SCHEDULE', schedule }, (response) => {
      resolve(response);
    });
  });
}

function deleteSchedule(scheduleId) {
  appApi.runtime.sendMessage({ type: 'CLEAR_SCHEDULE', scheduleId }, (response) => {
    if (response && response.success) {
      showStatus('Đã xóa lịch gửi.', false);
      loadSchedules();
      if (editingId === scheduleId) {
        resetForm();
      }
    }
  });
}

function startEdit(schedule) {
  editingId = schedule.id;
  const selected = cachedChatLinks.find((chatLink) => chatLink.url === schedule.groupChatUrl);
  if (selected) {
    selectChatLink(selected.url, false);
  } else {
    groupChatUrlInput.value = schedule.groupChatUrl;
    savedChatSelect.value = '';
  }
  scheduledAtInput.disabled = false;
  scheduledAtInput.value = formatDateInputValue(new Date(schedule.scheduledAt));
  setScheduleMode(normalizeScheduleMode(schedule));
  setSingleScheduleItem(normalizeSingleScheduleItem(schedule));
  setScheduleItems(normalizeScheduleItems(scheduleMode === 'multiple' ? schedule : { ...schedule, scheduleItems: DEFAULT_SCHEDULE_TIMES.map((time) => makeScheduleItem(time, '', true)) }));
  repeatDailyInput.checked = schedule.repeatDaily;
  syncAutoShutdownCheckboxes({ checked: false });
  cancelEditButton.classList.remove('hidden');
  showStatus('Chỉnh sửa lịch. Nhấn Hẹn giờ gửi để cập nhật.', false);
}

function resetForm() {
  editingId = null;
  form.reset();
  setDefaultScheduleDate();
  setScheduleMode('single');
  setSingleScheduleItem({ time: '09:00', message: '', shouldReact: true });
  setScheduleItems(DEFAULT_SCHEDULE_TIMES.map((time, index) => ({
    id: `item_${index + 1}`,
    time,
    message: '',
    shouldReact: true
  })));
  syncAutoShutdownCheckboxes({ checked: false });
  cancelEditButton.classList.add('hidden');
  applyDefaultChatLink();
  clearStatus();
}

async function saveSchedule(sendNow = false) {
  clearStatus();
  const data = getFormData(sendNow);
  const validationError = validateForm(data);
  if (validationError) {
    showStatus(validationError, true);
    return false;
  }

  const schedule = {
    id: editingId || `schedule_${Date.now()}`,
    groupChatUrl: data.groupChatUrl,
    chatName: getScheduleChatName({ groupChatUrl: data.groupChatUrl }),
    scheduledAt: data.scheduledAt,
    scheduleMode: data.scheduleMode,
    currentScheduleItemId: data.scheduleItems.find((item) => item.time === formatTimeValue(new Date(data.scheduledAt)))?.id
      || data.scheduleItems[0]?.id,
    repeatDaily: data.repeatDaily,
    sendNow: data.sendNow,
    autoShutdownEnabled: data.autoShutdownEnabled,
    autoReactEnabled: data.autoReactEnabled,
    status: 'pending',
    lastError: null,
    createdAt: cachedSchedules.find((item) => item.id === editingId)?.createdAt || Date.now()
  };
  if (data.scheduleMode === 'multiple') {
    schedule.scheduleItems = data.scheduleItems;
  } else {
    schedule.scheduleItem = data.scheduleItem;
  }

  const response = await postScheduleMessage(schedule);
  if (response && response.success) {
    const duplicateWarning = data.scheduleMode === 'multiple' && hasDuplicateScheduleItemTimes(data.scheduleItems)
      ? ' Co item trung gio, app se gui tung message rieng tai thoi diem do.'
      : '';
    showStatus((sendNow ? 'Đã tạo lịch gửi ngay.' : (editingId ? 'Đã cập nhật lịch.' : 'Đã lưu lịch gửi.')) + duplicateWarning, false);
    resetForm();
    loadSchedules();
    return true;
  }

  showStatus('Lưu lịch thất bại. Vui lòng thử lại.', true);
  return false;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveSchedule(false);
});

sendNowButton.addEventListener('click', async () => {
  await saveSchedule(true);
});

autoShutdownEnabledInput.addEventListener('change', () => {
  syncAutoShutdownCheckboxes(autoShutdownEnabledInput);
});

keepMachineOnButton.addEventListener('click', () => {
  console.log('[AutoShutdown] user chose keep machine on');
  closeAutoShutdownModal();
});

shutdownNowButton.addEventListener('click', () => {
  shutdownFromAutoShutdown('[AutoShutdown] user chose shutdown now');
});

savedChatSelect.addEventListener('change', () => {
  selectChatLink(savedChatSelect.value, false);
});

openChatLinksModalButton.addEventListener('click', openChatLinksModal);

closeChatLinksModalButton.addEventListener('click', closeChatLinksModal);

chatLinksModal.addEventListener('click', (event) => {
  if (event.target === chatLinksModal) {
    closeChatLinksModal();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !chatLinksModal.classList.contains('hidden')) {
    closeChatLinksModal();
  }
  if (event.key === 'Escape' && !multipleScheduleModal.classList.contains('hidden')) {
    closeMultipleScheduleModal();
  }
});

saveChatLinkButton.addEventListener('click', saveCurrentChatLink);

openMultipleScheduleModalButton.addEventListener('click', openMultipleScheduleModal);
closeMultipleScheduleModalButton.addEventListener('click', closeMultipleScheduleModal);
multipleScheduleModal.addEventListener('click', (event) => {
  if (event.target === multipleScheduleModal) closeMultipleScheduleModal();
});

addScheduleTimeButton.addEventListener('click', () => {
  currentScheduleItems = [
    ...currentScheduleItems,
    makeScheduleItem('', '', true)
  ];
  renderScheduleItems();
  updateMultipleScheduleSummary();
});

saveMultipleScheduleButton.addEventListener('click', () => {
  if (currentScheduleItems.length < 2) {
    multipleScheduleWarning.textContent = 'Multiple mode can toi thieu 2 item.';
    multipleScheduleWarning.className = 'status error';
    return;
  }
  const invalidItem = currentScheduleItems.find((item) => !isValidTimeValue(item.time) || !item.message.trim());
  if (invalidItem) {
    multipleScheduleWarning.textContent = 'Moi item phai co gio va noi dung tin nhan.';
    multipleScheduleWarning.className = 'status error';
    return;
  }
  multipleScheduleWarning.textContent = hasDuplicateScheduleItemTimes(currentScheduleItems)
    ? 'Co item trung gio. App van se gui tung message rieng tai thoi diem do.'
    : '';
  multipleScheduleWarning.className = 'status';
  setScheduleMode('multiple');
  closeMultipleScheduleModal();
});

cancelMultipleScheduleButton.addEventListener('click', () => {
  setScheduleMode('single');
  closeMultipleScheduleModal();
});

tabButtons.forEach((button) => {
  button.addEventListener('click', () => {
    setActiveTab(button.dataset.tab);
    loadSettings();
  });
});

autoReactEnabledInput.addEventListener('change', saveSettings);
discordNotificationsEnabledInput.addEventListener('change', saveSettings);

openProfileButton.addEventListener('click', () => {
  showSettingsStatus('Đang mở Chrome profile riêng...', false);
  appApi.runtime.sendMessage({ type: 'OPEN_PROFILE' }, (response) => {
    if (response && response.success) {
      showSettingsStatus('Đã mở Chrome profile riêng. Đăng nhập Messenger trong cửa sổ đó, rồi đóng Chrome sau khi xong.', false);
      return;
    }
    showSettingsStatus(`Không mở được Chrome profile: ${response?.reason || 'lỗi không xác định'}`, true);
  });
});

cancelEditButton.addEventListener('click', () => {
  resetForm();
});

historyDateFilterInput.addEventListener('change', () => {
  renderSchedules(cachedSchedules);
});

clearDateFilterButton.addEventListener('click', () => {
  historyDateFilterInput.value = '';
  renderSchedules(cachedSchedules);
});

toggleHistoryButton.addEventListener('click', () => {
  setHistoryCollapsed(!isHistoryCollapsed);
});

document.addEventListener('DOMContentLoaded', () => {
  setHistoryCollapsed(true);
  setDefaultScheduleDate();
  setScheduleMode('single');
  setSingleScheduleItem({ time: '09:00', message: '', shouldReact: true });
  setScheduleItems(DEFAULT_SCHEDULE_TIMES.map((time, index) => ({
    id: `item_${index + 1}`,
    time,
    message: '',
    shouldReact: true
  })));
  syncAutoShutdownCheckboxes({ checked: false });
  loadSchedules({ markCompletedAsHandled: true });
  loadChatLinks();
  loadSettings();
});

window.addEventListener('scheduler:update', (event) => {
  if (event.detail?.type === 'auto-shutdown-ready') {
    scheduleAutoShutdownConfirmation(event.detail.target);
    loadSchedules();
    loadChatLinks();
    loadSettings();
    return;
  }
  loadSchedules({ detectAutoShutdown: true });
  loadChatLinks();
  loadSettings();
});
