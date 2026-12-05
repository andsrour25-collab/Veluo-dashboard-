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

const COMMAND_KEYS = [
  'ban', 'unban', 'kick', 'mute', 'unmute',
  'warn', 'warnings', 'clear', 'lock', 'unlock',
  'slowmode', 'role', 'setnick', 'user', 'server',
  'avatar', 'ping', 'help'
];

const COMMAND_LABELS = {
  ban: '#ban',
  unban: '#unban',
  kick: '#kick',
  mute: '#mute',
  unmute: '#unmute',
  warn: '#warn',
  warnings: '#warnings',
  clear: '#clear',
  lock: '#lock',
  unlock: '#unlock',
  slowmode: '#slowmode',
  role: '#role',
  setnick: '#setnick',
  user: '#user',
  server: '#server',
  avatar: '#avatar',
  ping: '#ping',
  help: '#help'
};

function buildDefaultCommands() {
  const obj = {};
  for (const key of COMMAND_KEYS) {
    obj[key] = true;
  }
  return obj;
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

  const antiLink = Boolean(
    base.antiLink ?? rawConfig.antiLink ?? base.protection?.antiLink?.enabled ?? false
  );
  const antiRaid = Boolean(
    base.antiRaid ?? rawConfig.antiRaid ?? base.protection?.antiRaid?.enabled ?? false
  );

  return {
    ...base,
    prefix: typeof base.prefix === 'string' && base.prefix.trim() ? base.prefix.trim() : '#',
    commands,
    antiLink,
    antiRaid,
    config: {
      ...rawConfig,
      commands,
      antiLink,
      antiRaid
    },
    protection: {
      ...(base.protection && typeof base.protection === 'object' ? base.protection : {}),
      antiLink: {
        ...(base.protection?.antiLink && typeof base.protection.antiLink === 'object' ? base.protection.antiLink : {}),
        enabled: antiLink
      },
      antiRaid: {
        ...(base.protection?.antiRaid && typeof base.protection.antiRaid === 'object' ? base.protection.antiRaid : {}),
        enabled: antiRaid
      }
    }
  };
}

async function connectDB() {
  if (mongoose.connection.readyState === 1) return;
  await mongoose.connect(process.env.MONGODB_URI);
}

async function getConfig() {
  await connectDB();
  let doc = await BotData.findById('main_bot_data').lean();
  if (!doc) {
    doc = await BotData.findOne({}).lean();
  }
  const docId = doc ? doc._id : 'main_bot_data';
  const payload = normalizePayload(doc ? doc.payload : {});
  return { id: docId, payload };
}

async function saveFullConfig({ prefix, commands, antiLink, antiRaid }) {
  await connectDB();
  const { id, payload } = await getConfig();

  const updatedCommands = buildDefaultCommands();
  for (const key of COMMAND_KEYS) {
    updatedCommands[key] = Boolean(commands && commands[key]);
  }

  const cleanPrefix = typeof prefix === 'string' && prefix.trim() ? prefix.trim() : '#';
  const cleanAntiLink = Boolean(antiLink);
  const cleanAntiRaid = Boolean(antiRaid);

  const nextPayload = normalizePayload({
    ...payload,
    prefix: cleanPrefix,
    commands: updatedCommands,
    antiLink: cleanAntiLink,
    antiRaid: cleanAntiRaid,
    config: {
      ...(payload.config || {}),
      commands: updatedCommands,
      antiLink: cleanAntiLink,
      antiRaid: cleanAntiRaid
    },
    protection: {
      ...(payload.protection || {}),
      antiLink: {
        ...(payload.protection?.antiLink || {}),
        enabled: cleanAntiLink
      },
      antiRaid: {
        ...(payload.protection?.antiRaid || {}),
        enabled: cleanAntiRaid
      }
    },
    updatedAt: new Date().toISOString()
  });

  await BotData.findByIdAndUpdate(
    id,
    { $set: { payload: nextPayload } },
    { upsert: true, new: true }
  );

  return nextPayload;
}

async function updateConfigField(field, value) {
  const { payload } = await getConfig();
  return saveFullConfig({
    prefix: payload.prefix,
    commands: payload.commands,
    antiLink: field === 'antiLink' ? Boolean(value) : payload.antiLink,
    antiRaid: field === 'antiRaid' ? Boolean(value) : payload.antiRaid
  });
}

