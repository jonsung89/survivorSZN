const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { Server } = require('socket.io');
const { io: connect } = require('../../client/node_modules/socket.io-client');
const { setupScoresNamespace } = require('../socket/handlers');
const LiveScorePoller = require('../services/live-score-poller');

test('a subscribed NHL room fetches only its scoreboard and a second socket receives the existing score', { timeout: 4500 }, async t => {
  const http = createServer();
  const io = new Server(http);
  const ns = setupScoresNamespace(io);
  const poller = new LiveScorePoller(ns);
  t.after(() => { poller.stop(); return new Promise(done => io.close(done)); });
  const calls = [];
  const team = (id, side) => ({ team: { id, displayName: side }, homeAway: side, score: '2' });
  t.mock.method(global, 'fetch', async url => {
    calls.push(String(url));
    return Response.json({ events: [{ id: '7', date: new Date().toISOString(), season: { year: 2027 },
      competitions: [{ status: { type: { name: 'STATUS_IN_PROGRESS' } }, competitors: [team('1','home'), team('2','away')] }] }] });
  });
  await new Promise(done => http.listen(0, '127.0.0.1', done));
  poller.start();
  const subscribe = async (compact = true) => {
    const socket = connect('http://127.0.0.1:' + http.address().port + '/scores', { transports: ['websocket'], forceNew: true });
    t.after(() => socket.close());
    await once(socket, 'connect');
    const update = once(socket, 'score-update', { signal: AbortSignal.timeout(1200) });
    socket.emit('subscribe-scores', 'nhl', { compact });
    return (await update)[0];
  };
  for (let i = 0; i < 2; i++) {
    const data = await subscribe();
    assert.equal(data.games[0].homeTeam.score, 2);
    assert.equal(data.sport, 'nhl');
    assert.equal(data.allGames, undefined);
  }
  assert.ok(calls.length > 0 && calls.every(url => url.includes('/nhl/scoreboard?')));
  assert.equal(new Set(calls).size, calls.length);
  const legacy = await subscribe(false);
  assert.equal(legacy.allGames[0].homeTeam.name, 'home');
});
