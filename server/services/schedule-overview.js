const { gameSummary } = require('./game-summary');
const { isFootballOffseason } = require('./college-football');
const { getAllSports, getProvider } = require('../sports');
const { datedScoreboardUrl, readScheduleBoard, isOffseason } = require('./espn');

async function getOverview(date, allowStale = false, includeFootball = false) {
  // Older web clients display NFL branding for any unrecognized sport.
  const sports = getAllSports().filter(s => s.id !== 'ncaaf' || includeFootball);
  return Promise.all(sports.map(async ({ id: sport }) => {
    try {
      const { apiBase } = getProvider(sport).config;
      const url = datedScoreboardUrl(apiBase, date, sport);
      const { data: board, delayed, updatedAt } = await readScheduleBoard(url, allowStale);
      const games = board.events.map(event => gameSummary(event, sport));
      const offseason = sport === 'ncaaf' ? isFootballOffseason : isOffseason;
      return { sport, games, delayed, updatedAt, offseason: !games.length && offseason(board.leagues?.[0], date) };
    } catch (error) {
      console.warn('Overview unavailable for %s: %s', sport, error.message);
      return { sport, unavailable: true };
    }
  }));
}

module.exports = { getOverview };
