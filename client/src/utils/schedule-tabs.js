export const SPORT_TABS = [
  { id: 'nfl', name: 'NFL', scheduleType: 'weekly' },
  { id: 'ncaaf', name: 'NCAAF', scheduleType: 'weekly' },
  { id: 'nba', name: 'NBA', scheduleType: 'daily' },
  { id: 'mlb', name: 'MLB', scheduleType: 'daily' },
  { id: 'nhl', name: 'NHL', scheduleType: 'daily' },
  { id: 'ncaab', name: 'NCAAB', scheduleType: 'daily' },
];

// An unavailable feed may still have games. Only a confirmed offseason goes last.
function activity(league) {
  if (league?.games?.length) {
    if (!league.delayed && league.games.some(game => game.state === 'live')) return [0, 0];
    const upcoming = league.games.filter(game => game.state === 'upcoming');
    if (upcoming.length) {
      const starts = upcoming.filter(game => !game.timeTBA).map(game => Date.parse(game.date)).filter(Number.isFinite);
      return [1, Math.min(...starts)];
    }
    return [2, 0];
  }
  return [league?.offseason && !league.delayed ? 4 : 3, 0];
}

export function orderScheduleTabs(leagues) {
  const bySport = new Map(leagues.map(league => [league.sport, league]));
  return SPORT_TABS.map(tab => ({ tab, priority: activity(bySport.get(tab.id)) }))
    .sort((a, b) => a.priority[0] - b.priority[0] || a.priority[1] - b.priority[1])
    .map(entry => entry.tab);
}
