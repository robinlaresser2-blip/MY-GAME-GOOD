
// StumbleShadow Clan Backend
// Clan routes using the official MongoDB driver.

const express = require('express');
const { MongoClient, ObjectId } = require('mongodb');
const crypto = require('crypto');
require('dotenv').config();

const router = express.Router();

const MAX_MEMBERS = 30;
const DB_NAME = 'StumbleShadow';

let dbPromise = null;

router.use(express.json({ limit: '5kb' }));

// --------------------------------------------------
// DATABASE
// --------------------------------------------------

async function getDb() {
    if (!dbPromise) {
        dbPromise = (async () => {
            const uri = process.env.mongoUri;

            if (!uri) {
                throw new Error('mongoUri is missing in environment variables.');
            }

            const client = new MongoClient(uri);
            await client.connect();

            const database = client.db(DB_NAME);

            await database.collection('Clans').createIndex(
                { nameLower: 1 },
                { unique: true }
            );

            await database.collection('ClanMembers').createIndex(
                { playerId: 1 },
                { unique: true }
            );

            await database.collection('ClanMembers').createIndex(
                { clanId: 1 }
            );

            await database.collection('ClanInvitations').createIndex(
                { playerId: 1 }
            );

            return database;
        })().catch(error => {
            dbPromise = null;
            throw error;
        });
    }

    return dbPromise;
}

// --------------------------------------------------
// AUTHENTICATION
// --------------------------------------------------

function authenticateClan(req, res, next) {
    const key = req.headers['x-clan-key'];

    if (!key || typeof key !== 'string') {
        return res.status(401).json({
            success: false,
            error: 'Missing clan key.'
        });
    }

    const playerId = crypto
        .createHash('sha256')
        .update(key)
        .digest('hex');

    req.player = { playerId };
    next();
}

router.use(authenticateClan);

// --------------------------------------------------
// HELPERS
// --------------------------------------------------

function validObjectId(id) {
    return typeof id === 'string' && ObjectId.isValid(id);
}

function cleanName(value) {
    if (typeof value !== 'string') return '';
    return value.trim().replace(/\s+/g, ' ');
}

async function getPlayerName(db, playerId) {
    const player = await db.collection('ClanPlayers').findOne({
        playerId
    });

    return player?.playerName || 'Player';
}

async function getMembership(db, playerId) {
    return db.collection('ClanMembers').findOne({ playerId });
}

async function getClanMemberCount(db, clanId) {
    return db.collection('ClanMembers').countDocuments({ clanId });
}

async function getClanData(db, clan) {
    const members = await db.collection('ClanMembers')
        .find({ clanId: clan._id.toString() })
        .toArray();

    return {
        id: clan._id.toString(),
        name: clan.name,
        description: clan.description || '',
        mode: clan.mode || 'Open',
        ownerId: clan.ownerId,
        memberCount: members.length,
        maxMembers: MAX_MEMBERS,
        members: members.map(member => ({
            playerId: member.playerId,
            playerName: member.playerName,
            role: member.role || 'Member'
        })),
        createdAt: clan.createdAt
    };
}

// --------------------------------------------------
// GET /clans
// --------------------------------------------------

router.get('/', async (req, res) => {
    try {
        const db = await getDb();

        const clans = await db.collection('Clans')
            .find({})
            .sort({ createdAt: -1 })
            .limit(100)
            .toArray();

        const membership = await getMembership(db, req.player.playerId);

        let mine = null;

        if (membership) {
            const clan = await db.collection('Clans').findOne({
                _id: new ObjectId(membership.clanId)
            });

            if (clan) {
                mine = await getClanData(db, clan);
            }
        }

        const invitations = await db.collection('ClanInvitations')
            .find({
                playerId: req.player.playerId
            })
            .toArray();

        const playerName = await getPlayerName(db, req.player.playerId);

        res.json({
            success: true,
            clans: await Promise.all(
                clans.map(clan => getClanData(db, clan))
            ),
            mine,
            tags: [],
            invitations: invitations.map(invitation => ({
                id: invitation._id.toString(),
                clanId: invitation.clanId,
                clanName: invitation.clanName,
                createdAt: invitation.createdAt
            })),
            playerName
        });
    } catch (error) {
        console.error('[StumbleShadow Clans] GET error:', error);

        res.status(500).json({
            success: false,
            error: 'Could not load clans.'
        });
    }
});

