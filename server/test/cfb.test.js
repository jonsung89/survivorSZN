const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const espn = require('../services/espn');

const nativeFetch = global.fetch;
let server, origin, respond, calls;
before(async () => {
  const app = express();
  app.use('/api/schedule', require('../routes/schedule'));
  server = await new Promise(done => { const s = app.listen(0, '127.0.0.1', () => done(s)); });
  origin = 'http://127.0.0.1:' + server.address().port;
  global.fetch = async input => {
    const url = new URL(input);
    calls.push(url);
    return Response.json(await respond(url));
  };
});
beforeEach(() => { espn.clearCache(); calls = []; });
after(async () => {
  global.fetch = nativeFetch;
  server.closeAllConnections();
  await new Promise(done => server.close(done));
});
async function get(path) {
  const r = await nativeFetch(origin + '/api/schedule/' + path);
  return { status: r.status, data: await r.json() };
}

const year = 2026;
const periods = [
  { value: '2', label: 'Regular Season', entries: [
    { value: '1', label: 'Week 1', startDate: '2026-08-22T07:00Z', endDate: '2026-09-08T06:59Z' },
    { value: '14', label: 'Week 14', startDate: '2026-11-30T08:00Z', endDate: '2026-12-07T07:59Z' },
  ] },
  { value: '3', label: 'Postseason', entries: [
    { value: '1', label: 'Bowls', startDate: '2026-12-13T08:00Z', endDate: '2027-01-28T07:59Z' },
    { value: '999', label: 'CFP', startDate: '2026-12-18T08:00Z', endDate: '2027-01-28T07:59Z' },
  ] },
];

function fixture(week = 14, type = 2) {
  const participants = ['away', 'home'].map((homeAway, i) => ({
    homeAway, curatedRank: { current: i ? 99 : 7 },
    team: { id: String(i + 1), displayName: i ? 'Home College' : 'Road University' },
    records: [{ type: 'total', summary: '8-2' }, { type: i ? 'homerecord' : 'awayrecord', summary: '3-2' }],
    score: i ? '10' : '7'
  }));
  return {
    leagues: [{ season: { year, type: { type: 2 }, startDate: periods[0].entries[0].startDate, endDate: periods[1].entries[0].endDate }, calendar: periods }],
    week: { number: week }, season: { year, type },
    events: [{
      id: '1234', date: '2026-12-03T23:00Z', season: { year, type }, week: { number: week === 999 ? 1 : week },
      competitions: [{ competitors: participants, neutralSite: false, broadcasts: [{ market: 'national', names: ['ABC'] }],
        venue: { fullName: 'College Field' }, notes: [{ headline: 'Conference Championship' }],
        status: { type: { name: 'STATUS_IN_PROGRESS', state: 'in', shortDetail: '5:30 - 3rd' } } }]
    }]
  };
}

test('Today includes FBS games with rankings, records, broadcast and a linkable week', async () => {
  respond = url => url.pathname.includes('college-football') ? fixture() : { events: [] };
  const old = await get('overview/2026-12-03');
  assert.deepEqual(old.data.leagues.map(l => l.sport), ['nfl','nba','mlb','nhl','ncaab']);
  assert.ok(!calls.some(u => u.pathname.includes('college-football')));
  const { status, data } = await get('overview/2026-12-03?include=ncaaf');
  assert.equal(status, 200);
  const football = data.leagues.find(l => l.sport === 'ncaaf');
  assert.ok(football, 'Today is missing FBS college football');
  const [g] = football.games;
  assert.deepEqual([g.week,g.seasonType,g.season,g.away.name,g.away.record,g.away.venueRecord,g.away.rank,g.home.rank,g.state,g.broadcast],
    [14,2,year,'Road University','8-2','3-2',7,null,'live','ABC']);
  const url = calls.find(u => u.pathname.includes('college-football'));
  assert.equal(url.searchParams.get('groups'), '80');
  assert.ok(Number(url.searchParams.get('limit')) >= 100);
});

test('current FBS week comes from the season calendar and concurrent readers share scoreboard requests', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T17:00Z') });
  respond = url => url.searchParams.has('week') ? fixture(14) : { ...fixture(1), events: [] };
  const requests = await Promise.all([get('ncaaf/week'), get('ncaaf/week')]);
  for (const { status, data } of requests) {
    assert.equal(status, 200);
    assert.deepEqual([data.season,data.week,data.seasonType,data.games.length], [year,14,2,1]);
    assert.equal(data.periods.find(p => p.week === 999).label, 'CFP');
    assert.equal(data.games[0].venue, 'College Field');
    assert.equal(data.games[0].away.score, '7');
  }
  const weekly = calls.filter(u => u.searchParams.has('week'));
  assert.equal(weekly.length, 1);
  assert.equal(weekly[0].searchParams.get('groups'), '80');
});

