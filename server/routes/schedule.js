const express = require('express');
const router = express.Router();
const { getSport } = require('../sports');
const { datedScoreboardUrl, readScheduleBoard } = require('../services/espn');
const { getFootballWeek, SelectionError } = require('../services/college-football');
const { getOverview } = require('../services/schedule-overview');

// Middleware to validate sport param and attach provider
function resolveSport(req, res, next) {
  const { sport } = req.params;
  try {
    const sportModule = getSport(sport);
    // Only allow daily-schedule sports through this router
    if (sportModule.scheduleType !== 'daily') {
      return res.status(400).json({ error: `Sport '${sport}' does not use daily scheduling` });
    }
    req.sportModule = sportModule;
    req.provider = sportModule.provider;
    next();
  } catch (err) {
    return res.status(404).json({ error: `Unknown sport: ${sport}` });
  }
}

// GET /api/schedule/:sport/rankings/:statKey
// Returns league-wide rankings for a specific stat (all sports)
// Placed before resolveSport middleware so NFL requests aren't rejected
router.get('/:sport/rankings/:statKey', async (req, res) => {
  const { sport, statKey } = req.params;
  try {
    const sportModule = getSport(sport);
    const provider = sportModule.provider;
    if (!provider.getLeagueStatRankings) {
      return res.status(400).json({ error: 'Rankings not available for this sport' });
    }
    const rankings = await provider.getLeagueStatRankings(statKey);
    if (!rankings) {
      return res.status(400).json({ error: 'Rankings not available for this sport' });
    }
    res.json({ success: true, sport, statKey, rankings });
  } catch (error) {
    console.error(`Error getting ${sport} rankings for ${statKey}:`, error.message);
    res.status(503).json({ error: `Failed to get rankings for ${sport}` });
  }
});

function validDate(date) {
  const day = new Date(date + 'T12:00:00Z');
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === date;
}

router.get('/overview/:date', async (req, res) => {
  const { date } = req.params;
  if (!validDate(date)) return res.status(400).json({ error: 'Invalid schedule date' });
  try {
    const leagues = await getOverview(date, req.query.allowStale === '1', req.query.include === 'ncaaf');
    if (leagues.every(league => league.unavailable)) return res.status(503).json({ error: 'Schedules unavailable' });
    res.json({ date, leagues });
  } catch (error) {
    console.error('Schedule overview unavailable:', error.message);
    res.status(503).json({ error: 'Schedules unavailable' });
  }
});

router.get('/ncaaf/week', async (req, res) => {
  try {
    res.json(await getFootballWeek(req.query));
  } catch (error) {
    if (error instanceof SelectionError) return res.status(400).json({ error: error.message });
    console.warn('College football week unavailable:', error.message);
    res.status(503).json({ error: 'College football schedule unavailable' });
  }
});

// GET /api/schedule/:sport/game/:gameId
// Returns detailed info for a specific game (flat, matching NFL API pattern)
router.get('/:sport/game/:gameId', (req, res, next) => {
  if (!/^\d{1,16}$/.test(req.params.gameId)) return res.status(400).json({ error: 'Invalid game ID' });
  if (req.params.sport !== 'ncaaf') return resolveSport(req, res, next);
  req.provider = getSport('ncaaf').provider;
  next();
}, async (req, res) => {
  try {
    const { gameId } = req.params;
    // ?live=1 shortens cache to 6s for live game polling (Gamecast, Shot Chart)
    const options = req.query.live === '1' ? { live: true, cacheTtl: 6000 } : {};
    if (req.query.final === '1') options.final = true;
    if (req.query.compact === '1') options.compact = true;
    const details = await req.provider.getGameDetails(gameId, options);
    if (!details) {
      return res.status(404).json({ error: 'Game not found' });
    }
    // Return details directly (not wrapped) to match NFL game details format
    res.json(details);
  } catch (error) {
    console.error(`Error getting ${req.params.sport} game ${req.params.gameId}:`, error.message);
    res.status(503).json({ error: `Failed to get game details for ${req.params.sport}` });
  }
});

