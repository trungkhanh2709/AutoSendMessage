const fs = require('fs/promises');
const { execFile } = require('child_process');
const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  GatewayIntentBits,
  Partials,
  StringSelectMenuBuilder
} = require('discord.js');
const { sendDiscordNotification } = require('../discordNotifier');

const DEFAULT_REMOTE_CONTROL_CHANNEL_NAME = 'remote-control';
const PANEL_TITLE = '🎛 Messenger Scheduler Remote Control';
const PANEL_REFRESH_MS = 30 * 1000;
const CONFIG_KEY = 'discordRemoteControl';

let client = null;
let remoteControlStarted = false;
let refreshTimer = null;
let panelMessage = null;
let panelState = 'online';
let pendingCancelScheduleId = null;
let isRefreshingPanel = false;

function normalizeError(error) {
  return error?.message || String(error || 'Unknown error');
}

function truncate(text, maxLength = 1900) {
  const value = String(text || '');
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 3)}...`;
}

function formatTime() {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  const second = String(date.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

function formatStatusName(status) {
  const value = String(status || 'pending').toLowerCase();
  if (value === 'completed' || value === 'sent') return 'Completed';
  if (value === 'failed' || value === 'error' || value === 'partial_failed') return 'Failed';
  if (value === 'opened') return 'Running';
  return 'Pending';
}

function getScheduleSortTime(schedule = {}) {
  return schedule.lastRunAt || schedule.completedAt || schedule.scheduledAt || schedule.createdAt || 0;
}

function getPanelStateLabel(status) {
  if (status.paused || panelState === 'paused') return '🟡 Paused';
  if (panelState === 'shutting_down') return '🟠 Shutting Down';
  if (panelState === 'error') return '🔴 Error';
  return '🟢 Online';
}

function createPanelContent(status) {
  return [
    PANEL_TITLE,
    '',
    `Status: ${getPanelStateLabel(status)}`,
    '',
    `Pending: ${status.pending}`,
    `Completed: ${status.completed}`,
    `Failed: ${status.failed}`,
    '',
    'Last Update:',
    formatTime()
  ].join('\n');
}

function createPanelRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('scheduler_status').setLabel('Status').setEmoji('📊').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('scheduler_history').setLabel('History').setEmoji('📜').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('scheduler_screenshot').setLabel('Screenshot').setEmoji('📸').setStyle(ButtonStyle.Secondary)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('scheduler_pause').setLabel('Pause').setEmoji('⏸').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('scheduler_resume').setLabel('Resume').setEmoji('▶').setStyle(ButtonStyle.Success)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('scheduler_cancel_schedule').setLabel('Cancel Schedule').setEmoji('🗑').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('scheduler_schedules').setLabel('Schedules').setEmoji('📋').setStyle(ButtonStyle.Secondary)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('scheduler_shutdown').setLabel('Shutdown').setEmoji('⚠').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('scheduler_restart').setLabel('Restart').setEmoji('🔄').setStyle(ButtonStyle.Primary)
    )
  ];
}

function createShutdownConfirmRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('confirm_shutdown').setLabel('Confirm').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('cancel_danger_action').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createRestartConfirmRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('confirm_restart').setLabel('Confirm').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('cancel_danger_action').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createCancelConfirmRows(scheduleId) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`confirm_cancel_schedule:${scheduleId}`).setLabel('Confirm').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('cancel_danger_action').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createCancelScheduleSelectRows(schedules) {
  const options = schedules.slice(0, 25).map((schedule) => ({
    label: `Schedule #${schedule.id}`.slice(0, 100),
    description: `${formatStatusName(schedule.status)}${schedule.chatName ? ` - ${schedule.chatName}` : ''}`.slice(0, 100),
    value: String(schedule.id).slice(0, 100)
  }));

  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('select_cancel_schedule')
        .setPlaceholder('Choose a pending schedule')
        .addOptions(options)
    )
  ];
}

function execShutdown(args) {
  return new Promise((resolve, reject) => {
    execFile('shutdown.exe', args, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve({ success: true });
    });
  });
}

function isTextChannel(channel) {
  return channel?.type === ChannelType.GuildText || channel?.isTextBased?.();
}

