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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function getMessageNodes() {
  const selectors = [
    '[aria-roledescription="message"][data-message-id]',
    '[aria-roledescription="message"]',
    '[data-message-id]'
  ];
  const nodes = [];
  const seen = new Set();

  selectors.forEach((selector) => {
    document.querySelectorAll(selector).forEach((node) => {
      if (seen.has(node)) return;
      seen.add(node);
      nodes.push(node);
    });
  });

  return nodes;
}

function normalizeText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

function isOwnMessage(node) {
  const label = node.getAttribute('aria-label') || '';
  return /\bYou\b|Bạn\b|báº¡n\b/i.test(label);
}

function extractMessageBodyFromLabel(label) {
  const separatorIndex = label.indexOf(': ');
  if (separatorIndex < 0) return '';
  return normalizeText(label.slice(separatorIndex + 2));
}

function shouldSkipAutoReactMessage(node) {
  const label = node.getAttribute('aria-label') || '';
  const labelBody = extractMessageBodyFromLabel(label);
  const visibleText = normalizeText(node.innerText || node.textContent || '');
  return /noted/i.test(`${labelBody} ${visibleText} ${label}`);
}

function parseMessageTime(node, fallbackTimestamp = Date.now()) {
  const label = node.getAttribute('aria-label') || '';
  const atMatch = label.match(/^At\s+(.+?)(?:,\s*(?:You|Bạn|[^:]+)(?::|$)|\s+by\s+|$)/i);
  const rawTime = atMatch ? atMatch[1].trim() : '';
  if (!rawTime) return null;

  const normalized = rawTime.replace(/\u202f/g, ' ').replace(/\s+/g, ' ');
  const direct = new Date(normalized);
  if (!Number.isNaN(direct.getTime())) return direct.getTime();

  const timeMatch = normalized.match(/(\d{1,2}):(\d{2})\s*(AM|PM|am|pm)?/);
  if (!timeMatch) return null;

  const date = new Date(fallbackTimestamp);
  let hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const meridiem = timeMatch[3] ? timeMatch[3].toLowerCase() : '';
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  date.setHours(hour, minute, 0, 0);
  return date.getTime();
}

async function waitForSentMessage(message, timeoutMs = 10000) {
  const endTime = Date.now() + timeoutMs;
  const normalizedMessage = normalizeText(message);

  while (Date.now() < endTime) {
    const ownMatches = getMessageNodes().filter((node) => {
      if (!isOwnMessage(node)) return false;
      const labelBody = extractMessageBodyFromLabel(node.getAttribute('aria-label') || '');
      const visibleText = normalizeText(node.innerText || node.textContent || '');
      return labelBody === normalizedMessage || visibleText.includes(normalizedMessage);
    });

    if (ownMatches.length) {
      return ownMatches[ownMatches.length - 1];
    }

    await sleep(500);
  }

  return null;
}

function findReactionTrigger(messageNode) {
  const article = messageNode.closest('[role="article"]') || messageNode;
  const rowScopes = [];
  let parent = article.parentElement;
  for (let i = 0; parent && i < 4; i += 1) {
    rowScopes.push(parent);
    parent = parent.parentElement;
  }

  const scopes = [article, messageNode, ...rowScopes];
  const selectors = [
    '[role="button"][aria-label*="React"]',
    '[role="button"][aria-label*="react"]',
    '[role="button"][aria-label*="Reaction"]',
    '[role="button"][aria-label*="reaction"]',
    '[role="button"][aria-label*="Bày tỏ"]',
    '[role="button"][aria-label*="Cảm xúc"]',
    '[role="button"][aria-label*="Thả cảm xúc"]'
  ];
  const seen = new Set();

  for (const scope of scopes) {
    for (const selector of selectors) {
      const candidates = Array.from(scope.querySelectorAll(selector)).filter((candidate) => {
        if (seen.has(candidate)) return false;
        seen.add(candidate);
        return true;
      });
      const button = candidates.find((candidate) => {
        const label = candidate.getAttribute('aria-label') || '';
        const text = candidate.innerText || candidate.textContent || '';
        const combined = `${label} ${text}`;
        if (candidate.closest('[aria-label="Messages reactions"], [role="dialog"], [aria-modal="true"]')) {
          return false;
        }
        if (/message reactions|click to remove|remove|gỡ|sent|message sent|show more emojis|close/i.test(combined)) {
          return false;
        }
        return /react|reaction|bày tỏ|cảm xúc|thả cảm xúc/i.test(combined);
      });
      if (button) return button;
    }
  }

  return null;
}

