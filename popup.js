const form = document.getElementById('scheduleForm');
const groupChatUrlInput = document.getElementById('groupChatUrl');
const messageInput = document.getElementById('message');
const sendNowInput = document.getElementById('sendNow');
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

let editingId = null;
let cachedSchedules = [];
let isHistoryCollapsed = false;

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

function validateUrl(urlString) {
  try {
    const url = new URL(urlString);
    const host = url.hostname.toLowerCase();
    const path = url.pathname.toLowerCase();
    const isFacebook = host.endsWith('facebook.com') && (path.startsWith('/messages') || path.startsWith('/t/') || path.includes('/messages/'));
    const isMessenger = host.endsWith('messenger.com');
    return isFacebook || isMessenger;
  } catch (error) {
    return false;
  }
}

function getFormData() {
  const groupChatUrl = groupChatUrlInput.value.trim();
  const message = messageInput.value.trim();
  const sendNow = sendNowInput.checked;
  const scheduledAtValue = new Date(scheduledAtInput.value).getTime();
  const scheduledAt = sendNow ? Date.now() + 1000 : scheduledAtValue;
  const repeatDaily = repeatDailyInput.checked;
  return { groupChatUrl, message, scheduledAt, repeatDaily, sendNow };
}

function validateForm(data) {
  if (!validateUrl(data.groupChatUrl)) {
    return 'URL không hợp lệ. Vui lòng nhập link Facebook Messenger hoặc messenger.com.';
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

  getSortedSchedules(filteredSchedules).forEach((schedule) => {
    const item = document.createElement('div');
    item.className = 'schedule-card';
    if (nearest && nearest.id === schedule.id) {
      item.classList.add('schedule-card--nearest');
    }

    const header = document.createElement('div');
    header.className = 'card-header';

    const headerMain = document.createElement('div');
    headerMain.className = 'card-date';

    const dateText = document.createElement('strong');
    dateText.textContent = formatDateTime(schedule.scheduledAt);

    const dayText = document.createElement('span');
    dayText.textContent = formatDateOnly(schedule.scheduledAt);

    headerMain.appendChild(dateText);
    headerMain.appendChild(dayText);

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

    const urlRow = document.createElement('div');
    urlRow.className = 'card-line';
    urlRow.innerHTML = '<strong>URL:</strong> ';
    const urlText = document.createElement('span');
    urlText.textContent = schedule.groupChatUrl;
    urlRow.appendChild(urlText);

    const messageRow = document.createElement('div');
    messageRow.className = 'card-line';
    messageRow.innerHTML = '<strong>Nội dung:</strong> ';
    const messageText = document.createElement('span');
    messageText.textContent = schedule.message;
    messageRow.appendChild(messageText);

    body.appendChild(urlRow);
    body.appendChild(messageRow);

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
    schedulesList.appendChild(item);
  });
}

function loadSchedules() {
  chrome.storage.local.get(['schedules'], (result) => {
    cachedSchedules = Array.isArray(result.schedules) ? result.schedules : [];
    renderSchedules(cachedSchedules);
  });
}

function postScheduleMessage(schedule) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: 'SAVE_SCHEDULE', schedule }, (response) => {
      resolve(response);
    });
  });
}

function deleteSchedule(scheduleId) {
  chrome.runtime.sendMessage({ type: 'CLEAR_SCHEDULE', scheduleId }, (response) => {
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
  groupChatUrlInput.value = schedule.groupChatUrl;
  messageInput.value = schedule.message;
  sendNowInput.checked = false;
  scheduledAtInput.disabled = false;
  scheduledAtInput.value = new Date(schedule.scheduledAt).toISOString().slice(0, 16);
  repeatDailyInput.checked = schedule.repeatDaily;
  cancelEditButton.classList.remove('hidden');
  showStatus('Chỉnh sửa lịch. Nhấn Lưu để cập nhật.', false);
}

function resetForm() {
  editingId = null;
  form.reset();
  cancelEditButton.classList.add('hidden');
  clearStatus();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearStatus();
  const data = getFormData();
  const validationError = validateForm(data);
  if (validationError) {
    showStatus(validationError, true);
    return;
  }

  const schedule = {
    id: editingId || `schedule_${Date.now()}`,
    groupChatUrl: data.groupChatUrl,
    message: data.message,
    scheduledAt: data.scheduledAt,
    repeatDaily: data.repeatDaily,
    sendNow: data.sendNow,
    status: 'pending',
    lastError: null,
    createdAt: Date.now()
  };

  const response = await postScheduleMessage(schedule);
  if (response && response.success) {
    showStatus(editingId ? 'Đã cập nhật lịch.' : 'Đã lưu lịch gửi.', false);
    resetForm();
    loadSchedules();
  } else {
    showStatus('Lưu lịch thất bại. Vui lòng thử lại.', true);
  }
});

sendNowInput.addEventListener('change', () => {
  scheduledAtInput.disabled = sendNowInput.checked;
  if (sendNowInput.checked) {
    scheduledAtInput.removeAttribute('required');
  } else {
    scheduledAtInput.setAttribute('required', 'required');
  }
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
  loadSchedules();
});
