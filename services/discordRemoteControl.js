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
const SCHEDULE_SESSION_TIMEOUT_MS = 5 * 60 * 1000;

let client = null;
let remoteControlStarted = false;
let refreshTimer = null;
let panelMessage = null;
let panelState = 'online';
let pendingCancelScheduleId = null;
let isRefreshingPanel = false;
const discordScheduleSessions = new Map();
const discordEditSessions = new Map();

function normalizeError(error) {
  return error?.message || String(error || 'Unknown error');
}

function getChannelLabel(channel) {
  if (!channel) return 'unknown-channel';
  if (channel.name) return `#${channel.name} (${channel.id})`;
  return `DM (${channel.id || 'unknown'})`;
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
    'Auto Shutdown:',
    status.nearestAutoShutdown ? 'ON' : 'OFF',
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
      new ButtonBuilder().setCustomId('scheduler_schedules').setLabel('Schedules').setEmoji('📋').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('scheduler_edit_schedule').setLabel('Edit Schedule').setEmoji('✏️').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('scheduler_delete_schedule').setLabel('Delete Schedule').setEmoji('🗑').setStyle(ButtonStyle.Danger)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('scheduler_pause').setLabel('Pause').setEmoji('⏸').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('scheduler_resume').setLabel('Resume').setEmoji('▶').setStyle(ButtonStyle.Success)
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

function createTargetSelectRows(targets) {
  const options = targets.slice(0, 25).map((target) => ({
    label: String(target.title || target.id).slice(0, 100),
    description: String(target.url || '').slice(0, 100),
    value: String(target.id).slice(0, 100)
  }));

  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('schedule_target_select')
        .setPlaceholder('Chọn cuộc chat')
        .addOptions(options)
    )
  ];
}

function createEditTargetSelectRows(targets) {
  const options = targets.slice(0, 25).map((target) => ({
    label: String(target.title || target.id).slice(0, 100),
    description: String(target.url || '').slice(0, 100),
    value: String(target.id).slice(0, 100)
  }));

  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('edit_target_select')
        .setPlaceholder('Chọn target mới')
        .addOptions(options)
    )
  ];
}

function createScheduleModeRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('schedule_mode_single').setLabel('Single Message').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('schedule_mode_multiple').setLabel('Multiple Messages').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createScheduleReactRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('schedule_react_yes').setLabel('Có React').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('schedule_react_no').setLabel('Không React').setEmoji('❌').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createScheduleAutoShutdownRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('schedule_shutdown_yes').setLabel('Tắt máy sau khi hoàn thành').setEmoji('🔌').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('schedule_shutdown_no').setLabel('Không tắt máy').setEmoji('❌').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createMultipleNextRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('schedule_multi_add').setLabel('Thêm Message').setEmoji('➕').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('schedule_multi_done').setLabel('Hoàn tất').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('schedule_cancel').setLabel('Hủy').setEmoji('❌').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createScheduleConfirmRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('schedule_confirm').setLabel('Confirm').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('schedule_cancel').setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function getScheduleMode(schedule = {}) {
  return schedule.scheduleMode === 'multiple' || Array.isArray(schedule.scheduleItems) ? 'multiple' : 'single';
}

function getScheduleItems(schedule = {}) {
  if (getScheduleMode(schedule) === 'multiple') return Array.isArray(schedule.scheduleItems) ? schedule.scheduleItems : [];
  return [schedule.scheduleItem].filter(Boolean);
}

function getScheduleAutoShutdown(schedule = {}) {
  return schedule.autoShutdownEnabled === true || getScheduleItems(schedule).some((item) => item.autoShutdownEnabled === true);
}

function getScheduleTimeSummary(schedule = {}) {
  return getScheduleItems(schedule).map((item) => item.time).filter(Boolean).join(', ') || '--:--';
}

function createPendingScheduleSelectRows(schedules, customId, placeholder) {
  const options = schedules.slice(0, 25).map((schedule) => {
    const items = getScheduleItems(schedule);
    const mode = getScheduleMode(schedule);
    const label = mode === 'multiple'
      ? `#${schedule.id} - ${schedule.chatName || 'Messenger'} - Multiple ${items.length} messages`
      : `#${schedule.id} - ${schedule.chatName || 'Messenger'} - ${items[0]?.time || '--:--'}`;
    const description = mode === 'multiple'
      ? `${getScheduleTimeSummary(schedule)} | Auto Shutdown: ${getScheduleAutoShutdown(schedule) ? 'Yes' : 'No'}`
      : `Single | React: ${items[0]?.shouldReact !== false ? 'Yes' : 'No'} | Auto Shutdown: ${getScheduleAutoShutdown(schedule) ? 'Yes' : 'No'}`;
    return {
      label: label.slice(0, 100),
      description: description.slice(0, 100),
      value: String(schedule.id).slice(0, 100)
    };
  });

  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(customId)
        .setPlaceholder(placeholder)
        .addOptions(options)
    )
  ];
}

function createDeleteConfirmRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('delete_schedule_confirm').setLabel('Confirm Delete').setEmoji('✅').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('edit_cancel').setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createEditFieldRows(mode) {
  if (mode === 'multiple') {
    return [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('edit_multiple_item').setLabel('Sửa message item').setEmoji('📌').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('edit_autoshutdown').setLabel('Sửa auto shutdown').setEmoji('🔌').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('edit_target').setLabel('Sửa target').setEmoji('🎯').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId('edit_all').setLabel('Sửa tất cả').setEmoji('✏️').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId('edit_cancel').setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Secondary)
      )
    ];
  }

  const rows = [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('edit_time').setLabel('Sửa giờ').setEmoji('🕒').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('edit_message').setLabel('Sửa nội dung').setEmoji('💬').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('edit_react').setLabel('Sửa react').setEmoji('👍').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('edit_autoshutdown').setLabel('Sửa auto shutdown').setEmoji('🔌').setStyle(ButtonStyle.Secondary)
    ),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('edit_target').setLabel('Sửa target').setEmoji('🎯').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('edit_all').setLabel('Sửa tất cả').setEmoji('✏️').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('edit_cancel').setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Secondary)
    )
  ];

  return rows;
}

function createMultipleItemSelectRows(schedule) {
  const options = getScheduleItems(schedule)
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => String(item.status || 'pending') === 'pending')
    .slice(0, 25)
    .map(({ item, index }) => ({
      label: `#${index + 1} - ${item.time || '--:--'} - ${String(item.message || '').slice(0, 50)}`.slice(0, 100),
      description: `React: ${item.shouldReact !== false ? 'Yes' : 'No'}`.slice(0, 100),
      value: String(index)
    }));

  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId('edit_item_select')
        .setPlaceholder('Chọn message item muốn sửa')
        .addOptions(options)
    )
  ];
}

function createEditItemFieldRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('edit_item_time').setLabel('Sửa giờ').setEmoji('🕒').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('edit_item_message').setLabel('Sửa nội dung').setEmoji('💬').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('edit_item_react').setLabel('Sửa react').setEmoji('👍').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('edit_item_delete').setLabel('Xoá message này').setEmoji('🗑').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('edit_cancel').setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createBooleanEditRows(prefix, yesLabel, noLabel) {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`${prefix}_yes`).setLabel(yesLabel).setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`${prefix}_no`).setLabel(noLabel).setEmoji('❌').setStyle(ButtonStyle.Secondary)
    )
  ];
}

function createUpdateConfirmRows() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('edit_confirm_update').setLabel('Confirm Update').setEmoji('✅').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('edit_cancel').setLabel('Cancel').setEmoji('❌').setStyle(ButtonStyle.Secondary)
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

function isValidTimeValue(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || '').trim());
}

function yesNo(value) {
  return value ? 'Có' : 'Không';
}

function resetScheduleSession(userId) {
  const existing = discordScheduleSessions.get(userId);
  if (existing?.timeout) clearTimeout(existing.timeout);
  discordScheduleSessions.delete(userId);
}

function setScheduleSession(userId, session) {
  if (session.timeout) clearTimeout(session.timeout);
  session.timeout = setTimeout(() => {
    discordScheduleSessions.delete(userId);
    session.channel?.send('⏰ Schedule creation expired. Please run !schedule again.').catch(() => {});
  }, SCHEDULE_SESSION_TIMEOUT_MS);
  discordScheduleSessions.set(userId, session);
  return session;
}

function touchScheduleSession(userId) {
  const session = discordScheduleSessions.get(userId);
  if (!session) return null;
  return setScheduleSession(userId, session);
}

function resetEditSession(userId) {
  const existing = discordEditSessions.get(userId);
  if (existing?.timeout) clearTimeout(existing.timeout);
  discordEditSessions.delete(userId);
}

function setEditSession(userId, session) {
  if (session.timeout) clearTimeout(session.timeout);
  session.timeout = setTimeout(() => {
    discordEditSessions.delete(userId);
    session.channel?.send('⏰ Edit schedule expired. Please start again.').catch(() => {});
  }, SCHEDULE_SESSION_TIMEOUT_MS);
  discordEditSessions.set(userId, session);
  return session;
}

function touchEditSession(userId) {
  const session = discordEditSessions.get(userId);
  if (!session) return null;
  return setEditSession(userId, session);
}

function cloneSchedule(schedule) {
  return JSON.parse(JSON.stringify(schedule));
}

function getScheduleById(schedules, scheduleId) {
  return schedules.find((schedule) => String(schedule.id) === String(scheduleId));
}

function isPendingSchedule(schedule) {
  return String(schedule?.status || 'pending') === 'pending';
}

function createDeleteSummary(schedule) {
  const items = getScheduleItems(schedule);
  const mode = getScheduleMode(schedule);
  const lines = [
    'Bạn chắc chắn muốn xoá schedule này?',
    '',
    `Schedule #${schedule.id}`,
    `Target: ${schedule.chatName || 'Messenger'}`,
    `Mode: ${mode === 'multiple' ? 'Multiple' : 'Single'}`
  ];
  if (mode === 'single') {
    lines.push(`Time: ${items[0]?.time || '--:--'}`);
    lines.push('Message:');
    lines.push(items[0]?.message || '');
  } else {
    lines.push(`Messages: ${items.length}`);
    lines.push(`Times: ${getScheduleTimeSummary(schedule)}`);
  }
  return lines.join('\n');
}

