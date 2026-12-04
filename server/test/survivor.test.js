const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const express = require('express');

// Only use a dedicated local test database. Each invocation owns a fresh schema.
const socket = process.env.SURVIVOR_TEST_SOCKET;
const database = process.env.SURVIVOR_TEST_DATABASE;
const enabled = socket?.startsWith('/') && /^survivor_test_\w+$/.test(database || '');
const integration = (name, fn) => test(name, { skip: enabled ? false : 'Set SURVIVOR_TEST_SOCKET and SURVIVOR_TEST_DATABASE' }, fn);
const schema = 'test_' + randomUUID().replaceAll('-', '');
let db, pool, initDb, provider, server, commissioner, entrant, appOrigin;
let calls = [], status, gameTime, homeScore, periods, currentSeason;
const year = new Date().getUTCFullYear();
const day = 86400000;
const uid = 'commissioner';
const nativeFetch = global.fetch;

before(async () => {
  if (!enabled) return;
  Object.assign(process.env, { NODE_ENV: 'test', SUPABASE_DB_HOST: socket, SUPABASE_DB_NAME: database,
    SUPABASE_DB_PORT: process.env.SURVIVOR_TEST_PORT || '5432',
    SUPABASE_DB_USER: process.env.SURVIVOR_TEST_USER || process.env.USER });
  ({ db, pool, initDb } = require('../db/supabase'));
  pool.options.ssl = false;
  pool.options.options = '-c search_path=' + schema;
  await db.query('CREATE SCHEMA ' + schema);
  await initDb();
  global.fetch = (url, options) => String(url).startsWith('https:')
    ? Promise.resolve({ ok: true, json: async () => ({ events: [] }) }) : nativeFetch(url, options);
  require('../middleware/auth').authMiddleware = (req, res, next) => {
    req.firebaseUser = { uid: req.headers['x-test-user'] || uid };
    next();
  };
  provider = require('../sports').getProvider('nfl');
  provider.getCurrentSeason = async () => ({ season: currentSeason, week: 13, seasonType: 2 });
  provider.getSeasonPeriods = async () => periods;
  provider.getSchedule = async (season, week, type) => {
    calls.push([season, week, type]);
    await new Promise(resolve => setTimeout(resolve, 8));
    const team = (id, score) => ({ id, name: 'Team ' + id, abbreviation: 'T' + id, score });
    return [0, 2].map(n => ({ id: [season, type, week, n].join('-'), status, date: gameTime,
      homeTeam: team(String(n + 1), homeScore), awayTeam: team(String(n + 2), 20) }));
  };
  const app = express();
  app.use(express.json());
  app.use('/users', require('../routes/users-pg'));
  app.use('/picks', require('../routes/picks-pg'));
  app.use('/leagues', require('../routes/leagues-pg'));
  app.use('/brackets', require('../routes/brackets'));
  server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  appOrigin = 'http://127.0.0.1:' + server.address().port;
  commissioner = (await db.getOne("INSERT INTO users(firebase_uid,display_name) VALUES ('commissioner','Commissioner') RETURNING id")).id;
  entrant = (await db.getOne("INSERT INTO users(firebase_uid,display_name) VALUES ('entrant','Entrant') RETURNING id")).id;
});

after(async () => {
  global.fetch = nativeFetch;
  if (server) { server.closeAllConnections(); await new Promise(r => server.close(r)); }
  if (pool) {
    try { await db.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await pool.end(); }
  }
});

