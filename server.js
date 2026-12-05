require('dotenv').config();
const express = require('express');
const session = require('express-session');
const axios = require('axios');
const mongoose = require('mongoose');

const app = express();
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(session({
  secret: process.env.SESSION_SECRET || 'veluo-secret-key',
  resave: false,
  saveUninitialized: false
}));

const botDataSchema = new mongoose.Schema({
  _id: { type: String, required: true },
  payload: { type: mongoose.Schema.Types.Mixed, default: {} }
}, { minimize: false });

const BotData = mongoose.models.BotData || mongoose.model('BotData', botDataSchema);

const COMMAND_GROUPS = [
  { id: 'system', title: 'السيستم (System)', commands: ['botinfo', 'serverstats', 'cmdlist'] },
  { id: 'moderation', title: 'أوامر الإشراف (Moderation)', commands: ['ban', 'kick', 'mute', 'unmute', 'clear', 'lock', 'unlock', 'slowmode'] },
  { id: 'protection', title: 'الحماية (Protection)', commands: ['antilink', 'antiraid'] },
  { id: 'tickets', title: 'التذاكر (Tickets)', commands: ['ticketsetup', 'new', 'close'] },
  { id: 'games', title: 'الألعاب (Games)', commands: ['dice', 'coinflip', 'guess', 'rps', 'math', '8ball', 'choose', 'luck', 'joke'] }
];

const COMMAND_KEYS = COMMAND_GROUPS.flatMap((g) => g.commands);

function buildDefaultCommands() {
  const obj = {};
  for (const key of COMMAND_KEYS) obj[key] = true;
  return obj;
}

function buildDefaultLabels() {
  const obj = {};
  for (const key of COMMAND_KEYS) obj[key] = key;
  return obj;
}

