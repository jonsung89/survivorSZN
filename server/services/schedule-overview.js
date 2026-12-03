const { getAllSports, getProvider } = require('../sports');
const { datedScoreboardUrl, fetchScoreboard, isOffseason } = require('./espn');

function teamSummary(side, sport, showVenue) {
  const team = side?.team;
  const score = side?.score;
  const records = Array.isArray(side?.records) ? side.records : [];
  const recordFor = (...types) => records.find(record =>
    types.includes((record?.type || record?.name || '').toLowerCase())
  )?.summary || null;
  const rank = sport === 'ncaab' ? Number(side?.curatedRank?.current) : null;
  return {
    name: team?.displayName || team?.shortDisplayName || team?.abbreviation || 'TBD',
    logo: team?.logo || null,
    abbreviation: team?.abbreviation || '',
    record: recordFor('total', 'overall'),
    venueRecord: showVenue ? (side?.homeAway === 'home' ? recordFor('home') : recordFor('road', 'away')) : null,
    rank: Number.isInteger(rank) && rank >= 1 && rank <= 25 ? rank : null,
    score: typeof score === 'object' ? score?.displayValue ?? score?.value ?? null : score ?? null,
    winner: side?.winner === true,
  };
}

function gameSummary(event, sport) {
  const competition = event.competitions?.[0];
  const teams = competition?.competitors || [];
  const status = competition?.status?.type || event.status?.type || {};
  const broadcasts = competition?.broadcasts || [];
  const featuredBroadcast = broadcasts.find(b => b.market === 'national') || broadcasts[0];
  const interrupted = /POSTPONED|CANCELED|CANCELLED|SUSPENDED|DELAYED|ABANDONED/.test(status.name);
  let state = 'other';
  if (!interrupted) {
    if (status.completed || status.name === 'STATUS_FINAL') state = 'final';
    else if (status.state === 'in') state = 'live';
    else if (status.name === 'STATUS_SCHEDULED' || status.state === 'pre') state = 'upcoming';
  }
  return {
    id: event.id, date: event.date, week: event.week?.number, state,
    timeTBA: competition?.timeValid === false || event.timeValid === false,
    detail: status.shortDetail || status.description || '',
    broadcast: featuredBroadcast?.names?.[0] || '',
    away: teamSummary(teams.find(t => t.homeAway === 'away'), sport, competition?.neutralSite === false),
    home: teamSummary(teams.find(t => t.homeAway === 'home'), sport, competition?.neutralSite === false),
  };
}

async function getOverview(date) {
  return Promise.all(getAllSports().map(async ({ id: sport }) => {
    try {
      const { apiBase } = getProvider(sport).config;
      const url = datedScoreboardUrl(apiBase, date, sport === 'ncaab');
      const board = await fetchScoreboard(url);
      const games = board.events.map(event => gameSummary(event, sport));
      return { sport, games, offseason: !games.length && isOffseason(board.leagues?.[0], date) };
    } catch (error) {
      console.warn('Overview unavailable for %s: %s', sport, error.message);
      return { sport, unavailable: true };
    }
  }));
}

module.exports = { getOverview };
