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

      function isVisibleElement(element) {
        if (!element) return false;
        const rect = element.getBoundingClientRect();
        const style = window.getComputedStyle(element);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      }

      function getElementSearchText(element) {
        if (!element) return '';
        const imageAlt = Array.from(element.querySelectorAll?.('img[alt]') || [])
          .map((image) => image.getAttribute('alt'))
          .join(' ');
        return normalizeSearchText([
          element.getAttribute?.('aria-label') || '',
          element.getAttribute?.('title') || '',
          element.innerText || element.textContent || '',
          imageAlt
        ].join(' '));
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
          '[data-message-id][aria-label]',
          '[aria-roledescription="message"][data-message-id]',
          '[aria-roledescription="tin nhắn"][data-message-id]',
          '[aria-roledescription="message"]',
          '[aria-roledescription="tin nhắn"]',
          '[data-message-id]'
        ];
        const nodes = [];
        const seen = new Set();
        const roots = Array.from(document.querySelectorAll('[role="log"]'));
        if (!roots.length) roots.push(document);

        roots.forEach((root) => {
          selectors.forEach((selector) => {
            root.querySelectorAll(selector).forEach((node) => {
              const key = node.getAttribute('data-message-id') || node.getAttribute('aria-label') || '';
              if (!key || seen.has(key)) return;
              if (!node.getAttribute('aria-label')) return;
              if (!isVisibleElement(node.closest('[role="article"]') || node)) return;
              seen.add(key);
              nodes.push(node);
            });
          });
        });

        return nodes.sort((a, b) => {
          const aRect = (a.closest('[role="article"]') || a).getBoundingClientRect();
          const bRect = (b.closest('[role="article"]') || b).getBoundingClientRect();
          if (aRect.top !== bRect.top) return aRect.top - bRect.top;
          return aRect.left - bRect.left;
        });
      }

      function normalizeText(value) {
        return String(value || '').replace(/\s+/g, ' ').trim();
      }

      function normalizeSearchText(value) {
        return normalizeText(value)
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
      }

      function isOwnMessage(node) {
        const label = normalizeSearchText(node.getAttribute('aria-label') || '');
        return /\byou\b|\bban\b|sent by you|message from you/.test(label);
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
        const source = rawTime || label;

        const normalized = source.replace(/\u202f/g, ' ').replace(/\s+/g, ' ');
        const direct = new Date(normalized);
        if (!Number.isNaN(direct.getTime())) return direct.getTime();

        const timeMatch = normalized.match(/\b(\d{1,2}):(\d{2})\s*(AM|PM|am|pm|SA|CH|sa|ch)?\b/);
        if (!timeMatch) return null;

        const date = new Date(fallbackTimestamp);
        let hour = Number(timeMatch[1]);
        const minute = Number(timeMatch[2]);
        const meridiem = timeMatch[3] ? timeMatch[3].toLowerCase() : '';
        if ((meridiem === 'pm' || meridiem === 'ch') && hour < 12) hour += 12;
        if ((meridiem === 'am' || meridiem === 'sa') && hour === 12) hour = 0;
        date.setHours(hour, minute, 0, 0);
        return date.getTime();
      }

      function parseMessageTimeFromAriaLabel(ariaLabel, scheduledSentAt) {
        const searchable = normalizeSearchText(ariaLabel);
        const timeMatch = searchable.match(/\bluc\s+(\d{1,2}):(\d{2})\b/) || searchable.match(/\b(\d{1,2}):(\d{2})\b/);
        if (!timeMatch) return null;

        const scheduledDate = new Date(scheduledSentAt);
        const messageDate = new Date(scheduledSentAt);
        messageDate.setHours(Number(timeMatch[1]), Number(timeMatch[2]), 0, 0);

        if (messageDate.getTime() - scheduledDate.getTime() > 12 * 60 * 60 * 1000) {
          messageDate.setDate(messageDate.getDate() - 1);
        } else if (scheduledDate.getTime() - messageDate.getTime() > 12 * 60 * 60 * 1000) {
          messageDate.setDate(messageDate.getDate() + 1);
        }

        return messageDate.getTime();
      }

      function getMessageSenderFromAriaLabel(ariaLabel) {
        const searchable = normalizeSearchText(ariaLabel);
        const sentByMatch = searchable.match(/tin nhan do\s+(.+?)\s+gui\s+luc/);
        if (sentByMatch) return normalizeText(sentByMatch[1]);

        const timePrefixMatch = searchable.match(/\bluc\s+\d{1,2}:\d{2},\s*([^:]+):/);
        if (timePrefixMatch) return normalizeText(timePrefixMatch[1]);

        const englishMatch = searchable.match(/^at\s+.+?,\s*([^:]+):/);
        if (englishMatch) return normalizeText(englishMatch[1]);

        return '';
      }

      function getAutoReactMessageMeta(node, scheduledSentAt, windowStart, windowEnd) {
        const id = node.getAttribute('data-message-id') || '';
        const ariaLabel = node.getAttribute('aria-label') || '';
        const searchable = normalizeSearchText(ariaLabel);
        const sender = getMessageSenderFromAriaLabel(ariaLabel);
        const messageTime = parseMessageTimeFromAriaLabel(ariaLabel, scheduledSentAt);
        const isMine = /\bban\s*:/.test(searchable)
          || /tin nhan do ban\b/.test(searchable)
          || /\byou\s*:/.test(searchable)
          || /sent by you|message from you/.test(searchable);
        const alreadyReacted = messageHasOwnLikePill(node) || messageHasAnyReactionPill(node);
        const inWindow = Boolean(messageTime && messageTime >= windowStart && messageTime <= windowEnd);

        return {
          id,
          ariaLabel,
          sender,
          messageTime,
          isMine,
          inWindow,
          alreadyReacted
        };
      }

      function logAutoReactMessage(meta) {
        console.log("[AutoReact] message", {
          id: meta.id,
          ariaLabel: meta.ariaLabel,
          sender: meta.sender,
          messageTime: meta.messageTime ? new Date(meta.messageTime) : null,
          isMine: meta.isMine,
          inWindow: meta.inWindow,
          alreadyReacted: meta.alreadyReacted
        });
      }

      function getAutoReactSkipReason(meta, node) {
        if (!meta.id) return 'missing data-message-id';
        if (!meta.ariaLabel) return 'missing aria-label';
        if (!meta.messageTime) return 'missing message time';
        if (meta.isMine) return 'own message';
        if (!meta.inWindow) return 'outside window';
        if (meta.alreadyReacted) return 'already reacted';
        if (shouldSkipAutoReactMessage(node)) return 'skip keyword';
        return '';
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
          '[role="button"][aria-label*="Thả cảm xúc"]',
          '[aria-label*="React"]',
          '[aria-label*="Reaction"]',
          '[aria-label*="Bày tỏ"]',
          '[aria-label*="Cảm xúc"]',
          'button',
          '[role="button"]',
          '[tabindex="0"]'
        ];
        const seen = new Set();

        function isReactionTriggerCandidate(candidate) {
          if (!isVisibleElement(candidate)) return false;
          if (candidate.closest('[aria-label="Messages reactions"]')) return false;
          const searchable = getElementSearchText(candidate);
          if (/message reactions|click to remove|remove|go cam xuc|\bgo\b|sent|message sent|show more emojis|close|dong/.test(searchable)) {
            return false;
          }
          return /react|reaction|add reaction|bay to|cam xuc|tha cam xuc/.test(searchable);
        }

        for (const scope of scopes) {
          for (const selector of selectors) {
            const candidates = Array.from(scope.querySelectorAll(selector)).filter((candidate) => {
              if (seen.has(candidate)) return false;
              seen.add(candidate);
              return true;
            });
            const button = candidates.find(isReactionTriggerCandidate);
            if (button) return button;
          }
        }

        return null;
      }

      function findReactionMenu() {
        const labeledMenu = document.querySelector('[aria-label="Messages reactions"][role="menu"], [role="menu"][aria-label*="reaction"], [role="menu"][aria-label*="Reaction"], [role="menu"][aria-label*="Cảm xúc"], [role="dialog"][aria-label*="reaction"], [role="dialog"][aria-label*="Cảm xúc"]');
        if (labeledMenu) return labeledMenu;

        const reactionAltPattern = /^(?:\u2764|\u{1F606}|\u{1F62E}|\u{1F622}|\u{1F621}|\u{1F44D}|\u{1F44E}|\u{1F525}|\u{1F923}|\u{1F60D})$/u;
        return Array.from(document.querySelectorAll('[role="menu"], [role="dialog"], [aria-label*="reaction"], [aria-label*="Reaction"], [aria-label*="Cảm xúc"]')).find((menu) => {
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
          const searchable = normalizeSearchText(combined);
          return (combined.includes(thumbsUp) || /like|thumbs up|thich/.test(searchable)) && !/(?:unlike|remove|go cam xuc|\bgo\b)/.test(searchable);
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
            const searchable = normalizeSearchText(combined);
            return (combined.includes(thumbsUp) || /like|thumbs up|thich/.test(searchable)) && !/unlike|remove|go cam xuc|\bgo\b/.test(searchable);
          });
          if (button) return button;
        }

        return null;
      }

      function isExistingOwnLikeReactionButton(button) {
        if (!button) return false;
        const searchable = getElementSearchText(button);
        const stateText = normalizeSearchText([
          button.getAttribute('aria-checked') || '',
          button.getAttribute('aria-pressed') || '',
          button.getAttribute('aria-selected') || '',
          button.getAttribute('data-checked') || ''
        ].join(' '));
        return (
          /true|checked|selected|pressed/.test(stateText) ||
          /unlike|remove reaction|click to remove|go cam xuc|\bgo\b/.test(searchable)
        );
      }

      function messageHasOwnLikePill(messageNode) {
        const article = messageNode.closest('[role="article"]') || messageNode;
        const searchable = getElementSearchText(article);
        if (/click to remove|remove reaction|go cam xuc|\bgo\b/.test(searchable)) return true;

        return Array.from(article.querySelectorAll('img[alt]')).some((image) => {
          const alt = image.getAttribute('alt') || '';
          const imageLabel = normalizeSearchText(`${image.getAttribute('aria-label') || ''} ${image.closest('[aria-label]')?.getAttribute('aria-label') || ''}`);
          const width = Number(image.getAttribute('width') || image.width || 0);
          const height = Number(image.getAttribute('height') || image.height || 0);
          return alt === '\u{1F44D}' && /you|ban|cua ban/.test(imageLabel) && width <= 32 && height <= 32;
        });
      }

      function messageHasAnyReactionPill(messageNode) {
        const article = messageNode.closest('[role="article"]') || messageNode;
        const thumbsUp = '\u{1F44D}';
        return Array.from(article.querySelectorAll('[aria-label], img[alt]')).some((node) => {
          const label = normalizeSearchText(node.getAttribute('aria-label') || '');
          const alt = node.getAttribute('alt') || '';
          const width = Number(node.getAttribute('width') || node.width || 0);
          const height = Number(node.getAttribute('height') || node.height || 0);
          return (/cam xuc|reaction/.test(label) && /thumb|like|thich|cam xuc/.test(label))
            || (alt === thumbsUp && width <= 32 && height <= 32);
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
          messageNode.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, cancelable: true, composed: true, pointerType: 'mouse' }));
          messageNode.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true, cancelable: true, composed: true, pointerType: 'mouse' }));
          messageNode.dispatchEvent(createMouseEvent('mouseover'));
          messageNode.dispatchEvent(createMouseEvent('mouseenter'));
          messageNode.dispatchEvent(createMouseEvent('mousemove'));
          await sleep(450);

          const trigger = findReactionTrigger(messageNode);
          if (!trigger) return false;

          trigger.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, cancelable: true, composed: true, pointerType: 'mouse' }));
          trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true, pointerType: 'mouse' }));
          trigger.dispatchEvent(createMouseEvent('mousedown'));
          trigger.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, composed: true, pointerType: 'mouse' }));
          trigger.dispatchEvent(createMouseEvent('mouseup'));
          trigger.dispatchEvent(createMouseEvent('click'));
          if (typeof trigger.click === 'function') {
            trigger.click();
          }
          await sleep(650);

          if (closeMessageReactionsModal()) return true;
          const likeButton = findLikeReactionButton();
          if (!likeButton) return false;
          if (isExistingOwnLikeReactionButton(likeButton) || messageHasOwnLikePill(messageNode)) return true;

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

      async function waitForMessengerRender() {
        await sleep(1000);
      }

      async function runBackfillReact(scheduledSentAt, reactedIds = new Set()) {
        const windowMs = 5 * 60 * 1000;
        const scheduledTime = scheduledSentAt instanceof Date ? scheduledSentAt.getTime() : Number(scheduledSentAt) || Date.now();
        const windowStart = scheduledTime - windowMs;
        let reacted = 0;
        let failed = 0;

        console.log("[AutoReact] backfill started");
        const messages = getMessageNodes();
        console.log("[AutoReact] found messages", messages.length);

        for (const node of messages) {
          const meta = getAutoReactMessageMeta(node, scheduledTime, windowStart, scheduledTime);
          logAutoReactMessage(meta);
          if (meta.id && (!meta.messageTime || meta.messageTime <= scheduledTime)) reactedIds.add(meta.id);

          const reason = getAutoReactSkipReason(meta, node);
          if (reason) {
            console.log("[AutoReact] skipped", reason);
            continue;
          }

          console.log("[AutoReact] backfill react target", meta.id);
          const didReact = await reactLikeToMessage(node);
          if (didReact) {
            reacted += 1;
          } else {
            failed += 1;
          }
        }

        console.log("[AutoReact] backfill finished");
        return { reacted, failed };
      }

      function logLiveMessage(meta) {
        console.log("[AutoReact] live message detected", {
          id: meta.id,
          ariaLabel: meta.ariaLabel,
          messageTime: meta.messageTime ? new Date(meta.messageTime) : null,
          isMine: meta.isMine,
          alreadyReacted: meta.alreadyReacted
        });
      }

      function startLiveReactObserver(scheduledSentAt, reactedIds = new Set()) {
        const scheduledTime = scheduledSentAt instanceof Date ? scheduledSentAt.getTime() : Number(scheduledSentAt) || Date.now();
        const liveWindowStart = new Date(scheduledTime);
        liveWindowStart.setSeconds(0, 0);
        let isScanning = false;
        console.log("[AutoReact] live observer started");

        const scanAndReact = async () => {
          if (isScanning) return;
          isScanning = true;

          try {
            const messages = getMessageNodes();
            for (const node of messages) {
              const meta = getAutoReactMessageMeta(node, scheduledTime, liveWindowStart.getTime(), Number.POSITIVE_INFINITY);
              if (!meta.id || reactedIds.has(meta.id)) continue;
              logLiveMessage(meta);

              const reason = getAutoReactSkipReason(meta, node);
              if (reason) {
                console.log("[AutoReact] live skipped", reason);
                if (reason !== 'missing message time') reactedIds.add(meta.id);
                continue;
              }

              console.log("[AutoReact] live react target", meta.id);
              reactedIds.add(meta.id);
              const didReact = await reactLikeToMessage(node);
              if (!didReact) reactedIds.delete(meta.id);
            }
          } finally {
            isScanning = false;
          }
        };

        const observer = new MutationObserver(() => {
          scanAndReact();
        });

        observer.observe(document.body, { childList: true, subtree: true });
        scanAndReact();
        setInterval(scanAndReact, 10000);
        return observer;
      }

      async function autoReactLikeAroundSentMessage(sentText, scheduledSentAt = Date.now()) {
        const scheduledTime = Number(scheduledSentAt) || Date.now();
        const reactedIds = new Set();
        console.log("[AutoReact] scheduledSentAt", new Date(scheduledTime));
        await waitForMessengerRender();
        const result = await runBackfillReact(scheduledTime, reactedIds);
        startLiveReactObserver(scheduledTime, reactedIds);
        return result;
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
      const scheduledSentAt = Date.now();

      await sleep(500);
      let autoReactResult = null;
      if (shouldAutoReact) {
        autoReactResult = await autoReactLikeAroundSentMessage(text, scheduledSentAt);
      }
      return {
        status: 'sent',
        autoReactEnabled: shouldAutoReact,
        autoReactError: autoReactResult && autoReactResult.failed > 0
          ? `Auto react failed for ${autoReactResult.failed} message(s).`
          : null
      };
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
