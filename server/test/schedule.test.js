const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const espn = require('../services/espn');
const { getProvider } = require('../sports');

const localFetch = global.fetch;
let response, server, origin, calls, clock;
const originalNow = Date.now;
before(async () => {
  const app = express();
  app.use('/schedule', require('../routes/schedule'));
  app.use('/nfl', require('../routes/nfl'));
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  origin = 'http://127.0.0.1:' + server.address().port;
  global.fetch = async url => {
    calls.push(String(url));
    return { ok: true, json: async () => response(new URL(url)) };
  };
});
beforeEach(() => {
  espn.clearCache();
  calls = [];
  clock = originalNow();
  Date.now = () => clock;
});
after(async () => {
  global.fetch = localFetch;
  Date.now = originalNow;
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
});

async function get(path) {
  const res = await localFetch(origin + path);
  return { status: res.status, data: await res.json() };
}
function event(status, date) {
  return { id: '42', date, status: { type: { name: status, completed: status === 'STATUS_FINAL' } },
    competitions: [{ competitors: [] }] };
}

test('NBA date route retries a stale scoreboard and an empty primary response', async () => {
  for (const primary of ['past', 'empty']) {
    espn.clearCache();
    response = url => {
      if (!url.pathname.endsWith('/scoreboard')) return {};
      const date = new Date(clock - 2 * 86400000).toISOString();
      if (url.hostname === 'site.api.espn.com') return { events: primary === 'empty' ? [] : [event('STATUS_SCHEDULED', date)] };
      return { events: [event('STATUS_FINAL', date)] };
    };
    const r = await get('/schedule/nba/date/2026-12-02');
    assert.equal(r.status, 200);
    assert.equal(r.data.games[0]?.status, 'STATUS_FINAL');
  }
});

test('expired and cold NBA reads return unavailable during an outage and recover on retry', async () => {
  const path = '/schedule/nba/date/2026-12-03';
  response = () => ({ events: [event('STATUS_FINAL', new Date(clock - 86400000).toISOString())] });
  assert.equal((await get(path)).data.games.length, 1);
  clock += 14 * 86400000;
  response = () => { throw new Error('scoreboard offline'); };
  assert.equal((await get(path)).status, 503);
  assert.equal((await get('/schedule/nba/date/2026-12-04')).status, 503);
  response = () => ({ events: [] });
  assert.deepEqual((await get(path)).data.games, []);
});

test('concurrent empty date reads share upstream requests and NCAAB requests the full D1 slate', async () => {
  response = async () => { await new Promise(r => setTimeout(r, 15)); return { events: [] }; };
  const results = await Promise.all(Array.from({ length: 8 }, () => get('/schedule/ncaab/date/2026-12-04')));
  assert.ok(results.every(r => r.status === 200));
  assert.equal(calls.length, 2);
  assert.ok(calls.every(url => new URL(url).searchParams.get('groups') === '50'));
});

test('NFL season route follows the dated calendar even if feed week metadata is behind', async t => {
  const now = new Date('2026-12-03T15:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  response = () => ({ events: [], season: { year: 2026, type: 2 }, week: { number: 12 },
    leagues: [{ season: { year: 2026 }, calendar: [{ value: '2', entries: [
      { label: 'Week 13', value: '13', startDate: '2026-12-02T08:00Z', endDate: '2026-12-09T07:59Z' }] }] }] });
  const { status, data } = await get('/nfl/season');
  assert.equal(status, 200);
  assert.equal(data.week, 13);
  assert.equal(data.isSeasonOver, false);
});

