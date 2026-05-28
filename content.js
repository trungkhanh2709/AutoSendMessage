function waitForElement(selector, timeoutMs = 30000, intervalMs = 500) {
  const endTime = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const check = () => {
      const element = document.querySelector(selector);
      if (element) {
        resolve(element);
        return;
      }
      if (Date.now() >= endTime) {
        resolve(null);
        return;
      }
      setTimeout(check, intervalMs);
    };
    check();
  });
}

function waitForDialogToClose(timeoutMs = 5000) {
  const endTime = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const check = () => {
      const dialog = document.querySelector('[role="dialog"], [aria-modal="true"]');
      if (!dialog) {
        resolve(true);
        return;
      }
      if (Date.now() >= endTime) {
        resolve(false);
        return;
      }
      setTimeout(check, 300);
    };
    check();
  });
}

function sendStatusUpdate(scheduleId, status, reason) {
  if (!scheduleId) return;
  chrome.runtime.sendMessage({
    type: 'SCHEDULE_STATUS_UPDATE',
    scheduleId,
    status,
    reason
  });
}

function findDialogCloseButton() {
  const dialog = document.querySelector('[role="dialog"], [aria-modal="true"]');
  if (!dialog) return null;

  const selectors = [
    '[aria-label="Đóng"]',
    '[aria-label="Close"]',
    '[aria-label="Cancel"]',
    '[aria-label="OK"]',
    '[aria-label*="Lúc khác"]',
    '[aria-label*="OK"]',
    '[role="button"][aria-label*="Đóng"]',
    '[role="button"][aria-label*="Close"]',
    '[role="button"][aria-label*="Cancel"]',
    '[role="button"][aria-label*="OK"]'
  ];

  for (const selector of selectors) {
    const button = dialog.querySelector(selector);
    if (button) return button;
  }

  const textButtons = Array.from(dialog.querySelectorAll('button, [role="button"]'));
  for (const button of textButtons) {
    const label = (button.innerText || button.textContent || '').trim();
    if (!label) continue;
    const normalized = label.toLowerCase();
    if (normalized === 'ok' || normalized === 'lúc khác' || normalized === 'đóng' || normalized === 'close' || normalized === 'cancel') {
      return button;
    }
  }

  return null;
}

function closeBlockingDialog() {
  const button = findDialogCloseButton();
  if (!button) return false;
  try {
    button.click();
    return true;
  } catch (error) {
    return false;
  }
}

function findMessageBox() {
  const selectors = [
    'div[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"][data-lexical-editor="true"]',
    'div[aria-label*="Viết"]',
    'div[aria-placeholder]',
    'div[contenteditable="true"]',
    'textarea',
    'input[type="text"]'
  ];
  for (const selector of selectors) {
    const element = document.querySelector(selector);
    if (element) return element;
  }
  return null;
}

function insertMessage(textbox, message) {
  try {
    textbox.focus();

    if (textbox.isContentEditable) {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(textbox);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);

      const executed = document.execCommand('insertText', false, message);
      if (!executed) {
        textbox.textContent = message;
      }
    } else {
      textbox.value = message;
    }

    const inputEvent = new InputEvent('input', {
      bubbles: true,
      cancelable: true,
      data: message,
      inputType: 'insertText'
    });
    textbox.dispatchEvent(inputEvent);
    textbox.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  } catch (error) {
    return false;
  }
}

function isValidSendButton(button) {
  if (!button || button.hidden || button.disabled) return false;
  const ariaLabel = (button.getAttribute('aria-label') || '').toLowerCase();
  const text = ((button.innerText || button.textContent) || '').toLowerCase();
  const blocked = ['voice', 'clip', 'mic', 'audio', 'record', 'like', 'heart', 'react', 'sticker', 'camera', 'emoji', 'gif', 'attachment'];
  if (blocked.some((term) => ariaLabel.includes(term) || text.includes(term))) {
    return false;
  }
  const candidateText = `${ariaLabel} ${text}`;
  return /\b(send|gửi|enter|nhấn enter|press enter|gửi đi|gửi ngay)\b/.test(candidateText);
}

function findSendButton(textbox) {
  const root = document;
  const selectorGroups = [
    'button[aria-label="Send"]',
    'button[aria-label="Gửi"]',
    'button[aria-label*="Send"]',
    'button[aria-label*="Gửi"]',
    'button[aria-label*="Press enter"]',
    'button[aria-label*="Nhấn Enter"]',
    'div[aria-label="Send"]',
    'div[aria-label*="Send"]',
    'div[aria-label*="Gửi"]',
    'div[aria-label*="Press enter"]',
    'div[aria-label*="Nhấn Enter"]',
    'button[type="submit"]',
    '[role="button"][aria-label*="Send"]',
    '[role="button"][aria-label*="Gửi"]',
    '[role="button"][aria-label*="Press enter"]',
    '[role="button"][aria-label*="Nhấn Enter"]'
  ];
  for (const selector of selectorGroups) {
    const candidates = Array.from(root.querySelectorAll(selector));
    for (const candidate of candidates) {
      if (isValidSendButton(candidate)) {
        return candidate;
      }
    }
  }

  const bubbleButtons = Array.from(root.querySelectorAll('[role="button"]'));
  for (const candidate of bubbleButtons) {
    if (isValidSendButton(candidate)) {
      return candidate;
    }
  }

  return null;
}

function createKeyboardEvent(type, key, code = 'Enter') {
  return new KeyboardEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    key,
    code,
    keyCode: 13,
    which: 13,
    charCode: 13
  });
}

function createMouseEvent(type) {
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    button: 0
  });
}

function clickSendButton(button, textbox) {
  try {
    if (button) {
      button.dispatchEvent(createMouseEvent('mousedown'));
      button.dispatchEvent(createMouseEvent('mouseup'));
      button.dispatchEvent(createMouseEvent('click'));
      return true;
    }

    textbox.focus();
    textbox.dispatchEvent(createKeyboardEvent('keydown', 'Enter'));
    textbox.dispatchEvent(createKeyboardEvent('keypress', 'Enter'));
    textbox.dispatchEvent(createKeyboardEvent('keyup', 'Enter'));
    return true;
  } catch (error) {
    return false;
  }
}

async function sendMessage(scheduleId, message) {
  closeBlockingDialog();
  await waitForDialogToClose(5000);

  const textbox = await waitForElement('div[contenteditable="true"][role="textbox"]', 30000, 800)
    || await waitForElement('div[contenteditable="true"][data-lexical-editor="true"]', 30000, 800)
    || findMessageBox();

  if (!textbox) {
    return { status: 'failed', reason: 'Message box not found' };
  }

  const filled = insertMessage(textbox, message);
  if (!filled) {
    return { status: 'failed', reason: 'Failed to fill message box' };
  }

  await new Promise((resolve) => setTimeout(resolve, 250));
  sendStatusUpdate(scheduleId, 'filled');

  const sendButton = findSendButton(textbox);
  const sent = clickSendButton(sendButton, textbox);
  if (!sent) {
    return { status: 'failed', reason: 'Send button not found or click failed' };
  }

  return { status: 'sent' };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== 'AUTO_SEND_MESSAGE') return false;
  sendMessage(message.scheduleId, message.message).then((result) => {
    sendResponse(result);
  });
  return true;
});
