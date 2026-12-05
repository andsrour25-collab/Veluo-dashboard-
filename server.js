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

const COMMAND_KEYS = COMMAND_GROUPS.reduce(function (acc, g) {
  return acc.concat(g.commands);
}, []);

function buildDefaultCommands() {
  const obj = {};
  for (let i = 0; i < COMMAND_KEYS.length; i++) {
    obj[COMMAND_KEYS[i]] = true;
  }
  return obj;
}

function buildDefaultLabels() {
  const obj = {};
  for (let i = 0; i < COMMAND_KEYS.length; i++) {
    obj[COMMAND_KEYS[i]] = COMMAND_KEYS[i];
  }
  return obj;
}

function normalizeLabels(rawLabels) {
  const clean = buildDefaultLabels();
  if (!rawLabels || typeof rawLabels !== 'object') return clean;
  for (let i = 0; i < COMMAND_KEYS.length; i++) {
    const key = COMMAND_KEYS[i];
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
    const entries = Object.entries(rawAliases);
    for (let i = 0; i < entries.length; i++) {
      const k = String(entries[i][0] || '').trim().replace(/^[!#]+/, '').toLowerCase();
      const v = String(entries[i][1] || '').trim().replace(/^[!#]+/, '').toLowerCase();
      if (k && v && COMMAND_KEYS.indexOf(v) !== -1) {
        clean[k] = v;
      }
    }
  }
  if (commandLabels && typeof commandLabels === 'object') {
    for (let j = 0; j < COMMAND_KEYS.length; j++) {
      const cmdKey = COMMAND_KEYS[j];
      const customName = String(commandLabels[cmdKey] || '').trim().replace(/^[!#]+/, '').toLowerCase();
      if (customName && customName !== cmdKey.toLowerCase() && !clean[customName]) {
        clean[customName] = cmdKey;
      }
    }
  }
  return clean;
}

function parseAliasesText(text) {
  const result = {};
  if (!text || typeof text !== 'string') return result;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/=|:|->/);
    if (parts.length < 2) continue;
    const alias = parts[0].trim().replace(/^[!#]+/, '').toLowerCase();
    const target = parts[1].trim().replace(/^[!#]+/, '').toLowerCase();
    if (alias && target && COMMAND_KEYS.indexOf(target) !== -1) {
      result[alias] = target;
    }
  }
  return result;
}

function normalizePayload(rawPayload) {
  const base = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
  const rawConfig = base.config && typeof base.config === 'object' ? base.config : {};
  const rawCommands = base.commands && typeof base.commands === 'object'
    ? base.commands
    : (rawConfig.commands && typeof rawConfig.commands === 'object' ? rawConfig.commands : {});

  const commands = buildDefaultCommands();
  for (let i = 0; i < COMMAND_KEYS.length; i++) {
    const key = COMMAND_KEYS[i];
    if (typeof rawCommands[key] === 'boolean') {
      commands[key] = rawCommands[key];
    }
  }

  const commandLabels = normalizeLabels(
    base.commandLabels !== undefined ? base.commandLabels : rawConfig.commandLabels
  );
  const aliases = normalizeAliases(
    base.aliases !== undefined ? base.aliases : rawConfig.aliases,
    commandLabels
  );
  const prot = base.protection && typeof base.protection === 'object' ? base.protection : {};
  const protLink = prot.antiLink && typeof prot.antiLink === 'object' ? prot.antiLink : {};
  const protRaid = prot.antiRaid && typeof prot.antiRaid === 'object' ? prot.antiRaid : {};

  const antiLink = Boolean(
    base.antiLink !== undefined ? base.antiLink : (rawConfig.antiLink !== undefined ? rawConfig.antiLink : protLink.enabled)
  );
  const antiRaid = Boolean(
    base.antiRaid !== undefined ? base.antiRaid : (rawConfig.antiRaid !== undefined ? rawConfig.antiRaid : protRaid.enabled)
  );

  return Object.assign({}, base, {
    prefix: typeof base.prefix === 'string' && base.prefix.trim() ? base.prefix.trim() : '#',
    welcomeChannel: typeof base.welcomeChannel === 'string' ? base.welcomeChannel : '',
    welcomeMessage: typeof base.welcomeMessage === 'string' ? base.welcomeMessage : 'مرحباً {user} في {server}!',
    autoModEnabled: Boolean(base.autoModEnabled !== undefined ? base.autoModEnabled : true),
    commands: commands,
    commandLabels: commandLabels,
    aliases: aliases,
    antiLink: antiLink,
    antiRaid: antiRaid,
    config: Object.assign({}, rawConfig, {
      commands: commands,
      commandLabels: commandLabels,
      aliases: aliases,
      antiLink: antiLink,
      antiRaid: antiRaid
    }),
    protection: Object.assign({}, prot, {
      antiLink: Object.assign({}, protLink, { enabled: antiLink }),
      antiRaid: Object.assign({}, protRaid, { enabled: antiRaid })
    })
  });
}

async function connectDB() {
  if (mongoose.connection.readyState === 1) return;
  if (!process.env.MONGODB_URI) return;
  await mongoose.connect(process.env.MONGODB_URI);
}

async function getConfig() {
  try {
    await connectDB();
    if (mongoose.connection.readyState === 1) {
      let doc = await BotData.findById('main_bot_data').lean();
      if (!doc) doc = await BotData.findOne({}).lean();
      const docId = doc ? doc._id : 'main_bot_data';
      const payload = normalizePayload(doc ? doc.payload : {});
      return { id: docId, payload: payload };
    }
  } catch (e) {
    console.error('MongoDB read error:', e.message);
  }
  return { id: 'main_bot_data', payload: normalizePayload({}) };
}

async function saveFullConfig(updates) {
  await connectDB();
  const current = await getConfig();
  const id = current.id;
  const payload = current.payload;

  const updatedCommands = buildDefaultCommands();
  const sourceCommands = updates.commands || payload.commands;
  for (let i = 0; i < COMMAND_KEYS.length; i++) {
    const key = COMMAND_KEYS[i];
    updatedCommands[key] = Boolean(sourceCommands && sourceCommands[key]);
  }

  const cleanLabels = normalizeLabels(updates.commandLabels || payload.commandLabels);
  const cleanAliases = normalizeAliases(
    updates.aliases !== undefined ? updates.aliases : payload.aliases,
    cleanLabels
  );
  const cleanPrefix = typeof updates.prefix === 'string' && updates.prefix.trim()
    ? updates.prefix.trim()
    : (payload.prefix || '#');
  const cleanAntiLink = typeof updates.antiLink === 'boolean' ? updates.antiLink : Boolean(payload.antiLink);
  const cleanAntiRaid = typeof updates.antiRaid === 'boolean' ? updates.antiRaid : Boolean(payload.antiRaid);
  const cleanWelcomeChannel = typeof updates.welcomeChannel === 'string'
    ? updates.welcomeChannel.trim()
    : payload.welcomeChannel;
  const cleanWelcomeMessage = typeof updates.welcomeMessage === 'string' && updates.welcomeMessage.trim()
    ? updates.welcomeMessage.trim()
    : payload.welcomeMessage;
  const cleanAutoMod = typeof updates.autoModEnabled === 'boolean'
    ? updates.autoModEnabled
    : Boolean(payload.autoModEnabled);

  const prevConfig = payload.config && typeof payload.config === 'object' ? payload.config : {};
  const prevProt = payload.protection && typeof payload.protection === 'object' ? payload.protection : {};
  const prevProtLink = prevProt.antiLink && typeof prevProt.antiLink === 'object' ? prevProt.antiLink : {};
  const prevProtRaid = prevProt.antiRaid && typeof prevProt.antiRaid === 'object' ? prevProt.antiRaid : {};

  const nextPayload = normalizePayload(Object.assign({}, payload, {
    prefix: cleanPrefix,
    welcomeChannel: cleanWelcomeChannel,
    welcomeMessage: cleanWelcomeMessage,
    autoModEnabled: cleanAutoMod,
    commands: updatedCommands,
    commandLabels: cleanLabels,
    aliases: cleanAliases,
    antiLink: cleanAntiLink,
    antiRaid: cleanAntiRaid,
    config: Object.assign({}, prevConfig, {
      commands: updatedCommands,
      commandLabels: cleanLabels,
      aliases: cleanAliases,
      antiLink: cleanAntiLink,
      antiRaid: cleanAntiRaid
    }),
    protection: Object.assign({}, prevProt, {
      antiLink: Object.assign({}, prevProtLink, { enabled: cleanAntiLink }),
      antiRaid: Object.assign({}, prevProtRaid, { enabled: cleanAntiRaid })
    }),
    updatedAt: new Date().toISOString()
  }));

  if (mongoose.connection.readyState === 1) {
    await BotData.findByIdAndUpdate(id, { $set: { payload: nextPayload } }, { upsert: true, new: true });
  }
  return nextPayload;
}

function buildHtml(initialState) {
  const safeJson = JSON.stringify(initialState).replace(/</g, '\\u003c');
  const lines = [
    '<!DOCTYPE html>',
    '<html dir="rtl" lang="ar">',
    '<head>',
    '<meta charset="UTF-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
    '<title>Veluo Bot - Dashboard</title>',
    '<style>',
    'body{margin:0;font-family:system-ui,sans-serif;background:#090b18;color:#f3f4f8;}',
    '.topbar{display:flex;align-items:center;justify-content:space-between;padding:12px 18px;background:#0d1024;border-bottom:1px solid #1e2342;position:sticky;top:0;z-index:20;}',
    '.logo{font-weight:900;font-size:22px;color:#e7c267;text-decoration:none;}',
    '.btn{padding:10px 16px;border-radius:8px;border:none;cursor:pointer;font-weight:700;text-decoration:none;display:inline-block;}',
    '.btn-gold{background:#e7c267;color:#111;width:100%;text-align:center;}',
    '.btn-purple{background:#5b65f2;color:#fff;}',
    '.btn-dark{background:#161a36;color:#fff;border:1px solid #262c54;width:100%;text-align:center;margin-top:10px;}',
    '.wrap{max-width:980px;margin:0 auto;padding:20px 14px 60px;}',
    '.card{background:#0f1329;border:1px solid #1e2342;border-radius:12px;padding:18px;margin-bottom:14px;}',
    '.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(215px,1fr));gap:10px;}',
    '.box{background:#151a38;border:1px solid #252c57;border-radius:10px;padding:12px;}',
    'input[type=text],textarea{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid #2a315e;background:#090b18;color:#fff;margin-top:6px;}',
    '.drawer{position:fixed;top:0;right:-290px;width:275px;height:100vh;background:#0c0f21;border-left:1px solid #1e2342;z-index:50;transition:right .2s;padding:14px;overflow-y:auto;}',
    '.drawer.open{right:0;}',
    '.navbtn{display:block;width:100%;text-align:right;background:none;border:none;color:#f3f4f8;padding:10px;border-radius:8px;cursor:pointer;font-size:14px;margin-bottom:4px;}',
    '.navbtn:hover,.navbtn.active{background:#181e40;}',
    '</style>',
    '</head>',
    '<body>',
    '<div class="topbar"><div id="topLeft"></div><a href="#" id="logoLink" class="logo">VELUO</a></div>',
    '<div id="drawer" class="drawer"></div>',
    '<div id="app" class="wrap"></div>',
    '<script>',
    'var S = ' + safeJson + ';',
    'S.view = S.loggedIn ? "servers" : "home";',
    'S.tab = "general";',
    'function esc(x){return String(x==null?"":x).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}',
    'function openMenu(v){var d=document.getElementById("drawer");if(v)d.classList.add("open");else d.classList.remove("open");
        
