const express = require('express');
const router = express.Router();
const { 
  getCurrentSeason, 
  getWeekSchedule,
  getWeekSchedulePage,
  getTeams, 
  getTeam,
  getGameDetails,
  getTeamInjuries,
  getInjuriesForTeams,
  getTeamInfo,
  getTeamGameStatus,
  clearCache
} = require('../services/nfl');
const { getProvider } = require('../sports');

// Get current season info
router.get('/season', async (req, res) => {
  try {
    const seasonInfo = await getCurrentSeason();
    const provider = getProvider('nfl');
    const isSeasonOver = await provider.isSeasonOver(seasonInfo.season);
    res.json({ ...seasonInfo, isSeasonOver });
  } catch (error) {
    console.error('Get season error:', error);
    res.status(503).json({ error: 'Failed to get season info' });
  }
});

// Clear cache (for debugging)
router.post('/clear-cache', async (req, res) => {
  try {
    clearCache();
    res.json({ success: true, message: 'Cache cleared' });
  } catch (error) {
    console.error('Clear cache error:', error);
    res.status(500).json({ error: 'Failed to clear cache' });
  }
});

// Get all teams
router.get('/teams', async (req, res) => {
  try {
    const teams = await getTeams();
    res.json(teams);
  } catch (error) {
    console.error('Get teams error:', error);
    res.status(500).json({ error: 'Failed to get teams' });
  }
});

// Get comprehensive team info (news, stats, roster, schedule)
router.get('/teams/:teamId/info', async (req, res) => {
  try {
    const { teamId } = req.params;
    console.log('Fetching comprehensive team info for:', teamId);
    
    const info = await getTeamInfo(teamId);
    
    if (!info) {
      return res.status(404).json({ error: 'Team not found' });
    }
    
    res.json(info);
  } catch (error) {
    console.error('Get team info error:', error);
    res.status(503).json({ error: 'Failed to get team info' });
  }
});

// Get live game status for a team in a specific week
// IMPORTANT: This must come BEFORE /teams/:teamId to avoid route conflicts
router.get('/teams/:teamId/game', async (req, res) => {
  try {
    const { teamId } = req.params;
    const { week, season } = req.query;
    
    if (!week) {
      return res.status(400).json({ error: 'Week is required' });
    }
    
    const gameStatus = await getTeamGameStatus(
      teamId, 
      parseInt(week), 
      season ? parseInt(season) : null
    );
    
    if (!gameStatus) {
      return res.status(404).json({ error: 'Game not found for this team and week' });
    }
    
    res.json(gameStatus);
  } catch (error) {
    console.error('Get team game status error:', error);
    res.status(500).json({ error: 'Failed to get game status' });
  }
});

// Get single team (basic info)
// IMPORTANT: This must come AFTER more specific /teams/:teamId/* routes
router.get('/teams/:teamId', (req, res) => {
  try {
    const team = getTeam(req.params.teamId);
    if (!team) {
      return res.status(404).json({ error: 'Team not found' });
    }
    res.json(team);
  } catch (error) {
    console.error('Get team error:', error);
    res.status(500).json({ error: 'Failed to get team' });
  }
});