test('NFL weekly schedule includes its own season’s selectable weeks and dates from the same scoreboard', async () => {
  const league = { season: {year: 2020}, calendar: [
    { value: '2', entries: [{ value: '17', label: 'Week 17', detail: 'Dec 30-Jan 5' }] },
    { value: '4' }
  ] };
  response = () => ({events: [], leagues: [league]});
  const {status, data} = await get('/nfl/schedule/17?season=2020&seasonType=2');
  assert.equal(status, 200);
  assert.deepEqual(data.games, []);
  assert.deepEqual(data.periods, [{seasonType: 2, week: 17, label: 'Week 17', dates: 'Dec 30-Jan 5'}]);
  // Empty scoreboards already require confirmation from both origins.
  assert.deepEqual(calls.map(url => new URL(url).search), Array(2).fill('?seasontype=2&week=17&dates=2020'));
  const other = await get('/nfl/schedule/17?season=2021&seasonType=2');
  assert.deepEqual(other.data.periods, []);
});

test('NFL season ends when the Super Bowl is final and remains finished the next fall', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-02-14T18:00Z') });
  const provider = getProvider('nfl');
  for (const status of ['STATUS_SCHEDULED', 'STATUS_FINAL']) {
    espn.clearCache();
    response = () => ({ events: [event(status, '2027-02-14T23:30Z')] });
    assert.equal(await provider.isSeasonOver(2026), status === 'STATUS_FINAL');
  }
  t.mock.timers.setTime(new Date('2027-10-01T12:00Z').getTime());
  assert.equal(await provider.isSeasonOver(2026), true);
});

test('tournament parser maps twelve opening-round games to the corresponding R64 opponents', async () => {
  const regions = ['East', 'West', 'Midwest', 'South'];
  const games = [];
  function game(id, region, label, seeds) {
    return { id: String(id), date: '2027-03-16T23:00Z', competitions: [
      { notes: [{ headline: region + ' Regional - ' + label }],
        competitors: seeds.map((seed, i) => ({ team: { id: id * 10 + i }, curatedRank: { current: seed } })) }] };
  }
  regions.forEach((region, n) => [16, 11, 12].forEach((seed, i) => {
    const id = n * 3 + i + 1;
    games.push(game(id, region, 'Opening Round', [seed, seed]), game(id + 20, region, 'First Round', [17 - seed, null]));
  }));
  response = () => ({ events: games });
  const bracket = await require('../services/ncaab-tournament').getTournamentBracket(2027);
  assert.equal(Object.values(bracket.events).filter(e => e.round === -1).length, 12);
  const playIns = Object.values(bracket.slots).flatMap(s => [s.team1, s.team2]).filter(t => t?.isFirstFour);
  assert.equal(new Set(playIns.map(team => team.firstFourEventId)).size, 12);
});

test('six cold NBA rankings share team lookups and bound concurrent upstream requests', async () => {
  let active = 0, peak = 0;
  response = async url => {
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 3));
    active--;
    if (url.pathname.endsWith('/scoreboard')) return { events: [], leagues: [{ season: { year: 2027, type: { type: 2 } } }] };
    if (url.pathname.endsWith('/teams')) return { sports: [{ leagues: [{ teams: Array.from({ length: 30 }, (_, i) => ({ team: { id: String(i + 1) } })) }] }] };
    return {};
  };
  const keys = ['avgPoints', 'avgPointsAgainst', 'fieldGoalPct', 'threePointFieldGoalPct', 'avgRebounds', 'avgAssists'];
  const responses = await Promise.all(keys.map(key => get('/schedule/nba/rankings/' + key)));
  assert.ok(responses.every(r => r.status === 200));
  assert.equal(calls.length, 62); // scoreboard, team list, 30 stats and 30 opponent-scoring histories
  assert.ok(peak <= 12);
});

