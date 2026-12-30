// StumbleShadow Clan Backend
// Express + offizieller MongoDB-Treiber (ohne Mongoose)

const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const crypto = require('crypto');
require('dotenv').config();

const router = express.Router();

const MAX_MEMBERS = 30;
let ready = null;

router.use(express.json({ limit: '5kb' }));

// ==========================================
// DATABASE
// ==========================================

function getDb() {
    if (!ready) {
        ready = (async () => {
            if (!process.env.mongoUri) {
                throw new Error('mongoUri is missing in environment variables.');
            }

            const client = new MongoClient(process.env.mongoUri);
            await client.connect();

            const db = client.db('StumbleShadow');

            const clans = db.collection('Clans');
            const members = db.collection('ClanMembers');
            const players = db.collection('ClanPlayers');
            const invitations = db.collection('ClanInvitations');

            await clans.createIndex(
                { nameLower: 1 },
                { unique: true }
            );

            await clans.createIndex(
                { tag: 1 },
                { unique: true }
            );

            await members.createIndex(
                { player: 1 },
                { unique: true }
            );

            await members.createIndex(
                { clanId: 1 }
            );

            await players.createIndex(
                { player: 1 },
                { unique: true }
            );

            await players.createIndex(
                { nameLower: 1 },
                {
                    unique: true,
                    partialFilterExpression: {
                        nameLower: { $type: 'string' }
                    }
                }
            );

            await invitations.createIndex(
                { clanId: 1, invitee: 1 },
                { unique: true }
            );

            await invitations.createIndex(
                { invitee: 1 }
            );

            return {
                clans,
                members,
                players,
                invitations
            };
        })().catch(err => {
            ready = null;
            throw err;
        });
    }

    return ready;
}

// ==========================================
// HELPERS
// ==========================================

const clean = (value, max) =>
    String(value || '').trim().slice(0, max);

const int = value =>
    Number.isInteger(value) && value >= 0 && value < 10
        ? value
        : 0;

const validId = id =>
    ObjectId.isValid(id);

const wrap = fn => async (req, res) => {
    try {
        await fn(req, res, await getDb());
    } catch (err) {
        console.error('[StumbleShadow Clans]', err);

        if (err.code === 11000) {
            return res.status(409).json({
                error: 'Name already taken.'
            });
        }

        res.status(500).json({
            error: 'Server error.'
        });
    }
};

async function getMembership(db, player) {
    return db.members.findOne({ player });
}

async function getClan(db, id) {
    if (!validId(id)) return null;

    return db.clans.findOne({
        _id: new ObjectId(id)
    });
}

async function isOwner(db, clan, player) {
    return !!clan && clan.owner === player;
}

async function savePlayerName(db, player, name) {
    name = clean(name, 32);

    if (name.length < 2) {
        return {
            ok: false,
            error: 'In-game name needs at least 2 characters.'
        };
    }

    const nameLower = name.toLowerCase();

    const existing = await db.players.findOne({
        nameLower,
        player: { $ne: player }
    });

    if (existing) {
        return {
            ok: false,
            error: 'That in-game name is already registered.'
        };
    }

    await db.players.updateOne(
        { player },
        {
            $set: {
                name,
                nameLower,
                updatedAt: new Date()
            }
        },
        { upsert: true }
    );

    await db.members.updateOne(
        { player },
        {
            $set: { name }
        }
    );

    return { ok: true };
}

// ==========================================
// PLAYER AUTHENTICATION
// ==========================================

router.use((req, res, next) => {
    const key = req.get('x-clan-key');

    if (!key || key.length < 16) {
        return res.status(401).json({
            error: 'Missing player key.'
        });
    }

    req.player = crypto
        .createHash('sha256')
        .update(key)
        .digest('hex');

    next();
});

// ==========================================
// GET ALL CLANS + PLAYER INVITATIONS
// ==========================================

