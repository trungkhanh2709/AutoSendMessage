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
const messageInput = document.getElementById('message');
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
const quickTimeButtons = document.querySelectorAll('.quick-time');
const tabButtons = document.querySelectorAll('.tab-button');
const tabPanels = document.querySelectorAll('.tab-panel');
const autoReactEnabledInput = document.getElementById('autoReactEnabled');
const settingsStatus = document.getElementById('settingsStatus');
const openProfileButton = document.getElementById('openProfile');
const appApi = window.messengerScheduler || window.chrome;

let editingId = null;
let cachedSchedules = [];
let cachedChatLinks = [];
let isHistoryCollapsed = true;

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

function getHistoryGroupKey(schedule) {
  if (schedule.lastError || schedule.status === 'failed' || schedule.status === 'error') return 'failed';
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
  appApi.storage.local.get(['settings'], (result) => {
    const settings = result.settings || {};
    autoReactEnabledInput.checked = settings.autoReactEnabled !== false;
  });
}

function saveSettings() {
  appApi.storage.local.get(['settings'], (result) => {
    const settings = {
      ...(result.settings || {}),
      autoReactEnabled: autoReactEnabledInput.checked
    };

    appApi.storage.local.set({ settings }, () => {
      showSettingsStatus('Đã lưu cài đặt.', false);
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
  const message = messageInput.value.trim();
  const scheduledAtValue = new Date(scheduledAtInput.value).getTime();
  const scheduledAt = sendNow ? Date.now() + 1000 : scheduledAtValue;
  const repeatDaily = repeatDailyInput.checked;
  return { groupChatUrl, message, scheduledAt, repeatDaily, sendNow };
}

function validateForm(data) {
  if (!validateUrl(data.groupChatUrl)) {
    return 'Chọn nơi gửi trước khi tạo lịch. Bấm + để thêm link chat nếu danh sách đang trống.';
  }
  if (!data.message) {
    return 'Nội dung tin nhắn không được để trống.';
  }
  if (!data.sendNow) {
    if (Number.isNaN(data.scheduledAt) || data.scheduledAt <= Date.now()) {
      return 'Thời gian gửi phải lớn hơn thời gian hiện tại.';
    }
  }
  return '';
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

  badges.appendChild(repeatBadge);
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

  const messageRow = document.createElement('div');
  messageRow.className = 'card-line';
  messageRow.innerHTML = '<strong>Nội dung:</strong> ';
  const messageText = document.createElement('span');
  messageText.textContent = schedule.message;
  messageRow.appendChild(messageText);

  const statusRow = document.createElement('div');
  statusRow.className = 'card-line';
  statusRow.innerHTML = '<strong>Trạng thái:</strong> ';
  const statusText = document.createElement('span');
  statusText.textContent = getStatusLabel(schedule.status);
  statusRow.appendChild(statusText);

  body.appendChild(nameRow);
  body.appendChild(urlRow);
  body.appendChild(timeRow);
  body.appendChild(messageRow);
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

function loadSchedules() {
  appApi.storage.local.get(['schedules'], (result) => {
    cachedSchedules = Array.isArray(result.schedules) ? result.schedules : [];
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
  messageInput.value = schedule.message;
  scheduledAtInput.disabled = false;
  scheduledAtInput.value = formatDateTimeLocalValue(new Date(schedule.scheduledAt));
  repeatDailyInput.checked = schedule.repeatDaily;
  cancelEditButton.classList.remove('hidden');
  showStatus('Chỉnh sửa lịch. Nhấn Hẹn giờ gửi để cập nhật.', false);
}

function resetForm() {
  editingId = null;
  form.reset();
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
    message: data.message,
    scheduledAt: data.scheduledAt,
    repeatDaily: data.repeatDaily,
    sendNow: data.sendNow,
    status: 'pending',
    lastError: null,
    createdAt: cachedSchedules.find((item) => item.id === editingId)?.createdAt || Date.now()
  };

  const response = await postScheduleMessage(schedule);
  if (response && response.success) {
    showStatus(sendNow ? 'Đã tạo lịch gửi ngay.' : (editingId ? 'Đã cập nhật lịch.' : 'Đã lưu lịch gửi.'), false);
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
});

saveChatLinkButton.addEventListener('click', saveCurrentChatLink);

quickTimeButtons.forEach((button) => {
  button.addEventListener('click', () => {
    setQuickTimeToday(Number(button.dataset.hour), Number(button.dataset.minute || 0));
  });
});

tabButtons.forEach((button) => {
  button.addEventListener('click', () => {
    setActiveTab(button.dataset.tab);
  });
});

autoReactEnabledInput.addEventListener('change', saveSettings);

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
  loadSchedules();
  loadChatLinks();
  loadSettings();
});

window.addEventListener('scheduler:update', () => {
  loadSchedules();
  loadChatLinks();
  loadSettings();
});