test('live score poller preserves games during an outage and broadcasts recovery with identical scores', async () => {
  const Poller = require('../services/live-score-poller');
  const updates = [];
  const io = { adapter: { rooms: new Map() }, to: () => ({ except() { return this; }, emit: (_, data) => updates.push(data) }) };
  const poller = new Poller(io, ['nba']);
  poller.running = true;
  poller._getPollingDates = () => ['2026-12-02'];
  poller._schedulePoll = () => {};
  const feed = () => ({ events: [event('STATUS_FINAL', '2026-12-02T22:00Z')] });
  response = feed;
  await poller._pollSport('nba');
  espn.clearCache();
  response = () => { throw Error('scoreboard outage'); };
  await poller._pollSport('nba');
  assert.equal(updates.at(-1).delayed, true);
  assert.equal(updates.at(-1).allGames.length, 1);
  response = feed;
  await poller._pollSport('nba');
  assert.equal(updates.at(-1).delayed, false);
  assert.equal(updates.at(-1).allGames[0].id, '42');
});

test('today overview shares dated scoreboards across readers and isolates a league outage', async () => {
  const date = '2026-12-03';
  response = async url => {
    assert.equal(url.searchParams.get('dates'), '20261203');
    if (url.pathname.includes('/nhl/')) throw new Error('hockey unavailable');
    if (url.pathname.includes('/mlb/')) return { events: [], leagues: [{ season: {
      endDate: '2026-11-12T07:59Z', type: { type: 2 }
    } }] };
    if (url.pathname.includes('/mens-college-basketball/')) {
      assert.equal(url.searchParams.get('groups'), '50');
      return { events: [] };
    }
    const game = event('STATUS_IN_PROGRESS', '2026-12-04T01:15Z');
    game.week = { number: 13 };
    game.status.type.state = 'in';
    game.status.type.shortDetail = '5:34 - 2nd';
    game.competitions[0].competitors = [{ homeAway: 'away', team: { displayName: 'Visitors' }, score: '0' },
      { homeAway: 'home', team: { displayName: 'Hosts' }, score: { displayValue: '14' } }];
    return { events: [game] };
  };
  const results = await Promise.all([get('/schedule/overview/' + date), get('/schedule/overview/' + date)]);
  for (const { status, data } of results) {
    assert.equal(status, 200);
    const league = sport => data.leagues.find(l => l.sport === sport);
    assert.equal(data.date, date);
    assert.equal(league('mlb').offseason, true);
    assert.equal(league('nhl').unavailable, true);
    assert.equal(league('ncaab').offseason, false);
    assert.deepEqual(league('ncaab').games, []);
    const [game] = league('nfl').games;
    assert.deepEqual([game.state, game.week, game.away.score, game.home.score], ['live', 13, '0', '14']);
  }
  assert.ok(calls.every(url => new URL(url).pathname.endsWith('/scoreboard')));
  assert.equal(calls.filter(url => url.includes('/nba/')).length, 1);
});

test('overview rejects impossible dates and signals a full outage', async () => {
  assert.equal((await get('/schedule/overview/2026-02-30')).status, 400);
  assert.equal(calls.length, 0);
  response = () => { throw new Error('all offline'); };
  assert.equal((await get('/schedule/overview/2026-12-03')).status, 503);
});

test('MLB season route recognizes the offseason even when ESPN already points to next season', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-03T18:00Z') });
  let events = [event('STATUS_SCHEDULED', '2027-02-19T05:00Z')];
  response = () => ({ day: { date: '2027-02-19' }, events, leagues: [{ season: { year: 2027, type: { type: 2 },
    startDate: '2027-02-18T08:00Z', endDate: '2027-11-12T07:59Z' } }] });
  let result = await get('/schedule/mlb/season');
  assert.equal(result.data.isOffseason, true);
  assert.equal(result.data.season, 2027);
  assert.equal(result.data.nextGameDate, '2027-02-19');
  events = []; // An off day inside the season.
  t.mock.timers.setTime(new Date('2027-07-10T12:00Z').getTime());
  result = await get('/schedule/mlb/season');
  assert.equal(result.data.isOffseason, false);
  assert.equal(result.data.nextGameDate, null);
});