function createEditSummary(schedule) {
  const mode = getScheduleMode(schedule);
  const items = getScheduleItems(schedule);
  const lines = [
    `Xác nhận cập nhật Schedule #${schedule.id}?`,
    '',
    `Target: ${schedule.chatName || 'Messenger'}`,
    `Mode: ${mode === 'multiple' ? 'Multiple' : 'Single'}`,
    `Auto Shutdown: ${getScheduleAutoShutdown(schedule) ? 'Yes' : 'No'}`,
    ''
  ];

  if (mode === 'single') {
    lines.push(`Time: ${items[0]?.time || '--:--'}`);
    lines.push(`React: ${items[0]?.shouldReact !== false ? 'Yes' : 'No'}`);
    lines.push('Message:');
    lines.push(items[0]?.message || '');
    return lines.join('\n');
  }

  items.forEach((item, index) => {
    lines.push(`#${index + 1} ${item.time || '--:--'} | ${item.status || 'pending'} | React: ${item.shouldReact !== false ? 'Yes' : 'No'}`);
    lines.push(item.message || '');
  });
  return lines.join('\n');
}

async function getPendingSchedulesForEdit(actions) {
  if (actions.getPendingSchedules) return actions.getPendingSchedules();
  const schedules = await actions.getHistory();
  return (schedules || []).filter(isPendingSchedule);
}

async function beginDeleteScheduleFlow(source, actions, isInteraction = false) {
  const userId = isInteraction ? source.user.id : source.author.id;
  const channel = source.channel;
  const schedules = await getPendingSchedulesForEdit(actions);
  if (!schedules.length) {
    const text = 'Không có schedule pending để xoá.';
    if (isInteraction) await safeEphemeralInteraction(source, text);
    else await safeReplyMessage(source, text);
    return;
  }

  setEditSession(userId, {
    userId,
    channel,
    mode: 'delete',
    step: 'DELETE_SELECT',
    schedules
  });

  const payload = {
    content: 'Chọn schedule muốn xoá:',
    components: createPendingScheduleSelectRows(schedules, 'delete_schedule_select', 'Chọn schedule muốn xoá')
  };
  if (isInteraction) await safeEphemeralInteraction(source, payload);
  else await safeReplyMessage(source, payload);
}

async function beginEditScheduleFlow(source, actions, isInteraction = false) {
  const userId = isInteraction ? source.user.id : source.author.id;
  const channel = source.channel;
  const schedules = await getPendingSchedulesForEdit(actions);
  if (!schedules.length) {
    const text = 'Không có schedule pending để sửa.';
    if (isInteraction) await safeEphemeralInteraction(source, text);
    else await safeReplyMessage(source, text);
    return;
  }

  setEditSession(userId, {
    userId,
    channel,
    mode: 'edit',
    step: 'EDIT_SELECT',
    schedules
  });

  const payload = {
    content: 'Chọn schedule muốn sửa:',
    components: createPendingScheduleSelectRows(schedules, 'edit_schedule_select', 'Chọn schedule muốn sửa')
  };
  if (isInteraction) await safeEphemeralInteraction(source, payload);
  else await safeReplyMessage(source, payload);
}

function getCurrentItemNumber(session) {
  return (session.items?.length || 0) + 1;
}

function createSingleSummary(session) {
  return [
    'Xác nhận tạo lịch?',
    '',
    `Target: ${session.target.title}`,
    `URL: ${session.target.url}`,
    'Mode: Single',
    '',
    `Time: ${session.draft.time}`,
    `React: ${yesNo(session.draft.shouldReact)}`,
    `Auto Shutdown: ${yesNo(session.draft.autoShutdown)}`,
    '',
    'Message:',
    session.draft.message
  ].join('\n');
}

function createMultipleSummary(session) {
  const lines = [
    'Xác nhận tạo lịch?',
    '',
    `Target: ${session.target.title}`,
    `URL: ${session.target.url}`,
    'Mode: Multiple',
    '',
    `Messages: ${session.items.length}`,
    `Auto Shutdown: ${yesNo(session.draft.autoShutdown)}`,
    ''
  ];

  session.items.forEach((item, index) => {
    lines.push(`#${index + 1}`);
    lines.push(item.time);
    lines.push(`React: ${item.shouldReact ? 'Yes' : 'No'}`);
    lines.push('Message:');
    lines.push(item.message);
    lines.push('');
  });

  return lines.join('\n').trim();
}

function buildSchedulePayload(session) {
  if (session.mode === 'single') {
    if (!session.target || !session.draft.message || !isValidTimeValue(session.draft.time) || typeof session.draft.shouldReact !== 'boolean' || typeof session.draft.autoShutdown !== 'boolean') {
      throw new Error('Single schedule thiếu thông tin bắt buộc.');
    }
    return {
      source: 'discord',
      scheduleMode: 'single',
      targetId: session.target.id,
      title: session.target.title,
      url: session.target.url,
      autoShutdown: session.draft.autoShutdown,
      scheduleItem: {
        time: session.draft.time,
        message: session.draft.message,
        shouldReact: session.draft.shouldReact
      }
    };
  }

  if (!session.target || !Array.isArray(session.items) || session.items.length < 2 || typeof session.draft.autoShutdown !== 'boolean') {
    throw new Error('Multiple schedule thiếu thông tin bắt buộc.');
  }

  return {
    source: 'discord',
    scheduleMode: 'multiple',
    targetId: session.target.id,
    title: session.target.title,
    url: session.target.url,
    autoShutdown: session.draft.autoShutdown,
    scheduleItems: session.items.map((item, index) => ({
      id: `item_${index + 1}`,
      time: item.time,
      message: item.message,
      shouldReact: item.shouldReact,
      status: 'pending'
    }))
  };
}

