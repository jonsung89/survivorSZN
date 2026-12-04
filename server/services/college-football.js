const { datedScoreboardUrl, fetchScoreboard, readScheduleBoard } = require('./espn');
const { gameSummary } = require('./game-summary');

const apiBase = 'https://site.api.espn.com/apis/site/v2/sports/football/college-football';
const leagueDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });

function calendarPeriods(league) {
  return (league?.calendar || []).flatMap(phase => {
    const seasonType = Number(phase.value);
    if (![2, 3].includes(seasonType)) return [];
    return (phase.entries || []).map(entry => ({
      seasonType, week: Number(entry.value), label: entry.label, detail: entry.detail || '',
      start: Date.parse(entry.startDate), end: Date.parse(entry.endDate),
    })).filter(p => Number.isInteger(p.week) && p.week >= 0 && p.label && Number.isFinite(p.start) && Number.isFinite(p.end));
  }).sort((a, b) => a.start - b.start || a.week - b.week);
}

function isFootballOffseason(league, date) {
  const periods = calendarPeriods(league);
  return periods.length > 0 && (date < leagueDate.format(periods[0].start) ||
    date > leagueDate.format(Math.max(...periods.map(p => p.end))));
}

function weekUrl(season, seasonType, week) {
  return apiBase + '/scoreboard?' + new URLSearchParams({ dates: season, seasontype: seasonType, week, groups: 80, limit: 200 });
}

class SelectionError extends Error {}

async function getFootballWeek(query) {
  const yearParam = query.season;
  const periodParam = query.week !== undefined || query.seasonType !== undefined;
  if ((yearParam !== undefined && (typeof yearParam !== 'string' || !/^\d{4}$/.test(yearParam))) ||
      (periodParam && (typeof query.week !== 'string' || !/^\d{1,3}$/.test(query.week) || !['2','3'].includes(query.seasonType)))) {
    throw new SelectionError('Invalid college football season or week');
  }
  const now = Date.now();
  const date = leagueDate.format(now);
  const allowStale = query.allowStale === '1';
  const today = await readScheduleBoard(datedScoreboardUrl(apiBase, date, 'ncaaf'), allowStale);
  let league = today.data.leagues?.[0];
  const currentSeason = Number(league?.season?.year);
  if (!Number.isInteger(currentSeason) || !currentSeason) throw new Error('College football season unavailable');
  const season = yearParam ? Number(yearParam) : currentSeason;
  if (season > currentSeason || season < currentSeason - 5) throw new SelectionError('Season outside the available range');

  if (season !== currentSeason) {
    const archive = await fetchScoreboard(weekUrl(season, 2, 1), 6 * 3600000);
    league = archive.leagues?.[0];
    if (Number(league?.season?.year) !== season) throw new Error('College football season calendar unavailable');
  }
  const periods = calendarPeriods(league);
  if (!periods.length) throw new Error('College football schedule calendar unavailable');
  // CFP is an overlapping subset of the bowls. Default to the complete slate.
  const regularPeriods = periods.filter(p => p.week !== 999);
  const defaultPeriod = regularPeriods.find(p => p.start <= now && now <= p.end) ||
    regularPeriods.find(p => p.start > now) || regularPeriods.at(-1) || periods[0];
  const selected = periodParam ? periods.find(p => p.week === Number(query.week) && p.seasonType === Number(query.seasonType)) : defaultPeriod;
  if (!selected) throw new SelectionError('Week outside this season’s schedule');
  const { data, delayed, updatedAt } = await readScheduleBoard(weekUrl(season, selected.seasonType, selected.week), allowStale);
  return {
    currentSeason, season, seasonType: selected.seasonType, week: selected.week, periods,
    isOffseason: currentSeason === season && isFootballOffseason(league, date),
    delayed, updatedAt,
    games: data.events.map(event => gameSummary(event, 'ncaaf')),
  };
}

module.exports = { apiBase, isFootballOffseason, getFootballWeek, SelectionError };
