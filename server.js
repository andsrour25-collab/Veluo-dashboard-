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
  {
    title: 'السيستم والإدارة (System)',
    commands: [
      'setprefix', 'resetprefix', 'setlang', 'setlog', 'modlog',
      'msglog', 'voicelog', 'joinlog', 'autorole', 'removeautorole',
      'setwelcome', 'welcomemsg', 'setleave', 'leavemsg', 'cmdenable',
      'cmddisable', 'cmdlist', 'setmodrole', 'setadminrole', 'ignorechannel',
      'unignorechannel', 'settimezone', 'botinfo', 'serverstats', 'resetsettings'
    ]
  },
  {
    title: 'المودريشن والإشراف (Moderation)',
    commands: [
      'ban', 'unban', 'softban', 'tempban', 'kick',
      'mute', 'unmute', 'vmute', 'vunmute', 'deafen',
      'undeafen', 'warn', 'unwarn', 'warnings', 'clearwarnings',
      'clear', 'purgeuser', 'purgebot', 'purgecontains', 'lock',
      'unlock', 'lockall', 'unlockall', 'slowmode', 'setnick',
      'resetnick', 'role', 'roleall', 'removeroleall', 'move'
    ]
  },
  {
    title: 'الحماية (Protection)',
    commands: [
      'antilink', 'antilinkmode', 'whitelistlink', 'removelistlink', 'antiraid',
      'antiraidlimit', 'antiraidaction', 'antispam', 'antispamlimit', 'antibot',
      'trustedbot', 'untrustbot', 'antiinvite', 'antimention', 'antimentionlimit',
      'badwords', 'addbadword', 'removebadword', 'badwordlist', 'antinuke',
      'antinukelimit', 'trustedadmin', 'untrustadmin', 'quarantine', 'unquarantine'
    ]
  },
  {
    title: 'التذاكر والدعم (Tickets)',
    commands: [
      'ticketsetup', 'ticketpanel', 'ticketcategory', 'ticketsupportrole', 'tickettranscript',
      'ticketlimit', 'new', 'close', 'reopen', 'delete',
      'claim', 'unclaim', 'add', 'remove', 'rename',
      'priority', 'transcript', 'ticketstats', 'ticketblock', 'ticketunblock'
    ]
  },
  {
    title: 'الألعاب والترفيه (Games)',
    commands: [
      'xo', 'rps', 'guess', 'hangman', 'trivia',
      'math', 'flag', 'emoji', 'scramble', 'fast',
      'wordchain', 'akinator', 'connect4', 'chess', 'minesweeper',
      'dice', 'coinflip', '8ball', 'choose', 'roulette',
      'truth', 'dare', 'wouldyourather', 'ship', 'rate',
      'luck', 'hug', 'slap', 'joke', 'meme'
    ]
  }
];

const COMMAND_KEYS = COMMAND_GROUPS.flatMap((g) => g.commands);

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
    updatedCommands[key] = Boolean
      
