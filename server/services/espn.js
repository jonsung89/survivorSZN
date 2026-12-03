// Shared ESPN API Infrastructure
// Provides fetch+cache pattern used by all sport services

const cache = new Map();
const pending = new Map();
const CACHE_TTL = 5 * 60 * 1000;
const MAX_ENTRIES = 1200;

async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`ESPN returned HTTP ${response.status}`);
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

function fetchWithCache(url, ttl = CACHE_TTL) {
  return cachedRequest(url, ttl, () => fetchDetails(url));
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
        if (source === url && params.has('dates') && !data.events.length) continue;
        // A cached default NFL feed can identify last year as the current season.
        if (!params.has('dates') && url.includes('/football/nfl/')) {
          const now = new Date();
          const year = Number(data.leagues?.[0]?.season?.year ?? data.season?.year);
          if (now.getUTCMonth() >= 8 && year !== now.getUTCFullYear()) throw new Error('Outdated NFL season');
        }
        if (params.has('week') && data.events.some(event =>
          (event.week?.number && Number(event.week.number) !== Number(params.get('week'))) ||
          (event.season?.type && Number(event.season.type) !== Number(params.get('seasontype'))) ||
          (event.season?.year && Number(event.season.year) !== Number(params.get('dates')))
        )) throw new Error('Scoreboard is from a different NFL week');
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

// Compare league calendar days, including the first and last day of the season.
const leagueDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' });
function isOffseason(league, day) {
  const season = league?.season;
  const start = Date.parse(season?.startDate || league?.calendarStartDate);
  const end = Date.parse(season?.endDate || league?.calendarEndDate);
  return Number(season?.type?.type) === 4 ||
    (Number.isFinite(start) && day < leagueDay.format(start)) ||
    (Number.isFinite(end) && day > leagueDay.format(end));
}

function datedScoreboardUrl(apiBase, date, collegeBasketball) {
  return apiBase + '/scoreboard?dates=' + date.replaceAll('-', '') +
    (collegeBasketball ? '&groups=50&limit=500' : '');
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

module.exports = { fetchWithCache, fetchScoreboard, datedScoreboardUrl, isOffseason, clearCache, parseBoxscoreSeasonStats };