async function findRemoteControlChannel(config = {}) {
  const configuredChannelId = String(
    config.channelId || process.env.DISCORD_REMOTE_CONTROL_CHANNEL_ID || ''
  ).trim();
  if (configuredChannelId) {
    const channelById = await client.channels.fetch(configuredChannelId).catch((error) => {
      console.warn(`[DiscordRemoteControl] Cannot fetch configured channel id ${configuredChannelId}: ${error.message}`);
      return null;
    });
    if (channelById && isTextChannel(channelById)) return channelById;
  }

  const channelName = String(process.env.DISCORD_REMOTE_CONTROL_CHANNEL_NAME || DEFAULT_REMOTE_CONTROL_CHANNEL_NAME).trim();
  const seenGuilds = [];
  for (const guild of client.guilds.cache.values()) {
    seenGuilds.push(`${guild.name}(${guild.id})`);
    const channels = await guild.channels.fetch().catch(() => null);
    const channel = channels?.find((candidate) => (
      candidate?.name === channelName && isTextChannel(candidate)
    ));
    if (channel) return channel;
  }
  console.warn(`[DiscordRemoteControl] Channel #${channelName} not found. Guilds seen: ${seenGuilds.join(', ') || 'none'}`);
  return null;
}

async function getRemoteConfig(actions) {
  const config = await actions.getRemoteConfig?.();
  return config && typeof config === 'object' ? config : {};
}

async function setRemoteConfig(actions, patch) {
  const current = await getRemoteConfig(actions);
  const next = { ...current, ...patch };
  const hasChanged = Object.keys(next).some((key) => next[key] !== current[key]);
  if (!hasChanged) return;
  await actions.setRemoteConfig?.(next);
}

function isPanelMessage(message) {
  return message.author?.id === client.user.id
    && String(message.content || '').includes(PANEL_TITLE);
}

function isPanelStatusMessage(message) {
  return message.author?.id === client.user.id
    && String(message.content || '').includes('Remote Control Panel đã được mở lại');
}

async function cleanupPanelMessages(channel, keepMessageId = null) {
  const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  if (!messages?.size) return;

  for (const message of messages.values()) {
    if (keepMessageId && message.id === keepMessageId) continue;
    if (!isPanelMessage(message) && !isPanelStatusMessage(message)) continue;
    await message.delete().catch(() => {});
  }
}

async function findExistingPanelMessage(channel, actions) {
  const config = await getRemoteConfig(actions);
  let selectedMessage = null;
  if (config.panelMessageId) {
    const storedMessage = await channel.messages.fetch(config.panelMessageId).catch(() => null);
    if (storedMessage) selectedMessage = storedMessage;
  }

  const messages = await channel.messages.fetch({ limit: 100 }).catch(() => null);
  const oldPanels = messages?.filter(isPanelMessage);

  if (!selectedMessage) {
    selectedMessage = oldPanels?.first?.() || null;
  }

  if (oldPanels?.size) {
    for (const message of oldPanels.values()) {
      if (selectedMessage && message.id === selectedMessage.id) continue;
      await message.delete().catch(() => {});
    }
  }

  return selectedMessage;
}

async function upsertPanel(actions, targetChannel = null, options = {}) {
  if (!client?.isReady()) return null;

  const config = await getRemoteConfig(actions);
  const channel = targetChannel || await findRemoteControlChannel(config);
  if (!channel) {
    return null;
  }

  const status = await actions.getStatus();
  if (status.paused && panelState !== 'shutting_down' && panelState !== 'error') panelState = 'paused';
  if (!status.paused && panelState === 'paused') panelState = 'online';

  const payload = {
    content: createPanelContent(status),
    components: createPanelRows()
  };

  if (targetChannel && panelMessage?.channelId && panelMessage.channelId !== targetChannel.id) {
    panelMessage = null;
  }

  if (options.recreate) {
    await cleanupPanelMessages(channel);
    panelMessage = null;
    await setRemoteConfig(actions, { channelId: channel.id, panelMessageId: null });
  }

  panelMessage = panelMessage || await findExistingPanelMessage(channel, actions);
  if (panelMessage) {
    try {
      panelMessage = await panelMessage.edit(payload);
      await setRemoteConfig(actions, { channelId: channel.id, panelMessageId: panelMessage.id });
      return panelMessage;
    } catch (error) {
      console.warn('[DiscordRemoteControl] Existing panel missing or not editable:', error.message);
      panelMessage = null;
      await setRemoteConfig(actions, { panelMessageId: null });
    }
  }

  panelMessage = await channel.send(payload);
  await setRemoteConfig(actions, { channelId: channel.id, panelMessageId: panelMessage.id });
  console.log(`[DiscordRemoteControl] Panel sent to #${channel.name} (${channel.id})`);
  return panelMessage;
}

