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
      if (k && v && COMMAND_KEYS.indexOf(v) !== -1) {
        clean[k] = v;
      }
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

function parseAliasesText(text) {
  const result = {};
  if (!text || typeof text !== 'string') return result;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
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
  for (const key of COMMAND_KEYS) {
    if (typeof rawCommands[key] === 'boolean') commands[key] = rawCommands[key];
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
  for (const key of COMMAND_KEYS) {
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

const DASHBOARD_HTML = [
  '<!DOCTYPE html>',
  '<html dir="rtl" lang="ar">',
  '<head>',
  '<meta charset="UTF-8" />',
  '<meta name="viewport" content="width=device-width, initial-scale=1.0" />',
  '<title>Veluo Bot - Dashboard</title>',
  '<style>',
  ':root{--bg:#070812;--surface:#0e1022;--surface-2:#151833;--border:rgba(255,255,255,0.08);--gold-grad:linear-gradient(90deg,#b88a2a 0%,#e7c267 50%,#b88a2a 100%);--purple:#5b65f2;--text:#f3f4f8;--muted:#98a0b8;}',
  '*{box-sizing:border-box;}',
  'body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:radial-gradient(circle at top,#151936 0%,var(--bg) 55%);color:var(--text);min-height:100vh;}',
  '.topbar{display:flex;align-items:center;justify-content:space-between;padding:12px 18px;background:rgba(9,11,24,0.92);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:30;}',
  '.brand-logo{font-weight:900;font-size:24px;letter-spacing:1px;background:var(--gold-grad);-webkit-background-clip:text;-webkit-text-fill-color:transparent;text-decoration:none;}',
  '.top-actions{display:flex;align-items:center;gap:10px;}',
  '.avatar{width:34px;height:34px;border-radius:50%;border:1px solid #d4af5a;}',
  '.menu-btn{background:var(--surface-2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:7px 11px;font-size:16px;cursor:pointer;}',
  '.container{max-width:1000px;margin:0 auto;padding:22px 16px 60px;}',
  '.card{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:20px;margin-bottom:16px;}',
  '.btn-gold{display:block;width:100%;text-align:center;padding:13px 18px;border-radius:10px;background:var(--gold-grad);color:#141109;font-weight:800;text-decoration:none;border:none;cursor:pointer;font-size:15px;}',
  '.btn-purple{display:inline-block;padding:10px 16px;border-radius:9px;background:var(--purple);color:#fff;font-weight:700;text-decoration:none;border:none;cursor:pointer;font-size:14px;}',
  '.btn-dark{display:block;width:100%;text-align:center;padding:13px 18px;border-radius:10px;background:var(--surface-2);color:var(--text);border:1px solid var(--border);text-decoration:none;font-weight:700;margin-top:12px;cursor:pointer;}',
  '.drawer{position:fixed;top:0;right:-310px;width:295px;height:100vh;background:#0b0d1d;border-left:1px solid var(--border);z-index:60;transition:right 0.22s ease;padding:16px;overflow-y:auto;}',
  '.drawer.open{right:0;}',
  '.backdrop{display:none;position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:50;}',
  '.backdrop.open{display:block;}',
  '.drawer-head{display:flex;align-items:center;justify-content:space-between;background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:10px 12px;margin-bottom:14px;}',
  '.drawer-group-title{color:var(--muted);font-size:12px;margin:14px 4px 8px;}',
  '.nav-row{display:flex;align-items:center;justify-content:space-between;padding:11px 10px;border-radius:9px;color:var(--text);text-decoration:none;font-size:14px;margin-bottom:4px;cursor:pointer;background:none;border:none;width:100%;text-align:right;}',
  '.nav-row:hover,.nav-row.active{background:var(--surface-2);}',
  '.grid-cmds{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px;}',
  '.cmd-box{background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px;}',
  'input[type="text"],textarea{width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:#090b18;color:var(--text);font-family:inherit;}',
  '.toast{position:fixed;bottom:20px;left:50%;transform:translateX(-50%);background:#198754;color:#fff;padding:10px 18px;border-radius:9px;font-weight:700;display:none;z-index:80;}',
  '</style>',
  '</head>',
  '<body>',
  '<header class="topbar"><div class="top-actions" id="topActions"></div><a href="#" class="brand-logo" onclick="goHome(event)">VELUO</a></header>',
  '<aside id="sideDrawer" class="drawer"></aside>',
  '<div id="drawerBackdrop" class="backdrop" onclick="toggleDrawer(false)"></div>',
  '<main id="appRoot" class="container"></main>',
  '<div id="toast" class="toast">تم حفظ الإعدادات بنجاح</div>',
  '<script>',
  'var state={loggedIn:false,user:null,guilds:[],selectedGuildId:"",selectedGuildName:"Veluo Server",inviteUrl:"",groups:[],payload:null,view:"servers",tab:"general"};',
  'function esc(s){return String(s==null?"":s).replace(/&/g,"&amp;").replace(/"/g,"&quot;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}',
  'function showToast(msg){var t=document.getElementById("toast");t.textContent=msg||"تم الحفظ بنجاح";t.style.display="block";setTimeout(function(){t.style.display="none";},2400);}',
  'function toggleDrawer(open){var d=document.getElementById("sideDrawer");var b=document.getElementById("drawerBackdrop");if(!d||!b)return;if(open){d.classList.add("open");b.classList.add("open");}else{d.classList.remove("open");b.classList.remove("open");}}',
  'function goHome(e){e.preventDefault();state.view=state.loggedIn?"servers":"landing";render();}',
  'function renderDrawer(){',
  'var d=document.getElementById("sideDrawer");',
  'if(!state.loggedIn){d.innerHTML="";return;}',
  'var tabs=[{sec:"إعدادات الإشراف",items:[["general","عام","⚙️"],["moderation","أوامر الإشراف","🔨"],["automod","المشرف الآلي","🤖"],["protection","الحماية","🛡️"]]},{sec:"الإعدادات العامة",items:[["tickets","التذاكر","🎫"],["welcome","الترحيب","👋"],["commands","الأوامر",">_"],["games","الألعاب","🎮"]]}];',
  'var html="<div class=\\"drawer-head\\"><b>"+esc(state.selectedGuildName)+"</b><button class=\\"menu-btn\\" onclick=\\"toggleDrawer(false)\\">✕</button></div>";',
  'for(var i=0;i<tabs.length;i++){html+="<div class=\\"drawer-group-title\\">"+tabs[i].sec+"</div>";for(
    