function normalizeLabels(rawLabels) {
  const clean = buildDefaultLabels();
  if (!rawLabels || typeof rawLabels !== 'object') return clean;
  for (const key of COMMAND_KEYS) {
    const val = rawLabels[key];
    if (typeof val === 'string' && val.trim()) {
      clean[key] = val.trim().replace(/^[!#]+/, '');
    }
  }
  return clean;
}

function normalizeAliases(rawAliases, commandLabels) {
  const clean = {};
  if (rawAliases && typeof rawAliases === 'object') {
    for (const [aliasKey, targetCmd] of Object.entries(rawAliases)) {
      const k = String(aliasKey || '').trim().replace(/^[!#]+/, '').toLowerCase();
      const v = String(targetCmd || '').trim().replace(/^[!#]+/, '').toLowerCase();
      if (k && v && COMMAND_KEYS.includes(v)) clean[k] = v;
    }
  }
  if (commandLabels && typeof commandLabels === 'object') {
    for (const cmdKey of COMMAND_KEYS) {
      const customName = String(commandLabels[cmdKey] || '').trim().replace(/^[!#]+/, '').toLowerCase();
      if (customName && customName !== cmdKey.toLowerCase() && !clean[customName]) {
        clean[customName] = cmdKey;
      }
    }
  }
  return clean;
}

function formatAliasesText(aliasesObj) {
  return Object.entries(aliasesObj || {}).map(([k, v]) => `${k} = ${v}`).join('\n'); }  function parseAliasesText(text) { const result = {}; if (!text \vert{}\vert{} typeof text !== 'string') return result; for (const line of text.split(/\r?\n/)) { const trimmed = line.trim(); if (!trimmed) continue; const parts = trimmed.split(/=\vert{}:\vert{}->/); if (parts.length < 2) continue; const alias = parts[0].trim().replace(/^[!#]+/, '').toLowerCase(); const target = parts[1].trim().replace(/^[!#]+/, '').toLowerCase(); if (alias && target && COMMAND_KEYS.includes(target)) result[alias] = target; } return result; }  function escapeHtml(str) { return String(str ?? '') .replace(/&/g, '&amp;') .replace(/"/g, '&quot;') .replace(/</g, '&lt;') .replace(/>/g, '&gt;'); }  function normalizePayload(rawPayload) { const base = rawPayload && typeof rawPayload === 'object' ? rawPayload : {}; const rawConfig = base.config && typeof base.config === 'object' ? base.config : {}; const rawCommands = base.commands && typeof base.commands === 'object' ? base.commands : (rawConfig.commands && typeof rawConfig.commands === 'object' ? rawConfig.commands : {});  const commands = buildDefaultCommands(); for (const key of COMMAND_KEYS) { if (typeof rawCommands[key] === 'boolean') commands[key] = rawCommands[key]; }  const commandLabels = normalizeLabels(base.commandLabels ?? rawConfig.commandLabels ?? {}); const aliases = normalizeAliases(base.aliases ?? rawConfig.aliases ?? {}, commandLabels); const antiLink = Boolean(base.antiLink ?? rawConfig.antiLink ?? base.protection?.antiLink?.enabled ?? false); const antiRaid = Boolean(base.antiRaid ?? rawConfig.antiRaid ?? base.protection?.antiRaid?.enabled ?? false);  return { ...base, prefix: typeof base.prefix === 'string' && base.prefix.trim() ? base.prefix.trim() : '#', welcomeChannel: typeof base.welcomeChannel === 'string' ? base.welcomeChannel : '', welcomeMessage: typeof base.welcomeMessage === 'string' ? base.welcomeMessage : 'مرحباً {user} في {server}!', autoModEnabled: Boolean(base.autoModEnabled ?? true), commands, commandLabels, aliases, antiLink, antiRaid, config: { ...rawConfig, commands, commandLabels, aliases, antiLink, antiRaid }, protection: { ...(base.protection && typeof base.protection === 'object' ? base.protection : {}), antiLink: { ...(base.protection?.antiLink \vert{}\vert{} {}), enabled: antiLink }, antiRaid: { ...(base.protection?.antiRaid \vert{}\vert{} {}), enabled: antiRaid } } }; }  async function connectDB() { if (mongoose.connection.readyState === 1) return; await mongoose.connect(process.env.MONGODB_URI); }  async function getConfig() { await connectDB(); let doc = await BotData.findById('main_bot_data').lean(); if (!doc) doc = await BotData.findOne({}).lean(); const docId = doc ? doc._id : 'main_bot_data'; const payload = normalizePayload(doc ? doc.payload : {}); return { id: docId, payload }; }  async function saveFullConfig(updates) { await connectDB(); const { id, payload } = await getConfig();  const updatedCommands = buildDefaultCommands(); const sourceCommands = updates.commands \vert{}\vert{} payload.commands; for (const key of COMMAND_KEYS) { updatedCommands[key] = Boolean(sourceCommands && sourceCommands[key]); }  const cleanLabels = normalizeLabels(updates.commandLabels \vert{}\vert{} payload.commandLabels); const cleanAliases = normalizeAliases(updates.aliases ?? payload.aliases, cleanLabels); const cleanPrefix = typeof updates.prefix === 'string' && updates.prefix.trim() ? updates.prefix.trim() : (payload.prefix \vert{}\vert{} '#'); const cleanAntiLink = typeof updates.antiLink === 'boolean' ? updates.antiLink : Boolean(payload.antiLink); const cleanAntiRaid = typeof updates.antiRaid === 'boolean' ? updates.antiRaid : Boolean(payload.antiRaid); const cleanWelcomeChannel = typeof updates.welcomeChannel === 'string' ? updates.welcomeChannel.trim() : payload.welcomeChannel; const cleanWelcomeMessage = typeof updates.welcomeMessage === 'string' && updates.welcomeMessage.trim() ? updates.welcomeMessage.trim() : payload.welcomeMessage; const cleanAutoMod = typeof updates.autoModEnabled === 'boolean' ? updates.autoModEnabled : Boolean(payload.autoModEnabled);  const nextPayload = normalizePayload({ ...payload, prefix: cleanPrefix, welcomeChannel: cleanWelcomeChannel, welcomeMessage: cleanWelcomeMessage, autoModEnabled: cleanAutoMod, commands: updatedCommands, commandLabels: cleanLabels, aliases: cleanAliases, antiLink: cleanAntiLink, antiRaid: cleanAntiRaid, config: { ...(payload.config \vert{}\vert{} {}), commands: updatedCommands, commandLabels: cleanLabels, aliases: cleanAliases, antiLink: cleanAntiLink, antiRaid: cleanAntiRaid }, protection: { ...(payload.protection \vert{}\vert{} {}), antiLink: { ...(payload.protection?.antiLink \vert{}\vert{} {}), enabled: cleanAntiLink }, antiRaid: { ...(payload.protection?.antiRaid \vert{}\vert{} {}), enabled: cleanAntiRaid } }, updatedAt: new Date().toISOString() });  await BotData.findByIdAndUpdate(id, { $set: { payload: nextPayload } }, { upsert: true, new: true }); return nextPayload; }  function layoutShell({ title, bodyHtml, user, guildName, activeTab = 'general' }) { const inviteUrl = `https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(process.env.DISCORD_CLIENT_ID || '')}&permissions=8&scope=bot%20applications.commands`;
  const avatarUrl = user?.avatar
    ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png`
    : 'https://cdn.discordapp.com/embed/avatars/0.png';

  const navItem = (tab, label, icon) => `
    <a href="/dashboard?tab=${tab}" class="nav-row ${activeTab === tab ? 'active' : ''}">
      <span class="nav-right"><span>${icon}</span><span>${label}</span></span>
      <span class="nav-arrow">&lt;</span>
    </a>
  `;

  const drawerHtml = user ? `
    <aside id="sideDrawer" class="drawer">
      <div class="drawer-head">
        <div class="server-pill">${escapeHtml(guildName || 'Veluo Server')}</div>
        <button type="button" class="close-btn" onclick="toggleDrawer(false)">✕</button>
      </div>
      <div class="drawer-group-title">إعدادات الإشراف</div>
      ${navItem('general', 'عام', '⚙️')}
      ${navItem('moderation', 'أوامر الإشراف', '🔨')}
      ${navItem('automod', 'المشرف الآلي', '🤖')}
      ${navItem('protection', 'الحماية', '🛡️')}
      <div class="drawer-group-title">الإعدادات العامة</div>
      ${navItem('tickets', 'التذاكر', '🎫')}
      ${navItem('welcome', 'الترحيب', '👋')}
      ${navItem('commands', 'الأوامر', '>_')}
      ${navItem('games', 'الألعاب', '🎮')}
      <div class="drawer-footer">
        <a href="/servers" class="switch-server-link">تغيير السيرفر</a>
        <a href="/logout" class="logout-link">تسجيل الخروج</a>
      </div>
    </aside>
    <div id="drawerBackdrop" class="backdrop" onclick="toggleDrawer(false)"></div>
  ` : '';

  return `
    <html dir="rtl" lang="ar">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>${escapeHtml(title)}</title>
      <style>
        :root {
          --bg: #070812;
          --surface: #0e1022;
          --surface-2: #151833;
          --border: rgba(255,255,255,0.08);
          --gold-grad: linear-gradient(90deg, #b88a2a 0%, #e7c267 50%, #b88a2a 100%);
          --purple: #5b65f2;
          --text: #f3f4f8;
          --muted: #98a0b8;
        }
        * { box-sizing: border-box; }
        body {
          margin: 0;
          font-family: system-ui, -apple-system, sans-serif;
          background: radial-gradient(circle at top, #151936 0%, var(--bg) 55%);
          color: var(--text);
          min-height: 100vh;
        }
        .topbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 12px 18px;
          background: rgba(9, 11, 24, 0.9);
          border-bottom: 1px solid var(--border);
          position: sticky;
          top: 0;
          z-index: 30;
        }
        .