async function refreshPanel(actions, state, targetChannel = null) {
  if (state) panelState = state;
  if (!panelMessage && !targetChannel) return;
  if (isRefreshingPanel) return;

  isRefreshingPanel = true;
  try {
    await upsertPanel(actions, targetChannel);
  } catch (error) {
    panelState = 'error';
    console.error('[DiscordRemoteControl] Panel refresh failed:', error);
  } finally {
    isRefreshingPanel = false;
  }
}

function createCommandHandlers(actions) {
  async function getStatusText() {
    const status = await actions.getStatus();
    return [
      `Pending: ${status.pending}`,
      `Completed: ${status.completed}`,
      `Failed: ${status.failed}`,
      '',
      `Running: ${status.running ? 'Yes' : 'No'}`,
      `Paused: ${status.paused ? 'Yes' : 'No'}`
    ].join('\n');
  }

  async function getHistoryText() {
    const history = await actions.getHistory();
    const items = [...(history || [])]
      .sort((a, b) => getScheduleSortTime(b) - getScheduleSortTime(a))
      .slice(0, 10);

    if (!items.length) return 'No schedules found.';
    return items.map((schedule) => `#${schedule.id} ${formatStatusName(schedule.status)}`).join('\n');
  }

  async function getSchedulesText() {
    const schedules = await actions.getHistory();
    const items = [...(schedules || [])]
      .sort((a, b) => getScheduleSortTime(b) - getScheduleSortTime(a))
      .slice(0, 15);

    if (!items.length) return 'No schedules found.';
    return items.map((schedule) => `#${schedule.id} ${formatStatusName(schedule.status)}`).join('\n');
  }

  async function getPendingSchedules() {
    const schedules = await actions.getHistory();
    return [...(schedules || [])]
      .filter((schedule) => String(schedule.status || 'pending').toLowerCase() === 'pending')
      .sort((a, b) => getScheduleSortTime(a) - getScheduleSortTime(b));
  }

  async function sendScreenshot(target) {
    const screenshotPath = await actions.takeScreenshot();
    try {
      const attachment = new AttachmentBuilder(screenshotPath, { name: 'screenshot.png' });
      await target({
        content: '📸 Current Desktop Screenshot',
        files: [attachment]
      });
    } finally {
      await fs.unlink(screenshotPath).catch(() => {});
    }
  }

  async function pauseScheduler() {
    await actions.pauseScheduler();
    await refreshPanel(actions, 'paused');
    return '⏸ Scheduler paused';
  }

  async function resumeScheduler() {
    await actions.resumeScheduler();
    await refreshPanel(actions, 'online');
    return '▶ Scheduler resumed';
  }

  async function cancelSchedule(scheduleId) {
    const result = await actions.cancelSchedule(scheduleId);
    await refreshPanel(actions);
    if (result?.success) return `✅ Schedule ${scheduleId} cancelled`;
    return '❌ Schedule not found';
  }

  async function shutdownNow() {
    await execShutdown(['/s', '/t', '0']);
    await refreshPanel(actions, 'shutting_down');
    return '⚠ Shutdown now command accepted';
  }

  async function shutdownIn30Seconds() {
    await execShutdown(['/s', '/t', '30']);
    await refreshPanel(actions, 'shutting_down');
    return '⚠ Shutdown command accepted';
  }

  async function cancelShutdown() {
    await execShutdown(['/a']);
    await refreshPanel(actions, 'online');
    return '✅ Shutdown cancelled';
  }

  async function restartApp() {
    await refreshPanel(actions, 'shutting_down');
    await actions.restartApp();
    return '🔄 Restart command accepted';
  }

  function getHelpText() {
    return [
      'Available Commands',
      '',
      '!ping',
      '!status',
      '!history',
      '!pause',
      '!resume',
      '!cancel <id>',
      '!shutdown',
      '!shutdown now',
      '!shutdown cancel',
      '!restart',
      '!screenshot',
      '!panel'
    ].join('\n');
  }

  return {
    getStatusText,
    getHistoryText,
    getSchedulesText,
    getPendingSchedules,
    sendScreenshot,
    pauseScheduler,
    resumeScheduler,
    cancelSchedule,
    shutdownNow,
    shutdownIn30Seconds,
    cancelShutdown,
    restartApp,
    getHelpText
  };
}

async function safeReplyMessage(message, payload) {
  return message.reply(typeof payload === 'string' ? truncate(payload) : payload);
}

