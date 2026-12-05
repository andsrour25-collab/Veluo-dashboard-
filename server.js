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

const COMMAND_KEYS = COMMAND_GROUPS.reduce((acc, g) => acc.concat(g.commands), []);

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function defaultCommands() {
  const out = {};
  for (const k of COMMAND_KEYS) out[k] = true;
  return out;
}

function defaultLabels() {
  const out = {};
  for (const k of COMMAND_KEYS) out[k] = k;
  return out;
}

function normalizeLabels(raw) {
  const out = defaultLabels();
  if (!raw || typeof raw !== 'object') return out;
  for (const k of COMMAND_KEYS) {
    if (typeof raw[k] === 'string' && raw[k].trim()) {
      out[k] = raw[k].trim().replace(/^[!#]+/, '');
    }
  }
  return out;
}

function normalizeAliases(rawAliases, labels) {
  const out = {};
  if (rawAliases && typeof rawAliases === 'object') {
    for (const [a, t] of Object.entries(rawAliases)) {
      const ak = String(a || '').trim().replace(/^[!#]+/, '').toLowerCase();
      const tv = String(t || '').trim().replace(/^[!#]+/, '').toLowerCase();
      if (ak && tv && COMMAND_KEYS.includes(tv)) out[ak] = tv;
    }
  }
  if (labels && typeof labels === 'object') {
    for (const k of COMMAND_KEYS) {
      const custom = String(labels[k] || '').trim().replace(/^[!#]+/, '').toLowerCase();
      if (custom && custom !== k.toLowerCase() && !out[custom]) {
        out[custom] = k;
      }
    }
  }
  return out;
}

function parseAliasesText(text) {
  const out = {};
  if (!text || typeof text !== 'string') return out;
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/=|:|->/);
    if (parts.length < 2) continue;
    const a = parts[0].trim().replace(/^[!#]+/, '').toLowerCase();
    const t = parts[1].trim().replace(/^[!#]+/, '').toLowerCase();
    if (a && t && COMMAND_KEYS.includes(t)) out[a] = t;
  }
  return out;
}

function aliasesToText(obj) {
  return Object.entries(obj || {}).map(([k, v]) => `${k} = ${v}`).join('\n');
}

function normalizePayload(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  const cfg = p.config && typeof p.config === 'object' ? p.config : {};
  const rawCmds = p.commands || cfg.commands || {};
  const cmds = defaultCommands();
  for (const k of COMMAND_KEYS) {
    if (typeof rawCmds[k] === 'boolean') cmds[k] = rawCmds[k];
  }
  const labels = normalizeLabels(p.commandLabels ?? cfg.commandLabels);
  const aliases = normalizeAliases(p.aliases ?? cfg.aliases, labels);
  const antiLink = Boolean(p.antiLink ?? cfg.antiLink ?? false);
  const antiRaid = Boolean(p.antiRaid ?? cfg.antiRaid ?? false);
  const prefix = typeof p.prefix === 'string' && p.prefix.trim() ? p.prefix.trim() : '#';

  return {
    ...p,
    prefix,
    commands: cmds,
    commandLabels: labels,
    aliases,
    antiLink,
    antiRaid,
    config: { ...cfg, commands: cmds, commandLabels: labels, aliases, antiLink, antiRaid }
  };
}

async function connectDB() {
  if (mongoose.connection.readyState === 1 || !process.env.MONGODB_URI) return;
  await mongoose.connect(process.env.MONGODB_URI);
}

async function loadState() {
  try {
    await connectDB();
    if (mongoose.connection.readyState === 1) {
      let doc = await BotData.findById('main_bot_data').lean();
      if (!doc) doc = await BotData.findOne({}).lean();
      return { id: doc ? doc._id : 'main_bot_data', payload: normalizePayload(doc ? doc.payload : {}) };
    }
  } catch (err) {
    console.error('DB Error:', err.message);
  }
  return { id: 'main_bot_data', payload: normalizePayload({}) };
}

async function saveState(updates) {
  await connectDB();
  const cur = await loadState();
  const next = normalizePayload({
    ...cur.payload,
    ...updates,
    updatedAt: new Date().toISOString()
  });
  if (mongoose.connection.readyState === 
    
