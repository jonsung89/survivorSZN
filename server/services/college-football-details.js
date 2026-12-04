const { fetchWithCache, parseBoxscoreSeasonStats, parseLastFiveGames } = require('./espn');
const { apiBase } = require('./college-football');
const { getRecentOpponentRanks } = require('./recent-opponent-ranks');

function lineScore(side) {
  if (!side) return null;
  const points = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
  return {
    team: { abbreviation: side.team?.abbreviation, logo: side.team?.logo },
    scores: (side.linescores || []).map(score => points(score.displayValue ?? score.value)),
    total: points(side.score),
  };
}

function playerBox(boxscore) {
  // FBS column labels differ from the NFL, especially for passing and defense.
  const displayGroups = ['passing', 'rushing', 'receiving', 'defensive', 'kicking', 'punting'];
  const teams = (boxscore?.players || []).map(({ team, statistics }) => {
    const groups = {};
    for (const group of statistics || []) {
      if (!displayGroups.includes(group.name) || !group.labels?.length) continue;
      const players = (group.athletes || []).filter(row => row.athlete && row.stats?.length).map(({ athlete, stats }) => ({
        name: athlete.displayName, shortName: athlete.shortName || athlete.displayName,
        position: athlete.position?.abbreviation, headshot: athlete.headshot?.href, stats,
      }));
      if (players.length) groups[group.name] = { columns: group.labels, players };
    }
    return { team: { abbreviation: team?.abbreviation, logo: team?.logo }, groups };
  });
  const populated = displayGroups.filter(group => teams.some(team => team.groups[group]));
  return populated.length ? { type: 'football', displayGroups: populated, teams } : null;
}

async function getFootballGameDetails(gameId, { cacheTtl = 120000 } = {}) {
  let data;
  try {
    data = await fetchWithCache(apiBase + '/summary?event=' + encodeURIComponent(gameId), cacheTtl);
  } catch (error) {
    if (error.status === 400 || error.status === 404) return null;
    throw error;
  }
  const header = data?.header;
  if (!header?.id || !header.competitions?.[0]) throw new Error('College football summary unavailable');
  if (String(header.id) !== gameId || (header.league?.slug && header.league.slug !== 'college-football')) return null;
  const competition = header.competitions[0];
  const scheduled = competition.status?.type?.state === 'pre';
  const competitors = competition.competitors || [];
  const away = lineScore(competitors.find(c => c.homeAway === 'away'));
  const home = lineScore(competitors.find(c => c.homeAway === 'home'));
  const box = data.boxscore;
  const statsFor = side => Object.fromEntries((box?.teams?.find(t => t.homeAway === side)?.statistics || [])
    .filter(s => s.name && s.displayValue != null).map(s => [s.name, s.displayValue]));
  const leaders = [];
  for (const group of data.leaders || []) {
    for (const category of group.leaders || []) {
      const top = category.leaders?.[0];
      const athlete = top?.athlete;
      if (!athlete?.displayName || top.displayValue == null) continue;
      leaders.push({
        category: category.name, displayName: category.displayName, value: top.displayValue,
        player: { name: athlete.displayName, team: group.team?.abbreviation, teamLogo: group.team?.logo,
          position: athlete.position?.abbreviation, headshot: athlete.headshot?.href }
      });
    }
  }
  const pick = data.pickcenter?.[0];
  const opponentRanks = await getRecentOpponentRanks(data, apiBase);
  return {
    gameId, venue: data.gameInfo?.venue?.fullName || '', note: header.gameNote || '',
    neutralSite: competition.neutralSite === true,
    betting: pick ? { spread: pick.details, overUnder: pick.overUnder, provider: pick.provider?.name,
      homeMoneyLine: pick.homeTeamOdds?.moneyLine, awayMoneyLine: pick.awayTeamOdds?.moneyLine } : null,
    winProbability: data.predictor ? { homeWinPct: data.predictor.homeTeam?.gameProjection, awayWinPct: data.predictor.awayTeam?.gameProjection } : null,
    leaders, lastFiveGames: parseLastFiveGames(data, null, opponentRanks),
    seasonAverages: scheduled ? parseBoxscoreSeasonStats(box) : null,
    teamStats: !scheduled && box?.teams?.length ? { home: statsFor('home'), away: statsFor('away') } : null,
    playerStats: playerBox(box),
    linescores: away && home && (away.scores.length || home.scores.length) ? { away, home } : null,
    scoringPlays: (data.scoringPlays || []).map(play => ({
      quarter: play.period?.number, time: play.clock?.displayValue, team: play.team?.abbreviation,
      description: play.text, awayScore: play.awayScore, homeScore: play.homeScore
    }))
  };
}

module.exports = { getFootballGameDetails };