function findLikeReactionButton() {
  const reactionMenu = findReactionMenu();
  if (!reactionMenu) return null;

  const thumbsUp = '\u{1F44D}';
  const reactionItems = Array.from(reactionMenu.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="button"], button'));
  const normalizedLikeItem = reactionItems.find((candidate) => {
    const label = candidate.getAttribute('aria-label') || '';
    const text = candidate.innerText || candidate.textContent || '';
    const imageAlt = Array.from(candidate.querySelectorAll('img[alt]')).map((image) => image.getAttribute('alt')).join(' ');
    const combined = `${label} ${text} ${imageAlt}`;
    const searchable = combined.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return (combined.includes(thumbsUp) || /like|thumbs up|thich/.test(searchable)) && !/\b(?:unlike|remove|go)\b/.test(searchable);
  });
  if (normalizedLikeItem) return normalizedLikeItem;

  const thumbsUpImage = reactionMenu.querySelector('img[alt="👍"]');
  const thumbsUpItem = thumbsUpImage && thumbsUpImage.closest('[role="menuitemradio"], [role="menuitem"], [role="button"]');
  if (thumbsUpItem) return thumbsUpItem;

  const selectors = [
    '[role="menuitemradio"]',
    '[role="menuitem"]',
    '[aria-label*="Like"]',
    '[aria-label*="Thumbs up"]',
    '[aria-label*="thumbs up"]',
    '[aria-label*="Thích"]',
    '[aria-label*="👍"]',
    '[role="button"]'
  ];

  for (const selector of selectors) {
    const candidates = Array.from(reactionMenu.querySelectorAll(selector));
    const button = candidates.find((candidate) => {
      const label = candidate.getAttribute('aria-label') || '';
      const text = candidate.innerText || candidate.textContent || '';
      const imageAlt = Array.from(candidate.querySelectorAll('img[alt]')).map((image) => image.getAttribute('alt')).join(' ');
      const combined = `${label} ${text} ${imageAlt}`;
      return /like|thumbs up|thích|👍/i.test(combined) && !/unlike|remove|gỡ/i.test(combined);
    });
    if (button) return button;
  }

  return null;
}

function messageHasReactionPill(messageNode) {
  const article = messageNode.closest('[role="article"]') || messageNode;
  const label = article.getAttribute('aria-label') || '';
  const text = article.innerText || article.textContent || '';
  if (/message reactions|click to remove|gỡ|remove reaction/i.test(`${label} ${text}`)) {
    return true;
  }

  const reactionImages = Array.from(article.querySelectorAll('img[alt]')).filter((image) => {
    const alt = image.getAttribute('alt') || '';
    const width = Number(image.getAttribute('width') || image.width || 0);
    const height = Number(image.getAttribute('height') || image.height || 0);
    return /^(❤|😆|😮|😢|😡|👍|👎|🔥|🤣|😍)$/.test(alt) && width <= 32 && height <= 32;
  });

  return reactionImages.length > 0;
}

function findReactionMenu() {
  const labeledMenu = document.querySelector('[aria-label="Messages reactions"][role="menu"], [role="menu"][aria-label*="reaction"], [role="menu"][aria-label*="Reaction"]');
  if (labeledMenu) return labeledMenu;

  const reactionAltPattern = /^(?:\u2764|\u{1F606}|\u{1F62E}|\u{1F622}|\u{1F621}|\u{1F44D}|\u{1F44E}|\u{1F525}|\u{1F923}|\u{1F60D})$/u;
  return Array.from(document.querySelectorAll('[role="menu"]')).find((menu) => {
    const rect = menu.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    if (!menu.querySelector('[role="menuitemradio"], [role="menuitem"], [role="button"], button')) return false;
    return Array.from(menu.querySelectorAll('img[alt]')).some((image) => reactionAltPattern.test(image.getAttribute('alt') || ''));
  }) || null;
}

function closeReactionMenu() {
  document.dispatchEvent(new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    composed: true,
    key: 'Escape',
    code: 'Escape',
    keyCode: 27,
    which: 27
  }));
}

function closeMessageReactionsModal() {
  const title = Array.from(document.querySelectorAll('h1, h2, [role="heading"]'))
    .find((node) => /message reactions/i.test(node.textContent || ''));
  if (!title) return false;

  const modal = title.closest('[aria-hidden="false"], [role="dialog"], [aria-modal="true"]') || title.parentElement;
  const closeButton = modal && modal.querySelector('[aria-label="Close"][role="button"], [aria-label="Đóng"][role="button"]');
  if (!closeButton) return false;

  closeButton.dispatchEvent(createMouseEvent('mousedown'));
  closeButton.dispatchEvent(createMouseEvent('mouseup'));
  closeButton.dispatchEvent(createMouseEvent('click'));
  return true;
}

