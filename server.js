require('dotenv').config();
const path = require('path');
const fs = require('fs');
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

app.get('/', function (req, res) {
  const htmlPath = path.join(__dirname, 'views', 'dashboard.html');
  res.sendFile(htmlPath);
});

app.get('/auth/discord', function (req, res) {
  const params = new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID,
    redirect_uri: process.env.DISCORD_REDIRECT_URI,
    response_type: 'code',
    scope: 'identify guilds'
  });
  res.redirect('https://discord.com/api/oauth2/authorize?' + params.toString());
});

app.get('/auth/discord/callback', async function (req, res) {
  const code = req.query.code;
  if (!code) return res.redirect('/');

  try {
    const tokenRes = await axios.post(
      'https://discord.com/api/oauth2/token',
      new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: process.env.DISCORD_REDIRECT_URI
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    );

    const headers = { Authorization: 'Bearer ' + tokenRes.data.access_token };
    const results = await Promise.all([
      axios.get('https://discord.com/api/users/@me', { headers: headers }),
      axios.get('https://discord.com/api/users/@me/guilds', { headers: headers }).catch(function () { return { data: [] }; })
    ]);

    const manageableGuilds = (Array.isArray(results[1].data) ? results[1].data : []).filter(function (g) {
      const perms = BigInt(g.permissions || '0');
      return g.owner || (perms & 0x8n) === 0x8n || (perms & 0x20n) === 0x20n;
    });

    req.session.user = results[0].data;
    req.session.guilds = manageableGuilds;
    if (manageableGuilds.length > 0 && !req.session.selectedGuildId) {
      req.session.selectedGuildId = manageableGuilds[0].id;
      req.session.selectedGuildName = manageableGuilds[0].name;
    }

    res.redirect('/');
  } catch (err) {
    console.error(err.message);
    res.status(500).send('فشل تسجيل الدخول عبر Discord');
  }
});

app.get('/logout', function (req, res) {
  req.session.destroy(function () {
    res.redirect('/');
  });
});

app.get('/api/state', async function (req, res) {
  try {
    const cfg = await getConfig();
    const clientId = process.env.DISCORD_CLIENT_ID || '';
    const inviteUrl = 'https://discord.com/api/oauth2/authorize?client_id=' + encodeURIComponent(clientId) + '&permissions=8&scope=bot%20applications.commands';

    res.json({
      loggedIn: Boolean(req.session.user),
      user: req.session.user || null,
      guilds: req.session.guilds || [],
      selectedGuildId: req.session.selectedGuildId || '',
      selectedGuildName: req.session.selectedGuildName || 'Veluo Server',
      inviteUrl: inviteUrl,
      groups: COMMAND_GROUPS,
      payload: cfg.payload
    });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: 'تعذر تحميل البيانات' });
  }
});

app.post('/api/select-guild', function (req, res) {
  if (!req.session.user) return res.status(401).json({ error: 'غير مسجل الدخول' });
  if (req.body && req.body.id) req.session.selectedGuildId = String(req.body.id);
  if (req.body && req.body.name) req.session.selectedGuildName = String(req.body.name);
  res.json({ ok: true, guildId: req.session.selectedGuildId, guildName: req.session.selectedGuildName });
});

app.post('/api/save', async function (req, res) {
  if (!req.session.user) return res.status(401).json({ error: 'غير مسجل الدخول' });
  try {
    const body = req.body || {};
    const parsedAliases = typeof body.aliasesText === 'string'
      ? parseAliasesText(body.aliasesText)
      : body.aliases;

    const updated = await saveFullConfig({
      prefix: body.prefix,
      welcomeChannel: body.welcomeChannel,
      welcomeMessage: body.welcomeMessage,
      autoModEnabled: body.autoModEnabled,
      commands: body.commands,
      commandLabels: body.commandLabels,
      aliases: parsedAliases,
      antiLink: body.antiLink,
      antiRaid: body.antiRaid
    });

    res.json({ ok: true, payload: updated });
  } catch (err) {
    console.error(err.message);
    res.status(500).json({ error: 'تعذر حفظ الإعدادات' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, function () {
  console.log('Dashboard running on port ' + PORT);
});