test('CFP selector accepts bowl-week events only for the requested season and recovers from a bad feed', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-01-02T17:00Z') });
  const phases = [];
  respond = url => {
    if (url.searchParams.get('week') !== '999') return fixture(1, 3);
    phases.push(url.hostname);
    const data = fixture(999, 3);
    if (url.hostname === 'site.api.espn.com') data.events[0].season.year--;
    return data;
  };
  const chosen = await get('ncaaf/week?season=2026&seasonType=3&week=999');
  assert.equal(chosen.status, 200);
  assert.equal(chosen.data.games[0].id, '1234');
  assert.deepEqual(phases, ['site.api.espn.com','site.web.api.espn.com']);
  const current = await get('ncaaf/week');
  assert.deepEqual([current.data.season,current.data.seasonType,current.data.week], [year,3,1]);
  assert.equal((await get('ncaaf/week?season=2026&seasonType=3&week=88')).status, 400);
  assert.equal((await get('ncaaf/week?week=2x')).status, 400);
});

test('offseason is explicit, feed outages are errors, and a stale weekly snapshot stays labelled', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-07-25T12:00Z') });
  let offline = false;
  respond = url => {
    if (offline && url.searchParams.has('week')) throw Error('score feed unavailable');
    return { ...fixture(Number(url.searchParams.get('week') || 14)), events: [] };
  };
  const path = 'ncaaf/week?allowStale=1';
  const first = await get(path);
  assert.equal(first.status, 200);
  assert.equal(first.data.isOffseason, true);
  assert.equal(first.data.week, 1);
  offline = true;
  t.mock.timers.setTime(Date.parse('2026-07-25T12:01Z'));
  const stale = await get(path);
  assert.equal(stale.data.delayed, true);
  assert.equal(stale.data.updatedAt, first.data.updatedAt);
  t.mock.timers.setTime(Date.parse('2026-07-25T13:00Z'));
  assert.equal((await get(path)).status, 503);
});

test('FBS expanded pregame card returns season stats, leaders and recent form from a single summary', async () => {
  respond = () => ({
    header: {
      id: '42', league: { slug: 'college-football' }, gameNote: 'Conference Championship',
      competitions: [{ status: { type: { state: 'pre' } }, neutralSite: false }]
    },
    boxscore: { teams: ['away','home'].map(homeAway => ({ homeAway,
      statistics: [{ name: 'totalPointsPerGame', label: 'Points Per Game', displayValue: '28.3' }]
    })) },
    gameInfo: { venue: { fullName: 'College Field' } },
    leaders: [{ team: { abbreviation: 'UNI' }, leaders: [{ name: 'passingYards', displayName: 'Passing Yards',
      leaders: [{ displayValue: '2,474 YDS', athlete: { displayName: 'Quarterback' } }] }] }],
    lastFiveGames: [{ team: { abbreviation: 'UNI' }, events: [{ opponent: { abbreviation: 'ST' }, score: '24-10', gameResult: 'W' }] }],
    predictor: { awayTeam: { gameProjection: '48.7' }, homeTeam: { gameProjection: '51.3' } },
    pickcenter: [{ details: 'UNI -2.5', overUnder: 42 }]
  });
  const [first, second] = await Promise.all([get('ncaaf/game/42'),get('ncaaf/game/42?compact=1')]);
  assert.equal(first.status, 200);
  assert.deepEqual(second, first);
  const d = first.data;
  assert.deepEqual([d.venue,d.note,d.seasonAverages.away.stats.totalPointsPerGame.displayValue,d.leaders[0].player.name,
    d.leaders[0].player.team,d.lastFiveGames.UNI[0].result,d.betting.spread,d.winProbability.homeWinPct],
    ['College Field','Conference Championship','28.3','Quarterback','UNI','W','UNI -2.5','51.3']);
  assert.equal(d.teamStats, null);
  assert.equal(d.linescores, null);
  assert.deepEqual(calls.map(u => u.pathname + u.search), ['/apis/site/v2/sports/football/college-football/summary?event=42']);
});