async function reactLikeToMessage(messageNode) {
  try {
    closeMessageReactionsModal();

    if (shouldSkipAutoReactMessage(messageNode)) {
      return true;
    }

    if (messageHasReactionPill(messageNode)) {
      return true;
    }

    messageNode.scrollIntoView({ block: 'center', inline: 'nearest' });
    messageNode.dispatchEvent(createMouseEvent('mouseover'));
    messageNode.dispatchEvent(createMouseEvent('mousemove'));
    await sleep(250);

    const trigger = findReactionTrigger(messageNode);
    if (!trigger) return false;

    trigger.dispatchEvent(createMouseEvent('mousedown'));
    trigger.dispatchEvent(createMouseEvent('mouseup'));
    trigger.dispatchEvent(createMouseEvent('click'));
    await sleep(500);

    if (closeMessageReactionsModal()) {
      return true;
    }

    const likeButton = findLikeReactionButton();
    if (!likeButton) return false;

    likeButton.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true, pointerType: 'mouse' }));
    likeButton.dispatchEvent(createMouseEvent('mousedown'));
    likeButton.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true, pointerType: 'mouse' }));
    likeButton.dispatchEvent(createMouseEvent('mouseup'));
    likeButton.dispatchEvent(createMouseEvent('click'));
    if (typeof likeButton.click === 'function') {
      likeButton.click();
    }
    await sleep(250);
    return true;
  } catch (error) {
    return false;
  }
}

async function autoReactLikeAroundSentMessage(scheduleId, message) {
  const sentMessage = await waitForSentMessage(message, 10000);
  if (!sentMessage) return { reacted: 0, reason: 'Sent message not found for reaction scan' };

  const sentAt = parseMessageTime(sentMessage, Date.now()) || Date.now();
  const windowMs = 5 * 60 * 1000;
  const reactedIds = new Set();
  const messages = getMessageNodes();
  const sentIndex = messages.indexOf(sentMessage);
  const scanPool = sentIndex >= 0
    ? messages.slice(Math.max(0, sentIndex - 8), Math.min(messages.length, sentIndex + 9))
    : messages;

  const targets = scanPool.filter((node) => {
    if (node === sentMessage) return false;
    if (isOwnMessage(node)) return false;
    if (shouldSkipAutoReactMessage(node)) return false;
    const timestamp = parseMessageTime(node, sentAt);
    if (!timestamp) return false;
    return Math.abs(timestamp - sentAt) <= windowMs;
  });

  let reacted = 0;
  for (const target of targets) {
    const didReact = await reactLikeToMessage(target);
    if (didReact) {
      reacted += 1;
      reactedIds.add(getMessageNodeKey(target));
    }
  }

  watchIncomingMessagesForAutoLike(sentAt, windowMs, reactedIds);
  return { reacted };
}

function getMessageNodeKey(node) {
  return node.getAttribute('data-message-id') || node.getAttribute('aria-label') || normalizeText(node.textContent || '');
}

function getAutoReactEnabled() {
  return new Promise((resolve) => {
    chrome.storage.local.get(['settings'], (result) => {
      const settings = result.settings || {};
      resolve(settings.autoReactEnabled !== false);
    });
  });
}

function isIncomingMessageAfterSent(node, sentAt, windowMs) {
  if (isOwnMessage(node)) return false;
  if (shouldSkipAutoReactMessage(node)) return false;
  const timestamp = parseMessageTime(node, sentAt);
  if (!timestamp) return false;
  return timestamp >= sentAt && timestamp <= sentAt + windowMs;
}

function watchIncomingMessagesForAutoLike(sentAt, windowMs, reactedIds) {
  const endTime = sentAt + windowMs;
  const scanAndReact = async () => {
    const now = Date.now();
    if (now > endTime + 15000) return;

    const targets = getMessageNodes().filter((node) => {
      const key = getMessageNodeKey(node);
      if (!key || reactedIds.has(key)) return false;
      return isIncomingMessageAfterSent(node, sentAt, windowMs);
    });

    for (const target of targets) {
      const didReact = await reactLikeToMessage(target);
      if (didReact) {
        reactedIds.add(getMessageNodeKey(target));
      }
    }
  };

  const observer = new MutationObserver(() => {
    scanAndReact();
    if (Date.now() > endTime + 15000) {
      observer.disconnect();
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true
  });

  const intervalId = setInterval(() => {
    scanAndReact();
    if (Date.now() > endTime + 15000) {
      clearInterval(intervalId);
      observer.disconnect();
    }
  }, 10000);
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

  await sleep(1200);
  if (await getAutoReactEnabled()) {
    autoReactLikeAroundSentMessage(scheduleId, message);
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