test('Today cards report the overall and venue records and only real college top-25 ranks', async () => {
  response = url => {
    const college = url.pathname.includes('/mens-college-basketball/');
    const game = event('STATUS_FINAL', '2026-12-03T01:00Z');
    game.competitions[0] = {
      neutralSite: college,
      competitors: [
        { homeAway: 'away', curatedRank: { current: 99 }, records: [
          { type: 'road', summary: '4-1' }, { type: 'total', summary: '7-4-1' }] },
        { homeAway: 'home', curatedRank: { current: 19 }, records: [
          { name: 'Home', summary: '0-0' }] }
      ]
    };
    return { events: [game] };
  };
  const { status, data } = await get('/schedule/overview/2026-12-03');
  assert.equal(status, 200);
  const nfl = data.leagues.find(l => l.sport === 'nfl').games[0];
  const ncaa = data.leagues.find(l => l.sport === 'ncaab').games[0];
  assert.equal(nfl.away.record, '7-4-1');
  assert.equal(nfl.away.venueRecord, '4-1');
  assert.equal(nfl.home.record, null);
  assert.equal(nfl.home.venueRecord, '0-0');
  assert.equal(nfl.home.rank, null);
  assert.equal(ncaa.home.rank, 19);
  assert.equal(ncaa.away.rank, null);
  assert.equal(ncaa.away.venueRecord, null);
  assert.ok(calls.every(url => new URL(url).pathname.endsWith('/scoreboard')));
});

test('dated scoreboards reject a mismatched feed day, and Today postseason links use the playoff week', async () => {
  response = url => {
    const game = event('STATUS_FINAL', '2027-01-16T22:00Z');
    game.week = { number: 1 };
    game.season = { year: 2026, type: 3 };
    const wrong = url.hostname === 'site.api.espn.com';
    return { day: { date: wrong ? '2027-01-15' : '2027-01-16' }, events: [{ ...game, id: wrong ? 'old' : '42' }] };
  };
  const { data } = await get('/schedule/overview/2027-01-16');
  const games = data.leagues.find(l => l.sport === 'nfl').games;
  assert.deepEqual(games.map(g => [g.id, g.week, g.seasonType, g.season]), [['42', 1, 3, 2026]]);
});

test('daily leagues use the feed calendar for season completion and distinguish the next preseason', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-11-02T12:00Z') });
  response = () => ({ events: [], leagues: [{ season: { year: 2027, type: { type: 3 },
    startDate: '2027-02-19T12:00Z', endDate: '2027-11-05T12:00Z' } }] });
  const mlb = getProvider('mlb');
  assert.equal(await mlb.isSeasonOver(2027), false);
  t.mock.timers.setTime(Date.parse('2027-11-06T12:00Z'));
  assert.equal(await mlb.isSeasonOver(2027), true);
  espn.clearCache();
  response = () => ({ events: [], leagues: [{ season: { year: 2028, type: { type: 2 },
    startDate: '2028-02-19T12:00Z', endDate: '2028-11-05T12:00Z' } }] });
  assert.equal(await mlb.isSeasonOver(2028), false);
  assert.equal(await mlb.isSeasonOver(2027), true);
});

test('display clients can read a recent dated snapshot through an outage and recover, while fresh-only reads fail', async () => {
  let score = '3';
  const feed = () => {
    const game = event('STATUS_IN_PROGRESS', '2026-12-03T22:00Z');
    game.competitions[0].competitors = [{ homeAway: 'home', team: { id: '1' }, score }];
    return { events: [game] };
  };
  const path = '/schedule/ncaab/date/2026-12-03';
  const overview = '/schedule/overview/2026-12-03?allowStale=1';
  response = feed;
  const first = (await get(path + '?allowStale=1')).data;
  await get(overview);
  clock += 60000;
  response = () => { throw Error('outage'); };
  const retained = (await get(path + '?allowStale=1')).data;
  assert.equal(retained.delayed, true);
  assert.equal(retained.updatedAt, first.updatedAt);
  assert.equal(retained.games[0].homeTeam.score, 3);
  assert.equal((await get(overview)).data.leagues.find(l => l.sport === 'ncaab').delayed, true);
  assert.equal((await get(path)).status, 503);
  assert.equal((await get('/schedule/ncaab/date/2026-12-04?allowStale=1')).status, 503);
  clock += 16 * 60000;
  assert.equal((await get(path + '?allowStale=1')).status, 503);
  response = feed;
  score = '5';
  const fresh = (await get(path + '?allowStale=1')).data;
  assert.equal(fresh.delayed, false);
  assert.equal(fresh.games[0].homeTeam.score, 5);
});

