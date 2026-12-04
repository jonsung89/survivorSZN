/**
 * LiveScorePoller — Server-side polling engine for real-time score updates.
 *
 * Manages independent polling loops per sport. Each loop fetches the ESPN
 * scoreboard via the existing provider pipeline, diffs against the previous
 * snapshot, and pushes only changed games to connected clients via Socket.io.
 *
 * Polling cadence adapts automatically:
 *   • ~6–11 seconds (randomized) when live games are in progress
 *   • 5 minutes when no games are live (idle monitoring)
 *
 * Error handling uses exponential backoff per sport so a single sport failure
 * doesn't affect others.
 */

const { getSport, getAllSports } = require('../sports');
// Polling intervals
const LIVE_POLL_MIN = 6 * 1000;              // minimum live poll delay
const LIVE_POLL_MAX = 11 * 1000;             // maximum live poll delay
const IDLE_POLL_INTERVAL = 5 * 60 * 1000;   // 5 minutes when no live games
const PREGAME_POLL_INTERVAL = 30 * 1000;    // 30 seconds when a game is about to start
const MAX_BACKOFF = 5 * 60 * 1000;           // 5 minutes max backoff on errors

/** Random integer in [min, max] inclusive */
const jitter = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

// ESPN game statuses that indicate a game is in progress
const LIVE_STATUSES = new Set([
  'STATUS_IN_PROGRESS',
  'STATUS_HALFTIME',
  'STATUS_END_PERIOD',
  'STATUS_FIRST_HALF',
  'STATUS_SECOND_HALF',
]);

// Fields to compare when diffing game state
const DIFF_FIELDS = ['status', 'statusDetail', 'period', 'clock', 'completed'];

function scoreChanges(games) {
  const side = team => team && { id: team.id, abbreviation: team.abbreviation, score: team.score };
  return games.map(({ id, status, statusDetail, period, clock, completed, broadcast, homeTeam, awayTeam }) => ({
    id, status, statusDetail, period, clock, completed, broadcast, homeTeam: side(homeTeam), awayTeam: side(awayTeam),
  }));
}

class LiveScorePoller {
  /**
   * @param {import('socket.io').Server} io - Socket.io server instance
   * @param {string[]} sportIds - Sport IDs to poll (e.g. ['nba', 'ncaab'])
   */
  constructor(io, sportIds = getAllSports().filter(s => s.scheduleType === 'daily').map(s => s.id)) {
    this.io = io;
    this.sportIds = sportIds;

    this.sportState = new Map(sportIds.map(id => [id, {}]));
    this.running = false;
    this.onJoin = (room, socketId) => {
      const sport = room.startsWith('scores:') && room.slice(7);
      const state = this.sportState.get(sport);
      if (!state) return;
      if (state.prevGames && state.dates?.[0] === this._getPollingDates()[0]) {
        const socket = this.io.sockets.get(socketId);
        const compact = socket?.rooms.has('compact-scores:' + sport);
        socket?.emit('score-update', {
          sport, ...(compact ? { games: scoreChanges(state.prevGames) } : { games: state.prevGames, allGames: state.prevGames }),
          dates: state.dates,
          delayed: Boolean(state.delayed), timestamp: state.lastSuccess,
        });
      }
      if (!state.timer && !state.polling) this._schedulePoll(sport, 0);
    };
    this.onRoomEmpty = room => {
      const sport = room.startsWith('scores:') && room.slice(7);
      const state = this.sportState.get(sport);
      if (!state) return;
      clearTimeout(state.timer);
      this.sportState.set(sport, {});
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.io.adapter.on('join-room', this.onJoin);
    this.io.adapter.on('delete-room', this.onRoomEmpty);
    for (const sport of this.sportIds) {
      if (this.io.adapter.rooms.has('scores:' + sport)) this._schedulePoll(sport, 0);
    }
  }

  stop() {
    this.running = false;
    this.io.adapter.off('join-room', this.onJoin);
    this.io.adapter.off('delete-room', this.onRoomEmpty);
    for (const sport of this.sportIds) this.onRoomEmpty('scores:' + sport);
  }

  /**
   * Schedule the next poll for a sport.
   * @param {string} sportId
   * @param {number} delay - Milliseconds until next poll
   */
  _schedulePoll(sportId, delay) {
    const state = this.sportState.get(sportId);
    if (state.timer) clearTimeout(state.timer);

    state.timer = setTimeout(() => {
      state.timer = null;
      this._pollSport(sportId);
    }, delay);
  }

  /**
   * Get today's date string(s) to poll. Uses Eastern Time since ESPN's
   * scoreboards are organized by ET date. For late-night games, also checks
   * yesterday's scoreboard (games starting at 10-11pm might still be on
   * yesterday's ESPN scoreboard).
   * @returns {string[]} Array of date strings in YYYY-MM-DD format
   */
  _getPollingDates() {
    const now = new Date();

    // Use Eastern Time for date calculation since ESPN organizes by ET
    const etFormatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit',
    });
    const today = etFormatter.format(now); // YYYY-MM-DD in ET