async function cancelScheduleWizard(userId, channel) {
  resetScheduleSession(userId);
  await channel.send('❌ Schedule creation cancelled.').catch(() => {});
}

async function cancelAnyWizard(userId, channel) {
  const hadScheduleSession = discordScheduleSessions.has(userId);
  const hadEditSession = discordEditSessions.has(userId);
  if (!hadScheduleSession && !hadEditSession) return false;
  resetScheduleSession(userId);
  resetEditSession(userId);
  await channel.send('❌ Đã hủy thao tác.').catch(() => {});
  return true;
}

async function beginScheduleWizard(message, actions) {
  const targets = await actions.getAvailableTargets();
  if (!targets.length) {
    await safeReplyMessage(message, [
      '❌ Không tìm thấy cuộc chat/link nào đã lưu trong app.',
      'Hãy tạo hoặc lưu target trong app trước.'
    ].join('\n'));
    return;
  }

  const session = {
    userId: message.author.id,
    channel: message.channel,
    step: 'SELECT_TARGET',
    targets,
    target: null,
    mode: null,
    draft: {},
    items: []
  };
  setScheduleSession(message.author.id, session);

  await safeReplyMessage(message, {
    content: [
      '📝 Tạo lịch gửi mới',
      '',
      'Bước 1: Chọn người/cuộc chat muốn gửi tin nhắn.'
    ].join('\n'),
    components: createTargetSelectRows(targets)
  });
}

async function beginScheduleWizardFromInteraction(interaction, actions) {
  const targets = await actions.getAvailableTargets();
  if (!targets.length) {
    await safeEphemeralInteraction(interaction, [
      '❌ Không tìm thấy cuộc chat/link nào đã lưu trong app.',
      'Hãy tạo hoặc lưu target trong app trước.'
    ].join('\n'));
    return;
  }

  const session = {
    userId: interaction.user.id,
    channel: interaction.channel,
    step: 'SELECT_TARGET',
    targets,
    target: null,
    mode: null,
    draft: {},
    items: []
  };
  setScheduleSession(interaction.user.id, session);

  await safeReplyInteraction(interaction, {
    content: [
      '📝 Tạo lịch gửi mới',
      '',
      'Bước 1: Chọn người/cuộc chat muốn gửi tin nhắn.'
    ].join('\n'),
    components: createTargetSelectRows(targets)
  });
}

async function handleScheduleTextMessage(message) {
  const session = touchScheduleSession(message.author.id);
  if (!session) return false;

  const content = String(message.content || '').trim();
  if (content.toLowerCase() === 'cancel') {
    await cancelScheduleWizard(message.author.id, message.channel);
    return true;
  }

  if (content.startsWith('!')) return false;

  if (session.step === 'WAITING_SINGLE_MESSAGE') {
    if (!content) {
      await message.reply('❌ Message không được trống. Vui lòng nhập lại.').catch(() => {});
      return true;
    }
    session.draft.message = content;
    session.step = 'WAITING_SINGLE_TIME';
    setScheduleSession(message.author.id, session);
    await message.reply('Nhập giờ gửi theo format HH:mm\n\nVí dụ:\n23:30').catch(() => {});
    return true;
  }

  if (session.step === 'WAITING_SINGLE_TIME') {
    if (!isValidTimeValue(content)) {
      await message.reply('❌ Giờ không hợp lệ. Vui lòng nhập lại theo format HH:mm.').catch(() => {});
      return true;
    }
    session.draft.time = content;
    session.step = 'WAITING_SINGLE_REACT';
    setScheduleSession(message.author.id, session);
    await message.reply({
      content: 'Có auto react tin nhắn không?',
      components: createScheduleReactRows()
    }).catch(() => {});
    return true;
  }

  if (session.step === 'WAITING_MULTI_MESSAGE') {
    if (!content) {
      await message.reply('❌ Message không được trống. Vui lòng nhập lại.').catch(() => {});
      return true;
    }
    session.currentItem = { message: content };
    session.step = 'WAITING_MULTI_TIME';
    setScheduleSession(message.author.id, session);
    await message.reply(`Nhập giờ gửi cho Message #${getCurrentItemNumber(session)} theo format HH:mm:`).catch(() => {});
    return true;
  }

  if (session.step === 'WAITING_MULTI_TIME') {
    if (!isValidTimeValue(content)) {
      await message.reply('❌ Giờ không hợp lệ. Vui lòng nhập lại theo format HH:mm.').catch(() => {});
      return true;
    }
    session.currentItem.time = content;
    session.step = 'WAITING_MULTI_REACT';
    setScheduleSession(message.author.id, session);
    await message.reply({
      content: `Message #${getCurrentItemNumber(session)} có auto react không?`,
      components: createScheduleReactRows()
    }).catch(() => {});
    return true;
  }

  return true;
}

