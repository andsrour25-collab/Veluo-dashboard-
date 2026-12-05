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
  if (rawAliases && typeof rawAliases !== 'object') {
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

function buildHtml(initialState) {
  const safeData = JSON.stringify(initialState).replace(/</g, '\\u003c');
  return [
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
    'var S = ' + safeData + ';',
    'S.view = S.loggedIn ? "servers" : "home";',
    'S.tab = "general";',
    'function esc(x){return String(x==null?"":x).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");}',
    'function openMenu(v){var d=document.getElementById("drawer");if(v)d.classList.add("open");else d.classList.remove("open");}',
    'function setTab(t){S.tab=t;S.view="panel";openMenu(false);draw();}',
    'function pickGuild(id,name){fetch("/api/select-guild",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:id,name:name})}).then(function(){S.selectedGuildId=id;S.selectedGuildName=name;S.view="panel";draw();});}',
    'function aliasStr(a){if(!a)return"";var out=[];for(var k in a){if(a.hasOwnProperty(k))out.push(k+" = "+a[k]);}return out.join("\\n");}',
    'function groupCard(g){',
    'var p=S.payload||{};var cmds=p.commands||{};var lbls=p.commandLabels||{};var pre=p.prefix||"#";var h="";',
    'for(var i=0;i<g.commands.length;i++){var k=g.commands[i];var on=Boolean(cmds[k]);var lb=lbls[k]||k;',
    'h+="<div class=\\"box\\">";',
    'h+="<div style=\\"display:flex;justify-content:space-between;align-items:center\\"><b>"+esc(k)+"</b><label><span style=\\"color:"+(on?"#4ade80":"#f87171")+"\\">"+(on?"ON":"OFF")+"</span> <input type=\\"checkbox\\" class=\\"t-cmd\\" data-k=\\""+esc(k)+"\\" "+(on?"checked":"")+" /></label></div>";',
    'h+="<label style=\\"display:block;margin-top:8px;font-size:12px;color:#c7d2fe\\">الاسم المخصص (مثال: تف)<input type=\\"text\\" class=\\"t-lbl\\" data-k=\\""+esc(k)+"\\" value=\\""+esc(lb)+"\\" /></label>";',
    'h+="<div style=\\"margin-top:6px;font-size:12px;color:#e7c267\\">يظهر باسم: <b>"+esc(pre+lb)+"</b></div>";',
    'h+="</div>";}',
    'return "<div class=\\"card\\"><h3 style=\\"margin-top:0\\">"+esc(g.title)+"</h3><div class=\\"grid\\">"+h+"</div></div>";',
    '}',
    'function saveAll(){',
    'var p=S.payload||{};var nc=Object.assign({},p.commands||{});var nl=Object.assign({},p.commandLabels||{});',
    'var ts=document.querySelectorAll(".t-cmd");for(var i=0;i<ts.length;i++){nc[ts[i].getAttribute("data-k")]=ts[i].checked;}',
    'var ls=document.querySelectorAll(".t-lbl");for(var j=0;j<ls.length;j++){var k=ls[j].getAttribute("data-k");var v=ls[j].value.trim().replace(/^[!#]+/,"");nl[k]=v||k;}',
    'var preEl=document.getElementById("fPre");var aliEl=document.getElementById("fAli");var alEl=document.getElementById("fLink");var arEl=document.getElementById("fRaid");',
    'var body={prefix:preEl?preEl.value:p.prefix,aliasesText:aliEl?aliEl.value:aliasStr(p.aliases),antiLink:alEl?alEl.checked:p.antiLink,antiRaid:arEl?arEl.checked:p.antiRaid,commands:nc,commandLabels:nl};',
    'fetch("/api/save",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}).then(function(r){return r.json();}).then(function(d){if(d.ok){S.payload=d.payload;draw();alert("تم حفظ الإعدادات");}});',
    '}',
    'function drawDrawer(){',
    'var d=document.getElementById("drawer");if(!S.loggedIn){d.innerHTML="";return;}',
    'var list=[["general","عام"],["moderation","أوامر الإشراف"],["protection","الحماية"],["tickets","التذاكر"],["commands","الأوامر"],["games","الألعاب"]];',
    'var h="<div style=\\"display:flex;justify-content:space-between;align-items:center;margin-bottom:12px\\"><b>"+esc(S.selectedGuildName)+"</b><button class=\\"btn btn-purple\\" onclick=\\"openMenu(false)\\">✕</button></div>";',
    'for(var i=0;i<list.length;i++){h+="<button class=\\"navbtn "+(S.tab===list[i][0]?"active":"")+"\\" onclick=\\"setTab(\x27"+list[i][0]+"\x27)\\">"+list[i][1]+"</button>";}',
    'h+="<div style=\\"margin-top:16px;display:flex;justify-content:space-between;font-size:13px\\"><a href=\\"#\\" style=\\"color:#e7c267\\" onclick=\\"S.view=\x27servers\x27;openMenu(false);draw();return false\\">تغيير السيرفر</a><a href=\\"/logout\\" style=\\"color:#f87171\\">خروج</a></div>";',
    'd.innerHTML=h;',
    '}',
    'function draw(){',
    'drawDrawer();var tl=document.getElementById("topLeft");var app=document.getElementById("app");',
    'if(!S.loggedIn){tl.innerHTML="";app.innerHTML="<div class=\\"card\\" style=\\"text-align:center;margin-top:24px\\"><h2>Veluo Dashboard</h2><p style=\\"color:#98a0b8\\">إدارة السيرفر والأوامر المنفردة والاختصارات</p><a class=\\"btn btn-gold\\" href=\\""+esc(S.inviteUrl||"/auth/discord")+"\\">أضف إلى دسكورد</a><a class=\\"btn btn-dark\\" href=\\"/auth/discord\\">تسجيل الدخول</a></div>";return;}',
    'tl.innerHTML="<button class=\\"btn btn-purple\\" onclick=\\"openMenu(true)\\">☰ القائمة</button>";',
    'if(S.view==="servers"){',
    'var gHtml="";var gs=S.guilds||[];',
    'for(var i=0;i<gs.length;i++){gHtml+="<div class=\\"card\\" style=\\"text-align:center\\"><div style=\\"font-weight:800;margin-bottom:12px\\">"+esc(gs[i].name)+"</div><button class=\\"btn btn-gold\\" onclick=\\"pickGuild(\x27"+esc(gs[i].id)+"\x27,\x27"+esc(gs[i].name)+"\x27)\\">إدارة</button></div>";}',
    'if(!gHtml)gHtml="<div class=\\"card\\">لا توجد سيرفرات متاحة</div>";',
    'app.innerHTML="<div style=\\"margin-bottom:12px\\"><a class=\\"btn btn-purple\\" href=\\""+esc(S.inviteUrl)+"\\">أضف سيرفر</a></div><div class=\\"grid\\">"+gHtml+"</div>";return;',
    '}',
    'var p=S.payload||{};var body="";',
    'if(S.tab==="commands"){for(var k=0;k<S.groups.length;k++)body+=groupCard(S.groups[k]);}',
    'else if(S.tab==="moderation"){body+=groupCard(S.groups[1]);}',
    'else if(S.tab==="protection"){body+="<div class=\\"card\\"><label style=\\"display:block;margin-bottom:10px\\"><input type=\\"checkbox\\" id=\\"fLink\\" "+(p.antiLink?"checked":"")+" /> Anti-Link</label><label style=\\"display:block\\"><input type=\\"checkbox\\" id=\\"fRaid\\" "+(p.antiRaid?"checked":"")+" /> Anti-Raid</label></div>"+groupCard(S.groups[2]);}',
    'else if(S.tab==="tickets"){body+=groupCard(S.groups[3]);}',
    'else if(S.tab==="games"){body+=groupCard(S.groups[4]);}',
    'else{body+="<div class=\\"card\\"><h3 style=\\"margin-top:0\\">عام والاختصارات</h3><label>بادئة الأوامر (Prefix)<input type=\\"text\\" id=\\"fPre\\" value=\\""+esc(p.prefix||"#")+"\\" maxlength=\\"5\\" /></label><label style=\\"display:block;margin-top:12px\\">اختصارات مخصصة (مثال: تف = ban)<textarea id=\\"fAli\\" rows=\\"4\\">"+esc(aliasStr(p.aliases))+"</textarea></label></div>";}',
    'app.innerHTML="<div style=\\"display:flex;justify-content:space-between;align-items:center;margin-bottom:12px\\"><h2 style=\\"margin:0\\">"+esc(S.selectedGuildName)+"</h2><button class=\\"btn btn-purple\\" onclick=\\"openMenu(true)\\">القائمة</button></div>"+body+"<button class=\\"btn btn-gold\\" onclick=\\"saveAll()\\">حفظ الإعدادات (Save)</button>";',
    '}',
    'document.getElementById("logoLink").addEventListener("click",function(e){e.preventDefault();S.view=S.loggedIn?"servers":"home";draw();});',
    'draw();',
    '</script>',
    '</body>',
    '</html>'
  ].join('\n');
}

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

    const manageable = (Array.isArray(results[1].data) ? results[1].data : []).filter(function (g) {
      const perms = BigInt(g.permissions || '0');
      return g.owner || (perms & 0x8n) === 0x8n || (perms & 0x20n) === 0x20n;
    })
