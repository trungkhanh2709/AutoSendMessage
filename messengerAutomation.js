const { chromium } = require('playwright');

let profileContext = null;
let profileCloseTimer = null;
let profileLaunchPromise = null;

async function launchChromeContext(profileDir) {
  const options = {
    headless: false,
    viewport: { width: 1180, height: 760 },
    args: [
      '--window-size=1180,760',
      '--no-first-run',
      '--disable-default-apps'
    ]
  };

  try {
    return await chromium.launchPersistentContext(profileDir, {
      ...options,
      channel: 'chrome'
    });
  } catch (error) {
    return chromium.launchPersistentContext(profileDir, options);
  }
}

async function getProfileContext(profileDir) {
  if (profileCloseTimer) {
    clearTimeout(profileCloseTimer);
    profileCloseTimer = null;
  }

  if (profileContext) return profileContext;
  if (profileLaunchPromise) return profileLaunchPromise;

  profileLaunchPromise = launchChromeContext(profileDir)
    .then((context) => {
      profileContext = context;
      profileContext.on('close', () => {
        profileContext = null;
      });
      return profileContext;
    })
    .finally(() => {
      profileLaunchPromise = null;
    });

  return profileLaunchPromise;
}

async function readMessengerChatName(page) {
  try {
    return await page.evaluate(() => {
      function cleanName(value) {
        return String(value || '')
          .replace(/\s+/g, ' ')
          .replace(/\s*\|\s*(Messenger|Facebook).*$/i, '')
          .replace(/^Messenger\s*-\s*/i, '')
          .trim();
      }

      const candidates = [
        'h1',
        '[role="main"] h2',
        '[role="main"] strong',
        '[aria-label*="Conversation"] h1',
        '[aria-label*="Cuộc trò chuyện"] h1'
      ];

      for (const selector of candidates) {
        const element = Array.from(document.querySelectorAll(selector)).find((node) => {
          const text = cleanName(node.innerText || node.textContent);
          return text && text.length <= 120;
        });
        if (element) return cleanName(element.innerText || element.textContent);
      }

      return cleanName(document.title);
    });
  } catch (error) {
    return '';
  }
}

async function closeProfileContext() {
  if (profileCloseTimer) {
    clearTimeout(profileCloseTimer);
    profileCloseTimer = null;
  }

  if (profileLaunchPromise) {
    await profileLaunchPromise.catch(() => {});
  }

  if (!profileContext) return;
  const context = profileContext;
  profileContext = null;
  await context.close().catch(() => {});
}

function scheduleProfileClose(delayMs) {
  if (profileCloseTimer) clearTimeout(profileCloseTimer);
  profileCloseTimer = setTimeout(() => {
    closeProfileContext();
  }, delayMs);
}

