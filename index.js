require("dotenv").config();

const express = require("express");
const Console = require("./ConsoleUtils");
const CryptoUtils = require("./CryptoUtils");
const SharedUtils = require("./SharedUtils");

const {
  BackendUtils,
  UserModel,
  UserController,
  RoundController,
  BattlePassController,
  EconomyController,
  AnalyticsController,
  FriendsController,
  NewsController,
  MissionsController,
  TournamentXController,
  MatchmakingController,
  TournamentController,
  SocialController,
  EventsController,
  authenticate,
  errorControll,
  sendShared,
  OnlineCheck,
  VerifyPhoton
} = require("./BackendUtils");

const app = express();

const Title = "Stumble Core Backend " + process.env.version;
const PORT = process.env.PORT || 5000;

// ==========================================
// EXPRESS MIDDLEWARE
// ==========================================

app.use(express.json());

app.use('/user/login', express.urlencoded({ extended: false }));

app.use((req, res, next) => {
  console.log(`[${req.method}] ${req.originalUrl}`);
  console.log("Headers:", req.headers);
  console.log("Body:", req.body);
  next();
});

// ==========================================
// STUMBLESHADOW CLAN BACKEND
// Wichtig: Vor app.use(authenticate)
// ==========================================

const clanRoutes = require('./ClanRoutes');

app.use('/clans', clanRoutes);

// ==========================================
// GENERAL ROUTES
// ==========================================

app.get("/bots", (_req, res) => res.json([]));

app.get("/feature-flags", (_req, res) => res.json([
  "Ranked",
  "RankedPlayWithFriends",
  "TournamentsX",
  "TournamentsXMeta"
]));

app.get("/action-emotes/", authenticate, async (req, res) => {
  try {
    const user = await UserModel.grantConfiguredCatalogItems(req.user);
    const storedUser = await UserModel.findByStumbleId(user.stumbleId);
    const ownedEmotes = storedUser.actionEmotes || [];
    const updatedUser = await getActionEmoteUserResponse(user.stumbleId);

    return res.json({
      OwnedEmotes: ownedEmotes,
      PhotonJwt: storedUser.photonJwt || '',
      UpdatedUser: updatedUser
    });
  } catch (err) {
    Console.error('ActionEmotes', 'Unable to get owned abilities:', err);
    return res.status(500).json({
      message: 'Unable to load abilities.'
    });
  }
});

app.get("/collection-events/me", (_req, res) =>
  res.json({ collectionEvents: [] })
);

app.get("/cosmetic-sources-config", (_req, res) =>
  res.json([])
);

app.get("/discoverability/interactions", (_req, res) =>
  res.json({ ThumbnailIds: [] })
);

app.get("/game-events/me", require('./PlayerEventData').getPlayerEventData);

app.get("/playcount", (_req, res) => res.json({}));

app.get("/rewarded-videos", (_req, res) =>
  res.json({ rewardedVideos: [] })
);

app.get("/user/steampricesv2", (_req, res) => res.json([]));

app.get("/usersettings", UserController.getSettings);

// ==========================================
// AUTHENTICATED BACKEND ROUTES
// ==========================================

app.use(authenticate);

// Keep the existing authentication middleware on this client content route.
app.get(
  '/custom-maps/bundles/client',
  require('./ClientMapBundles').getClientMapBundles
);

app.post('/user/inventory/selection', (req, res) => {
  return res.json({
    User: req.user,
    UpdatedUser: req.user
  });
});

// ==========================================
// ACTION EMOTE USER RESPONSE
// ==========================================

async function getActionEmoteUserResponse(stumbleId) {
  const storedUser = await UserModel.findByStumbleId(stumbleId);

  const user = {
    ...storedUser,
    ActionEmotes: storedUser.actionEmotes || [],
    actionEmotes: storedUser.actionEmotes || [],
    Friends: storedUser.friends || [],
    Skins: storedUser.skins || [],
    SkinVariants: storedUser.skinVariants || [],
    Emotes: storedUser.emotes || [],
    Animations: storedUser.animations || [],
    Footsteps: storedUser.footsteps || []
  };

  const equipped = user.equippedCosmetics || {};

  return {
    User: user,
    TermsOfServiceAccepted: true,
    PhotonJwt: user.photonJwt || '',
    ScopelyId: user.scopelyId || '',
    FeatureFlags: [],
    EquippedCosmetics: {
      Skin: equipped.Skin ?? equipped.skin ?? null,
      Color: equipped.Color ?? equipped.color ?? null,
      Animation: equipped.Animation ?? equipped.animation ?? null,
      Footsteps: equipped.Footsteps ?? equipped.footsteps ?? null,
      Emote1: equipped.Emote1 ?? equipped.emote1 ?? null,
      Emote2: equipped.Emote2 ?? equipped.emote2 ?? null,
      Emote3: equipped.Emote3 ?? equipped.emote3 ?? null,
      Emote4: equipped.Emote4 ?? equipped.emote4 ?? null,
      ActionEmote1: equipped.ActionEmote1 ?? equipped.actionEmote1 ?? null,
      ActionEmote2: equipped.ActionEmote2 ?? equipped.actionEmote2 ?? null,
      ActionEmote3: equipped.ActionEmote3 ?? equipped.actionEmote3 ?? null,
      ActionEmote4: equipped.ActionEmote4 ?? equipped.actionEmote4 ?? null
    }
  };
}