router.get('/', wrap(async (req, res, db) => {
    const [
        clans,
        members,
        invitations,
        player
    ] = await Promise.all([
        db.clans.find().sort({ createdAt: -1 }).toArray(),
        db.members.find().toArray(),
        db.invitations.find({
            invitee: req.player
        }).sort({ createdAt: -1 }).toArray(),
        db.players.findOne({
            player: req.player
        })
    ]);

    const byId = new Map(
        clans.map(clan => [
            String(clan._id),
            clan
        ])
    );

    const counts = {};
    const tags = {};

    let mine = '';

    for (const member of members) {
        const id = String(member.clanId);
        const clan = byId.get(id);

        if (!clan) continue;

        counts[id] = (counts[id] || 0) + 1;

        if (member.name) {
            tags[member.name] = clan.tag;
        }

        if (member.player === req.player) {
            mine = id;
        }
    }

    const resultClans = clans.map(clan => ({
        id: String(clan._id),
        name: clan.name,
        tag: clan.tag,
        desc: clan.desc || '',
        open: clan.open !== false,
        shape: clan.shape || 0,
        icon: clan.icon || 0,
        color: clan.color || 0,
        members: counts[String(clan._id)] || 0,
        trophies: 0,
        isOwner: clan.owner === req.player
    }));

    const resultInvitations = [];

    for (const invitation of invitations) {
        const clan = byId.get(String(invitation.clanId));

        if (!clan) {
            await db.invitations.deleteOne({
                _id: invitation._id
            });

            continue;
        }

        const owner = await db.players.findOne({
            player: clan.owner
        });

        resultInvitations.push({
            id: String(invitation._id),
            clanId: String(clan._id),
            clanName: clan.name,
            clanTag: clan.tag,
            ownerName: owner ? owner.name : 'Unknown'
        });
    }

    res.json({
        mine,
        tags,
        clans: resultClans,
        invitations: resultInvitations,
        playerName: player ? player.name : ''
    });
}));

// ==========================================
// SEARCH CLANS
// GET /clans/search?q=shadow
// ==========================================

router.get('/search', wrap(async (req, res, db) => {
    const query = clean(req.query.q, 32);

    if (!query) {
        return res.json({ clans: [] });
    }

    const escaped = query.replace(
        /[.*+?^${}()|[\]\\]/g,
        '\\$&'
    );

    const regex = new RegExp(escaped, 'i');

    const clans = await db.clans.find({
        $or: [
            { name: regex },
            { tag: regex }
        ]
    })
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray();

    const results = [];

    for (const clan of clans) {
        const members = await db.members.countDocuments({
            clanId: clan._id
        });

        results.push({
            id: String(clan._id),
            name: clan.name,
            tag: clan.tag,
            desc: clan.desc || '',
            open: clan.open !== false,
            shape: clan.shape || 0,
            icon: clan.icon || 0,
            color: clan.color || 0,
            members,
            trophies: 0,
            isOwner: clan.owner === req.player
        });
    }

    res.json({ clans: results });
}));

// ==========================================
// REGISTER / UPDATE IN-GAME NAME
// ==========================================

router.post('/name', wrap(async (req, res, db) => {
    const result = await savePlayerName(
        db,
        req.player,
        req.body.playerName
    );

    if (!result.ok) {
        return res.status(409).json({
            error: result.error
        });
    }

    res.json({ ok: true });
}));

// ==========================================
// CREATE CLAN
// ==========================================

router.post('/', wrap(async (req, res, db) => {
    const name = clean(req.body.name, 16);
    const tag = clean(req.body.tag, 5).toUpperCase();

    const open = req.body.open !== false;

    if (name.length < 3) {
        return res.status(400).json({
            error: 'Clan name needs at least 3 characters.'
        });
    }

    if (!/^[A-Z0-9]{2,5}$/.test(tag)) {
        return res.status(400).json({
            error: 'Tag needs 2 to 5 letters or numbers.'
        });
    }

    if (await getMembership(db, req.player)) {
        return res.status(409).json({
            error: 'You are already in a clan.'
        });
    }

    const player = await db.players.findOne({
        player: req.player
    });

    const playerName = clean(
        req.body.playerName || (player && player.name),
        32
    );

    if (playerName.length < 2) {
        return res.status(400).json({
            error: 'Save your in-game name first.'
        });
    }

    const nameLower = name.toLowerCase();

    if (await db.clans.findOne({ nameLower })) {
        return res.status(409).json({
            error: 'That clan name is taken.'
        });
    }

    if (await db.clans.findOne({ tag })) {
        return res.status(409).json({
            error: 'That tag is taken.'
        });
    }

    const result = await db.clans.insertOne({
        name,
        nameLower,
        tag,
        desc: '',
        open,
        shape: int(req.body.shape),
        icon: int(req.body.icon),
        color: int(req.body.color),
        owner: req.player,
        createdAt: new Date()
    });

    try {
        await db.members.insertOne({
            player: req.player,
            clanId: result.insertedId,
            name: playerName
        });
    } catch (err) {
        await db.clans.deleteOne({
            _id: result.insertedId
        });

        throw err;
    }

    res.json({
        ok: true,
        id: String(result.insertedId)
    });
}));

// ==========================================
// CHANGE CLAN MODE
// POST /clans/:id/mode
// body: { open: true/false }
// ==========================================

router.post('/:id/mode', wrap(async (req, res, db) => {
    const clan = await getClan(db, req.params.id);

    if (!clan) {
        return res.status(404).json({
            error: 'Clan not found.'
        });
    }

    if (!await isOwner(db, clan, req.player)) {
        return res.status(403).json({
            error: 'Only the clan owner can change this setting.'
        });
    }

    if (typeof req.body.open !== 'boolean') {
        return res.status(400).json({
            error: 'Invalid clan mode.'
        });
    }

    await db.clans.updateOne(
        { _id: clan._id },
        {
            $set: {
                open: req.body.open
            }
        }
    );

    res.json({ ok: true });
}));

// ==========================================
// INVITE PLAYER BY IN-GAME NAME
// POST /clans/:id/invite
// body: { playerName: "Example" }
// ==========================================

router.post('/:id/invite', wrap(async (req, res, db) => {
    const clan = await getClan(db, req.params.id);

    if (!clan) {
        return res.status(404).json({
            error: 'Clan not found.'
        });
    }

    if (!await isOwner(db, clan, req.player)) {
        return res.status(403).json({
            error: 'Only the clan owner can invite players.'
        });
    }

    const targetName = clean(req.body.playerName, 32);

    if (targetName.length < 2) {
        return res.status(400).json({
            error: 'Enter a valid in-game name.'
        });
    }

    const target = await db.players.findOne({
        nameLower: targetName.toLowerCase()
    });

    if (!target) {
        return res.status(404).json({
            error: 'Player name not found. The player must save their in-game name first.'
        });
    }

    if (target.player === req.player) {
        return res.status(400).json({
            error: 'You cannot invite yourself.'
        });
    }

    if (await db.members.findOne({
        player: target.player
    })) {
        return res.status(409).json({
            error: 'This player is already in a clan.'
        });
    }

    const memberCount = await db.members.countDocuments({
        clanId: clan._id
    });

    if (memberCount >= MAX_MEMBERS) {
        return res.status(409).json({
            error: 'This clan is full.'
        });
    }

    const existing = await db.invitations.findOne({
        clanId: clan._id,
        invitee: target.player
    });

    if (existing) {
        return res.status(409).json({
            error: 'This player has already been invited.'
        });
    }

    await db.invitations.insertOne({
        clanId: clan._id,
        invitee: target.player,
        inviter: req.player,
        createdAt: new Date()
    });

    res.json({ ok: true });
}));

// ==========================================
// ACCEPT INVITATION
// POST /clans/invitations/:id/accept
// ==========================================

router.post('/invitations/:id/accept', wrap(async (req, res, db) => {
    if (!validId(req.params.id)) {
        return res.status(404).json({
            error: 'Invitation not found.'
        });
    }

    const invitation = await db.invitations.findOne({
        _id: new ObjectId(req.params.id),
        invitee: req.player
    });

    if (!invitation) {
        return res.status(404).json({
            error: 'Invitation not found.'
        });
    }

    if (await getMembership(db, req.player)) {
        return res.status(409).json({
            error: 'You are already in a clan.'
        });
    }

    const clan = await db.clans.findOne({
        _id: invitation.clanId
    });

    if (!clan) {
        await db.invitations.deleteOne({
            _id: invitation._id
        });

        return res.status(404).json({
            error: 'Clan no longer exists.'
        });
    }

    const count = await db.members.countDocuments({
        clanId: clan._id
    });

    if (count >= MAX_MEMBERS) {
        return res.status(409).json({
            error: 'This clan is full.'
        });
    }

    const player = await db.players.findOne({
        player: req.player
    });

    await db.members.insertOne({
        player: req.player,
        clanId: clan._id,
        name: player ? player.name : ''
    });

    await db.invitations.deleteOne({
        _id: invitation._id
    });

    // Remove any other pending invitations for this player.
    await db.invitations.deleteMany({
        invitee: req.player
    });

    res.json({ ok: true });
}));

// ==========================================
// DECLINE INVITATION
// POST /clans/invitations/:id/decline
// ==========================================

router.post('/invitations/:id/decline', wrap(async (req, res, db) => {
    if (!validId(req.params.id)) {
        return res.status(404).json({
            error: 'Invitation not found.'
        });
    }

    const result = await db.invitations.deleteOne({
        _id: new ObjectId(req.params.id),
        invitee: req.player
    });

    if (!result.deletedCount) {
        return res.status(404).json({
            error: 'Invitation not found.'
        });
    }

    res.json({ ok: true });
}));

// ==========================================
// JOIN OPEN CLAN
// POST /clans/:id/join
// ==========================================

router.post('/:id/join', wrap(async (req, res, db) => {
    const clan = await getClan(db, req.params.id);

    if (!clan) {
        return res.status(404).json({
            error: 'Clan not found.'
        });
    }

    if (clan.open !== true) {
        return res.status(403).json({
            error: 'Invite only'
        });
    }

    if (await getMembership(db, req.player)) {
        return res.status(409).json({
            error: 'You are already in a clan.'
        });
    }

    const count = await db.members.countDocuments({
        clanId: clan._id
    });

    if (count >= MAX_MEMBERS) {
        return res.status(409).json({
            error: 'This clan is full.'
        });
    }

    const player = await db.players.findOne({
        player: req.player
    });

    const playerName = clean(
        req.body.playerName || (player && player.name),
        32
    );

    if (playerName.length < 2) {
        return res.status(400).json({
            error: 'Save your in-game name first.'
        });
    }

    await db.members.insertOne({
        player: req.player,
        clanId: clan._id,
        name: playerName
    });

    res.json({ ok: true });
}));

// ==========================================
// LEAVE CLAN
// ==========================================

router.post('/leave', wrap(async (req, res, db) => {
    const member = await getMembership(db, req.player);

    if (!member) {
        return res.json({ ok: true });
    }

    const clan = await db.clans.findOne({
        _id: member.clanId
    });

    if (clan && clan.owner === req.player) {
        // Owner leaving deletes the clan and its invitations.
        await db.members.deleteMany({
            clanId: clan._id
        });

        await db.invitations.deleteMany({
            clanId: clan._id
        });

        await db.clans.deleteOne({
            _id: clan._id
        });
    } else {
        await db.members.deleteOne({
            player: req.player
        });
    }

    res.json({ ok: true });
}));

module.exports = router;
