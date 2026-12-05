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
  const payload = (doc && doc.payload) ? doc.payload : { config: {} };
  if (!payload.config) payload.config = {};
  return { id: doc ? doc._id : 'main_bot_data', payload };
}

async function updateConfigField(field, value) {
  await connectDB();
  const { id, payload } = await getConfig();
  payload.config[field] = Boolean(value);
  await BotData.findByIdAndUpdate(
    id,
    { $set: { payload } },
    { upsert: true, new: true }
  );
  return payload.config[field];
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
  const antiLink = Boolean(payload.config.antiLink);
  const antiRaid = Boolean(payload.config.antiRaid);

  res.send(`
    <html dir="rtl">
    <body style="font-family:sans-serif;padding:30px;background:#111;color:#fff;">
      <h2>مرحباً ${req.session.user.username}</h2>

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

app.post('/toggle-antilink', async (req, res) => {
  if (!req.session.user) return res.redirect('/');
  const { payload } = await getConfig();
  await updateConfigField('antiLink', !Boolean(payload.config.antiLink));
  res.redirect('/');
});

app.post('/toggle-antiraid', async (req, res) => {
  if (!req.session.user) return res.redirect('/');
  const { payload } = await getConfig();
  await updateConfigField('antiRaid', !Boolean(payload.config.antiRaid));
  res.redirect('/');
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Dashboard running on port ${PORT}`));
  