test('NFL live Gamecast bypasses the two-minute detail cache and coalesces overlapping reads', async () => {
  response = () => ({ header: { competitions: [] } });
  await get('/nfl/game/1234');
  clock += 7000;
  await Promise.all([get('/nfl/game/1234?live=1'), get('/nfl/game/1234?live=1')]);
  assert.equal(calls.filter(url => url.includes('/summary?event=1234')).length, 2);
});

test('rankings recover when a failed team list is restored on the next read', async () => {
  let offline = true;
  response = url => {
    if (url.pathname.endsWith('/scoreboard')) return { events: [], leagues: [{ season: { year: 2027, type: { type: 2 } } }] };
    if (url.pathname.endsWith('/teams')) {
      if (offline) throw Error('team list offline');
      return { sports: [{ leagues: [{ teams: [{ team: { id: '1', displayName: 'Local team' } }] }] }] };
    }
    return { results: { stats: { categories: [{ stats: [{ name: 'goals', value: 9, displayValue: '9' }] }] } } };
  };
  const path = '/schedule/nhl/rankings/goals';
  assert.equal((await get(path)).status, 503);
  offline = false;
  const { status, data } = await get(path);
  assert.equal(status, 200);
  assert.equal(data.rankings.length, 1);
});

test('compact basketball details omit Gamecast and opponent fetches while the full card still includes both', async () => {
  response = url => url.pathname.endsWith('/summary')
    ? { plays: [{ id: '9', text: 'Free throw' }], lastFiveGames: [{ team: { abbreviation: 'BUF' },
        events: [{ gameResult: 'W', opponent: { id: '9', abbreviation: 'BOS' }, score: '2-1' }] }] }
    : { team: { record: { items: [{ type: 'total', summary: '10-4' }] } } };
  for (const sport of ['ncaab', 'nba']) {
    const path = '/schedule/' + sport + '/game/42';
    const start = calls.length;
    for (const [index, compact] of [true, false, true].entries()) {
      const r = await get(path + (compact ? '?compact=1' : ''));
      assert.equal(r.status, 200);
      if (index === 0) {
        assert.equal(calls.length - start, 1);
        assert.match(calls[start], /\/summary\?event=42$/);
      }
      assert.equal(r.data.plays?.[0]?.text, compact ? undefined : 'Free throw');
      assert.equal(r.data.lastFiveGames.BUF[0].opponentRecord, compact ? null : '10-4');
    }
  }
  assert.equal(calls.filter(url => url.includes('/teams/')).length, 2);
  assert.equal(calls.filter(url => url.includes('/summary')).length, 2);
});