async function handleEditTextMessage(message) {
  const session = touchEditSession(message.author.id);
  if (!session) return false;

  const content = String(message.content || '').trim();
  if (content.toLowerCase() === 'cancel') {
    resetEditSession(message.author.id);
    await message.reply('❌ Đã hủy thao tác.').catch(() => {});
    return true;
  }

  if (content.startsWith('!')) return false;

  const draft = session.draft;
  if (!draft) return true;

  if (session.step === 'EDIT_WAIT_TIME') {
    if (!isValidTimeValue(content)) {
      await message.reply('❌ Giờ không hợp lệ. Vui lòng nhập lại theo format HH:mm.').catch(() => {});
      return true;
    }
    if (session.selectedItemIndex == null) {
      draft.scheduleItem.time = content;
    } else {
      draft.scheduleItems[session.selectedItemIndex].time = content;
    }
    session.step = 'EDIT_CONFIRM';
    setEditSession(message.author.id, session);
    await message.reply({
      content: createEditSummary(draft),
      components: createUpdateConfirmRows()
    }).catch(() => {});
    return true;
  }

  if (session.step === 'EDIT_WAIT_MESSAGE') {
    if (!content) {
      await message.reply('❌ Nội dung không được trống. Vui lòng nhập lại.').catch(() => {});
      return true;
    }
    if (session.selectedItemIndex == null) {
      draft.scheduleItem.message = content;
    } else {
      draft.scheduleItems[session.selectedItemIndex].message = content;
    }
    session.step = 'EDIT_CONFIRM';
    setEditSession(message.author.id, session);
    await message.reply({
      content: createEditSummary(draft),
      components: createUpdateConfirmRows()
    }).catch(() => {});
    return true;
  }

  if (session.step === 'EDIT_ALL_WAIT_MESSAGE') {
    if (!content) {
      await message.reply('❌ Nội dung không được trống. Vui lòng nhập lại.').catch(() => {});
      return true;
    }
    session.draft.scheduleItem.message = content;
    session.step = 'EDIT_ALL_WAIT_TIME';
    setEditSession(message.author.id, session);
    await message.reply('Nhập giờ mới theo format HH:mm:').catch(() => {});
    return true;
  }

  if (session.step === 'EDIT_ALL_WAIT_TIME') {
    if (!isValidTimeValue(content)) {
      await message.reply('❌ Giờ không hợp lệ. Vui lòng nhập lại theo format HH:mm.').catch(() => {});
      return true;
    }
    session.draft.scheduleItem.time = content;
    session.step = 'EDIT_ALL_WAIT_REACT';
    setEditSession(message.author.id, session);
    await message.reply({
      content: 'Chọn trạng thái react:',
      components: createBooleanEditRows('edit_react_value', 'Có React', 'Không React')
    }).catch(() => {});
    return true;
  }

  return true;
}

