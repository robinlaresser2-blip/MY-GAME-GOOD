// Clan-Routen fuer Express + Mongoose
const express = require('express');
const mongoose = require('mongoose');
const crypto = require('crypto');

const MAX_MEMBERS = 30;

const Clan = mongoose.model('SGClan', new mongoose.Schema({
  name: { type: String, required: true },
  nameLower: { type: String, required: true, unique: true },
  tag: { type: String, required: true, unique: true },
  desc: { type: String, default: 'A brand new clan.' },
  open: { type: Boolean, default: true },
  shape: { type: Number, default: 0 },
  icon: { type: Number, default: 0 },
  color: { type: Number, default: 0 },
  owner: { type: String, required: true }
}, { timestamps: true }));

// ein Dokument pro Spieler = hoechstens ein Clan
const Member = mongoose.model('SGClanMember', new mongoose.Schema({
  player: { type: String, required: true, unique: true },
  clanId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  name: { type: String, default: '' }
}));

const router = express.Router();
router.use(express.json({ limit: '5kb' }));

router.use((req, res, next) => {
  const key = req.get('x-clan-key');
  if (!key || key.length < 16) return res.status(401).json({ error: 'Missing player key.' });
  req.player = crypto.createHash('sha256').update(key).digest('hex');
  next();
});

const clean = (v, max) => String(v || '').trim().slice(0, max);
const int = (v) => (Number.isInteger(v) && v >= 0 && v < 10 ? v : 0);
const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error('Clans:', err);
  res.status(500).json({ error: 'Server error.' });
});

router.get('/', wrap(async (req, res) => {
  const [clans, members] = await Promise.all([
    Clan.find().sort({ createdAt: -1 }).lean(),
    Member.find().lean()
  ]);
  const byId = new Map(clans.map((c) => [String(c._id), c]));
  const count = {};
  const tags = {};
  let mine = '';

  for (const m of members) {
    const id = String(m.clanId);
    const clan = byId.get(id);
    if (!clan) continue;
    count[id] = (count[id] || 0) + 1;
    if (m.name) tags[m.name] = clan.tag;
    if (m.player === req.player) mine = id;
  }

  res.json({
    mine,
    tags,
    clans: clans.map((c) => ({
      id: String(c._id), name: c.name, tag: c.tag, desc: c.desc, open: c.open,
      shape: c.shape, icon: c.icon, color: c.color,
      members: count[String(c._id)] || 0, trophies: 0
    }))
  });
}));

router.post('/', wrap(async (req, res) => {
  const name = clean(req.body.name, 16);
  const tag = clean(req.body.tag, 5).toUpperCase();
  if (name.length < 3) return res.status(400).json({ error: 'Clan name needs at least 3 characters.' });
  if (!/^[A-Z0-9]{2,5}$/.test(tag)) return res.status(400).json({ error: 'Tag needs 2 to 5 letters or numbers.' });
  if (await Member.exists({ player: req.player })) return res.status(409).json({ error: 'You are already in a clan.' });
  if (await Clan.exists({ nameLower: name.toLowerCase() })) return res.status(409).json({ error: 'That clan name is taken.' });
  if (await Clan.exists({ tag })) return res.status(409).json({ error: 'That tag is taken.' });

  const clan = await Clan.create({
    name, nameLower: name.toLowerCase(), tag, owner: req.player,
    shape: int(req.body.shape), icon: int(req.body.icon), color: int(req.body.color)
  });
  try {
    await Member.create({ player: req.player, clanId: clan._id, name: clean(req.body.playerName, 32) });
  } catch (err) {
    await Clan.deleteOne({ _id: clan._id });
    throw err;
  }
  res.json({ ok: true });
}));

router.post('/leave', wrap(async (req, res) => {
  const member = await Member.findOne({ player: req.player });
  if (!member) return res.json({ ok: true });
  const clan = await Clan.findById(member.clanId);

  if (clan && clan.owner === req.player) {
    await Member.deleteMany({ clanId: clan._id });
    await Clan.deleteOne({ _id: clan._id });
  } else {
    await member.deleteOne();
  }
  res.json({ ok: true });
}));

router.post('/name', wrap(async (req, res) => {
  await Member.updateOne({ player: req.player }, { name: clean(req.body.playerName, 32) });
  res.json({ ok: true });
}));

router.post('/:id/join', wrap(async (req, res) => {
  const clan = mongoose.isValidObjectId(req.params.id) ? await Clan.findById(req.params.id) : null;
  if (!clan) return res.status(404).json({ error: 'Clan not found.' });
  if (!clan.open) return res.status(403).json({ error: 'Invite only' });
  if (await Member.exists({ player: req.player })) return res.status(409).json({ error: 'You are already in a clan.' });
  if (await Member.countDocuments({ clanId: clan._id }) >= MAX_MEMBERS) {
    return res.status(409).json({ error: 'This clan is full.' });
  }
  await Member.create({ player: req.player, clanId: clan._id, name: clean(req.body.playerName, 32) });
  res.json({ ok: true });
}));

module.exports = router;
