function hasDiscordWebhook() {
  return Boolean(process.env.DISCORD_WEBHOOK_URL);
}

function normalizeError(error) {
  if (!error) return '';
  return error.message || String(error);
}

function stringifyMessage(value) {
  return String(value || '').trim();
}

function truncate(value, maxLength) {
  const text = String(value || '');
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 3)}...`;
}

function field(name, value, inline = true) {
  return {
    name,
    value: truncate(value || '-', 1024),
    inline
  };
}

function codeBlock(value) {
  return `\`\`\`\n${truncate(value || '-', 900)}\n\`\`\``;
}

function createEmbed({ title, description, color, fields = [] }) {
  return {
    title,
    description,
    color,
    fields,
    timestamp: new Date().toISOString(),
    footer: {
      text: 'Messenger Scheduler'
    }
  };
}

async function postDiscordPayload(payload) {
  const webhookUrl = process.env.DISCORD_WEBHOOK_URL;
  if (!webhookUrl) return { skipped: true, reason: 'Missing DISCORD_WEBHOOK_URL' };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: controller.signal,
    body: JSON.stringify(payload)
  }).finally(() => clearTimeout(timeout));

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Discord webhook failed with ${response.status}${body ? `: ${body}` : ''}`);
  }

  return { success: true };
}

async function sendDiscordNotification(message) {
  try {
    return await postDiscordPayload({
      content: truncate(message, 1900)
    });
  } catch (err) {
    console.error('[DiscordNotifier] Failed:', err);
    return { success: false, reason: normalizeError(err) };
  }
}

async function sendDiscordEmbed(embed) {
  try {
    return await postDiscordPayload({
      embeds: [embed]
    });
  } catch (err) {
    console.error('[DiscordNotifier] Failed:', err);
    return { success: false, reason: normalizeError(err) };
  }
}

function getTarget(payload = {}) {
  return payload.recipientName || 'Messenger';
}

function getScheduleLabel(payload = {}) {
  return `#${payload.scheduleIndex || 1}`;
}

function notifyScheduleStarted(payload = {}) {
  const mode = payload.scheduleMode === 'multiple' ? 'Multiple Schedule' : 'Single Schedule';
  const total = payload.totalMessages || payload.total || 1;
  return sendDiscordEmbed(createEmbed({
    title: 'Schedule started',
    description: 'A scheduled Messenger job is now running.',
    color: 0x5865f2,
    fields: [
      field('Target', getTarget(payload)),
      field('Time', payload.time || '--:--'),
      field('Mode', mode),
      field('Messages', String(total))
    ]
  }));
}

function notifyMessageSent(payload = {}) {
  return sendDiscordEmbed(createEmbed({
    title: 'Message sent',
    description: 'The Messenger message was sent successfully.',
    color: 0x2ecc71,
    fields: [
      field('Schedule', getScheduleLabel(payload)),
      field('Target', getTarget(payload)),
      field('Time', payload.time || '--:--'),
      field('React', payload.shouldReact === false ? 'No' : 'Yes'),
      field('Message', codeBlock(stringifyMessage(payload.message)), false)
    ]
  }));
}

function notifyMessageFailed(payload = {}) {
  return sendDiscordEmbed(createEmbed({
    title: 'Message failed',
    description: 'The Messenger send flow failed.',
    color: 0xe74c3c,
    fields: [
      field('Schedule', getScheduleLabel(payload)),
      field('Target', getTarget(payload)),
      field('Time', payload.time || '--:--'),
      field('React', payload.shouldReact === false ? 'No' : 'Yes'),
      field('Error', codeBlock(normalizeError(payload.error) || 'Unknown failure'), false)
    ]
  }));
}

function notifyScheduleCompleted(payload = {}) {
  return sendDiscordEmbed(createEmbed({
    title: 'Schedule completed',
    description: 'All multiple schedule items have finished.',
    color: payload.failed > 0 ? 0xf1c40f : 0x3498db,
    fields: [
      field('Target', getTarget(payload)),
      field('Total', String(payload.total || 0)),
      field('Completed', String(payload.completed || 0)),
      field('Failed', String(payload.failed || 0))
    ]
  }));
}

function notifyReactFailed(payload = {}) {
  return sendDiscordEmbed(createEmbed({
    title: 'React failed',
    description: 'Message was sent, but auto react failed.',
    color: 0xf1c40f,
    fields: [
      field('Schedule', getScheduleLabel(payload)),
      field('Target', getTarget(payload)),
      field('Time', payload.time || '--:--'),
      field('Error', codeBlock(normalizeError(payload.error) || 'React failed'), false)
    ]
  }));
}

function notifyShutdownWarning(payload = {}) {
  return sendDiscordEmbed(createEmbed({
    title: 'Shutdown warning',
    description: `${payload.message || 'Schedule completed.'}\nPC will shut down in ${payload.seconds || 30} seconds unless cancelled.`,
    color: 0xe67e22
  }));
}

function notifyShutdownNow(payload = {}) {
  return sendDiscordEmbed(createEmbed({
    title: 'Da tat nguon',
    description: payload.message || 'PC se tat sau 1 giay.',
    color: 0x95a5a6
  }));
}

module.exports = {
  DISCORD_WEBHOOK_URL: process.env.DISCORD_WEBHOOK_URL,
  hasDiscordWebhook,
  sendDiscordNotification,
  sendDiscordEmbed,
  notifyScheduleStarted,
  notifyMessageSent,
  notifyMessageFailed,
  notifyScheduleCompleted,
  notifyReactFailed,
  notifyShutdownWarning,
  notifyShutdownNow
};