    const etHour = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' })).getHours();

    // Before 6am ET, also check yesterday's scoreboard for late games
    if (etHour < 6) {
      const yesterday = new Date(today + 'T12:00:00Z');
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      const yesterdayStr = yesterday.toISOString().slice(0, 10);
      return [today, yesterdayStr];
    }

    return [today];
  }

  /**
   * Main polling function for a single sport. Fetches the scoreboard,
   * diffs against previous state, and emits changes.
   * @param {string} sportId
   */
  async _pollSport(sportId) {
    const state = this.sportState.get(sportId);
    if (!this.running) return;

    state.polling = true;

    try {
      const sport = getSport(sportId);
      const provider = sport.provider;
      const dates = this._getPollingDates();

      // Determine cache TTL — use short TTL if we know there are live games
      const cacheTtl = state.hasLiveGames ? LIVE_POLL_MIN : undefined;

      // Fetch games for all relevant dates
      const rooms = this.io.adapter.rooms;
      const scoresOnly = rooms.get('scores:' + sportId)?.size === rooms.get('compact-scores:' + sportId)?.size;
      const dailyGames = await Promise.all(dates.map(date => provider.getScheduleByDate(date, { cacheTtl, scoresOnly })));
      if (!this.running || this.sportState.get(sportId) !== state) return;
      const allGames = dailyGames.flat();

      // Deduplicate by game ID (in case a game appears on both dates)
      const gameMap = new Map();
      for (const game of allGames) {
        gameMap.set(game.id, game);
      }
      const games = Array.from(gameMap.values());

      // Reset fail count on successful fetch
      const recovered = state.delayed;
      state.failCount = 0;
      state.delayed = false;

      // Diff against previous snapshot
      const changedGames = this._diffGames(state.prevGames, games);
      const firstSnapshot = !state.prevGames || state.dates?.join() !== dates.join();
      state.prevGames = games;
      state.lastSuccess = Date.now();
      state.dates = dates;

      // Check for live games
      const hasLiveGames = games.some(g => LIVE_STATUSES.has(g.status));
      state.hasLiveGames = hasLiveGames;


      // Emit updates if anything changed
      if (firstSnapshot || changedGames.length > 0 || recovered) {
        this._emitUpdates(sportId, firstSnapshot ? games : changedGames, {
          allGames: games,
          delayed: false,
          timestamp: state.lastSuccess,
        });
      }

      // Schedule next poll — adapt cadence to game state
      let nextDelay;
      const BREAK_STATUSES = new Set(['STATUS_HALFTIME', 'STATUS_END_PERIOD']);
      const allOnBreak = hasLiveGames && games
        .filter(g => LIVE_STATUSES.has(g.status))
        .every(g => BREAK_STATUSES.has(g.status));
      if (hasLiveGames && !allOnBreak) {
        nextDelay = jitter(LIVE_POLL_MIN, LIVE_POLL_MAX);
      } else if (hasLiveGames && allOnBreak) {
        // All live games are at halftime or between periods — poll slower
        nextDelay = PREGAME_POLL_INTERVAL;
      } else {
        // Check if any scheduled game is starting within the next 10 minutes
        const now = Date.now();
        const hasUpcoming = games.some(g => {
          if (LIVE_STATUSES.has(g.status) || g.status === 'STATUS_FINAL' || g.status === 'final') return false;
          const startTime = g.date ? new Date(g.date).getTime() : 0;
          return startTime > 0 && startTime <= now + 10 * 60 * 1000 && startTime >= now - 30 * 60 * 1000;
        });
        nextDelay = hasUpcoming ? PREGAME_POLL_INTERVAL : IDLE_POLL_INTERVAL;
      }
      if (hasLiveGames || nextDelay === PREGAME_POLL_INTERVAL) {
        const mode = hasLiveGames ? (allOnBreak ? 'BREAK' : 'LIVE') : 'PREGAME';
        console.log(`[LiveScorePoller] ${sportId}: ${changedGames.length} changes, ${games.length} games, next poll in ${nextDelay / 1000}s (${mode})`);
      }
      this._schedulePoll(sportId, nextDelay);

    } catch (error) {
      // Exponential backoff on failure
      if (!this.running || this.sportState.get(sportId) !== state) return;
      state.failCount = (state.failCount || 0) + 1;
      state.delayed = true;
      const backoff = Math.min(LIVE_POLL_MIN * Math.pow(2, state.failCount), MAX_BACKOFF);
      console.error(`[LiveScorePoller] ${sportId} poll failed (attempt ${state.failCount}):`, error.message);
      console.log(`[LiveScorePoller] ${sportId}: backing off for ${backoff / 1000}s`);

      // Emit stale data flag to clients if we have previous data
      if (state.prevGames) {
        this._emitUpdates(sportId, [], {
          allGames: state.prevGames,
          delayed: true,
          timestamp: state.lastSuccess,
        });
      }

      this._schedulePoll(sportId, backoff);
    } finally {
      state.polling = false;
    }
  }

  /**
   * Compare two game arrays and return games that have changed.
   * @param {Array|null} prevGames - Previous snapshot
   * @param {Array} nextGames - New snapshot
   * @returns {Array} Games that changed
   */
  _diffGames(prevGames, nextGames) {
    if (!prevGames) return nextGames; // First poll — everything is "new"

    const prevMap = new Map();
    for (const game of prevGames) {
      prevMap.set(game.id, game);
    }

    const changed = [];
    for (const game of nextGames) {
      const prev = prevMap.get(game.id);
      if (!prev) {
        changed.push(game); // New game appeared
        continue;
      }

      // Check if any tracked field changed
      let hasChanged = false;
      for (const field of DIFF_FIELDS) {
        if (game[field] !== prev[field]) {
          hasChanged = true;
          break;
        }
      }

      // Check scores
      if (!hasChanged) {
        const prevHomeScore = prev.homeTeam?.score;
        const prevAwayScore = prev.awayTeam?.score;
        const nextHomeScore = game.homeTeam?.score;
        const nextAwayScore = game.awayTeam?.score;
        if (prevHomeScore !== nextHomeScore || prevAwayScore !== nextAwayScore) {
          hasChanged = true;
        }
      }

      if (hasChanged) {
        changed.push(game);
      }
    }

    return changed;
  }

  /**
   * Emit score updates to all clients subscribed to a sport's room.
   * @param {string} sportId
   * @param {Array} changedGames - Games that changed
   * @param {Object} meta - Metadata (allGames, delayed, timestamp)
   */
  _emitUpdates(sportId, changedGames, meta) {
    const room = `scores:${sportId}`;
    const compactRoom = 'compact-scores:' + sportId;
    const status = { sport: sportId, delayed: meta.delayed, timestamp: meta.timestamp, dates: this.sportState.get(sportId).dates };
    this.io.to(room).except(compactRoom).emit('score-update', { ...status, games: changedGames, allGames: meta.allGames });
    if (this.io.adapter.rooms.has(compactRoom)) {
      this.io.to(compactRoom).emit('score-update', { ...status, games: scoreChanges(changedGames) });
    }
  }
}

module.exports = LiveScorePoller;
