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
  const io = { to: () => ({ emit: (_, data) => updates.push(data) }) };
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