// Get schedule for a specific week
// seasonType: 2 = regular season, 3 = playoffs
router.get('/schedule/:week', async (req, res) => {
  try {
    const { week } = req.params;
    const { season, seasonType } = req.query;
    
    console.log('=== Schedule Request ===');
    console.log('Week param:', week);
    console.log('Season query:', season);
    console.log('SeasonType query:', seasonType);
    
    const weekNum = Number(week);
    const seasonTypeNum = Number(seasonType ?? 2);
    if (!Number.isInteger(weekNum) || (season !== undefined && !/^\d{4}$/.test(season))) {
      return res.status(400).json({ error: 'Invalid week or season' });
    }
    
    console.log('Parsed weekNum:', weekNum);
    console.log('Parsed seasonTypeNum:', seasonTypeNum);
    
    // Validate week number based on season type
    if (seasonTypeNum === 1) {
      if (!Number.isInteger(weekNum) || weekNum < 1 || weekNum > 5) return res.status(400).json({ error: 'Invalid preseason week' });
    } else if (seasonTypeNum === 2) {
      // Regular season: weeks 1-18
      if (isNaN(weekNum) || weekNum < 1 || weekNum > 18) {
        return res.status(400).json({ error: 'Invalid week number for regular season (1-18)' });
      }
    } else if (seasonTypeNum === 3) {
      // Playoffs: weeks 1-5 (Wild Card, Divisional, Conference, Pro Bowl, Super Bowl)
      if (isNaN(weekNum) || weekNum < 1 || weekNum > 5) {
        return res.status(400).json({ error: 'Invalid week number for playoffs (1-5)' });
      }
    } else {
      return res.status(400).json({ error: 'Invalid season type' });
    }

    const targetSeason = season ? parseInt(season) : (await getCurrentSeason()).season;
    
    console.log('Target season:', targetSeason);
    console.log('Calling getWeekSchedule with:', targetSeason, weekNum, seasonTypeNum);
    
    const { games, periods } = await getWeekSchedulePage(targetSeason, weekNum, seasonTypeNum);
    
    console.log('Got', games.length, 'games');
    console.log('=== End Schedule Request ===');
    
    res.json({
      season: targetSeason,
      week: weekNum,
      seasonType: seasonTypeNum,
      periods,
      games
    });
  } catch (error) {
    console.error('Get schedule error:', error);
    res.status(503).json({ error: 'Failed to get schedule' });
  }
});

// Get current week's games (shortcut)
router.get('/schedule', async (req, res) => {
  try {
    const { season, week, seasonType } = await getCurrentSeason();
    const games = await getWeekSchedule(season, week, seasonType || 2);
    
    res.json({
      season,
      week,
      seasonType: seasonType || 2,
      games
    });
  } catch (error) {
    console.error('Get current schedule error:', error);
    res.status(503).json({ error: 'Failed to get current schedule' });
  }
});

// Get detailed game info (box scores, player stats)
router.get('/game/:gameId', async (req, res) => {
  try {
    const { gameId } = req.params;
    if (!/^\d{1,16}$/.test(gameId)) return res.status(400).json({ error: 'Invalid game ID' });
    
    const details = await getGameDetails(gameId, {
      final: req.query.final === '1',
      ...(req.query.live === '1' && { live: true, cacheTtl: 6000 })
    });
    
    if (!details) {
      return res.status(404).json({ error: 'Game not found' });
    }
    
    res.json(details);
  } catch (error) {
    console.error('Get game details error:', error);
    res.status(503).json({ error: 'Game details temporarily unavailable' });
  }
});

// Get injuries for a specific team
router.get('/injuries/:teamId', async (req, res) => {
  try {
    const { teamId } = req.params;
    console.log('Fetching injuries for team:', teamId);
    
    const injuries = await getTeamInjuries(teamId);
    
    res.json({
      teamId,
      injuries,
      count: injuries.length
    });
  } catch (error) {
    console.error('Get injuries error:', error);
    res.status(503).json({ error: 'Failed to get injuries' });
  }
});

// Get injuries for multiple teams (comma-separated IDs)
router.get('/injuries', async (req, res) => {
  try {
    const { teams } = req.query;
    
    if (!teams) {
      return res.status(400).json({ error: 'teams query parameter required (comma-separated team IDs)' });
    }
    
    const teamIds = teams.split(',').map(id => id.trim());
    console.log('Fetching injuries for teams:', teamIds);
    
    const injuries = await getInjuriesForTeams(teamIds);
    
    res.json(injuries);
  } catch (error) {
    console.error('Get injuries for teams error:', error);
    res.status(503).json({ error: 'Failed to get injuries' });
  }
});

module.exports = router;