// ==========================================
// ACTION EMOTES
// ==========================================

app.post('/action-emotes/level-up/:abilityId', async (req, res) => {
  try {
    const requestedTier =
      req.query.tier ||
      req.body?.tier ||
      req.body?.Tier ||
      req.query.levelsToUpgrade ||
      req.body?.levelsToUpgrade;

    const actionEmote = await UserModel.levelUpActionEmote(
      req.user.stumbleId,
      req.params.abilityId,
      requestedTier
    );

    return res.json({
      PendingAbilityUpgrades: actionEmote.PendingAbilityUpgrades || 0,
      UpgradedEmote: actionEmote,
      UpdatedUser: await getActionEmoteUserResponse(req.user.stumbleId)
    });
  } catch (err) {
    Console.error('ActionEmotes', 'Unable to level up ability:', err);
    return res.status(400).json({ message: err.message });
  }
});

app.post('/action-emotes/upgrade/:abilityId', async (req, res) => {
  try {
    const requestedTier =
      req.query.tier ||
      req.body?.tier ||
      req.body?.Tier ||
      req.query.levelsToUpgrade ||
      req.body?.levelsToUpgrade;

    const variableId =
      req.body?.VariableId ||
      req.body?.variableId ||
      req.query.variableId;

    const actionEmote = variableId
      ? await UserModel.upgradeActionEmoteVariable(
          req.user.stumbleId,
          req.params.abilityId,
          variableId,
          requestedTier
        )
      : await UserModel.levelUpActionEmote(
          req.user.stumbleId,
          req.params.abilityId,
          requestedTier
        );

    const updatedUser = await getActionEmoteUserResponse(req.user.stumbleId);

    return res.json({
      UpgradedEmote: actionEmote,
      PhotonJwt: updatedUser.PhotonJwt,
      UpdatedUser: updatedUser
    });
  } catch (err) {
    Console.error('ActionEmotes', 'Unable to upgrade ability:', err);
    return res.status(400).json({ message: err.message });
  }
});

app.post(
  '/action-emotes/upgrade/:abilityId/:variableId',
  async (req, res) => {
    try {
      const requestedTier =
        req.query.tier ||
        req.body?.tier ||
        req.body?.Tier;

      const actionEmote = await UserModel.upgradeActionEmoteVariable(
        req.user.stumbleId,
        req.params.abilityId,
        req.params.variableId,
        requestedTier
      );

      const updatedUser = await getActionEmoteUserResponse(req.user.stumbleId);

      return res.json({
        UpgradedEmote: actionEmote,
        PhotonJwt: updatedUser.PhotonJwt,
        UpdatedUser: updatedUser
      });
    } catch (err) {
      Console.error('ActionEmotes', 'Unable to upgrade ability stat:', err);
      return res.status(400).json({ message: err.message });
    }
  }
);

app.post(
  '/action-emotes/equip-skin/:abilityId/:skinId?',
  async (req, res) => {
    try {
      const skinId =
        req.params.skinId ||
        req.body?.SkinId ||
        req.body?.skinId ||
        req.body?.EquippedSkin ||
        req.query.skinId ||
        null;

      await UserModel.equipActionEmoteSkin(
        req.user.stumbleId,
        req.params.abilityId,
        skinId
      );

      const updatedUser = await getActionEmoteUserResponse(req.user.stumbleId);
      const storedUser = await UserModel.findByStumbleId(req.user.stumbleId);

      return res.json({
        OwnedEmotes: storedUser.actionEmotes || [],
        PhotonJwt: updatedUser.PhotonJwt,
        UpdatedUser: updatedUser
      });
    } catch (err) {
      Console.error('ActionEmotes', 'Unable to equip ability skin:', err);
      return res.status(400).json({ message: err.message });
    }
  }
);

// ==========================================
// PHOTON / ONLINE
// ==========================================

app.post("/photon/auth", VerifyPhoton);
app.get("/onlinecheck", OnlineCheck);

// ==========================================
// MATCHMAKING / RANKED
// ==========================================