async function request(path, body, user = uid, method = body ? 'POST' : 'GET') {
  const response = await fetch(appOrigin + path, { method,
    headers: { 'Content-Type': 'application/json', 'x-test-user': user }, body: body && JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
async function fixture({ season = year - 1, doubles = [], sport = 'nfl' } = {}) {
  calls = []; periods = []; currentSeason = year; homeScore = 10;
  status = 'STATUS_SCHEDULED'; gameTime = new Date(Date.now() + day).toISOString();
  const { id } = await db.getOne(`INSERT INTO leagues(name,commissioner_id,season,max_strikes,double_pick_weeks,sport_id)
    VALUES('Local league',$1,$2,2,$3,$4) RETURNING id`, [commissioner, season, doubles, sport]);
  const { id: member } = await db.getOne('INSERT INTO league_members(league_id,user_id) VALUES($1,$2) RETURNING id', [id, commissioner]);
  return {
    id, member, season,
    pick: (week, teamId, pickNumber = 1) => request('/picks', { leagueId: id, week, teamId, pickNumber }),
    edit: (week, teamId, pickNumber = 1) => request('/leagues/' + id + '/members/' + member + '/pick', { week, teamId, pickNumber }),
    state: () => db.getOne('SELECT strikes,status FROM league_members WHERE id=$1', [member]),
  };
}
const settle = () => request('/picks/update-results', {});
const finish = () => { status = 'STATUS_FINAL'; gameTime = new Date(Date.now() - 2 * day).toISOString(); };

integration('fresh schema supports league creation, double picks, partial reminders, kickoff locking and team reuse', async () => {
  const league = await fixture({ doubles: [1] });
  assert.equal((await request('/leagues', { name: 'Survivor QA', sportId: 'nfl' })).status, 200);
  assert.equal((await league.pick(1, '1')).status, 200);
  const reminder = () => request('/picks/reminders/' + league.id + '/1');
  assert.equal((await reminder()).data.membersWithoutPicks.length, 1);
  assert.equal((await league.pick(1, '3', 2)).status, 200);
  assert.equal((await reminder()).data.membersWithoutPicks.length, 0);
  assert.equal((await league.pick(2, '1')).status, 400);
  assert.equal((await league.pick(2, '4', 2)).status, 400);
  gameTime = new Date(Date.now() - 1000).toISOString();
  assert.equal((await league.pick(1, '2')).status, 400);
  finish(); await settle();
});

integration('repeated settlement and commissioner edits apply only the result difference in the league season', async () => {
  const league = await fixture();
  assert.equal((await league.pick(13, '1')).status, 200);
  finish();
  const jobs = await Promise.all([settle(), settle(), settle()]);
  assert.ok(jobs.every(r => r.status === 200));
  assert.equal((await league.state()).strikes, 1);
  for (const team of ['1', '1', '2']) assert.equal((await league.edit(13, team)).status, 200);
  assert.deepEqual(await league.state(), { strikes: 0, status: 'active' });
  assert.ok(calls.every(c => c[0] === league.season));
  const board = await request('/leagues/' + league.id + '/standings?week=13');
  assert.equal(board.data.standings[0].picks[13].picks[0].result, 'win');
});

integration('a failed strike write rolls back the pick and a later retry settles it once', async () => {
  const league = await fixture();
  assert.equal((await league.pick(3, '1')).status, 200);
  finish();
  await db.query(`CREATE FUNCTION reject_strike() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture strike failure'; END $$;
    CREATE TRIGGER fixture_strike BEFORE UPDATE OF strikes ON league_members FOR EACH ROW EXECUTE FUNCTION reject_strike()`);
  try { assert.equal((await settle()).status, 500); }
  finally { await db.query('DROP TRIGGER fixture_strike ON league_members'); }
  assert.equal((await db.getOne('SELECT result FROM picks WHERE league_id=$1', [league.id])).result, 'pending');
  assert.equal((await settle()).status, 200);
  assert.equal((await league.state()).strikes, 1);
});

integration('closed double-pick weeks charge only missing slots once and allow a commissioner to replace one', async () => {
  const league = await fixture({ season: year, doubles: [1] });
  const later = (await db.getOne('INSERT INTO league_members(league_id,user_id) VALUES($1,$2) RETURNING id', [league.id, entrant])).id;
  await db.query("UPDATE leagues SET misses_tracked_from=now()-interval '10 days' WHERE id=$1", [league.id]);
  await db.query("UPDATE league_members SET joined_at=now()-interval '8 days' WHERE id=$1", [league.member]);
  assert.equal((await league.pick(1, '1')).status, 200);
  finish();
  periods = [{ week: 1, start: Date.now() - 6 * day, end: Date.now() + day }];
  assert.equal((await settle()).status, 200);
  assert.equal((await league.state()).strikes, 1);
  periods[0].end = Date.now() - day;
  for (let i = 0; i < 2; i++) assert.equal((await settle()).status, 200);
  assert.deepEqual(await league.state(), { strikes: 2, status: 'eliminated' });
  assert.equal((await db.getOne('SELECT strikes FROM league_members WHERE id=$1', [later])).strikes, 0);
  assert.equal((await league.edit(1, '4', 2)).status, 200);
  assert.deepEqual(await league.state(), { strikes: 1, status: 'active' });
});

integration('a missing final score stays pending and a confirmed tie is a loss', async () => {
  const league = await fixture();
  assert.equal((await league.pick(1, '1')).status, 200);
  finish(); homeScore = null;
  assert.equal((await settle()).status, 200);
  assert.equal((await db.getOne('SELECT result FROM picks WHERE league_id=$1', [league.id])).result, 'pending');
  homeScore = 20;
  assert.equal((await settle()).status, 200);
  assert.equal((await league.state()).strikes, 1);
});

integration('leaderboard and winner summary agree on championship tiebreakers and exact ties', async () => {
  const league = await fixture({ sport: 'ncaab' });
  await db.query('INSERT INTO league_members(league_id,user_id) VALUES($1,$2)', [league.id, entrant]);
  const c = await db.getOne('INSERT INTO bracket_challenges(league_id,season) VALUES($1,$2) RETURNING id', [league.id, league.season]);
  await db.query(`INSERT INTO brackets(challenge_id,user_id,is_submitted,tiebreaker_value,total_score,picks)
    VALUES($1,$2,true,105,32,'{"63":"12"}'),($1,$3,true,145,32,'{"63":"12"}')`, [c.id, commissioner, entrant]);
  const beforeTip = await request('/brackets/challenges/' + c.id + '/leaderboard');
  assert.deepEqual(beforeTip.data.leaderboard.find(entry => entry.userId === entrant).picks, {});
  assert.equal(beforeTip.data.leaderboard.find(entry => entry.userId === commissioner).picks[63], '12');
  await db.query(`INSERT INTO bracket_results(challenge_id,slot_number,winning_team_id,losing_team_id,winning_score,losing_score,round,status)
    VALUES($1,63,'12','44',80,69,5,'final')`, [c.id]);
  const board = () => request('/brackets/challenges/' + c.id + '/leaderboard');
  const summary = () => request('/leagues/' + league.id + '/members-summary');
  assert.equal((await board()).data.leaderboard[0].userId, entrant);
  assert.equal((await summary()).data.winners[0].userId, entrant);
  const list = (await request('/leagues/my-leagues')).data.leagues.find(l => l.id === league.id);
  assert.equal(list.bracketStats.brackets[0].rank, 2);
  assert.equal(list.winners[0].isMe, false);
  await db.query('UPDATE brackets SET tiebreaker_value=153 WHERE challenge_id=$1 AND user_id=$2', [c.id, commissioner]);
  assert.deepEqual((await board()).data.leaderboard.map(b => b.rank), [1, 1]);
  assert.equal((await summary()).data.winners.length, 2);
});

integration('pending pick alerts follow the league season and the second required slot', async () => {
  const league = await fixture({ season: year, doubles: [13] });
  const historical = await fixture({ season: year - 1, doubles: [13] });
  const alerts = async () => (await request('/users/pending-picks')).data.pendingPicks.map(p => p.leagueId);
  assert.ok(!(await alerts()).includes(historical.id));
  assert.equal((await league.pick(13, '1')).status, 200);
  assert.ok((await alerts()).includes(league.id));
  assert.equal((await league.pick(13, '3', 2)).status, 200);
  assert.ok(!(await alerts()).includes(league.id));
});

integration('changing the strike limit updates persisted eligibility and subsequent picks', async () => {
  const league = await fixture();
  finish();
  assert.equal((await league.edit(1, '1')).status, 200);
  const changeLimit = maxStrikes => request('/leagues/' + league.id + '/settings', { maxStrikes }, uid, 'PUT');
  assert.equal((await changeLimit(1)).status, 200);
  assert.equal((await league.state()).status, 'eliminated');
  assert.equal((await changeLimit(2)).status, 200);
  assert.equal((await league.state()).status, 'active');
  status = 'STATUS_SCHEDULED'; gameTime = new Date(Date.now() + day).toISOString();
  assert.equal((await league.pick(2, '2')).status, 200);
});

integration('commissioner double-pick edits roll back both slots on failure and preserve retained picks on retry', async () => {
  const league = await fixture({ doubles: [1] });
  finish();
  const editWeek = teamIds => request('/leagues/' + league.id + '/members/' + league.member + '/pick', { teamIds, week: 1 });
  const slots = () => db.getAll('SELECT pick_number,team_id,result FROM picks WHERE league_id=$1 AND week=1 ORDER BY pick_number', [league.id]);
  assert.equal((await editWeek(['1', '3'])).status, 200);
  assert.equal((await league.state()).strikes, 2);
  assert.equal((await league.edit(2, '4')).status, 200);
  assert.equal((await editWeek(['2', '4'])).status, 400);
  assert.deepEqual((await slots()).map(p => p.team_id), ['1', '3']);
  assert.equal((await league.state()).strikes, 2);
  for (let i = 0; i < 2; i++) assert.equal((await editWeek(['3', '2'])).status, 200);
  assert.deepEqual((await slots()).map(p => [p.team_id,p.result]), [['2','win'], ['3','loss']]);
  assert.deepEqual(await league.state(), { strikes: 1, status: 'active' });
});

integration('dashboard returns both current-week slots in order and suppresses picks outside the league season', async () => {
  const league = await fixture({ season: year, doubles: [13] });
  const past = await fixture({ season: year - 1, doubles: [13] });
  const row = async id => (await request('/leagues/my-leagues')).data.leagues.find(item => item.id === id);
  assert.equal((await league.pick(13, '3', 2)).status, 200);
  const partial = await row(league.id);
  assert.equal(partial.requiredPicks, 2);
  assert.deepEqual(partial.currentWeekPicks, [{ pickNumber: 2, teamId: '3' }]);
  assert.equal((await league.pick(13, '1')).status, 200);
  const both = await row(league.id);
  assert.deepEqual(both.currentWeekPicks, [{ pickNumber: 1, teamId: '1' }, { pickNumber: 2, teamId: '3' }]);
  assert.equal(both.currentPickTeamId, '1');
  assert.equal((await past.pick(13, '1')).status, 200);
  assert.deepEqual((await row(past.id)).currentWeekPicks, []);
});

integration('report generation keeps complete reports through provider failure and separates seasons', async t => {
  const reports = require('../services/ncaab-tournament');
  const { generateRecap } = require('../services/daily-recap');
  const providerApp = express();
  providerApp.use(express.json());
  let truncated = false;
  const models = [];
  providerApp.post('/v1/messages', (req, res) => {
    models.push(req.body.model);
    const body = req.body.messages[0].content;
    const text = body.includes('===SEPARATOR===') ? 'Summary===SEPARATOR===Members===SEPARATOR===Games===SEPARATOR===Today' :
      body.includes('===FULL REPORT===') ? '===FULL REPORT=== Matchup ===CONCISE REPORT=== Prediction.' :
      body.includes('Condense') ? 'Short report.' : 'Scouting report.';
    res.json({ role: 'assistant', content: [{ type: 'text', text }], stop_reason: truncated ? 'max_tokens' : 'end_turn' });
  });
  const local = await new Promise(done => { const s = providerApp.listen(0, '127.0.0.1', () => done(s)); });
  const sdkVars = ['ANTHROPIC_API_KEY','ANTHROPIC_BASE_URL','ANTHROPIC_MODEL'];
  const previous = sdkVars.map(k => process.env[k]);
  Object.assign(process.env, { ANTHROPIC_API_KEY: 'local-fixture', ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + local.address().port });
  delete process.env.ANTHROPIC_MODEL;
  t.after(() => {
    sdkVars.forEach((k,i) => { if (previous[i] === undefined) delete process.env[k]; else process.env[k] = previous[i]; });
    local.closeAllConnections();
    return new Promise(done => local.close(done));
  });
  const home = { id: '31', name: 'Home' }, away = { id: '32', name: 'Away' };
  const games = [{ id: '101', date: '2027-03-19T22:00Z', competitions: [{ notes: [{ headline: 'East Regional - First Round' }],
    competitors: [home, away].map((team, i) => ({ team, curatedRank: { current: i ? 16 : 1 } })) }] }];
  t.mock.method(global, 'fetch', (url, options) => String(url).startsWith('https:') ?
    Promise.resolve(Response.json(String(url).includes('/scoreboard') ? { events: games } : { team: home })) : nativeFetch(url, options));
  const season = year + 1;
  const getStored = () => reports.getStoredReport(home.id, season);
  const run = () => reports.generateAllReports(season, { teamId: home.id, force: true });
  assert.equal((await run()).generated, 1);
  assert.deepEqual(models, ['claude-sonnet-5-5', 'claude-sonnet-5-5']);
  const stored = await getStored();
  assert.equal(stored.report, 'Scouting report.');
  assert.equal(stored.conciseReport, 'Short report.');
  process.env.ANTHROPIC_MODEL = 'fixture-model';
  assert.ok(await reports.generateMatchupReport(home, away, season));
  await db.query("INSERT INTO matchup_reports(team1_id,team2_id,season,report,concise_report) VALUES('31','32',$1,'Prior season','Prior summary')", [season - 1]);
  assert.equal((await reports.generateMatchupReport(away, home, season - 1)).report, 'Prior season');
  const data = { games: [], memberScores: [], prospects: [], todaysGames: [], todayPickAnalysis: [], todayProspects: [] };
  assert.equal((await generateRecap(data)).tldr, 'Summary');
  assert.deepEqual(models.slice(2), ['fixture-model', 'fixture-model']);
  truncated = true;
  assert.equal((await run()).failed, 1);
  assert.deepEqual(await getStored(), stored);
  await assert.rejects(generateRecap(data), /incomplete/i);
});

integration('tournament sync, direct refresh and scoring retain a verified final through stale and incomplete feeds', async t => {
  const { syncTournamentFromESPN, refreshGameFromESPN } = require('../services/ncaab-tournament');
  const { clearCache } = require('../services/espn');
  const season = year + 4;
  const league = await fixture({ sport: 'ncaab', season });
  let status = 'STATUS_FINAL', winner = true, score = 77;
  function game(id, round, ids) {
    return { id, date: new Date().toISOString(), competitions: [{ notes: [{ headline: 'East Regional - ' + round }],
      status: { type: { name: status } }, competitors: ids.map((teamId, i) => ({
        id: teamId, team: { id: teamId, name: 'Team ' + teamId }, curatedRank: { current: i ? 16 : 1 },
        score: i ? '65' : String(score), winner: i === 0 && winner })) }] };
  }
  const board = () => ({ events: [game('b', 'First Round', ['91','92']), game('ff2','Opening Round',['93','94']),
    ...(includeExtra ? [game('ff1','Opening Round',['95','96'])] : [])].reverse() });
  let includeExtra = false;
  t.mock.method(global, 'fetch', (url, options) => String(url).startsWith('https:') ? Promise.resolve(Response.json(
    String(url).includes('/summary?') ? { header: { competitions: board().events.find(g => g.id === 'b').competitions } } : board()
  )) : nativeFetch(url, options));
  clearCache();
  const tournament = await syncTournamentFromESPN(season);
  const c = await db.getOne('INSERT INTO bracket_challenges(league_id,season,tournament_id) VALUES($1,$2,$3) RETURNING id', [league.id, season, tournament.id]);
  const legacy = await fixture({ sport: 'ncaab', season });
  const legacyChallenge = await db.getOne(`INSERT INTO bracket_challenges(league_id,season,tournament_data)
    VALUES($1,$2,'{"slots":{"2":{"espnEventId":"b"}}}') RETURNING id`, [legacy.id, season]);
  const bracket = await db.getOne(`INSERT INTO brackets(challenge_id,user_id,is_submitted,picks) VALUES($1,$2,true,'{"1":"91"}') RETURNING id`, [c.id,commissioner]);
  const settle = () => request('/brackets/update-results', {});
  assert.equal((await settle()).status, 200);
  const legacyResult = () => db.getOne('SELECT slot_number, xmin::text AS version FROM bracket_results WHERE challenge_id=$1', [legacyChallenge.id]);
  const firstRead = await legacyResult();
  assert.equal(firstRead.slot_number, 2);
  await settle();
  assert.deepEqual(await legacyResult(), firstRead);
  const gameRow = () => db.getOne("SELECT id,status,team1_score,winning_team_espn_id FROM tournament_games WHERE tournament_id=$1 AND espn_event_id='b'", [tournament.id]);
  const before = await gameRow();
  assert.equal(before.winning_team_espn_id, '91');
  const points = () => db.getOne('SELECT total_score FROM brackets WHERE id=$1', [bracket.id]);
  assert.equal((await points()).total_score, 1);
  includeExtra = true;
  for (const nextStatus of ['STATUS_IN_PROGRESS', 'STATUS_FINAL']) {
    status = nextStatus; winner = false; score = 2; clearCache();
    assert.equal((await settle()).status, 200);
    await refreshGameFromESPN(tournament.id, before.id);
    assert.deepEqual(await gameRow(), before);
    assert.equal((await points()).total_score, 1);
    assert.equal((await db.getOne('SELECT status FROM bracket_results WHERE challenge_id=$1 AND slot_number=1', [c.id])).status, 'final');
  }
  assert.deepEqual((await db.getAll('SELECT espn_event_id,winning_team_espn_id FROM tournament_games WHERE tournament_id=$1 AND round=-1 ORDER BY espn_event_id', [tournament.id]))
    .map(g => [g.espn_event_id,g.winning_team_espn_id]), [['ff1',null],['ff2','93']]);
  status = 'STATUS_FINAL'; score = 82; winner = true; clearCache();
  await settle();
  assert.equal((await gameRow()).team1_score, 82);
});

integration('strike audit includes manual adjustments and identifies drift without changing members', async () => {
  const sql = require('node:fs').readFileSync(require.resolve('../scripts/audit-survivor-strikes.sql'), 'utf8');
  const league = await fixture();
  assert.equal((await league.pick(13, '1')).status, 200);
  finish(); await settle();
  const adjust = await request('/leagues/' + league.id + '/members/' + league.member + '/strikes', { action: 'remove', week: 13 });
  assert.equal(adjust.status, 200);
  const audited = async () => (await db.getAll(sql)).filter(row => row.member_id === league.member);
  assert.deepEqual(await audited(), []);
  await db.query('UPDATE league_members SET strikes=2 WHERE id=$1', [league.member]);
  assert.equal((await audited())[0].manual_adjustment, '-1');
  assert.deepEqual(await league.state(), { strikes: 2, status: 'active' });
});