// --------------------------------------------------
// GET /clans/search
// --------------------------------------------------

router.get('/search', async (req, res) => {
    try {
        const db = await getDb();
        const query = cleanName(req.query.q || '');

        if (!query) {
            return res.json({
                success: true,
                clans: []
            });
        }

        const clans = await db.collection('Clans')
            .find({
                nameLower: {
                    $regex: query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
                    $options: 'i'
                }
            })
            .limit(30)
            .toArray();

        res.json({
            success: true,
            clans: await Promise.all(
                clans.map(clan => getClanData(db, clan))
            )
        });
    } catch (error) {
        console.error('[StumbleShadow Clans] Search error:', error);

        res.status(500).json({
            success: false,
            error: 'Clan search failed.'
        });
    }
});

// --------------------------------------------------
// POST /clans/name
// --------------------------------------------------

router.post('/name', async (req, res) => {
    try {
        const db = await getDb();
        const playerName = cleanName(req.body.playerName);

        if (!playerName || playerName.length > 24) {
            return res.status(400).json({
                success: false,
                error: 'Invalid player name.'
            });
        }

        await db.collection('ClanPlayers').updateOne(
            { playerId: req.player.playerId },
            {
                $set: {
                    playerName,
                    updatedAt: new Date()
                }
            },
            { upsert: true }
        );

        await db.collection('ClanMembers').updateOne(
            { playerId: req.player.playerId },
            {
                $set: { playerName }
            }
        );

        res.json({
            success: true,
            playerName
        });
    } catch (error) {
        console.error('[StumbleShadow Clans] Name error:', error);

        res.status(500).json({
            success: false,
            error: 'Could not update player name.'
        });
    }
});

// --------------------------------------------------
// POST /clans
// --------------------------------------------------

router.post('/', async (req, res) => {
    try {
        const db = await getDb();

        const name = cleanName(req.body.name);
        const description = cleanName(req.body.description || '');

        if (name.length < 3 || name.length > 20) {
            return res.status(400).json({
                success: false,
                error: 'Clan name must be between 3 and 20 characters.'
            });
        }

        if (description.length > 100) {
            return res.status(400).json({
                success: false,
                error: 'Description is too long.'
            });
        }

        const existingMembership = await getMembership(
            db,
            req.player.playerId
        );

        if (existingMembership) {
            return res.status(409).json({
                success: false,
                error: 'You are already in a clan.'
            });
        }

        const playerName = await getPlayerName(db, req.player.playerId);

        const clan = {
            name,
            nameLower: name.toLowerCase(),
            description,
            mode: 'Open',
            ownerId: req.player.playerId,
            createdAt: new Date()
        };

        const result = await db.collection('Clans').insertOne(clan);

        await db.collection('ClanMembers').insertOne({
            clanId: result.insertedId.toString(),
            playerId: req.player.playerId,
            playerName,
            role: 'Owner',
            joinedAt: new Date()
        });

        res.status(201).json({
            success: true,
            clan: await getClanData(db, {
                ...clan,
                _id: result.insertedId
            })
        });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(409).json({
                success: false,
                error: 'A clan with this name already exists.'
            });
        }

        console.error('[StumbleShadow Clans] Create error:', error);

        res.status(500).json({
            success: false,
            error: 'Could not create clan.'
        });
    }
});

// --------------------------------------------------
// POST /clans/:id/mode
// --------------------------------------------------

