const express = require('express');
const router = express.Router();
const { savePick, settleSurvivor, locked, PickError } = require('../services/survivor');
const { db } = require('../db/supabase');
const { authMiddleware } = require('../middleware/auth');
const { runScoreJob } = require('../services/score-jobs');
const { cronAuth } = require('../middleware/cronAuth');
const { getProvider } = require('../sports');

// Helper to get user from Firebase UID
const getUser = async (req) => {
  return db.getOne('SELECT * FROM users WHERE firebase_uid = $1', [req.firebaseUser.uid]);
};

// Make a pick for a specific week
router.post('/', authMiddleware, async (req, res) => {
  try {
    const user = await getUser(req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { leagueId, week, teamId, pickNumber = 1 } = req.body;
    if (!leagueId || !teamId) return res.status(400).json({ error: 'League and team are required' });
    const pick = await savePick({ leagueId, userId: user.id, week: Number(week), teamId: String(teamId), pickNumber });
    res.json({ success: true, message: 'Pick saved successfully', pick });
  } catch (error) {
    if (error instanceof PickError) return res.status(error.status).json({ error: error.message });
    console.error('Make pick error:', error);
    res.status(500).json({ error: 'Failed to submit pick' });
  }
});

// Get user's picks for a league
router.get('/league/:leagueId', authMiddleware, async (req, res) => {
  try {
    const user = await getUser(req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { leagueId } = req.params;

    // Check membership
    const membership = await db.getOne(`
      SELECT * FROM league_members WHERE league_id = $1 AND user_id = $2
    `, [leagueId, user.id]);

    if (!membership) {
      return res.status(403).json({ error: 'You are not a member of this league' });
    }

    const league = await db.getOne('SELECT * FROM leagues WHERE id = $1', [leagueId]);

    // Get all picks
    const picks = await db.getAll(`
      SELECT * FROM picks 
      WHERE league_id = $1 AND user_id = $2
      ORDER BY week ASC, pick_number ASC
    `, [leagueId, user.id]);

    // Get used teams
    const usedTeams = picks.map(p => p.team_id);

    // Get current week using league's sport provider
    const leagueProvider = getProvider(league.sport_id || 'nfl');
    const season = await leagueProvider.getCurrentSeason();
    const currentWeek = league.season < season.season ? leagueProvider.getMaxPeriod() : leagueProvider.espnToAppWeek(season.week, season.seasonType);

    res.json({
      success: true,
      leagueId,
      startWeek: league.start_week,
      currentWeek,
      doublePickWeeks: league.double_pick_weeks || [],
      usedTeams,
      picks: picks.map(p => ({
        id: p.id,
        week: p.week,
        teamId: p.team_id,
        gameId: p.game_id,
        team: leagueProvider.getTeam(p.team_id),
        result: p.result,
        pickNumber: p.pick_number || 1,
        createdAt: p.created_at
      }))
    });
  } catch (error) {
    console.error('Get picks error:', error);
    res.status(500).json({ error: 'Failed to get picks' });
  }
});

// Get available teams for a specific week
router.get('/available/:leagueId/:week', authMiddleware, async (req, res) => {
  try {
    const user = await getUser(req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { leagueId, week } = req.params;
    const weekNum = parseInt(week);

    // Check membership
    const membership = await db.getOne(`
      SELECT * FROM league_members WHERE league_id = $1 AND user_id = $2
    `, [leagueId, user.id]);

    if (!membership) {
      return res.status(403).json({ error: 'You are not a member of this league' });
    }

    const league = await db.getOne('SELECT * FROM leagues WHERE id = $1', [leagueId]);

    // Check if this is a double pick week
    const doublePickWeeks = league.double_pick_weeks || [];
    const isDoublePick = doublePickWeeks.includes(weekNum);

    // Get teams already used (excluding this week)
    const usedPicks = await db.getAll(`
      SELECT team_id FROM picks 
      WHERE league_id = $1 AND user_id = $2 AND week != $3
    `, [leagueId, user.id, weekNum]);

    const usedTeams = new Set(usedPicks.map(p => p.team_id));

    // Get current picks for this week (could be 1 or 2)
    const currentPicks = await db.getAll(`
      SELECT * FROM picks WHERE league_id = $1 AND user_id = $2 AND week = $3
      ORDER BY pick_number ASC
    `, [leagueId, user.id, weekNum]);

    // Also track teams picked this week (for double pick - can't pick same team twice)
    const thisWeekTeams = new Set(currentPicks.map(p => p.team_id));

    // Get week schedule (handle playoff weeks)
    const availProvider = getProvider(league.sport_id || 'nfl');
    const { espnWeek, seasonType } = availProvider.getProviderPeriodParams(weekNum);
    const games = await availProvider.getSchedule(league.season, espnWeek, seasonType);

    // Build available teams list
    const teamsPlaying = new Map();

    console.log('Building available teams for week', weekNum, '- found', games.length, 'games');
    
    for (const game of games) {
      // Skip TBD games (playoff matchups not yet determined)
      // TBD teams have negative IDs or abbreviation "TBD"
      // Super Bowl uses AFC/NFC placeholders with IDs 31/32
      const homeTeamId = game.homeTeam?.id;
      const awayTeamId = game.awayTeam?.id;
      const homeAbbr = game.homeTeam?.abbreviation;
      const awayAbbr = game.awayTeam?.abbreviation;
      
      const isTBDGame = 
        !homeTeamId || !awayTeamId ||
        parseInt(homeTeamId) < 0 || parseInt(awayTeamId) < 0 ||
        homeAbbr === 'TBD' || awayAbbr === 'TBD' ||
        homeAbbr === 'AFC' || homeAbbr === 'NFC' ||
        awayAbbr === 'AFC' || awayAbbr === 'NFC';
      
      if (isTBDGame) {
        console.log(`Skipping TBD game ${game.id}: ${homeAbbr || 'TBD'} vs ${awayAbbr || 'TBD'}`);
        continue;
      }
      
      const isLocked = locked(game);

      if (game.homeTeam) {
        teamsPlaying.set(game.homeTeam.id, {
          team: game.homeTeam,
          game: {
            id: game.id,
            date: game.date,
            status: game.status,
            statusDetail: game.statusDetail,
            isHome: true,
            opponent: game.awayTeam,
            venue: game.venue,
            broadcast: game.broadcast,
            odds: game.odds
          },
          isLocked,
          isUsed: usedTeams.has(game.homeTeam.id),
          isPickedThisWeek: thisWeekTeams.has(game.homeTeam.id),
          currentPickNumber: currentPicks.find(p => p.team_id === game.homeTeam.id)?.pick_number || null
        });
      }

      if (game.awayTeam) {
        teamsPlaying.set(game.awayTeam.id, {
          team: game.awayTeam,
          game: {
            id: game.id,
            date: game.date,
            status: game.status,
            statusDetail: game.statusDetail,
            isHome: false,
            opponent: game.homeTeam,
            venue: game.venue,
            broadcast: game.broadcast,
            odds: game.odds
          },
          isLocked,
          isUsed: usedTeams.has(game.awayTeam.id),
          isPickedThisWeek: thisWeekTeams.has(game.awayTeam.id),
          currentPickNumber: currentPicks.find(p => p.team_id === game.awayTeam.id)?.pick_number || null
        });
      }
    }

    // Debug: Log sample of teams with their game data
    const teamsArray = Array.from(teamsPlaying.values());
    console.log(`Found ${teamsArray.length} valid teams (excludes TBD matchups)`);
    if (teamsArray.length > 0) {
      console.log('Sample team data being sent:', {
        team: teamsArray[0].team.name,
        gameOdds: teamsArray[0].game.odds,
        avgPointsFor: teamsArray[0].team.avgPointsFor,
        last5: teamsArray[0].team.last5?.length || 0
      });
    }

    res.json({
      success: true,
      week: weekNum,
      isDoublePick,
      doublePickWeeks,
      currentPicks: currentPicks.map(p => ({
        id: p.id,
        teamId: p.team_id,
        gameId: p.game_id,
        team: availProvider.getTeam(p.team_id),
        pickNumber: p.pick_number || 1
      })),
      teams: teamsArray.sort((a, b) => 
        a.team.name.localeCompare(b.team.name)
      )
    });
  } catch (error) {
    console.error('Get available teams error:', error);
    res.status(500).json({ error: 'Failed to get available teams' });
  }
});

// Check and update pick results (can be called by a cron job or manually)
router.post('/update-results', cronAuth, async (req, res) => {
  try {
    const result = await runScoreJob('survivor', settleSurvivor);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('Update results error:', error);
    res.status(500).json({ error: 'Failed to update results' });
  }
});

// Get pending picks reminder (users who haven't picked)
router.get('/reminders/:leagueId/:week', authMiddleware, async (req, res) => {
  try {
    const user = await getUser(req);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const { leagueId, week } = req.params;
    const weekNum = parseInt(week);

    const league = await db.getOne('SELECT * FROM leagues WHERE id = $1', [leagueId]);

    if (!league || league.commissioner_id !== user.id) {
      return res.status(403).json({ error: 'Only commissioner can view reminders' });
    }

    // Get active members who haven't picked
    const membersWithoutPicks = await db.getAll(`
      SELECT 
        lm.user_id,
        u.display_name,
        u.phone
      FROM league_members lm
      LEFT JOIN users u ON lm.user_id = u.id
      LEFT JOIN picks p ON lm.league_id = p.league_id 
        AND lm.user_id = p.user_id 
        AND p.week = $1
      WHERE lm.league_id = $2 
        AND lm.status = 'active'
      GROUP BY lm.user_id, u.display_name, u.phone
      HAVING COUNT(DISTINCT p.pick_number) < $3
    `, [weekNum, leagueId, league.double_pick_weeks?.includes(weekNum) ? 2 : 1]);

    res.json({
      success: true,
      week: weekNum,
      membersWithoutPicks: membersWithoutPicks.map(m => ({
        userId: m.user_id,
        displayName: m.display_name || `User-${m.user_id.slice(0, 6)}`,
        phone: m.phone
      }))
    });
  } catch (error) {
    console.error('Get reminders error:', error);
    res.status(500).json({ error: 'Failed to get reminders' });
  }
});

module.exports = router;