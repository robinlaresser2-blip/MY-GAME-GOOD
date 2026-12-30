// Clan-Routen fuer Express mit dem offiziellen MongoDB-Treiber (ohne Mongoose)
const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const crypto = require('crypto');
require('dotenv').config();

const MAX_MEMBERS = 30;
let ready = null;

// verbindet beim ersten Aufruf, nutzt dieselbe Datenbank wie das restliche Backend
function getDb() {
  if (!ready) {
    ready = (async () => {
      const client = new MongoClient(process.env.mongoUri);
      await client.connect();
      const db = client.db('StumbleShadow');
      const clans = db.collection('Clans');
      const members = db.collection('ClanMembers');
      await clans.createIndex({ nameLower: 1 }, { unique: true });
      await clans.createIndex({ tag: 1 }, { unique: true });
      await members.createIndex({ player: 1 }, { unique: true });
      await members.createIndex({ clanId: 1 });
      return { clans, members };
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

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
const wrap = (fn) => async (req, res) => {
  try {
    await fn(req, res, await getDb());
  } catch (err) {
    console.error('Clans:', err);
    res.status(500).json({ error: 'Server error.' });
  }
};

router.get('/', wrap(async (req, res, db) => {
  const [clans, members] = await Promise.all([
    db.clans.find().sort({ createdAt: -1 }).toArray(),
    db.members.find().toArray()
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

router.post('/', wrap(async (req, res, db) => {
  const name = clean(req.body.name, 16);
  const tag = clean(req.body.tag, 5).toUpperCase();
  if (name.length < 3) return res.status(400).json({ error: 'Clan name needs at least 3 characters.' });
  if (!/^[A-Z0-9]{2,5}$/.test(tag)) return res.status(400).json({ error: 'Tag needs 2 to 5 letters or numbers.' });
  if (await db.members.findOne({ player: req.player })) return res.status(409).json({ error: 'You are already in a clan.' });
  if (await db.clans.findOne({ nameLower: name.toLowerCase() })) return res.status(409).json({ error: 'That clan name is taken.' });
  if (await db.clans.findOne({ tag })) return res.status(409).json({ error: 'That tag is taken.' });

  const result = await db.clans.insertOne({
    name, nameLower: name.toLowerCase(), tag, desc: 'A brand new clan.', open: true,
    shape: int(req.body.shape), icon: int(req.body.icon), color: int(req.body.color),
    owner: req.player, createdAt: new Date()
  });
  try {
    await db.members.insertOne({ player: req.player, clanId: result.insertedId, name: clean(req.body.playerName, 32) });
  } catch (err) {
    await db.clans.deleteOne({ _id: result.insertedId });
    throw err;
  }
  res.json({ ok: true });
}));

router.post('/leave', wrap(async (req, res, db) => {
  const member = await db.members.findOne({ player: req.player });
  if (!member) return res.json({ ok: true });
  const clan = await db.clans.findOne({ _id: member.clanId });

  if (clan && clan.owner === req.player) {
    await db.members.deleteMany({ clanId: clan._id });
    await db.clans.deleteOne({ _id: clan._id });
  } else {
    await db.members.deleteOne({ player: req.player });
  }
  res.json({ ok: true });
}));

router.post('/name', wrap(async (req, res, db) => {
  await db.members.updateOne({ player: req.player }, { $set: { name: clean(req.body.playerName, 32) } });
  res.json({ ok: true });
}));

router.post('/:id/join', wrap(async (req, res, db) => {
  const clan = ObjectId.isValid(req.params.id)
    ? await db.clans.findOne({ _id: new ObjectId(req.params.id) })
    : null;
  if (!clan) return res.status(404).json({ error: 'Clan not found.' });
  if (!clan.open) return res.status(403).json({ error: 'Invite only' });
  if (await db.members.findOne({ player: req.player })) return res.status(409).json({ error: 'You are already in a clan.' });
  if (await db.members.countDocuments({ clanId: clan._id }) >= MAX_MEMBERS) {
    return res.status(409).json({ error: 'This clan is full.' });
  }
  await db.members.insertOne({ player: req.player, clanId: clan._id, name: clean(req.body.playerName, 32) });
  res.json({ ok: true });
}));

module.exports = router;