router.post('/:id/mode', async (req, res) => {
    try {
        const db = await getDb();
        const { id } = req.params;
        const mode = cleanName(req.body.mode);

        if (!validObjectId(id)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid clan ID.'
            });
        }

        if (!['Open', 'InviteOnly', 'Closed'].includes(mode)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid clan mode.'
            });
        }

        const clan = await db.collection('Clans').findOne({
            _id: new ObjectId(id)
        });

        if (!clan) {
            return res.status(404).json({
                success: false,
                error: 'Clan not found.'
            });
        }

        if (clan.ownerId !== req.player.playerId) {
            return res.status(403).json({
                success: false,
                error: 'Only the clan owner can change the mode.'
            });
        }

        await db.collection('Clans').updateOne(
            { _id: clan._id },
            { $set: { mode } }
        );

        res.json({
            success: true,
            mode
        });
    } catch (error) {
        console.error('[StumbleShadow Clans] Mode error:', error);

        res.status(500).json({
            success: false,
            error: 'Could not update clan mode.'
        });
    }
});

// --------------------------------------------------
// POST /clans/:id/invite
// --------------------------------------------------

router.post('/:id/invite', async (req, res) => {
    try {
        const db = await getDb();
        const { id } = req.params;
        const targetPlayerId = cleanName(req.body.playerId);

        if (!validObjectId(id) || !targetPlayerId) {
            return res.status(400).json({
                success: false,
                error: 'Invalid invitation data.'
            });
        }

        const clan = await db.collection('Clans').findOne({
            _id: new ObjectId(id)
        });

        if (!clan) {
            return res.status(404).json({
                success: false,
                error: 'Clan not found.'
            });
        }

        const inviter = await getMembership(db, req.player.playerId);

        if (!inviter || inviter.clanId !== id ||
            !['Owner', 'Admin'].includes(inviter.role)) {
            return res.status(403).json({
                success: false,
                error: 'You cannot invite players to this clan.'
            });
        }

        if (await getMembership(db, targetPlayerId)) {
            return res.status(409).json({
                success: false,
                error: 'Player is already in a clan.'
            });
        }

        if (await getClanMemberCount(db, id) >= MAX_MEMBERS) {
            return res.status(409).json({
                success: false,
                error: 'Clan is full.'
            });
        }

        const alreadyInvited = await db.collection('ClanInvitations')
            .findOne({
                clanId: id,
                playerId: targetPlayerId
            });

        if (alreadyInvited) {
            return res.json({
                success: true,
                message: 'Invitation already exists.'
            });
        }

        await db.collection('ClanInvitations').insertOne({
            clanId: id,
            clanName: clan.name,
            playerId: targetPlayerId,
            invitedBy: req.player.playerId,
            createdAt: new Date()
        });

        res.json({ success: true });
    } catch (error) {
        console.error('[StumbleShadow Clans] Invite error:', error);

        res.status(500).json({
            success: false,
            error: 'Could not invite player.'
        });
    }
});

// --------------------------------------------------
// POST /clans/invitations/:id/accept
// --------------------------------------------------

router.post('/invitations/:id/accept', async (req, res) => {
    try {
        const db = await getDb();
        const { id } = req.params;

        if (!validObjectId(id)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid invitation ID.'
            });
        }

        const invitation = await db.collection('ClanInvitations').findOne({
            _id: new ObjectId(id),
            playerId: req.player.playerId
        });

        if (!invitation) {
            return res.status(404).json({
                success: false,
                error: 'Invitation not found.'
            });
        }

        if (await getMembership(db, req.player.playerId)) {
            return res.status(409).json({
                success: false,
                error: 'You are already in a clan.'
            });
        }

        const clan = await db.collection('Clans').findOne({
            _id: new ObjectId(invitation.clanId)
        });

        if (!clan) {
            await db.collection('ClanInvitations').deleteOne({
                _id: invitation._id
            });

            return res.status(404).json({
                success: false,
                error: 'Clan no longer exists.'
            });
        }

        if (await getClanMemberCount(db, invitation.clanId) >= MAX_MEMBERS) {
            return res.status(409).json({
                success: false,
                error: 'Clan is full.'
            });
        }

        const playerName = await getPlayerName(db, req.player.playerId);

        await db.collection('ClanMembers').insertOne({
            clanId: invitation.clanId,
            playerId: req.player.playerId,
            playerName,
            role: 'Member',
            joinedAt: new Date()
        });

        await db.collection('ClanInvitations').deleteMany({
            playerId: req.player.playerId
        });

        res.json({
            success: true,
            clan: await getClanData(db, clan)
        });
    } catch (error) {
        console.error('[StumbleShadow Clans] Accept error:', error);

        res.status(500).json({
            success: false,
            error: 'Could not accept invitation.'
        });
    }
});