router.use('/:sport', resolveSport);

// GET /api/schedule/:sport/season
// Returns current season info
router.get('/:sport/season', async (req, res) => {
  try {
    const season = await req.provider.getCurrentSeason();
    res.json({ success: true, sport: req.params.sport, ...season });
  } catch (error) {
    console.error(`Error getting ${req.params.sport} season:`, error.message);
    res.status(503).json({ error: `Failed to get current season for ${req.params.sport}` });
  }
});

// GET /api/schedule/:sport/date/:date
// Returns games for a specific date (YYYY-MM-DD)
router.get('/:sport/date/:date', async (req, res) => {
  try {
    const { date } = req.params;
    if (!validDate(date)) {
      return res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD' });
    }

    const sport = req.params.sport;
    const url = datedScoreboardUrl(req.provider.config.apiBase, date, sport);
    const { data, delayed, updatedAt } = await readScheduleBoard(url, req.query.allowStale === '1');
    const games = await req.provider.getScheduleByDate(date, { scoreboard: data, scoresOnly: delayed });
    res.json({ success: true, sport, date, games, delayed, updatedAt });
  } catch (error) {
    console.error(`Error getting ${req.params.sport} schedule for ${req.params.date}:`, error.message);
    res.status(503).json({ error: `Failed to get schedule for ${req.params.sport}` });
  }
});

// GET /api/schedule/:sport/games/plays?ids=id1,id2,id3
// Returns play-by-play + game context for multiple games in one request (live feed)
router.get('/:sport/games/plays', async (req, res) => {
  try {
    const idsParam = req.query.ids;
    if (!idsParam) {
      return res.status(400).json({ error: 'Missing ids query parameter' });
    }
    const gameIds = idsParam.split(',').filter(Boolean).slice(0, 16); // max 16
    if (gameIds.length === 0) {
      return res.json({ success: true, games: {} });
    }

    const results = await Promise.allSettled(
      gameIds.map(id => req.provider.getGameDetails(id, { cacheTtl: 6000, live: true, playsOnly: true }))
    );

    const games = {};
    gameIds.forEach((id, i) => {
      if (results[i].status === 'fulfilled' && results[i].value) {
        const d = results[i].value;
        games[id] = {
          plays: d.plays || [],
          scoringPlays: d.scoringPlays || [],
          playerStats: d.playerStats || null,
          teamStats: d.teamStats || null,
          leaders: d.leaders || [],
          linescores: d.linescores || null,
        };
      }
    });

    const unavailableGameIds = gameIds.filter((_, i) => results[i].status === 'rejected');
    if (unavailableGameIds.length === gameIds.length) return res.status(503).json({ error: 'Live plays temporarily unavailable' });
    res.json({ success: true, games, ...(unavailableGameIds.length && { unavailableGameIds }) });
  } catch (error) {
    console.error(`Error getting batch plays for ${req.params.sport}:`, error.message);
    res.status(500).json({ error: 'Failed to get batch plays' });
  }
});

// GET /api/schedule/:sport/team/:teamId/info
// Returns comprehensive team info (stats, news, schedule)
router.get('/:sport/team/:teamId/info', async (req, res) => {
  try {
    const { teamId } = req.params;
    const info = await req.provider.getTeamInfo(teamId);
    if (!info) {
      return res.status(404).json({ error: 'Team not found' });
    }
    res.json(info);
  } catch (error) {
    console.error(`Error getting ${req.params.sport} team ${req.params.teamId} info:`, error.message);
    res.status(503).json({ error: `Failed to get team info for ${req.params.sport}` });
  }
});

// GET /api/schedule/:sport/teams
// Returns all teams for the sport
router.get('/:sport/teams', async (req, res) => {
  try {
    const teams = await req.provider.getTeams();
    res.json({ success: true, sport: req.params.sport, teams });
  } catch (error) {
    console.error(`Error getting ${req.params.sport} teams:`, error.message);
    res.status(500).json({ error: `Failed to get teams for ${req.params.sport}` });
  }
});

module.exports = router;