async function safeReplyInteraction(interaction, payload) {
  if (interaction.deferred || interaction.replied) {
    return interaction.editReply(typeof payload === 'string' ? truncate(payload) : payload);
  }
  return interaction.reply(typeof payload === 'string' ? truncate(payload) : payload);
}

async function safeEphemeralInteraction(interaction, payload) {
  const nextPayload = typeof payload === 'string'
    ? { content: truncate(payload), ephemeral: true }
    : { ...payload, ephemeral: true };
  return safeReplyInteraction(interaction, nextPayload);
}

function startDiscordRemoteControl(actions) {
  const token = process.env.DISCORD_BOT_TOKEN;
  const allowedUserId = process.env.DISCORD_ALLOWED_USER_ID;

  if (!token || !allowedUserId) {
    console.log('[DiscordRemoteControl] Disabled: missing DISCORD_BOT_TOKEN or DISCORD_ALLOWED_USER_ID');
    return { enabled: false, refreshPanel: () => {} };
  }

  if (remoteControlStarted) {
    return {
      enabled: true,
      refreshPanel: () => refreshPanel(actions),
      markShuttingDown: () => refreshPanel(actions, 'shutting_down')
    };
  }
  remoteControlStarted = true;

  const handlers = createCommandHandlers(actions);

  client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.MessageContent
    ],
    partials: [Partials.Channel]
  });

  client.once('ready', async () => {
    console.log(`[DiscordRemoteControl] Logged in as ${client.user.tag}`);
    console.log(`[DiscordRemoteControl] Guild count: ${client.guilds.cache.size}`);
    await sendDiscordNotification('🟢 Messenger Scheduler Online\n\nDiscord Remote Control Ready');
  });

  client.on('error', (error) => {
    panelState = 'error';
    console.error('[DiscordRemoteControl] Client error:', error);
  });

  client.on('warn', (warning) => {
    console.warn('[DiscordRemoteControl] Warning:', warning);
  });

  client.on('messageCreate', async (message) => {
    if (!message || message.author?.bot) return;
    if (message.author.id !== allowedUserId) return;

    const content = String(message.content || '').trim();
    if (!content.startsWith('!')) return;

    try {
      const [command, ...args] = content.split(/\s+/);
      const normalized = command.toLowerCase();

      if (normalized === '!ping') {
        await safeReplyMessage(message, `🏓 Pong\n\nMessenger Scheduler Online\nTime: ${formatTime()}`);
        return;
      }

      if (normalized === '!status') {
        await safeReplyMessage(message, await handlers.getStatusText());
        return;
      }

      if (normalized === '!history') {
        await safeReplyMessage(message, await handlers.getHistoryText());
        return;
      }

      if (normalized === '!pause') {
        await safeReplyMessage(message, await handlers.pauseScheduler());
        return;
      }

      if (normalized === '!resume') {
        await safeReplyMessage(message, await handlers.resumeScheduler());
        return;
      }

      if (normalized === '!cancel') {
        await safeReplyMessage(message, await handlers.cancelSchedule(args[0]));
        return;
      }

      if (normalized === '!shutdown' && args[0]?.toLowerCase() === 'now') {
        await safeReplyMessage(message, await handlers.shutdownNow());
        return;
      }

      if (normalized === '!shutdown' && args[0]?.toLowerCase() === 'cancel') {
        await safeReplyMessage(message, await handlers.cancelShutdown());
        return;
      }

      if (normalized === '!shutdown') {
        await safeReplyMessage(message, {
          content: 'Shutdown PC?',
          components: createShutdownConfirmRows()
        });
        return;
      }

      if (normalized === '!restart') {
        await safeReplyMessage(message, {
          content: 'Restart Messenger Scheduler?',
          components: createRestartConfirmRows()
        });
        return;
      }

      if (normalized === '!screenshot') {
        await handlers.sendScreenshot((payload) => safeReplyMessage(message, payload));
        return;
      }

      if (normalized === '!panel') {
        const status = await actions.getStatus();
        panelMessage = await safeReplyMessage(message, {
          content: createPanelContent(status),
          components: createPanelRows()
        });
        await setRemoteConfig(actions, { channelId: message.channel.id, panelMessageId: panelMessage.id });
        return;
      }

      if (normalized === '!help') {
        await safeReplyMessage(message, handlers.getHelpText());
      }
    } catch (error) {
      panelState = 'error';
      console.error('[DiscordRemoteControl] Command failed:', error);
      await safeReplyMessage(message, `❌ Command failed\n\nError:\n${normalizeError(error)}`).catch(() => {});
      await refreshPanel(actions).catch(() => {});
    }
  });

  client.on('interactionCreate', async (interaction) => {
    if (!interaction.isButton() && !interaction.isStringSelectMenu()) return;

    if (interaction.user.id !== allowedUserId) {
      await interaction.reply({
        content: 'Bạn không có quyền sử dụng bảng điều khiển này.',
        ephemeral: true
      }).catch(() => {});
      return;
    }

    try {
      if (interaction.isStringSelectMenu()) {
        if (interaction.customId !== 'select_cancel_schedule') return;
        pendingCancelScheduleId = interaction.values[0];
        await safeEphemeralInteraction(interaction, {
          content: `Confirm cancel schedule #${pendingCancelScheduleId}?`,
          components: createCancelConfirmRows(pendingCancelScheduleId)
        });
        return;
      }

      if (interaction.customId.startsWith('confirm_cancel_schedule:')) {
        const scheduleId = interaction.customId.split(':')[1];
        pendingCancelScheduleId = null;
        await safeEphemeralInteraction(interaction, await handlers.cancelSchedule(scheduleId));
        return;
      }

      switch (interaction.customId) {
        case 'scheduler_status':
          await safeEphemeralInteraction(interaction, await handlers.getStatusText());
          break;
        case 'scheduler_history':
          await safeEphemeralInteraction(interaction, await handlers.getHistoryText());
          break;
        case 'scheduler_schedules':
          await safeEphemeralInteraction(interaction, await handlers.getSchedulesText());
          break;
        case 'scheduler_screenshot':
          await interaction.deferReply();
          await handlers.sendScreenshot((payload) => safeReplyInteraction(interaction, payload));
          break;
        case 'scheduler_pause':
          await safeEphemeralInteraction(interaction, await handlers.pauseScheduler());
          break;
        case 'scheduler_resume':
          await safeEphemeralInteraction(interaction, await handlers.resumeScheduler());
          break;
        case 'scheduler_cancel_schedule': {
          const pendingSchedules = await handlers.getPendingSchedules();
          if (!pendingSchedules.length) {
            await safeEphemeralInteraction(interaction, 'No pending schedules to cancel.');
            break;
          }
          await safeEphemeralInteraction(interaction, {
            content: 'Choose schedule to cancel:',
            components: createCancelScheduleSelectRows(pendingSchedules)
          });
          break;
        }
        case 'scheduler_shutdown':
          await safeEphemeralInteraction(interaction, {
            content: 'Shutdown PC?',
            components: createShutdownConfirmRows()
          });
          break;
        case 'scheduler_shutdown_cancel':
          await safeEphemeralInteraction(interaction, await handlers.cancelShutdown());
          break;
        case 'scheduler_restart':
          await safeEphemeralInteraction(interaction, {
            content: 'Restart Messenger Scheduler?',
            components: createRestartConfirmRows()
          });
          break;
        case 'confirm_shutdown':
          await safeEphemeralInteraction(interaction, await handlers.shutdownIn30Seconds());
          break;
        case 'confirm_restart':
          await safeEphemeralInteraction(interaction, await handlers.restartApp());
          break;
        case 'cancel_danger_action':
          pendingCancelScheduleId = null;
          await safeEphemeralInteraction(interaction, '✅ Cancelled');
          break;
        default:
          break;
      }
    } catch (error) {
      panelState = 'error';
      console.error('[DiscordRemoteControl] Interaction failed:', error);
      await safeEphemeralInteraction(interaction, `❌ Command failed\n\nError:\n${normalizeError(error)}`).catch(() => {});
      await refreshPanel(actions).catch(() => {});
    }
  });

  client.login(token).catch((error) => {
    remoteControlStarted = false;
    panelState = 'error';
    console.error('[DiscordRemoteControl] Login failed:', error);
  });

  return {
    enabled: true,
    refreshPanel: () => refreshPanel(actions),
    markShuttingDown: () => refreshPanel(actions, 'shutting_down')
  };
}

async function stopDiscordRemoteControl(actions) {
  try {
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
    if (client) {
      if (actions) await refreshPanel(actions, 'shutting_down');
      await sendDiscordNotification('🔴 Messenger Scheduler Offline');
      client.destroy();
      client = null;
    }
  } catch (error) {
    console.error('[DiscordRemoteControl] Stop failed:', error);
  } finally {
    remoteControlStarted = false;
    panelMessage = null;
    pendingCancelScheduleId = null;
  }
}

module.exports = {
  CONFIG_KEY,
  startDiscordRemoteControl,
  stopDiscordRemoteControl
};