app.get(
  "/matchmaking/filter",
  MatchmakingController.getMatchmakingFilter
);

app.post(
  ["/matchmaking/create", "/matchmaking/create/signature/latest"],
  MatchmakingController.createRankedTicket
);

app.post('/request', MatchmakingController.submitRankedRequest);
app.put('/request/:requestId', MatchmakingController.getRankedRequestStatus);
app.get('/request/:requestId', MatchmakingController.getRankedRequestStatus);
app.delete('/request/:requestId', MatchmakingController.cancelRankedRequest);

// ==========================================
// USER
// ==========================================

app.post('/user/login', UserController.login);
app.get('/user/config', sendShared);
app.post('/user/config', sendShared);
app.get('/usersettings', UserController.getSettings);
app.post('/user/updateusername', UserController.updateUsername);
app.get('/user/deleteaccount', UserController.deleteAccount);
app.post('/user/linkplatform', UserController.linkPlatform);
app.post('/user/unlinkplatform', UserController.unlinkPlatform);

app.get("/shared/:version/:type", sendShared);

app.post('/user/profile', UserController.getProfile);
app.post('/user-equipped-cosmetics/update', UserController.updateCosmetics);
app.put('/user-equipped-cosmetics/update', UserController.updateCosmetics);

// ==========================================
// RANKED
// ==========================================

app.post('/ranked/game/finish', async (req, res) => {
  if (!req.user?.stumbleId) {
    return res.status(401).json({
      message: 'Authentication required.'
    });
  }

  try {
    const stored = await UserModel.findByStumbleId(req.user.stumbleId);

    if (!stored) {
      return res.status(404).json({
        message: 'User not found.'
      });
    }

    const updatedUser = await getActionEmoteUserResponse(stored.stumbleId);

    return res.json(
      require('./RankedFinish')(
        stored.userProfile?.ranked || {},
        updatedUser
      )
    );
  } catch (err) {
    Console.error('Ranked', 'Unable to load finish result:', err);

    return res.status(500).json({
      message: 'Unable to load ranked result.'
    });
  }
});

app.get('/ranked/me', (req, res) => {
  const ranked = req.user?.userProfile?.ranked || {};

  res.json({
    CurrentSeasonId: ranked.currentSeasonId || 'LIVE_RANKED_SEASON_12',
    CurrentRankPoints: ranked.currentRankPoints || 0,
    CurrentRankId: ranked.currentRankId || 1,
    CurrentTierIndex: ranked.currentTierIndex || 0,
    CurrentLeaderboardPosition: ranked.currentLeaderboardPosition || 0,
    HighestRankIdClaimed: ranked.highestRankIdClaimed || 0,
    HighestTierIndexClaimed: ranked.highestTierIndexClaimed || 0,
    BoostUntilRankId: ranked.boostUntilRankId || 0,
    PreviousSeasonId: null,
    PreviousSeasonRankId: 0,
    PreviousSeasonTierIndex: 0,
    HasSeasonChangeoverCeremonyPending: false,
    HasRankCeremonyPending: false,
    HasTierRewardsPending: false
  });
});

app.get('/ranked/profile/:userId', async (req, res) => {
  const profileUser = await UserModel.findById(req.params.userId);

  if (!profileUser) {
    return res.status(404).json({
      message: 'User not found'
    });
  }

  const ranked = profileUser.userProfile?.ranked || {};

  res.json({
    BestSeasonRankId: ranked.currentRankId || 1,
    BestSeasonTierIndex: ranked.currentTierIndex || 0,
    BestSeasonLeaderboardPosition:
      ranked.currentLeaderboardPosition || null,
    PreviousSeasonsRankTotals: {}
  });
});

// ==========================================
// COSMETICS
// ==========================================

app.post('/user/cosmetics/addskin', UserController.addSkin);
app.post('/user/cosmetics/setequipped', UserController.setEquippedCosmetic);

// ==========================================
// FRIENDS
// ==========================================

app.post('/friends/request/accept', FriendsController.add);
app.delete('/friends/:UserId', FriendsController.remove);
app.get('/friends', FriendsController.list);
app.post('/friends/search', FriendsController.search);
app.post('/friends/request', FriendsController.request);
app.post('/friends/accept', FriendsController.accept);
app.post('/friends/request/decline', FriendsController.reject);
app.post('/friends/cancel', FriendsController.cancel);
app.get('/friends/request', FriendsController.pending);

// ==========================================
// SOCIAL
// ==========================================

app.get('/social/interactions', SocialController.getInteractions);
app.get('//social/interactions', SocialController.getInteractions);

// ==========================================
// ROUND FINISH
// ==========================================