test('FBS live and final boxes use college columns, respect the live TTL and preserve zero scores', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1900000000000 });
  let completed = false;
  respond = () => ({
    header: { id: '42', league: {slug:'college-football'}, competitions: [{status: { type: {state: completed ? 'post' : 'in'} },
      competitors: ['away','home'].map((homeAway, i) => ({ homeAway, team: {abbreviation: homeAway},
        score: i ? '0' : '3', linescores: [{displayValue:i ? '0' : '3'}] })) }] },
    boxscore: {
      teams: [{homeAway:'away',statistics:[{name:'totalYards',displayValue:'101'}]}],
      players: [{team:{abbreviation:'away'},statistics:[{name:'passing',labels:['C/ATT','YDS','QBR'],
        athletes:[{athlete:{displayName:'QB One'},stats:['4/5','68','88.4']}]}]}]
    },
    scoringPlays: [{ text:'Field goal',period:{number:1},clock:{displayValue:'8:02'},team:{abbreviation:'away'},awayScore:3,homeScore:0 }]
  });
  const path = 'ncaaf/game/42?live=1';
  const live = await get(path);
  assert.equal(live.status, 200);
  assert.deepEqual(live.data.linescores.home.scores,[0]);
  assert.equal(live.data.linescores.home.total,0);
  assert.equal(live.data.teamStats.away.totalYards,'101');
  assert.deepEqual(live.data.playerStats.teams[0].groups.passing.columns,['C/ATT','YDS','QBR']);
  assert.equal(live.data.playerStats.teams[0].groups.passing.players[0].stats[2],'88.4');
  assert.equal(live.data.scoringPlays[0].homeScore,0);
  assert.equal(live.data.scoringPlays[0].description,'Field goal');
  completed = true;
  t.mock.timers.setTime(Date.now() + 6500);
  assert.equal((await get(path)).status,200);
  assert.equal(calls.length,2);
  assert.equal(live.data.seasonAverages,null);
});

test('FBS detail rejects malformed IDs, foreign games and upstream outages without poisoning retries', async () => {
  assert.equal((await get('ncaaf/game/abc')).status,400);
  assert.equal(calls.length,0);
  respond = () => ({header:{id:'55',league:{slug:'nfl'},competitions:[{}]}});
  assert.equal((await get('ncaaf/game/55')).status,404);
  respond = () => { throw Error('feed offline'); };
  assert.equal((await get('ncaaf/game/56')).status,503);
  respond = () => ({header:{id:'56',league:{slug:'college-football'},competitions:[{status:{type:{state:'pre'}}}]}});
  const retry = await get('ncaaf/game/56');
  assert.equal(retry.status,200);
  assert.deepEqual(retry.data.leaders,[]);
  assert.equal(retry.data.playerStats,null);
});

test('Today and FBS weeks expose scoreboard identities for expanded headers without team lookups', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-03T17:00Z') });
  respond = url => {
    if (!url.pathname.includes('college-football')) return { events: [] };
    const data = fixture();
    const teams = data.events[0].competitions[0].competitors;
    Object.assign(teams[0].team, { displayName: 'Jacksonville State Gamecocks', shortDisplayName: 'Jax State', color: 'cc0000', alternateColor: '000000' });
    Object.assign(teams[1].team, { displayName: 'Liberty Flames', shortDisplayName: 'Liberty', color: '0a254e', alternateColor: '#B72025' });
    const other = fixture().events[0];
    other.id = '1235';
    other.competitions[0].competitors[0].team.color = 'GGGGGG';
    data.events.push(other);
    return data;
  };
  const today = await get('overview/2026-12-03?include=ncaaf');
  const week = await get('ncaaf/week');
  assert.equal(today.status, 200);
  assert.equal(week.status, 200);
  for (const games of [today.data.leagues.find(l => l.sport === 'ncaaf').games, week.data.games]) {
    const [g, other] = games;
    assert.deepEqual([g.away.name, g.away.shortName, g.away.color, g.away.alternateColor],
      ['Jacksonville State Gamecocks', 'Jax State', '#cc0000', '#000000']);
    assert.deepEqual([g.home.shortName, g.home.color, g.home.alternateColor], ['Liberty', '#0a254e', '#b72025']);
    assert.deepEqual([other.away.name, other.away.shortName, other.away.color, other.away.alternateColor],
      ['Road University', null, null, null]);
  }
  assert.ok(calls.every(url => url.pathname.endsWith('/scoreboard')));
});
