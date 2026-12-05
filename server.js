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

const COMMAND_KEYS = COMMAND_GROUPS.flatMap(function (g) {
  return g.commands;
});

function buildDefaultCommands() {
  const obj = {};
  for (const key of COMMAND_KEYS) {
    obj[key] = true;
  }
  return obj;
}

function buildDefaultLabels() {
  const obj = {};
  for (const key of COMMAND_KEYS) {
    obj[key] = key;
  }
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
      if (k && v && COMMAND_KEYS.includes(v)) {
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

function formatAliasesText(aliasesObj) {
  return Object.entries(aliasesObj || {})
    .map(function ([k, v]) {
      return k + ' = ' + v;
    })
    .join('\n');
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
    if (alias && target && COMMAND_KEYS.includes(target)) {
      result[alias] = target;
    }
  }
  return result;
}

function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function normalizePayload(rawPayload) {
  const base = rawPayload && typeof rawPayload === 'object' ? rawPayload : {};
  const rawConfig = base.config && typeof base.config === 'object' ? base.config : {};
  const rawCommands = base.commands && typeof base.commands === 'object'
    ? base.commands
    : (rawConfig.commands && typeof rawConfig.commands === 'object' ? rawConfig.commands : {});

  const commands = buildDefaultCommands();
  for (const key of COMMAND_KEYS) {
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
  await mongoose.connect(process.env.MONGODB_URI);
}

async function getConfig() {
  await connectDB();
  let doc = await BotData.findById('main_bot_data').lean();
  if (!doc) doc = await BotData.findOne({}).lean();
  const docId = doc ? doc._id : 'main_bot_data';
  const payload = normalizePayload(doc ? doc.payload : {});
  return { id: docId, payload: payload };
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

  await BotData.findByIdAndUpdate(id, { $set: { payload: nextPayload } }, { upsert: true, new: true });
  return nextPayload;
}

function layoutShell(opts) {
  const title = opts.title;
  const bodyHtml = opts.bodyHtml;
  const user = opts.user;
  const guildName = opts.guildName;
  const activeTab = opts.activeTab || 'general';

  const clientId = encodeURIComponent(process.env.DISCORD_CLIENT_ID || '');
  const inviteUrl = 'https://discord.com/api/oauth2/authorize?client_id=' + clientId + '&permissions=8&scope=bot%20applications.commands';
  const avatarUrl = (user && user.avatar)
    ? ('https://cdn.discordapp.com/avatars/' + user.id + '/' + user.avatar + '.png')
    : 'https://cdn.discordapp.com/embed/avatars/0.png';

  function navItem(tab, label, icon) {
    const cls = activeTab === tab ? 'nav-row active' : 'nav-row';
    return '<a href="/dashboard?tab=' + tab + '" class="' + cls + '"><span class="nav-right"><span>' + icon + '</span><span>' + label + '</span></span><span class="nav-arrow">&lt;</span></a>';
  }

  const drawerHtml = user ? (
    '<aside id="sideDrawer" class="drawer">' +
      '<div class="drawer-head"><div class="server-pill">' + escapeHtml(guildName || 'Veluo Server') + '</div><button type="button" class="close-btn" onclick="toggleDrawer(false)">✕</button></div>' +
      '<div class="drawer-group-title">إعدادات الإشراف</div>' +
      navItem('general', 'عام', '⚙️') +
      navItem('moderation', 'أوامر الإشراف', '🔨') +
      navItem('automod', 'المشرف الآلي', '🤖') +
      navItem('protection', 'الحماية', '🛡️') +
      '<div class="drawer-group-title">الإعدادات العامة</div>' +
      navItem('tickets', 'التذاكر', '🎫') +
      navItem('welcome', 'الترحيب', '👋') +
      navItem('commands', 'الأوامر', '&gt;_') +
      navItem('games', 'الألعاب', '🎮') +
      '<div class="drawer-footer"><a href="/servers" class="switch-server-link">تغيير السيرفر</a><a href="/logout" class="logout-link">تسجيل الخروج</a></div>' +
    '</aside>' +
    '<div id="drawerBackdrop" class="backdrop" onclick="toggleDrawer(false)"></div>'
  ) : '';

  const topUserControls = user
    ? ('<img class="avatar" src="' + avatarUrl + '" alt="avatar" /><button type="button" class="menu-btn" onclick="toggleDrawer(true)">☰</button>')
    : '';

  const guestButtons = !user
    ? ('<div style="margin-top:16px;"><a class="btn-gold" href="' + inviteUrl + '">أضف إلى دسكورد ←</a><a class="btn-dark" href="/auth/discord">تسجيل الدخول</a></div>')
    : '';

  return (
    '<html dir="rtl" lang="ar">' +
    '<head>' +
      '<meta charset="UTF-8" />' +
      '<meta name="viewport" content="width=device-width, initial-scale=1.0" />' +
      '<title>' + escapeHtml(title) + '</title>' +
      '<style>' +
        ':root{--bg:#070812;--surface:#0e1022;--surface-2:#151833;--border:rgba(255,255,255,0.08);--gold-grad:linear-gradient(90deg,#b88a2a 0%,#e7c267 50%,#b88a2a 100%);--purple:#5b65f2;--text:#f3f4f8;--muted:#98a0b8;}' +
        '*{box-sizing:border-box;}' +
        'body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:radial-gradient(circle at top,#151936 0%,var(--bg) 55%);color:var(--text);min-height:100vh;}' +
        '.topbar{display:flex;align-items:center;justify-content:space-between;padding:12px 18px;background:rgba(9,11,24,0.9);border-bottom:1px solid var(--border);position:sticky;top:0;z-index:30;}' +
        '.brand-logo{font-weight:900;font-size:24px;letter-spacing:1px;background:var(--gold-grad);-webkit-background-clip:text;-webkit-text-fill-color:transparent;text-decoration:none;}' +
        '.top-actions{display:flex;align-items:center;gap:10px;}' +
        '.avatar{width:34px;height:34px;border-radius:50%;border:1px solid #d4af5a;}' +
        '.menu-btn{background:var(--surface-2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:7px 11px;font-size:16px;cursor:pointer;}' +
        '.container{max-width:980px;margin:0 auto;padding:24px 16px 60px;}' +
        '.card{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:20px;margin-bottom:18px;}' +
        '.btn-gold{display:block;width:100%;text-align:center;padding:13px 18px;border-radius:10px;background:var(--gold-grad);color:#141109;font-weight:800;text-decoration:none;border:none;cursor:pointer;font-size:15px;}' +
        '.btn-purple{display:inline-block;padding:10px 18px;border-radius:9px;background:var(--purple);color:#fff;font-weight:700;text-decoration:none;border:none;cursor:pointer;font-size:14px;}' +
        '.btn-dark{display:block;width:100%;text-align:center;padding:13px 18px;border-radius:10px;background:var(--surface-2);color:var(--text);border:1px solid var(--border);text-decoration:none;font-weight:700;margin-top:12px;}' +
        '.drawer{position:fixed;top:0;right:-310px;width:295px;height:100vh;background:#0b0d1d;border-left:1px solid var(--border);z-index:60;transition:right 0.22s ease;padding:16px;overflow-y:auto;}' +
        '.drawer.open{right:0;}' +
        '.backdrop{display:none;position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:50;}' +
        '.backdrop.open{display:block;}' +
        '.drawer-head{display:flex;align-items:center;justify-content:space-between;background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:10px 12px;margin-bottom:16px;}' +
        '.server-pill{font-weight:700;font-size:14px;}' +
        '.close-btn{background:none;border:none;color:var(--muted);font-size:16px;cursor:pointer;}' +
        '.drawer-group-title{color:var(--muted);font-size:12px;margin:14px 4px 8px;}' +
        '.nav-row{display:flex;align-items:center;justify-content:space-between;padding:11px 10px;border-radius:9px;color:var(--text);text-decoration:none;font-size:14px;margin-bottom:4px;}' +
        '.nav-row:hover,.nav-row.active{background:var(--surface-2);}' +
        '.nav-right{display:flex;align-items:center;gap:10px;}' +
        '.nav-arrow{color:var(--muted);font-size:13px;}' +
        '.drawer-footer{margin-top:22px;padding-top:14px;border-top:1px solid var(--border);display:flex;justify-content:space-between;font-size:13px;}' +
        '.switch-server-link{color:#e7c267;text-decoration:none;}' +
        '.logout-link{color:#f87171;text-decoration:none;}' +
        '.grid-cmds{display:grid;grid-template-columns:repeat(auto-fill,minmax(225px,1fr));gap:10px;}' +
        '.cmd-box{background:var(--surface-2);border:1px solid var(--border);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:8px;}' +
        'input[type="text"],textarea{width:100%;padding:9px 12px;border-radius:8px;border:1px solid var(--border);background:#090b18;color:var(--text);font-family:inherit;}' +
        '.badge-on{color:#4ade80;font-size:12px;font-weight:700;}' +
        '.badge-off{color:#f87171;font-size:12px;font-weight:700;}' +
      '</style>' +
    '</head>' +
    '<body>' +
      '<header class="topbar">' +
        '<div class="top-actions">' + topUserControls + '</div>' +
        '<a href="' + (user ? '/servers' : '/') + '" class="brand-logo">VELUO</a>' +
      '</header>' +
      drawerHtml +
      '<main class="container">' + bodyHtml + guestButtons + '</main>' +
      '<script>' +
        'function toggleDrawer(open){var d=document.getElementById("sideDrawer");var b=document.getElementById("drawerBackdrop");if(!d||!b)return;if(open){d.classList.add("open");b.classList.add("open");}else{d.classList.remove("open");b.classList.remove("open");}}' +
      '</script>' +
    '</body>' +
    '</html>'
  );
}

app.get('/', function (req, res) {
  if (req.session.user) return res.redirect('/servers');
  res.send(layoutShell({
    title: 'Veluo Bot - Dashboard',
    user: null,
    bodyHtml: '<div class="card" style="text-align:center;padding:34px 20px;margin-top:24px;"><h1 style="margin:0 0 12px;font-size:28px;">أنشئ مجتمع دسكورد من الدرجة الأولى!</h1><p style="color:var(--muted);line-height:1.7;margin:0 auto 24px;max-width:520px;">بوت قابل للتخصيص لإدارة السيرفر، التذاكر، الترحيب، الحماية، والأوامر المنفردة مع ربط مباشر بقاعدة البيانات.</p></div>'
  }));
});

app.get('/servers', function (req, res) {
  if (!req.session.user) return res.redirect('/');
  const guilds = req.session.guilds || [];
  const clientId = encodeURIComponent(process.env.DISCORD_CLIENT_ID || '');
  const inviteUrl = 'https://discord.com/api/oauth2/authorize?client_id=' + clientId + '&permissions=8&scope=bot%20applications.commands';

  const cards = guilds.length
    ? guilds.map(function (g) {
      const icon = g.icon
        ? ('<img src="https://cdn.discordapp.com/icons/' + g.id + '/' + g.icon + '.png" style="width:64px;height:64px;border-radius:50%;margin-bottom:10px;" />')
        : ('<div style="width:64px;height:64px;border-radius:50%;background:#1e2244;display:inline-flex;align-items:center;justify-content:center;margin-bottom:10px;font-weight:800;">' + escapeHtml(g.name.slice(0, 2)) + '</div>');
      return '<div class="card" style="text-align:center;">' + icon + '<div style="font-weight:800;font-size:17px;margin-bottom:14px;">' + escapeHtml(g.name) + '</div><a href="/select-server?id=' + encodeURIComponent(g.id) + '&name=' + encodeURIComponent(g.name) + '" class="btn-gold">إدارة</a></div>';
    }).join('')
    : '<div class="card" style="text-align:center;">لا توجد سيرفرات بصلاحية إدارة، أو اضغط «أضف إلى دسكورد».</div>';

  res.send(layoutShell({
    title: 'اختيار السيرفر - Veluo',
    user: req.session.user,
    guildName: req.session.selectedGuildName || 'اختر سيرفر',
    bodyHtml: '<div style="display:flex;gap:10px;margin-bottom:18px;flex-wrap:wrap;"><a href="' + inviteUrl + '" class="btn-purple">أضف سيرفر</a><a href="/dashboard" class="btn-dark" style="width:auto;margin:0;">الذهاب للوحة</a></div><div class="grid-cmds">' + cards + '</div>'
  }));
});

app.get('/select-server', function (req, res) {
  if (!req.session.user) return res.redirect('/');
  if (req.query.id) req.session.selectedGuildId = String(req.query.id);
  if (req.query.name) req.session.selectedGuildName = String(req.query.name);
  res.redirect('/dashboard');
});

app.get('/dashboard', async function (req, res) {
  if (!req.session.user) return res.redirect('/');
  const tab = String(req.query.tab || 'general');
  const cfg = await getConfig();
  const payload = cfg.payload;

  const commands = payload.commands || buildDefaultCommands();
  const labels = payload.commandLabels || buildDefaultLabels();
  const prefix = payload.prefix || '#';
  const aliasesText = formatAliasesText(payload.aliases || {});

  function renderCmdGroup(group) {
    const items = group.commands.map(function (key) {
      const enabled = Boolean(commands[key]);
      const lbl = labels[key] || key;
      return (
        '<div class="cmd-box">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;"><span style="font-size:13px;color:
