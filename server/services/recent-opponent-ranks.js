// ESPN's historical scoreboard rank can be a bracket seed in the postseason.
// Only use an opponent's value on the identified regular-season game.
const { fetchWithCache } = require('./espn');

function top25(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d{1,2}$/.test(value))) return null;
  const rank = Number(value);
  return Number.isInteger(rank) && rank >= 1 && rank <= 25 ? rank : null;
}

function footballSummaryRanks(header, history) {
  const ranks = new Map();
  const currentWeek = Number(header.week);
  const kickoff = Date.parse(header.competitions[0].date);
  for (const group of history) {
    if (!Array.isArray(group?.events)) continue;
    for (const row of group.events) {
      if (row?.week == null) continue;
      const phase = row.seasonType?.type ?? row.season?.type ?? row.seasonType;
      if (phase != null && Number(phase) !== 2) continue;
      const week = Number(row.week);
      const played = Date.parse(row.gameDate);
      // Recent rows can span seasons. A previous January playoff also has a
      // week number, but its date doesn't line up with the regular-season week.
      const weeksApart = currentWeek - week;
      const elapsed = kickoff - played;
      if (!Number.isInteger(week) || week < 0 || !Number.isInteger(weeksApart) || weeksApart < 0 ||
          !Number.isFinite(elapsed) || elapsed < 0 || elapsed > (weeksApart + 2) * 7 * 86400000) continue;
      const rank = top25(row.opponent?.curatedRank?.current);
      if (rank != null && row.id && row.opponent?.id) ranks.set(row.id + ':' + row.opponent.id, rank);
    }
  }
  return ranks;
}

async function getRecentOpponentRanks(summary, apiBase) {
  const header = summary.header;
  const history = summary.lastFiveGames;
  const league = header?.league?.slug;
  const competition = header?.competitions?.[0];
  if (!['college-football', 'mens-college-basketball'].includes(league) ||
      !Array.isArray(history) || !history.length || competition?.status?.type?.state !== 'pre') return;
  if (league === 'college-football' && Number(header.season?.type) === 2) {
    return footballSummaryRanks(header, history);
  }

  const season = Number(header.season?.year);
  if (!Number.isInteger(season) || season <= 0) return;
  const ranks = new Map();
  if (!Array.isArray(competition.competitors)) return ranks;
  const participants = new Set(competition.competitors.slice(0, 2).map(c => String(c?.team?.id)));
  const reads = [];
  for (const group of history) {
    const team = String(group?.team?.id);
    if (!/^\d+$/.test(team) || !participants.delete(team) || !Array.isArray(group.events)) continue;
    const opponents = new Map(group.events.filter(e => e?.id && e.opponent?.id)
      .map(e => [String(e.id), String(e.opponent.id)]));
    if (!opponents.size) continue;
    // Use the same season URL/cache as the team dialog. One read per participant.
    reads.push(fetchWithCache(apiBase + '/teams/' + team + '/schedule?season=' + season, 6 * 3600000).then(schedule => {
      if (!Array.isArray(schedule?.events)) return;
      for (const event of schedule.events) {
        const opponent = opponents.get(String(event?.id));
        if (!opponent || Number(event.season?.year) !== season || Number(event.seasonType?.type) !== 2) continue;
        const teams = event.competitions?.[0]?.competitors;
        if (!Array.isArray(teams) || !teams.some(c => String(c?.team?.id) === team)) continue;
        const other = teams.find(c => String(c?.team?.id) === opponent && opponent !== team);
        const rank = top25(other?.curatedRank?.current);
        if (rank != null) ranks.set(event.id + ':' + opponent, rank);
      }
    }));
  }
  if (!reads.length) return ranks;
  // A slow or unavailable optional lookup must not delay the matchup for the
  // standard upstream timeout. In-flight reads can warm the cache for other cards.
  let timer;
  try {
    await Promise.race([
      Promise.allSettled(reads),
      new Promise(resolve => { timer = setTimeout(resolve, 450); })
    ]);
  } finally {
    clearTimeout(timer);
  }
  return ranks;
}

module.exports = { getRecentOpponentRanks };