async function handleEditInteraction(interaction, actions) {
  const customId = interaction.customId || '';
  const isEditInteraction = customId.startsWith('edit_')
    || customId.startsWith('delete_')
    || customId === 'scheduler_edit_schedule'
    || customId === 'scheduler_delete_schedule';
  if (!isEditInteraction) return false;

  const userId = interaction.user.id;

  if (customId === 'scheduler_delete_schedule') {
    await beginDeleteScheduleFlow(interaction, actions, true);
    return true;
  }

  if (customId === 'scheduler_edit_schedule') {
    await beginEditScheduleFlow(interaction, actions, true);
    return true;
  }

  if (customId === 'edit_cancel') {
    resetEditSession(userId);
    await safeEphemeralInteraction(interaction, '❌ Đã hủy thao tác.');
    return true;
  }

  const session = touchEditSession(userId);
  if (!session) {
    await safeEphemeralInteraction(interaction, '⏰ Edit schedule expired. Please start again.');
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'delete_schedule_select') {
    const schedule = getScheduleById(session.schedules, interaction.values[0]);
    if (!schedule || !isPendingSchedule(schedule)) {
      await safeEphemeralInteraction(interaction, '❌ Chỉ có thể sửa/xoá schedule đang Pending.');
      return true;
    }
    session.scheduleId = schedule.id;
    session.schedule = schedule;
    session.step = 'DELETE_CONFIRM';
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: createDeleteSummary(schedule),
      components: createDeleteConfirmRows()
    });
    return true;
  }

  if (customId === 'delete_schedule_confirm') {
    if (session.mode !== 'delete' || !session.scheduleId) {
      await safeEphemeralInteraction(interaction, '❌ Không tìm thấy schedule để xoá.');
      return true;
    }
    const result = await actions.deleteSchedule(session.scheduleId);
    if (!result?.success) throw new Error(result?.reason || 'Không xoá được schedule.');
    const deletedId = session.scheduleId;
    resetEditSession(userId);
    await refreshPanel(actions);
    await safeEphemeralInteraction(interaction, `✅ Schedule #${deletedId} đã được xoá.`);
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'edit_schedule_select') {
    const schedule = getScheduleById(session.schedules, interaction.values[0]);
    if (!schedule || !isPendingSchedule(schedule)) {
      await safeEphemeralInteraction(interaction, '❌ Chỉ có thể sửa/xoá schedule đang Pending.');
      return true;
    }
    session.scheduleId = schedule.id;
    session.original = cloneSchedule(schedule);
    session.draft = cloneSchedule(schedule);
    session.step = 'EDIT_FIELD';
    session.selectedItemIndex = null;
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: 'Bạn muốn sửa gì?',
      components: createEditFieldRows(getScheduleMode(schedule))
    });
    return true;
  }

  if (!session.draft) {
    await safeEphemeralInteraction(interaction, '❌ Chưa chọn schedule.');
    return true;
  }

  if (customId === 'edit_multiple_item') {
    const pendingItems = getScheduleItems(session.draft).filter((item) => String(item.status || 'pending') === 'pending');
    if (!pendingItems.length) {
      await safeEphemeralInteraction(interaction, '❌ Không có message item pending để sửa.');
      return true;
    }
    session.step = 'EDIT_ITEM_SELECT';
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: 'Chọn message item muốn sửa:',
      components: createMultipleItemSelectRows(session.draft)
    });
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'edit_item_select') {
    const index = Number(interaction.values[0]);
    const item = session.draft.scheduleItems?.[index];
    if (!item || String(item.status || 'pending') !== 'pending') {
      await safeEphemeralInteraction(interaction, '❌ Không cho sửa item đã completed/failed.');
      return true;
    }
    session.selectedItemIndex = index;
    session.step = 'EDIT_ITEM_FIELD';
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: `Bạn muốn sửa gì ở Message #${index + 1}?`,
      components: createEditItemFieldRows()
    });
    return true;
  }

  if (customId === 'edit_time' || customId === 'edit_item_time') {
    session.step = 'EDIT_WAIT_TIME';
    if (customId === 'edit_time') session.selectedItemIndex = null;
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, 'Nhập giờ mới theo format HH:mm:');
    return true;
  }

  if (customId === 'edit_message' || customId === 'edit_item_message') {
    session.step = 'EDIT_WAIT_MESSAGE';
    if (customId === 'edit_message') session.selectedItemIndex = null;
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, 'Nhập nội dung mới:');
    return true;
  }

  if (customId === 'edit_react' || customId === 'edit_item_react') {
    if (customId === 'edit_react') session.selectedItemIndex = null;
    session.step = 'EDIT_WAIT_REACT';
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: 'Chọn trạng thái react:',
      components: createBooleanEditRows('edit_react_value', 'Có React', 'Không React')
    });
    return true;
  }

  if (customId === 'edit_react_value_yes' || customId === 'edit_react_value_no') {
    const shouldReact = customId === 'edit_react_value_yes';
    if (session.selectedItemIndex == null) {
      session.draft.scheduleItem.shouldReact = shouldReact;
    } else {
      session.draft.scheduleItems[session.selectedItemIndex].shouldReact = shouldReact;
    }
    if (session.step === 'EDIT_ALL_WAIT_REACT') {
      session.step = 'EDIT_WAIT_SHUTDOWN';
      setEditSession(userId, session);
      await safeEphemeralInteraction(interaction, {
        content: 'Chọn auto shutdown:',
        components: createBooleanEditRows('edit_shutdown_value', 'Bật Auto Shutdown', 'Tắt Auto Shutdown')
      });
      return true;
    }
    session.step = 'EDIT_CONFIRM';
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: createEditSummary(session.draft),
      components: createUpdateConfirmRows()
    });
    return true;
  }

  if (customId === 'edit_autoshutdown') {
    session.selectedItemIndex = null;
    session.step = 'EDIT_WAIT_SHUTDOWN';
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: 'Chọn auto shutdown:',
      components: createBooleanEditRows('edit_shutdown_value', 'Bật Auto Shutdown', 'Tắt Auto Shutdown')
    });
    return true;
  }

  if (customId === 'edit_shutdown_value_yes' || customId === 'edit_shutdown_value_no') {
    const enabled = customId === 'edit_shutdown_value_yes';
    session.draft.autoShutdownEnabled = enabled;
    if (getScheduleMode(session.draft) === 'single' && session.draft.scheduleItem) {
      session.draft.scheduleItem.autoShutdownEnabled = enabled;
    } else if (Array.isArray(session.draft.scheduleItems)) {
      session.draft.scheduleItems = session.draft.scheduleItems.map((item) => ({ ...item, autoShutdownEnabled: false }));
    }
    session.step = 'EDIT_CONFIRM';
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: createEditSummary(session.draft),
      components: createUpdateConfirmRows()
    });
    return true;
  }

  if (customId === 'edit_target' || customId === 'edit_all') {
    const targets = await actions.getAvailableTargets();
    if (!targets.length) {
      await safeEphemeralInteraction(interaction, '❌ Không tìm thấy target đã lưu trong app.');
      return true;
    }
    session.step = customId === 'edit_all' ? 'EDIT_ALL_TARGET' : 'EDIT_WAIT_TARGET';
    session.targets = targets;
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: 'Chọn target mới:',
      components: createEditTargetSelectRows(targets)
    });
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'edit_target_select') {
    const target = session.targets?.find((item) => item.id === interaction.values[0]);
    if (!target) {
      await safeEphemeralInteraction(interaction, '❌ Target không tồn tại trong danh sách app.');
      return true;
    }
    session.draft.groupChatUrl = target.url;
    session.draft.chatName = target.title;
    if (session.step === 'EDIT_ALL_TARGET' && getScheduleMode(session.draft) === 'single') {
      session.step = 'EDIT_ALL_WAIT_MESSAGE';
      setEditSession(userId, session);
      await safeEphemeralInteraction(interaction, 'Nhập nội dung mới:');
      return true;
    }
    session.step = 'EDIT_CONFIRM';
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: createEditSummary(session.draft),
      components: createUpdateConfirmRows()
    });
    return true;
  }

  if (customId === 'edit_item_delete') {
    const items = session.draft.scheduleItems || [];
    if (items.length <= 2) {
      await safeEphemeralInteraction(interaction, '❌ Multiple Schedule phải có tối thiểu 2 message.');
      return true;
    }
    const item = items[session.selectedItemIndex];
    if (!item || String(item.status || 'pending') !== 'pending') {
      await safeEphemeralInteraction(interaction, '❌ Không cho xoá item đã completed/failed.');
      return true;
    }
    session.draft.scheduleItems = items.filter((_item, index) => index !== session.selectedItemIndex);
    session.selectedItemIndex = null;
    session.step = 'EDIT_CONFIRM';
    setEditSession(userId, session);
    await safeEphemeralInteraction(interaction, {
      content: createEditSummary(session.draft),
      components: createUpdateConfirmRows()
    });
    return true;
  }

  if (customId === 'edit_confirm_update') {
    if (!session.scheduleId || !session.draft || !isPendingSchedule(session.draft)) {
      await safeEphemeralInteraction(interaction, '❌ Chỉ có thể sửa schedule đang Pending.');
      return true;
    }
    const result = await actions.updateScheduleFromDiscord(session.scheduleId, session.draft);
    if (!result?.success) throw new Error(result?.reason || 'Không cập nhật được schedule.');
    const updatedId = session.scheduleId;
    resetEditSession(userId);
    await refreshPanel(actions);
    await safeEphemeralInteraction(interaction, `✅ Schedule #${updatedId} đã được cập nhật.`);
    return true;
  }

  return false;
}