app.get('/', async (req, res) => {
  if (!req.session.user) {
    return res.send(`
      <html dir="rtl">
      <body style="font-family:sans-serif;text-align:center;padding:50px;background:#111;color:#fff;">
        <h2>لوحة تحكم Veluo</h2>
        <a href="/auth/discord" style="display:inline-block;padding:12px 24px;background:#5865F2;color:#fff;text-decoration:none;border-radius:8px;">تسجيل الدخول عبر Discord</a>
      </body>
      </html>
    `);
  }

  const { payload } = await getConfig();
  const antiLink = Boolean(payload.antiLink);
  const antiRaid = Boolean(payload.antiRaid);
  const commands = payload.commands || buildDefaultCommands();

  const commandCardsHtml = COMMAND_KEYS.map((key) => {
    const enabled = Boolean(commands[key]);
    return `
      <label style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;background:#1c1d21;border:1px solid #2c2e35;border-radius:10px;cursor:pointer;">
        <span><b>${COMMAND_LABELS[key]}</b></span>
        <span style="display:inline-flex;align-items:center;gap:8px;">
          <span style="font-size:13px;color:${enabled ? '#4ade80' : '#f87171'};">${enabled ? 'ON' : 'OFF'}</span>
          <input type="checkbox" name="cmd_${key}" ${enabled ? 'checked' : ''} style="width:18px;height:18px;cursor:pointer;" />
        </span>
      </label>
    `;
  }).join('');

  res.send(`
    <html dir="rtl">
    <body style="font-family:sans-serif;padding:30px;background:#111;color:#fff;max-width:820px;margin:auto;">
      <h2>مرحباً ${req.session.user.username}</h2>

      <form method="POST" action="/save-settings" style="margin-bottom:30px;background:#16171a;padding:20px;border-radius:12px;border:1px solid #26282e;">
        <h3 style="margin-top:0;">إعدادات البادئة والأوامر</h3>

        <div style="margin-bottom:18px;">
          <label for="prefix" style="display:block;margin-bottom:6px;">بادئة الأوامر (Prefix):</label>
          <input id="prefix" name="prefix" type="text" value="${payload.prefix || '#'}" maxlength="5"
            style="padding:8px 12px;border-radius:8px;border:1px solid #333;background:#0f1013;color:#fff;width:100px;" />
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px;margin-bottom:20px;">
          ${commandCardsHtml}
        </div>

        <button type="submit" style="padding:12px 24px;font-size:15px;background:#5865F2;color:#fff;border:none;border-radius:8px;cursor:pointer;">
          حفظ الإعدادات (Save)
        </button>
      </form>

      <div style="background:#16171a;padding:20px;border-radius:12px;border:1px solid #26282e;">
        <h3 style="margin-top:0;">إعدادات الحماية</h3>

        <p>حالة منع الروابط (Anti-Link): <b>${antiLink ? 'مفعّل' : 'معطّل'}</b></p>
        <form method="POST" action="/toggle-antilink" style="margin-bottom:20px;">
          <button type="submit" style="padding:10px 18px;font-size:15px;border-radius:8px;cursor:pointer;">
            ${antiLink ? 'تعطيل Anti-Link' : 'تفعيل Anti-Link'}
          </button>
        </form>

        <p>حالة منع الرايد (Anti-Raid): <b>${antiRaid ? 'مفعّل' : 'معطّل'}</b></p>
        <form method="POST" action="/toggle-antiraid">
          <button type="submit" style="padding:10px 18px;font-size:15px;border-radius:8px;cursor:pointer;">
            ${antiRaid ? 'تعطيل Anti-Raid' : 'تفعيل Anti-Raid'}
          </button>
        </form>
      </div>
    </body>
    </html>
  `);
});

app.get('/auth/discord', (req, res) => {
  const params = new URLSearchParams({
    client_id: process.env.DISCORD_CLIENT_ID,
    redirect_uri: process.env.DISCORD_REDIRECT_URI,
    response_type: 'code',
    scope: 'identify'
  });
  res.redirect(`https://discord.com/api/oauth2/authorize?${params.toString()}`);
});

app.get('/auth/discord/callback', async (req, res) => {
  const { code } = req.query;
  if (!code) return res.redirect('/');

  try {
    const tokenRes = await axios.post(
      'https://discord.com/api/oauth2/token',
      new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: process.env.DISCORD_REDIRECT_URI
      }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    );

    const userRes = await axios.get('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenRes.data.access_token}` }
    });

    req.session.user = userRes.data;
    res.redirect('/');
  } catch (err) {
    console.error(err.message);
    res.status(500).send('فشل تسجيل الدخول عبر Discord');
  }
});

app.post('/save-settings', async (req, res) => {
  if (!req.session.user) return res.redirect('/');
  try {
    const { payload } = await getConfig();
    const updatedCommands = {};
    for (const key of COMMAND_KEYS) {
      updatedCommands[key] = req.body[`cmd_${key}`] === 'on';
    }

    await saveFullConfig({
      prefix: req.body.prefix,
      commands: updatedCommands,
      antiLink: payload.antiLink,
      antiRaid: payload.antiRaid
    });

    res.redirect('/');
  } catch (err) {
    console.error(err.message);
    res.status(500).send('تعذر حفظ الإعدادات');
  }
});

app.post('/toggle-antilink', async (req, res) => {
  if (!req.session.user) return res.redirect('/');
  const { payload } = await getConfig();
  await updateConfigField('antiLink', !Boolean(payload.antiLink));
  res.redirect('/');
});

app.post('/toggle-antiraid', async (req, res) => {
  if (!req.session.user) return res.redirect('/');
  const { payload } = await getConfig();
  await updateConfigField('antiRaid', !Boolean(payload.antiRaid));
  res.redirect('/');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Dashboard running on port ${PORT}`));
       