async function sendMessengerMessage({ url, message, profileDir, autoReactEnabled }) {
  const context = await getProfileContext(profileDir);
  const page = context.pages()[0] || await context.newPage();
  await page.bringToFront();
  await page.goto(url, { waitUntil: 'commit', timeout: 30000 });

  try {
    const result = await page.evaluate(async ({ text, shouldAutoReact }) => {
      function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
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

      function findDialogCloseButton() {
        const dialog = document.querySelector('[role="dialog"], [aria-modal="true"]');
        if (!dialog) return null;

        const selectors = [
          '[aria-label="Close"]',
          '[aria-label="Cancel"]',
          '[aria-label="OK"]',
          '[aria-label="Đóng"]',
          '[role="button"][aria-label*="Close"]',
          '[role="button"][aria-label*="Cancel"]',
          '[role="button"][aria-label*="OK"]',
          '[role="button"][aria-label*="Đóng"]'
        ];

        for (const selector of selectors) {
          const button = dialog.querySelector(selector);
          if (button) return button;
        }

        return Array.from(dialog.querySelectorAll('button, [role="button"]')).find((button) => {
          const label = (button.innerText || button.textContent || '').trim().toLowerCase();
          return ['ok', 'close', 'cancel', 'đóng', 'lúc khác'].includes(label);
        }) || null;
      }

      function closeBlockingDialog() {
        const button = findDialogCloseButton();
        if (!button) return false;
        button.click();
        return true;
      }

      async function waitForDialogToClose(timeoutMs = 5000) {
        const endTime = Date.now() + timeoutMs;
        while (Date.now() < endTime) {
          if (!document.querySelector('[role="dialog"], [aria-modal="true"]')) return true;
          await sleep(300);
        }
        return false;
      }

      function findMessageBox() {
        const selectors = [
          'div[contenteditable="true"][role="textbox"]',
          'div[contenteditable="true"][data-lexical-editor="true"]',
          'div[aria-label*="Viết"]',
          'div[aria-label*="Aa"]',
          'div[aria-placeholder]',
          'div[contenteditable="true"]',
          'textarea'
        ];
        for (const selector of selectors) {
          const element = Array.from(document.querySelectorAll(selector)).find((candidate) => {
            const label = `${candidate.getAttribute('aria-label') || ''} ${candidate.getAttribute('aria-placeholder') || ''}`.toLowerCase();
            const isSearchLike = /search|tìm kiếm|tìm trong cuộc trò chuyện/.test(label);
            const isVisible = candidate.offsetParent !== null || candidate.getClientRects().length > 0;
            return isVisible && !isSearchLike;
          });
          if (element) return element;
        }
        return null;
      }

      async function waitForMessageBox(timeoutMs = 18000, intervalMs = 150) {
        const endTime = Date.now() + timeoutMs;
        while (Date.now() < endTime) {
          const textbox = findMessageBox();
          if (textbox) return textbox;
          await sleep(intervalMs);
        }
        return null;
      }

      function insertMessage(textbox, value) {
        textbox.focus();

        if (textbox.isContentEditable) {
          const selection = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(textbox);
          selection.removeAllRanges();
          selection.addRange(range);

          const executed = document.execCommand('insertText', false, value);
          if (!executed) textbox.textContent = value;
        } else {
          textbox.value = value;
        }

        textbox.dispatchEvent(new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          data: null,
          inputType: 'insertReplacementText'
        }));
        textbox.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }

      function isValidSendButton(button) {
        if (!button || button.hidden || button.disabled) return false;
        const ariaLabel = (button.getAttribute('aria-label') || '').toLowerCase();
        const textContent = ((button.innerText || button.textContent) || '').toLowerCase();
        const blocked = ['voice', 'clip', 'mic', 'audio', 'record', 'like', 'heart', 'react', 'sticker', 'camera', 'emoji', 'gif', 'attachment'];
        if (blocked.some((term) => ariaLabel.includes(term) || textContent.includes(term))) return false;
        return /\b(send|gửi|enter|press enter|nhấn enter|gửi đi|gửi ngay)\b/.test(`${ariaLabel} ${textContent}`);
      }

      function findSendButton() {
        const selectors = [
          'button[aria-label="Send"]',
          'button[aria-label="Gửi"]',
          'button[aria-label*="Send"]',
          'button[aria-label*="Gửi"]',
          'button[aria-label*="Press enter"]',
          'button[aria-label*="Nhấn Enter"]',
          'div[aria-label="Send"]',
          'div[aria-label*="Send"]',
          'div[aria-label*="Gửi"]',
          '[role="button"][aria-label*="Send"]',
          '[role="button"][aria-label*="Gửi"]',
          '[role="button"][aria-label*="Press enter"]',
          '[role="button"][aria-label*="Nhấn Enter"]',
          'button[type="submit"]'
        ];

        for (const selector of selectors) {
          const button = Array.from(document.querySelectorAll(selector)).find(isValidSendButton);
          if (button) return button;
        }

        return Array.from(document.querySelectorAll('[role="button"]')).find(isValidSendButton) || null;
      }

      function createKeyboardEvent(type) {
        return new KeyboardEvent(type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          charCode: 13
        });
      }

      function clickSendButton(button, textbox) {
        if (button) {
          button.dispatchEvent(createMouseEvent('mousedown'));
          button.dispatchEvent(createMouseEvent('mouseup'));
          button.dispatchEvent(createMouseEvent('click'));
          return true;
        }

        textbox.focus();
        textbox.dispatchEvent(createKeyboardEvent('keydown'));
        textbox.dispatchEvent(createKeyboardEvent('keypress'));
        textbox.dispatchEvent(createKeyboardEvent('keyup'));
        return true;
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

      function normalizeText(value) {
        return String(value || '').replace(/\s+/g, ' ').trim();
      }

      function isOwnMessage(node) {
        const label = node.getAttribute('aria-label') || '';
        return /\bYou\b|Bạn|Báº¡n|bạn/i.test(label);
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
        const atMatch = label.match(/^At\s+(.+?)(?:,\s*(?:You|Bạn|Báº¡n|[^:]+)(?::|$)|\s+by\s+|$)/i);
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

      async function waitForSentMessage(sentText, timeoutMs = 8000) {
        const endTime = Date.now() + timeoutMs;
        const normalizedMessage = normalizeText(sentText);

        while (Date.now() < endTime) {
          const ownMatches = getMessageNodes().filter((node) => {
            if (!isOwnMessage(node)) return false;
            const labelBody = extractMessageBodyFromLabel(node.getAttribute('aria-label') || '');
            const visibleText = normalizeText(node.innerText || node.textContent || '');
            return labelBody === normalizedMessage || visibleText.includes(normalizedMessage);
          });

          if (ownMatches.length) return ownMatches[ownMatches.length - 1];
          await sleep(350);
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
              const textContent = candidate.innerText || candidate.textContent || '';
              const combined = `${label} ${textContent}`;
              if (candidate.closest('[aria-label="Messages reactions"], [role="dialog"], [aria-modal="true"]')) return false;
              if (/message reactions|click to remove|remove|gỡ|sent|message sent|show more emojis|close/i.test(combined)) return false;
              return /react|reaction|bày tỏ|cảm xúc|thả cảm xúc/i.test(combined);
            });
            if (button) return button;
          }
        }

        return null;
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

      function findLikeReactionButton() {
        const reactionMenu = findReactionMenu();
        if (!reactionMenu) return null;

        const thumbsUp = '\u{1F44D}';
        const reactionItems = Array.from(reactionMenu.querySelectorAll('[role="menuitemradio"], [role="menuitem"], [role="button"], button'));
        const normalizedLikeItem = reactionItems.find((candidate) => {
          const label = candidate.getAttribute('aria-label') || '';
          const textContent = candidate.innerText || candidate.textContent || '';
          const imageAlt = Array.from(candidate.querySelectorAll('img[alt]')).map((image) => image.getAttribute('alt')).join(' ');
          const combined = `${label} ${textContent} ${imageAlt}`;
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
          const button = Array.from(reactionMenu.querySelectorAll(selector)).find((candidate) => {
            const label = candidate.getAttribute('aria-label') || '';
            const textContent = candidate.innerText || candidate.textContent || '';
            const imageAlt = Array.from(candidate.querySelectorAll('img[alt]')).map((image) => image.getAttribute('alt')).join(' ');
            const combined = `${label} ${textContent} ${imageAlt}`;
            return /like|thumbs up|thích|👍/i.test(combined) && !/unlike|remove|gỡ/i.test(combined);
          });
          if (button) return button;
        }

        return null;
      }

      function messageHasOwnLikePill(messageNode) {
        const article = messageNode.closest('[role="article"]') || messageNode;
        const label = article.getAttribute('aria-label') || '';
        const textContent = article.innerText || article.textContent || '';
        if (/click to remove|remove reaction|gỡ cảm xúc|gỡ/i.test(`${label} ${textContent}`)) return true;

        return Array.from(article.querySelectorAll('img[alt]')).some((image) => {
          const alt = image.getAttribute('alt') || '';
          const imageLabel = `${image.getAttribute('aria-label') || ''} ${image.closest('[aria-label]')?.getAttribute('aria-label') || ''}`;
          const width = Number(image.getAttribute('width') || image.width || 0);
          const height = Number(image.getAttribute('height') || image.height || 0);
          return /^(👍|ðŸ‘)$/.test(alt) && /you|bạn|ban|của bạn/i.test(imageLabel) && width <= 32 && height <= 32;
        });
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
          if (shouldSkipAutoReactMessage(messageNode) || messageHasOwnLikePill(messageNode)) return true;

          messageNode.scrollIntoView({ block: 'center', inline: 'nearest' });
          messageNode.dispatchEvent(createMouseEvent('mouseover'));
          messageNode.dispatchEvent(createMouseEvent('mousemove'));
          await sleep(200);

          const trigger = findReactionTrigger(messageNode);
          if (!trigger) return false;

          trigger.dispatchEvent(createMouseEvent('mousedown'));
          trigger.dispatchEvent(createMouseEvent('mouseup'));
          trigger.dispatchEvent(createMouseEvent('click'));
          await sleep(350);

          if (closeMessageReactionsModal()) return true;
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
          await sleep(180);
          return true;
        } catch (error) {
          return false;
        }
      }

      function getMessageNodeKey(node) {
        return node.getAttribute('data-message-id') || node.getAttribute('aria-label') || normalizeText(node.textContent || '');
      }

      function isIncomingMessageAfterSent(node, sentAt, windowMs) {
        if (isOwnMessage(node) || shouldSkipAutoReactMessage(node)) return false;
        const timestamp = parseMessageTime(node, sentAt);
        if (!timestamp) return false;
        return timestamp >= sentAt && timestamp <= sentAt + windowMs;
      }

      function watchIncomingMessagesForAutoLike(sentAt, windowMs, reactedIds) {
        const endTime = sentAt + windowMs;
        let isScanning = false;

        const scanAndReact = async () => {
          if (Date.now() > endTime + 15000) return;
          if (isScanning) return;
          isScanning = true;

          try {
            const targets = getMessageNodes().filter((node) => {
              const key = getMessageNodeKey(node);
              if (!key || reactedIds.has(key)) return false;
              return isIncomingMessageAfterSent(node, sentAt, windowMs);
            });

            for (const target of targets) {
              const key = getMessageNodeKey(target);
              if (!key || reactedIds.has(key)) continue;
              reactedIds.add(key);
              await reactLikeToMessage(target);
            }
          } finally {
            isScanning = false;
          }
        };

        const observer = new MutationObserver(() => {
          scanAndReact();
          if (Date.now() > endTime + 15000) observer.disconnect();
        });

        observer.observe(document.body, { childList: true, subtree: true });

        const intervalId = setInterval(() => {
          scanAndReact();
          if (Date.now() > endTime + 15000) {
            clearInterval(intervalId);
            observer.disconnect();
          }
        }, 10000);
      }

      async function autoReactLikeAroundSentMessage(sentText) {
        const sentMessage = await waitForSentMessage(sentText, 8000);
        if (!sentMessage) return { reacted: 0, reason: 'Sent message not found for reaction scan' };

        const sentAt = parseMessageTime(sentMessage, Date.now()) || Date.now();
        const beforeWindowMs = 5 * 60 * 1000;
        const afterWindowMs = 5 * 60 * 1000;
        const reactedIds = new Set();
        const messages = getMessageNodes();
        const sentIndex = messages.indexOf(sentMessage);
        const beforePool = sentIndex >= 0 ? messages.slice(Math.max(0, sentIndex - 12), sentIndex) : messages.slice(-12);
        const afterPool = sentIndex >= 0 ? messages.slice(sentIndex + 1, Math.min(messages.length, sentIndex + 9)) : [];

        const beforeTargets = beforePool.filter((node) => {
          if (node === sentMessage || isOwnMessage(node) || shouldSkipAutoReactMessage(node)) return false;
          const timestamp = parseMessageTime(node, sentAt);
          if (!timestamp) return false;
          return timestamp <= sentAt && sentAt - timestamp <= beforeWindowMs;
        });
        const afterTargets = afterPool.filter((node) => {
          if (node === sentMessage || isOwnMessage(node) || shouldSkipAutoReactMessage(node)) return false;
          const timestamp = parseMessageTime(node, sentAt);
          if (!timestamp) return false;
          return timestamp >= sentAt && timestamp - sentAt <= afterWindowMs;
        });
        const targets = [...beforeTargets, ...afterTargets];

        let reacted = 0;
        for (const target of targets) {
          const key = getMessageNodeKey(target);
          if (!key || reactedIds.has(key)) continue;
          reactedIds.add(key);
          const didReact = await reactLikeToMessage(target);
          if (didReact) {
            reacted += 1;
          }
        }

        watchIncomingMessagesForAutoLike(sentAt, afterWindowMs, reactedIds);
        return { reacted };
      }

      closeBlockingDialog();
      await waitForDialogToClose();

      const textbox = await waitForMessageBox(18000, 150);

      if (!textbox) {
        return { status: 'failed', reason: 'Message box not found. Check login state and chat URL.' };
      }

      insertMessage(textbox, text);
      await sleep(120);

      const sent = clickSendButton(findSendButton(), textbox);
      if (!sent) {
        return { status: 'failed', reason: 'Send button not found or click failed.' };
      }

      await sleep(500);
      if (shouldAutoReact) {
        await autoReactLikeAroundSentMessage(text);
      }
      return { status: 'sent', autoReactEnabled: shouldAutoReact };
  }, { text: message, shouldAutoReact: autoReactEnabled });

    const chatName = await readMessengerChatName(page);

    if (result && result.status === 'sent') {
      scheduleProfileClose(autoReactEnabled ? 320000 : 3000);
    } else {
      scheduleProfileClose(5000);
    }

    return { ...result, chatName };
  } catch (error) {
    scheduleProfileClose(5000);
    throw error;
  }
}

async function openMessengerProfile({ profileDir }) {
  const context = await getProfileContext(profileDir);
  const page = context.pages()[0] || await context.newPage();
  await page.bringToFront();
  await page.goto('https://www.messenger.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  return { success: true };
}

module.exports = { sendMessengerMessage, openMessengerProfile, closeProfileContext };
