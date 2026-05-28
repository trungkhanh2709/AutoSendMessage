const form = document.getElementById('scheduleForm');
const groupChatUrlInput = document.getElementById('groupChatUrl');
const messageInput = document.getElementById('message');
const sendNowInput = document.getElementById('sendNow');
const scheduledAtInput = document.getElementById('scheduledAt');
const repeatDailyInput = document.getElementById('repeatDaily');
const statusMessage = document.getElementById('statusMessage');
const schedulesList = document.getElementById('schedulesList');
const cancelEditButton = document.getElementById('cancelEdit');

let editingId = null;

function formatDateTime(timestamp) {
  const date = new Date(timestamp);
  return date.toLocaleString('vi-VN', { hour12: false });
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
  if (!schedules.length) {
    schedulesList.textContent = 'Chưa có lịch gửi nào.';
    return;
  }

  schedules.sort((a, b) => a.scheduledAt - b.scheduledAt).forEach((schedule) => {
    const item = document.createElement('div');
    item.className = 'schedule-card';

    const header = document.createElement('div');
    header.className = 'card-header';
    header.innerHTML = `<strong>${formatDateTime(schedule.scheduledAt)}</strong> <span>${schedule.repeatDaily ? 'Hàng ngày' : 'Một lần'}</span>`;

    const body = document.createElement('div');
    body.className = 'card-body';
    body.innerHTML = `
      <div><strong>URL:</strong> ${schedule.groupChatUrl}</div>
      <div><strong>Nội dung:</strong> ${schedule.message}</div>
      <div><strong>Trạng thái:</strong> ${schedule.status || 'pending'}</div>
      ${schedule.lastError ? `<div class="error"><strong>Lỗi:</strong> ${schedule.lastError}</div>` : ''}
    `;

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
    const schedules = Array.isArray(result.schedules) ? result.schedules : [];
    renderSchedules(schedules);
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

document.addEventListener('DOMContentLoaded', () => {
  loadSchedules();
});
