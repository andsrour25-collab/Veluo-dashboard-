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

const CMDS = [
  'botinfo', 'serverstats', 'cmdlist',
  'ban', 'kick', 'mute', 'unmute', 'clear', 'lock', 'unlock', 'slowmode',
  'antilink', 'antiraid',
  'ticketsetup', 'new', 'close',
  'dice', 'coinflip', 'guess', 'rps', 'math', '8ball', 'choose', 'luck', 'joke'
];

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function normalizePayload(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const cfg = p.config && typeof p.config === 'object' ? p.config : {};
  const rawCmds = p.commands || cfg.commands || {};
  const commands = {};
  for (const k of CMDS) commands[k] = typeof rawCmds[k] === 'boolean' ? rawCmds[k] : true;

  const rawLbls = p.commandLabels || cfg.commandLabels || {};
  const commandLabels = {};
  for (const k of CMDS) {
    const v = rawLbls[k];
    commandLabels[k] = typeof v === 'string' && v.trim() ? v.trim().replace(/^[!#]+/, '') : k;
  }

  const rawAli = p.aliases || cfg.aliases || {};
  const aliases = {};
  for (const [ak, av] of Object.entries(rawAli)) {
    const k = String(ak || '').trim().replace(/^[!#]+/, '').toLowerCase();
    const v = String(av || '').trim().replace(/^[!#]+/, '').toLowerCase();
    if (k && v && CMDS.includes(v)) aliases[k] = v;
  }
  for (const k of CMDS) {
    const custom = commandLabels[k].toLowerCase();
    if (custom && custom !== k && !aliases[custom]) aliases[custom] = k;
  }

  const prefix = typeof p.prefix === 'string' && p.prefix.trim() ? p.prefix.trim() : '#';
  const antiLink = Boolean(p.antiLink ?? cfg.antiLink ?? false);
  const antiRaid = Boolean(p.antiRaid ?? cfg.antiRaid ?? false);
  return { ...p, prefix, commands, commandLabels, aliases, antiLink, antiRaid, config: { ...cfg, commands, commandLabels, aliases, antiLink, antiRaid } };
}

async function connectDB() {
  if (mongoose.connection.readyState === 1 || !process.env.MONGODB_URI) return;
  await mongoose.connect(process.env.MONGODB_URI);
}

async function getState() {
  try {
    await connectDB();
    if (mongoose.connection.readyState === 1) {
      let doc = await BotData.findById('main_bot_data').lean() || await BotData.findOne({}).lean();
      return { id: doc ? doc._id : 'main_bot_data', payload: normalizePayload(doc ? doc.payload : {}) };
    }
  } catch (e) { console.error(e.message); }
  return { id: 'main_bot_data', payload: normalizePayload({}) };
}

async function saveState(updates) {
  await connectDB();
  const cur = await getState();
  const next = normalizePayload({ ...cur.payload, ...updates, updatedAt: new Date().toISOString() });
  if (mongoose.connection.readyState === 1) {
    await BotData.findByIdAndUpdate(cur.id, { $set: { payload: next } }, { upsert: true, new: true });
  }
  return next;
}

function parseAliases(txt) {
  const out = {};
  for (const line of String(txt || '').split(/\r?\n/)) {
    const parts = line.trim().split(/=|:|->/);
    if (parts.length < 2) continue;
    const a = parts[0].trim().replace(/^[!#]+/, '').toLowerCase();
    const t = parts[1].trim().replace(/^[!#]+/, '').toLowerCase();
    if (a && t && CMDS.includes(t)) out[a] = t;
  }
  return out;
}

app.get('/auth/discord', (req, res) => {
  const q = new URLSearchParams({ client_id: process.env.DISCORD_CLIENT_ID, redirect_uri: process.env.DISCORD_REDIRECT_URI, response_type: 'code', scope: 'identify guilds' });
  res.redirect(`https://discord.com/api/oauth2/authorize?${q.toString()}`);
});

app.get('/auth/discord/callback', async (req, res) => {
  if (!req.query.code) return res.redirect('/');
  try {
    const tok = await axios.post('https://discord.com/api/oauth2/token', new URLSearchParams({
      client_id: process.env.DISCORD_CLIENT_ID, client_secret: process.env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code', code: req.query.code, redirect_uri: process.env.DISCORD_REDIRECT_URI
    }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
    const h = { Authorization: `Bearer ${tok.data.access_token}` };
    const [u, g] = await Promise.all([axios.get('https://discord.com/api/users/@me', { headers: h }), axios.get('https://discord.com/api/users/@me/guilds', { headers: h }).catch(() => ({ data: [] }))]);
    req.session.user = u.data;
    req.session.guilds = (Array.isArray(g.data) ? g.data : []).filter((x) => x.owner || ((BigInt(x.permissions || '0') & 0x28n) !== 0n));
    if (req.session.guilds.length && !req.session.guildName) req.session.guildName = req.session.guilds[0].name;
    res.redirect('/');
  } catch (e) { res.status(500).send('Discord Auth Error'); }
});

app.get('/logout', (req, res) => req.session.destroy(() => res.redirect('/')));
app.get('/select-guild', (req, res) => { if (req.query.name) req.session.guildName = String(req.query.name); res.redirect('/'); });

app.post('/save', async (req, res) => {
  if (!req.session.user) return res.redirect('/');
  try {
    const cur = await getState();
    const commands = { ...cur.payload.commands };
    const commandLabels = { ...cur.payload.commandLabels };
    for (const k of CMDS) {
      if (Object.prototype.hasOwnProperty.call(req.body, `cmd_${k}`)) commands[k] = req.body[`cmd_${k}`] === 'on';
      if (Object.prototype.hasOwnProperty.call(req.body, `lbl_${k}`)) {
        const v = String(req.body[`lbl_${k}`] || '').trim().replace(/^[!#]+/, '');
        commandLabels[k] = v || k;
      }
    }
    const aliases = Object.prototype.hasOwnProperty.call(req.body, 'aliasesText') ? parseAliases(req.body.aliasesText) : cur.payload.aliases;
    await saveState({
      prefix: req.body.prefix ?? cur.payload.prefix,
      antiLink: req.body.antiLink === 'on',
      antiRaid: req.body.antiRaid === 'on',
      commands, commandLabels, aliases
    });
    res.redirect('/');
  } catch (e) { res.status(500).send('Save Error'); }
});

app.use(async (req, res) => {
  const st = await getState();
  const p = st.payload;
  const inv = `https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(process.env.DISCORD_CLIENT_ID || '')}&permissions=8&scope=bot%20applications.commands`;
  const aliTxt = Object.entries(p.aliases || {}).map(([k, v]) => `${k} = ${v}`).join('\n');

  const cmdCards = CMDS.map((k) => {
    const on = Boolean(p.commands[k]);
    const lbl = p.commandLabels[k] || k;
    return `<div style="background:#161a36;border:1px solid #262e5e;border-radius:10px;padding:10px;">
      <div style="display:flex;justify-content:space-between;"><b>${esc(k)}</b><label><span style="color:${on ? '#4ade80' : '#f87171'}">${on ? 'ON' : 'OFF'}</span> <input type="checkbox" name="cmd_${esc(k)}" ${on ? 'checked' : ''} /></label></div>
      <input type="text" name="lbl_${esc(k)}" value="${esc(lbl)}" style="width:100%;box-sizing:border-box;margin-top:6px;padding:6px;border-radius:6px;border:1px solid #2e376b;background:#0a0d1c;color:#fff;" />
      <div style="margin-top:4px;font-size:12px;color:#e7c267;">${esc(p.prefix + lbl)}</div>
    </div>`;
  }).join('');

  const content = !req.session.user
    ? `<div style="background:#10142b;padding:24px;border-radius:12px;text-align:center;margin-top:20px;">
        <h2>Veluo Dashboard</h2>
        <a href="${esc(inv)}" style="display:block;padding:12px;background:#e7c267;color:#111;font-weight:800;border-radius:8px;text-decoration:none;margin-bottom:10px;">أضف إلى دسكورد</a>
        <a href="/auth/discord" style="display:block;padding:12px;background:#1a2042;color:#fff;font-weight:700;border-radius:8px;text-decoration:none;">تسجيل الدخول</a>
      </div>`
    : `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
        ${(req.session.guilds || []).map((g) => `<a href="/select-guild?name=${encodeURIComponent(g.name)}" style="padding:6px 10px;background:#192042;color:#fff;border-radius:7px;text-decoration:none;font-size:13px;">${esc(g.name)}</a>`).join('')}
        <a href="/logout" style="padding:6px 10px;background:#2a1520;color:#f87171;border-radius:7px;text-decoration:none;font-size:13px;">خروج</a>
      </div>
      <form method="POST" action="/save">
        <div style="background:#10142b;padding:16px;border-radius:12px;margin-bottom:14px;">
          <h3 style="margin:0 0 10px 0;">السيرفر: ${esc(req.session.guildName || 'Veluo')}</h3>
          <label>Prefix: <input type="text" name="prefix" value="${esc(p.prefix)}" maxlength="5" style="width:80px;padding:6px;background:#0a0d1c;color:#fff;border:1px solid #2e376b;border-radius:6px;" /></label>
          <div style="margin-top:10px;"><label style="display:block;margin-bottom:4px;">اختصارات (مثال: تف = ban)</label><textarea name="aliasesText" rows="3" style="width:100%;box-sizing:border-box;padding:8px;background:#0a0d1c;color:#fff;border:1px solid #2e376b;border-radius:6px;">${esc(aliTxt)}</textarea></div>
          <div style="margin-top:10px;"><label><input type="checkbox" name="antiLink" ${p.antiLink ? 'checked' : ''} /> Anti-Link</label> &nbsp; <label><input type="checkbox" name="antiRaid" ${p.antiRaid ? 'checked' : ''} /> Anti-Raid</label></div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px;margin-bottom:14px;">${cmdCards}</div>
        <button type="submit" style="width:100%;padding:12px;background:#e7c267;color:#111;font-weight:800;border:none;border-radius:8px;cursor:pointer;">حفظ الإعدادات</button>
      </form>`;

  res.send(`<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1.0"/><title>Veluo</title></head><body style="margin:0;font-family:system-ui,sans-serif;background:#090b18;color:#f3f4f8;"><div style="max-width:960px;margin:0 auto;padding:16px 14px 60px;"><div style="font-weight:900;font-size:22px;color:#e7c267;margin-bottom:12px;">VELUO</div>${content}</div></body></html>`);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Dashboard running on port ${PORT}`));
                    