app.get('/round/finish/:round', RoundController.finishRound);
app.get('/round/finishv2/:round', RoundController.finishRound);

app.post(
  '/round/finish/v4/:round',
  RoundController.finishRoundV4
);

app.post(
  '/round/eventfinish/v4/:round',
  RoundController.finishRoundV4
);

// ==========================================
// BATTLE PASS
// ==========================================

app.get('/battlepass', BattlePassController.getBattlePass);
app.post('/battlepass/claimv3', BattlePassController.claimReward);
app.post('/battlepass/purchase', BattlePassController.purchaseBattlePass);
app.post('/battlepass/complete', BattlePassController.completeBattlePass);

// ==========================================
// ECONOMY
// ==========================================

app.get('/economy/purchase/:item', EconomyController.purchase);

app.post(
  '/economy/purchaseV2',
  require('./PurchaseV2')(EconomyController.purchase)
);

app.get(
  '/economy/purchasegasha/:itemId/:count',
  EconomyController.purchaseGasha
);

app.get(
  '/economy/purchaseluckyspin',
  EconomyController.purchaseLuckySpin
);

app.get(
  '/economy/purchasedrop/:itemId/:count',
  EconomyController.purchaseLuckySpin
);

app.post(
  '/economy/:currencyType/give/:amount',
  EconomyController.giveCurrency
);

app.get('/economy/luckyspin', (req, res) =>
  EconomyController.getLuckySpin(req, res)
);

// ==========================================
// MISSIONS
// ==========================================

app.get('/missions', MissionsController.getMissions);

app.post(
  '/missions/:missionId/rewards/claim/v2',
  MissionsController.claimMissionReward
);

app.post(
  '/missions/objective/:objectiveId/:milestoneId/rewards/claim/v2',
  MissionsController.claimMilestoneReward
);

// ==========================================
// GAME EVENTS / NEWS
// ==========================================

app.get(
  "/game-events/me",
  require('./PlayerEventData').getPlayerEventData
);

app.get("/news/getall", NewsController.GetNews);

// ==========================================
// ANALYTICS
// ==========================================

app.post('/analytics', AnalyticsController.analytic);

// ==========================================
// HIGHSCORE
// ==========================================

app.get('/highscore/:type/list/', async (req, res, next) => {
  try {
    const { type } = req.params;

    const {
      start = 0,
      count = 100,
      country = 'global'
    } = req.query;

    const startNum = parseInt(start, 10);
    const countNum = parseInt(count, 10);

    if (!type) {
      return res.status(400).json({
        error: "O tipo é necessário"
      });
    }

    if (isNaN(startNum) || isNaN(countNum)) {
      return res.status(400).json({
        error: "Os parâmetros start e count devem ser números"
      });
    }

    const result = await UserModel.GetHighscore(
      type,
      country,
      startNum,
      countNum
    );

    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ==========================================
// TOURNAMENT X
// ==========================================

app.get("/tournamentx/active", TournamentXController.getActive);
app.get("/tournamentx/active/v2", TournamentXController.getActive);

app.post(
  "/tournamentx/:tournamentId/join",
  TournamentXController.join
);

app.post(
  "/tournamentx/:tournamentId/join/v2",
  TournamentXController.join
);

app.post(
  "/tournamentx/:tournamentId/leave",
  TournamentXController.leave
);

app.post(
  "/tournamentx/:tournamentId/leave/v2",
  TournamentXController.leave
);

app.post(
  "/round/tournament/finish/v2",
  TournamentXController.finish
);

// ==========================================
// TOURNAMENT API
// ==========================================

app.get("/api/v1/ping", async (req, res) => {
  res.status(200).send("OK");
});

app.post(
  "/api/v1/userLoginExternal",
  TournamentController.login
);

app.get(
  "/api/v1/tournaments",
  TournamentController.getActive
);

// ==========================================
// CUSTOM ROUND FINISH
// ==========================================

app.get(
  '/round/finishv2/:round',
  RoundController.finishRound
);

app.post(
  '/round/finish/v4/:round?',
  RoundController.finishRoundV4
);

app.post(
  '/round/eventfinish/v4/:round?',
  RoundController.finishRoundV4
);

app.post(
  '/round/finish/v3/:country/:gameId/:userId',
  (req, res) => {
    req.params.round = req.body.Round;
    RoundController.finishRoundV4(req, res);
  }
);

app.post(
  '/round/customroundfinish/:country/:gameId/:userId',
  RoundController.finishCustomRound
);

app.post(
  '//round/customroundfinish/:country/:gameId/:userId',
  RoundController.finishCustomRound
);

// ==========================================
// ERROR HANDLER
// ==========================================

app.use(errorControll);

// ==========================================
// EXPORT
// ==========================================

module.exports = app;