// --------------------------------------------------
// POST /clans/invitations/:id/decline
// --------------------------------------------------

router.post('/invitations/:id/decline', async (req, res) => {
    try {
        const db = await getDb();
        const { id } = req.params;

        if (!validObjectId(id)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid invitation ID.'
            });
        }

        const result = await db.collection('ClanInvitations').deleteOne({
            _id: new ObjectId(id),
            playerId: req.player.playerId
        });

        res.json({
            success: true,
            deleted: result.deletedCount > 0
        });
    } catch (error) {
        console.error('[StumbleShadow Clans] Decline error:', error);

        res.status(500).json({
            success: false,
            error: 'Could not decline invitation.'
        });
    }
});

// --------------------------------------------------
// POST /clans/:id/join
// --------------------------------------------------

router.post('/:id/join', async (req, res) => {
    try {
        const db = await getDb();
        const { id } = req.params;

        if (!validObjectId(id)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid clan ID.'
            });
        }

        if (await getMembership(db, req.player.playerId)) {
            return res.status(409).json({
                success: false,
                error: 'You are already in a clan.'
            });
        }

        const clan = await db.collection('Clans').findOne({
            _id: new ObjectId(id)
        });

        if (!clan) {
            return res.status(404).json({
                success: false,
                error: 'Clan not found.'
            });
        }

        if (clan.mode !== 'Open') {
            return res.status(403).json({
                success: false,
                error: 'This clan does not allow open joining.'
            });
        }

        if (await getClanMemberCount(db, id) >= MAX_MEMBERS) {
            return res.status(409).json({
                success: false,
                error: 'Clan is full.'
            });
        }

        const playerName = await getPlayerName(db, req.player.playerId);

        await db.collection('ClanMembers').insertOne({
            clanId: id,
            playerId: req.player.playerId,
            playerName,
            role: 'Member',
            joinedAt: new Date()
        });

        res.json({
            success: true,
            clan: await getClanData(db, clan)
        });
    } catch (error) {
        console.error('[StumbleShadow Clans] Join error:', error);

        res.status(500).json({
            success: false,
            error: 'Could not join clan.'
        });
    }
});

// --------------------------------------------------
// POST /clans/leave
// --------------------------------------------------

router.post('/leave', async (req, res) => {
    try {
        const db = await getDb();

        const membership = await getMembership(db, req.player.playerId);

        if (!membership) {
            return res.status(404).json({
                success: false,
                error: 'You are not in a clan.'
            });
        }

        if (membership.role === 'Owner') {
            const memberCount = await getClanMemberCount(
                db,
                membership.clanId
            );

            if (memberCount > 1) {
                return res.status(400).json({
                    success: false,
                    error: 'Transfer clan ownership before leaving.'
                });
            }

            await db.collection('Clans').deleteOne({
                _id: new ObjectId(membership.clanId)
            });

            await db.collection('ClanMembers').deleteMany({
                clanId: membership.clanId
            });

            await db.collection('ClanInvitations').deleteMany({
                clanId: membership.clanId
            });
        } else {
            await db.collection('ClanMembers').deleteOne({
                playerId: req.player.playerId
            });
        }

        res.json({ success: true });
    } catch (error) {
        console.error('[StumbleShadow Clans] Leave error:', error);

        res.status(500).json({
            success: false,
            error: 'Could not leave clan.'
        });
    }
});

module.exports = router;