test('compact and full recent games preserve unknown and neutral sites and get college names from the same summary', async () => {
  response = url => {
    if (!url.pathname.endsWith('/summary')) return {};
    return {
      header: { id: '42', league: { slug: 'college-football' }, competitions: [{ status: { type: { state: 'pre' } } }] },
      standings: { groups: [{ standings: { entries: [{ id: '36', team: 'Colorado State' }] } }] },
      lastFiveGames: [{ team: { id: '68', abbreviation: 'BOIS' }, events: [
        { neutralSite: true, atVs: 'vs', opponent: { id: '36', abbreviation: 'CSU', displayName: 'Colorado State Rams' } },
        { atVs: '@', opponent: { shortDisplayName: 'Oregon State' } },
        { atHome: true }, { homeTeamId: '68', awayTeamId: '21' }, { atVs: 'N' }
      ] }]
    };
  };
  for (const path of ['/schedule/ncaaf/game/42?compact=1', '/schedule/ncaaf/game/42']) {
    const { status, data } = await get(path);
    assert.equal(status, 200);
    const games = data.lastFiveGames.BOIS;
    assert.deepEqual(games.map(g => g.atVs), ['neutral','@','vs',null,'neutral']);
    assert.deepEqual([games[0].opponentName, games[0].opponentShortName, games[1].opponentShortName, games[2].opponentShortName],
      ['Colorado State Rams', 'Colorado State', 'Oregon State', null]);
  }
  assert.equal(calls.length, 1);
});

test('NFL expanded matchup includes recent form from its cached summary and retains the full opponent name', async () => {
  response = () => ({
    header: { league: { slug: 'nfl' } },
    standings: { groups: [{ standings: { entries: [{ id: '24', team: 'Los Angeles' }] } }] },
    lastFiveGames: [{ team: { abbreviation: 'KC' }, events: [{ atHome: false, gameResult: 'L', score: '20-17',
      opponent: { id: '24', abbreviation: 'LAC', displayName: 'Los Angeles Chargers' } }] }]
  });
  const { status, data } = await get('/nfl/game/42');
  assert.equal(status, 200);
  const [game] = data.lastFiveGames.KC;
  assert.deepEqual([game.atVs, game.opponentName, game.opponentShortName, game.result, game.score],
    ['@','Los Angeles Chargers',null,'L','20-17']);
  assert.equal(calls.length,1);
});

test('football history uses each opponent rank at kickoff and never promotes today’s poll or a CFP seed', async () => {
  response = () => ({
    header: { id: '42', league: { slug:'college-football' }, week: 14, season:{year:2026,type:2},
      competitions:[{date:'2026-12-05T21:00Z',status:{type:{state:'pre'}}}] },
    lastFiveGames: [
      {team:{id:'1',abbreviation:'TEX'},events:[
        {id:'101',week:10,gameDate:'2026-11-07T18:00Z',opponent:{id:'9',abbreviation:'MIZ',curatedRank:{current:18}}},
        {id:'102',week:11,gameDate:'2026-11-14T18:00Z',opponent:{id:'10',curatedRank:{current:99}}},
        {id:'103',week:1,gameDate:'2026-01-02T18:00Z',opponent:{id:'11',curatedRank:{current:3}}}
      ]},
      {team:{id:'2',abbreviation:'UGA'},events:[
        {id:'104',week:11,gameDate:'2026-11-14T18:00Z',opponent:{id:'9',abbreviation:'MIZ',curatedRank:{current:22}}}
      ]}
    ],
    standings:{groups:[{standings:{entries:[{id:'9',rank:7,team:'Missouri'}]}}]}
  });
  const {data,status} = await get('/schedule/ncaaf/game/42?compact=1');
  assert.equal(status,200);
  assert.deepEqual(data.lastFiveGames.TEX.map(e=>e.opponentRank),[18,null,null]);
  assert.deepEqual(data.lastFiveGames.UGA.map(e=>e.opponentRank),[22]);
  assert.equal(calls.length,1);
});