async function handleScheduleInteraction(interaction, actions) {
  const customId = interaction.customId || '';
  const isScheduleInteraction = customId.startsWith('schedule_');
  if (!isScheduleInteraction) return false;

  const userId = interaction.user.id;

  if (customId === 'schedule_cancel') {
    await safeReplyInteraction(interaction, '❌ Schedule creation cancelled.');
    resetScheduleSession(userId);
    return true;
  }

  const session = touchScheduleSession(userId);
  if (!session) {
    await safeReplyInteraction(interaction, '⏰ Schedule creation expired. Please run !schedule again.');
    return true;
  }

  if (interaction.isStringSelectMenu() && customId === 'schedule_target_select') {
    const targetId = interaction.values[0];
    const target = session.targets.find((item) => item.id === targetId);
    if (!target) {
      await safeReplyInteraction(interaction, '❌ Target không tồn tại trong danh sách app.');
      return true;
    }

    session.target = target;
    session.step = 'SELECT_MODE';
    setScheduleSession(userId, session);
    await safeReplyInteraction(interaction, {
      content: 'Bạn muốn tạo lịch kiểu nào?',
      components: createScheduleModeRows()
    });
    return true;
  }

  if (!interaction.isButton()) return true;

  if (customId === 'schedule_mode_single') {
    session.mode = 'single';
    session.step = 'WAITING_SINGLE_MESSAGE';
    setScheduleSession(userId, session);
    await safeReplyInteraction(interaction, 'Nhập nội dung tin nhắn cần gửi:');
    return true;
  }

  if (customId === 'schedule_mode_multiple') {
    session.mode = 'multiple';
    session.step = 'WAITING_MULTI_MESSAGE';
    session.items = [];
    setScheduleSession(userId, session);
    await safeReplyInteraction(interaction, [
      'Multiple Schedule',
      '',
      'Mặc định cần tối thiểu 2 message.',
      'Bắt đầu nhập Message #1.'
    ].join('\n'));
    return true;
  }

  if (customId === 'schedule_react_yes' || customId === 'schedule_react_no') {
    const shouldReact = customId === 'schedule_react_yes';

    if (session.mode === 'single' && session.step === 'WAITING_SINGLE_REACT') {
      session.draft.shouldReact = shouldReact;
      session.step = 'WAITING_SINGLE_SHUTDOWN';
      setScheduleSession(userId, session);
      await safeReplyInteraction(interaction, {
        content: 'Sau khi gửi xong có tự động tắt máy không?',
        components: createScheduleAutoShutdownRows()
      });
      return true;
    }

    if (session.mode === 'multiple' && session.step === 'WAITING_MULTI_REACT') {
      session.currentItem.shouldReact = shouldReact;
      session.items.push({
        message: session.currentItem.message,
        time: session.currentItem.time,
        shouldReact
      });
      session.currentItem = null;
      session.step = 'MULTI_NEXT';
      setScheduleSession(userId, session);
      await safeReplyInteraction(interaction, {
        content: 'Bạn muốn làm gì tiếp?',
        components: createMultipleNextRows()
      });
      return true;
    }

    await safeReplyInteraction(interaction, '❌ Bước hiện tại không hợp lệ. Hãy chạy !schedule lại nếu cần.');
    return true;
  }

  if (customId === 'schedule_multi_add') {
    if (session.mode !== 'multiple' || session.step !== 'MULTI_NEXT') {
      await safeReplyInteraction(interaction, '❌ Bước hiện tại không hợp lệ.');
      return true;
    }
    session.step = 'WAITING_MULTI_MESSAGE';
    setScheduleSession(userId, session);
    await safeReplyInteraction(interaction, `Nhập nội dung Message #${getCurrentItemNumber(session)}:`);
    return true;
  }

  if (customId === 'schedule_multi_done') {
    if (session.mode !== 'multiple' || session.step !== 'MULTI_NEXT') {
      await safeReplyInteraction(interaction, '❌ Bước hiện tại không hợp lệ.');
      return true;
    }
    if (session.items.length < 2) {
      await safeReplyInteraction(interaction, [
        '❌ Multiple Schedule cần tối thiểu 2 message.',
        'Vui lòng thêm ít nhất 1 message nữa.'
      ].join('\n'));
      return true;
    }
    session.step = 'WAITING_MULTI_SHUTDOWN';
    setScheduleSession(userId, session);
    await safeReplyInteraction(interaction, {
      content: 'Sau khi tất cả message hoàn thành, có tự động tắt máy không?',
      components: createScheduleAutoShutdownRows()
    });
    return true;
  }

  if (customId === 'schedule_shutdown_yes' || customId === 'schedule_shutdown_no') {
    const autoShutdown = customId === 'schedule_shutdown_yes';
    session.draft.autoShutdown = autoShutdown;

    if (session.mode === 'single' && session.step === 'WAITING_SINGLE_SHUTDOWN') {
      session.step = 'CONFIRM';
      setScheduleSession(userId, session);
      await safeReplyInteraction(interaction, {
        content: createSingleSummary(session),
        components: createScheduleConfirmRows()
      });
      return true;
    }

    if (session.mode === 'multiple' && session.step === 'WAITING_MULTI_SHUTDOWN') {
      session.step = 'CONFIRM';
      setScheduleSession(userId, session);
      await safeReplyInteraction(interaction, {
        content: createMultipleSummary(session),
        components: createScheduleConfirmRows()
      });
      return true;
    }

    await safeReplyInteraction(interaction, '❌ Bước hiện tại không hợp lệ.');
    return true;
  }

  if (customId === 'schedule_confirm') {
    if (session.step !== 'CONFIRM') {
      await safeReplyInteraction(interaction, '❌ Chưa đủ thông tin để tạo lịch.');
      return true;
    }

    const payload = buildSchedulePayload(session);
    const result = await actions.createScheduleFromDiscord(payload);
    if (!result?.success) {
      throw new Error(result?.reason || 'Không tạo được schedule.');
    }

    resetScheduleSession(userId);
    await refreshPanel(actions);
    await safeReplyInteraction(interaction, [
      '✅ Schedule created successfully',
      '',
      `Target: ${payload.title}`,
      `Mode: ${payload.scheduleMode === 'multiple' ? 'Multiple' : 'Single'}`,
      `Messages: ${payload.scheduleMode === 'multiple' ? payload.scheduleItems.length : 1}`
    ].join('\n'));
    return true;
  }

  return false;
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
      '!panel',
      '!schedule',
      '!edit',
      '!delete'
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
  const nextPayload = typeof payload === 'string' ? truncate(payload) : payload;
  try {
    return await message.reply(nextPayload);
  } catch (error) {
    console.warn(`[DiscordRemoteControl] Reply failed, falling back to channel.send: ${error.message}`);
    return message.channel.send(nextPayload);
  }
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
  const token = String(process.env.DISCORD_BOT_TOKEN || '').trim();
  const allowedUserId = String(process.env.DISCORD_ALLOWED_USER_ID || '').trim();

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
    console.log(`[DiscordRemoteControl] Allowed user id: ${allowedUserId}`);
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
    const authorId = String(message.author.id || '');
    const content = String(message.content || '').trim();

    if (authorId !== allowedUserId) {
      if (content.startsWith('!')) {
        console.warn(`[DiscordRemoteControl] Ignored command from unauthorized user ${authorId} in ${getChannelLabel(message.channel)}`);
      }
      return;
    }

    if (!content) {
      console.warn([
        '[DiscordRemoteControl] Received a message from the allowed user, but content is empty.',
        'Enable the Message Content Intent in the Discord Developer Portal and verify channel permissions.'
      ].join(' '));
      await sendDiscordNotification([
        '⚠️ Discord Remote Control cannot read message content.',
        '',
        'Enable Message Content Intent for the bot in Discord Developer Portal, then restart Messenger Scheduler.'
      ].join('\n')).catch(() => {});
      return;
    }

    if (content.toLowerCase() === 'cancel' && await cancelAnyWizard(message.author.id, message.channel)) return;
    if (await handleScheduleTextMessage(message)) return;
    if (await handleEditTextMessage(message)) return;
    if (!content.startsWith('!')) return;

    try {
      const [command, ...args] = content.split(/\s+/);
      const normalized = command.toLowerCase();
      console.log(`[DiscordRemoteControl] Command ${normalized} from ${authorId} in ${getChannelLabel(message.channel)}`);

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
        panelMessage = await upsertPanel(actions, message.channel, { recreate: true });
        if (!panelMessage) {
          await safeReplyMessage(message, '❌ Không mở được panel trong channel này.');
          return;
        }
        await safeReplyMessage(message, `Panel ready: ${panelMessage.url || `#${panelMessage.id}`}`);
        return;
      }

      if (normalized === '!schedule') {
        await beginScheduleWizard(message, actions);
        return;
      }

      if (normalized === '!edit') {
        await beginEditScheduleFlow(message, actions, false);
        return;
      }

      if (normalized === '!delete') {
        await beginDeleteScheduleFlow(message, actions, false);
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
        content: 'Bạn không có quyền dùng chức năng này.',
        ephemeral: true
      }).catch(() => {});
      return;
    }

    try {
      if (await handleScheduleInteraction(interaction, actions)) return;
      if (await handleEditInteraction(interaction, actions)) return;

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
          await beginScheduleWizardFromInteraction(interaction, actions);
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
