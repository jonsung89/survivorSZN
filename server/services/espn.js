// Shared ESPN API Infrastructure
// Provides fetch+cache pattern used by all sport services

const cache = new Map();
const pending = new Map();
const CACHE_TTL = 5 * 60 * 1000;
const MAX_ENTRIES = 1200;

async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) {
    const error = new Error(`ESPN returned HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function cachedRequest(url, ttl, load) {
  const cached = cache.get(url);
  if (cached && Date.now() - cached.timestamp < ttl) return cached.data;
  if (pending.has(url)) return pending.get(url);

  const request = load().then(data => {
    cache.delete(url);
    if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
    cache.set(url, { timestamp: Date.now(), data });
    return data;
  }).finally(() => pending.delete(url));
  pending.set(url, request);
  return request;
}

// Limit secondary ESPN lookups per process. Scoreboards bypass this queue so
// expanding a ranking with hundreds of teams cannot hold up another user's games.
const waiting = [];
let activeLookups = 0;
async function fetchDetails(url) {
  if (activeLookups < 12) activeLookups++;
  else await new Promise(resolve => waiting.push(resolve));
  try {
    return await fetchJson(url);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else activeLookups--;
  }
}

function statCategories(data) {
  return data?.results?.stats?.categories || data?.statistics?.categories || data?.results?.statistics?.categories;
}

function fetchWithCache(url, ttl = CACHE_TTL, valid) {
  if (!valid) return cachedRequest(url, ttl, () => fetchDetails(url));
  return cachedRequest('validated:' + url, ttl, async () => {
    const read = async source => {
      const data = await fetchDetails(source);
      if (!valid(data)) throw new Error('Incomplete ESPN response');
      return data;
    };
    try {
      return await read(url);
    } catch (primaryError) {
      const origin = 'https://site.api.espn.com/';
      if (!url.startsWith(origin)) throw primaryError;
      try {
        return await read(url.replace(origin, 'https://site.web.api.espn.com/'));
      } catch (alternateError) {
        const status = primaryError.status === 404 && alternateError.status === 404 ? 404 : 503;
        throw Object.assign(new Error(`ESPN feed ${new URL(url).pathname}: ${primaryError.message} / ${alternateError.message}`), { status });
      }
    }
  });
}

// A scoreboard can go final before the summary on one of ESPN's origins.
function fetchGameSummary(url, gameId, ttl, { live, final }) {
  const league = new URL(url).pathname.split('/').at(-2);
  const phase = final ? 'final' : live ? 'live' : 'any';
  return cachedRequest(`game-summary:${phase}:${url}`, ttl, async () => {
    let missing = 0;
    for (const source of [url, url.replace('://site.api.', '://site.web.api.')]) {
      try {
        const data = await fetchDetails(source);
        const competition = data?.header?.competitions?.[0];
        if (!competition || String(data.header.id) !== String(gameId)) throw new Error('Unexpected game summary');
        if (data.header.league?.slug && data.header.league.slug !== league) {
          throw Object.assign(new Error('Game belongs to a different league'), { status: 404 });
        }
        const status = competition.status?.type;
        if (!status?.state && !status?.name) throw new Error('Missing game status');
        const completed = status.completed || status.state === 'post';
        if ((final && !completed) || (live && !completed && status.state !== 'in')) {
          throw new Error('Game summary is behind the scoreboard');
        }
        return data;
      } catch (error) {
        if (error.status === 404 || error.status === 400) missing++;
        console.warn('[ESPN summary] %s: %s', source, error.message);
      }
    }
    throw Object.assign(new Error('Game summary unavailable'), { status: missing === 2 ? 404 : 503 });
  });
}

// Retry the other ESPN origin on errors or suspicious dated scoreboards.
// An empty day is valid. Require a second reading before replacing it with an empty slate.
function fetchScoreboard(url, ttl = 30000) {
  return cachedRequest('scoreboard:' + url, ttl, async () => {
    const alternate = url.replace('://site.api.espn.com/', '://site.web.api.espn.com/');
    for (const source of [url, alternate]) {
      try {
        const data = await fetchJson(source);
        if (!Array.isArray(data?.events)) throw new Error('Missing scoreboard events');
        const params = new URL(url).searchParams;
        const date = params.get('dates');
        if (/^\d{8}$/.test(date) && data.events.length && /^\d{4}-\d{2}-\d{2}$/.test(data.day?.date) &&
            data.day.date.replaceAll('-', '') !== date) throw new Error('Scoreboard is from a different date');
        if (source === url && params.has('dates') && !data.events.length) continue;
        // A cached default NFL feed can identify last year as the current season.
        if (!params.has('dates') && url.includes('/football/nfl/')) {
          const now = new Date();
          const year = Number(data.leagues?.[0]?.season?.year ?? data.season?.year);
          if (now.getUTCMonth() >= 8 && year !== now.getUTCFullYear()) throw new Error('Outdated NFL season');
        }
        const week = Number(params.get('week'));
        // ESPN's CFP selector is a subset of bowl week 1, with its own week in the response header.
        const playoffFilter = url.includes('/football/college-football/') && params.get('seasontype') === '3' && week === 999;
        if (playoffFilter && Number(data.week?.number) !== week) throw new Error('Wrong college football playoff filter');
        if (params.has('week') && data.events.some(event =>
          (event.week?.number != null && Number(event.week.number) !== (playoffFilter ? 1 : week)) ||
          (event.season?.type && Number(event.season.type) !== Number(params.get('seasontype'))) ||
          (event.season?.year && Number(event.season.year) !== Number(params.get('dates')))
        )) throw new Error('Scoreboard is from a different football week');
        if (data.events.some(event => {
          const status = event.competitions?.[0]?.status?.type || event.status?.type;
          return status?.name === 'STATUS_SCHEDULED' && Date.parse(event.date) < Date.now() - 6 * 3600000;
        })) throw new Error('Scoreboard still lists an overdue game as scheduled');
        return data;
      } catch (error) {
        console.warn(`[ESPN] ${source}: ${error.message}`);
        if (source === alternate) throw error;
      }
    }
  });
}

// Display clients may opt into an explicitly delayed, same-date snapshot.
async function readScheduleBoard(url, allowStale) {
  const key = 'scoreboard:' + url;
  try {
    const data = await fetchScoreboard(url);
    return { data, updatedAt: cache.get(key)?.timestamp ?? Date.now(), delayed: false };
  } catch (error) {
    const entry = cache.get(key);
    if (!allowStale || !entry || Date.now() - entry.timestamp > 15 * 60000) throw error;
    return { data: entry.data, updatedAt: entry.timestamp, delayed: true };
  }
}

// Compare league calendar days, including the first and last day of the season.
const leagueDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
function seasonHasEnded(league, day) {
  const start = Date.parse(league?.season?.startDate || league?.calendarStartDate);
  if (Number.isFinite(start) && day < leagueDay.format(start)) return false;
  const end = Date.parse(league?.season?.endDate || league?.calendarEndDate);
  return Number(league?.season?.type?.type) === 4 || (Number.isFinite(end) && day > leagueDay.format(end));
}
function isOffseason(league, day) {
  const season = league?.season;
  const start = Date.parse(season?.startDate || league?.calendarStartDate);
  return seasonHasEnded(league, day) || (Number.isFinite(start) && day < leagueDay.format(start));
}

function datedScoreboardUrl(apiBase, date, sport) {
  return apiBase + '/scoreboard?dates=' + date.replaceAll('-', '') +
    (sport === 'ncaab' ? '&groups=50&limit=500' : sport === 'ncaaf' ? '&groups=80&limit=200' : '');
}

function clearCache() {
  cache.clear();
}

/**
 * Parse season averages from ESPN summary boxscore.teams statistics.
 * For upcoming games, boxscore.teams[n].statistics contains season-level stats
 * like streak, avgPointsAgainst, Last Ten Games.
 * Returns { home: { stats: {...}, streak, lastTen }, away: { ... } }
 */
const parseBoxscoreSeasonStats = (boxscore) => {
  if (!boxscore?.teams || boxscore.teams.length < 2) return null;

  const parseTeamStats = (teamData) => {
    const stats = {};
    let streak = null;
    let lastTen = null;

    (teamData?.statistics || []).forEach(s => {
      if (s.name === 'streak' && s.displayValue) {
        const match = s.displayValue.match(/^([WLT])(\d+)$/);
        if (match) streak = { type: match[1], count: parseInt(match[2]) };
      } else if (s.name === 'Last Ten Games') {
        lastTen = s.displayValue;
      } else {
        stats[s.name] = {
          displayValue: s.displayValue,
          label: s.label || s.name
        };
      }
    });

    return { stats, streak, lastTen };
  };

  return {
    home: parseTeamStats(boxscore.teams.find(t => t.homeAway === 'home') || boxscore.teams[0]),
    away: parseTeamStats(boxscore.teams.find(t => t.homeAway === 'away') || boxscore.teams[1])
  };
};

function recentGameLocation(event) {
  const marker = typeof event.atVs === 'string' ? event.atVs.trim().toLowerCase() : '';
  if (event.neutralSite === true || ['n', 'neutral', 'neutral site'].includes(marker)) return 'neutral';
  if (marker === 'vs' || marker === 'vs.') return 'vs';
  if (marker === '@' || marker === 'at') return '@';
  if (event.atHome === true) return 'vs';
  if (event.atHome === false) return '@';
  return null;
}

function parseLastFiveGames(summary, opponentRecords, opponentRanks) {
  if (!Array.isArray(summary.lastFiveGames) || !summary.lastFiveGames.length) return null;
  // College standings include school labels. Pro standings often contain ambiguous city names.
  const schools = new Map();
  if (['college-football', 'mens-college-basketball'].includes(summary.header?.league?.slug)) {
    for (const group of summary.standings?.groups || []) {
      for (const row of group.standings?.entries || []) {
        if (row.id && typeof row.team === 'string' && row.team.trim()) schools.set(String(row.id), row.team.trim());
      }
    }
  }
  const lastFiveGames = {};
  for (const teamData of summary.lastFiveGames) {
    const teamAbbr = teamData?.team?.abbreviation;
    if (!teamAbbr || !Array.isArray(teamData.events)) continue;
    lastFiveGames[teamAbbr] = teamData.events.filter(Boolean).map(e => ({
      date: e.gameDate,
      result: e.gameResult,
      opponent: e.opponent?.abbreviation || '?',
      opponentName: e.opponent?.displayName || e.opponent?.shortDisplayName || e.opponent?.abbreviation || '?',
      opponentShortName: e.opponent?.shortDisplayName || schools.get(String(e.opponent?.id)) || null,
      opponentLogo: e.opponent?.logo || null,
      opponentRank: opponentRanks?.get(e.id + ':' + e.opponent?.id) ?? null,
      opponentRecord: opponentRecords?.get(String(e.opponent?.id)) || null,
      score: e.score,
      atVs: recentGameLocation(e)
    }));
  }
  return lastFiveGames;
}

module.exports = { statCategories, fetchGameSummary, parseLastFiveGames, readScheduleBoard, fetchWithCache, fetchScoreboard, datedScoreboardUrl, isOffseason, seasonHasEnded, clearCache, parseBoxscoreSeasonStats };