test('basketball history joins cached team schedules by game, opponents and season and excludes postseason seeds', async () => {
  const rows=[['100','8'],['101','9'],['102','11'],['103','12'],['104','13']];
  const history=rows.map(([id,opponent])=>({id,opponent:{id:opponent,curatedRank:{current:2}}}));
  function summary(){return {
    header:{league:{slug:'mens-college-basketball'},season:{year:2027,type:2},competitions:[{
      date:'2026-12-05T02:00Z',status:{type:{state:'pre'}},competitors:[{team:{id:'150'}},{team:{id:'108'}}]}]},
    lastFiveGames:[{team:{id:'150',abbreviation:'DUKE'},events:history},
      {team:{id:'108',abbreviation:'HARV'},events:[{id:'201',opponent:{id:'555'}}]}]
  };}
  response = async url => {
    if (url.pathname.endsWith('/summary')) return summary();
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(url.searchParams.get('season'),'2027');
    if (url.pathname.includes('/108/')) throw Error('History feed unavailable for one team');
    return {events:rows.map(([id,opp],i)=>({id,season:{year:i===2 ? 2026 : 2027},seasonType:{type:i===1 ? 3 : 2},
      competitions:[{competitors:[{team:{id:'150'}},{team:{id:i===3 ? '999' : opp},curatedRank:{current:i===4 ? 99 : 3}}]}]}))};
  };
  const path='/schedule/ncaab/game/42?compact=1';
  const results = await Promise.all([get(path),get(path)]);
  for(const {data,status} of results) {
    assert.equal(status,200);
    assert.deepEqual(data.lastFiveGames.DUKE.map(e=>e.opponentRank),[3,null,null,null,null]);
    assert.equal(data.lastFiveGames.HARV[0].opponentRank,null);
  }
  assert.equal(calls.filter(url=>url.includes('/schedule?season=2027')).length,2);
  assert.equal(calls.filter(url=>url.includes('/summary?')).length,1);
});

test('malformed FBS rank metadata cannot discard the rest of an expanded game', async () => {
  response = () => ({
    header: { id: '41', league: { slug: 'college-football' }, season: {year:2026,type:2}, week:14,
      competitions: [{ date:'2026-12-05T21:00Z', status:{type:{state:'pre'}} }] },
    gameInfo: { venue:{fullName:'Home Field'} },
    lastFiveGames: [null, {team:{id:'2',abbreviation:'BAD'},events:{}}, {team:{id:'1',abbreviation:'OK'},events:[
      null, {id:'11',week:13,gameDate:'2026-11-28T18:00Z',opponent:{id:'9',curatedRank:{current:20}}}
    ]}]
  });
  const {status,data}=await get('/schedule/ncaaf/game/41?compact=1');
  assert.equal(status,200);
  assert.equal(data.venue,'Home Field');
  assert.deepEqual(data.lastFiveGames.OK.map(g=>g.opponentRank),[20]);
});

test('a slow basketball rank feed leaves the basic card usable and warms the shared cache for reopening', async () => {
  let release;
  const feed = new Promise(resolve => { release = resolve; });
  response = async url => {
    if (url.pathname.endsWith('/summary')) return {
      header:{league:{slug:'mens-college-basketball'},season:{year:2027},competitions:[
        { status:{type:{state:'pre'}},competitors:[{team:{id:'4'}}] }]},
      lastFiveGames:[{team:{id:'4',abbreviation:'A'},events:[{id:'41',score:'33-11',opponent:{id:'3'}}]}]
    };
    await feed;
    return {events:[{id:'41',season:{year:2027},seasonType:{type:2},competitions:[
      {competitors:[{team:{id:'3'},curatedRank:{current:15}},{team:{id:'4'}}]}]}]};
  };
  const path='/schedule/ncaab/game/42?compact=1';
  let timeout;
  try {
    const {data,status} = await Promise.race([get(path),new Promise((_,reject)=>{
      timeout=setTimeout(()=>reject(Error('Basic card blocked on optional ranks')),1500);
    })]);
    assert.equal(status,200);
    assert.equal(data.lastFiveGames.A[0].score,'33-11');
    assert.equal(data.lastFiveGames.A[0].opponentRank,null);
  } finally {
    clearTimeout(timeout);
    release();
  }
  const {data}=await get(path);
  assert.equal(data.lastFiveGames.A[0].opponentRank,15);
  assert.equal(calls.length,2);
});
