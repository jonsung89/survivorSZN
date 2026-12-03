const { db, transaction } = require('../db/supabase');
const { getProvider } = require('../sports');

class PickError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function pickResult(provider, game, teamId) {
  if (!game || ![game.homeTeam?.id, game.awayTeam?.id].includes(teamId)) return 'pending';
  const winner = provider.getGameWinner(game);
  if (!winner) return 'pending';
  return winner === teamId ? 'win' : 'loss';
}

function locked(game) {
  return !game || game.status !== 'STATUS_SCHEDULED' || !(Date.parse(game.date) > Date.now());
}

async function changeStrikes(client, member, delta, maxStrikes) {
  const strikes = Math.max(0, member.strikes + delta);
  const status = strikes >= maxStrikes ? 'eliminated' : 'active';
  await client.query('UPDATE league_members SET strikes = $1, status = $2 WHERE id = $3',
    [strikes, status, member.id]);
  return { strikes, status };
}

async function savePick({ leagueId, userId, memberId, actor, week, pickNumber, teamId, teamIds, reason }) {
  const league = await db.getOne('SELECT * FROM leagues WHERE id = $1', [leagueId]);
  if (!league) throw new PickError('League not found', 404);
  if (actor && league.commissioner_id !== actor) throw new PickError('Commissioner access required', 403);
  const provider = getProvider(league.sport_id || 'nfl');
  const valid = provider.validatePeriod(week, league);
  if (!valid.valid) throw new PickError(valid.error);
  if (league.sport_id !== 'nfl') throw new PickError('This league does not use survivor picks');
  const batch = teamIds !== undefined;
  if (batch && (!actor || !Array.isArray(teamIds) || ![1, 2].includes(teamIds.length))) throw new PickError('Invalid week picks');
  if (!batch && ![1, 2].includes(pickNumber)) throw new PickError('Pick number must be 1 or 2');
  const requested = batch ? teamIds.map(String) : [teamId];
  if (new Set(requested).size !== requested.length) throw new PickError('Choose different teams for each pick');
  const { espnWeek, seasonType } = provider.getProviderPeriodParams(week);
  const games = await provider.getSchedule(league.season, espnWeek, seasonType, { scoresOnly: true });
  const matchups = requested.map(id => {
    const game = games.find(g => [g.homeTeam?.id, g.awayTeam?.id].includes(id));
    if (!game?.id || ![game.homeTeam, game.awayTeam].every(t => t && Number(t.id) > 0 && !['TBD', 'AFC', 'NFC'].includes(t.abbreviation))) {
      throw new PickError('This team has no confirmed matchup this week');
    }
    return { teamId: id, game };
  });
  return transaction(async client => {
    const { rows: [settings] } = await client.query('SELECT * FROM leagues WHERE id = $1 FOR SHARE', [leagueId]);
    if (actor && settings?.commissioner_id !== actor) throw new PickError('Commissioner access required', 403);
    if (!settings || settings.status !== 'active' || week < settings.start_week) throw new PickError('This week is unavailable');
    const required = settings.double_pick_weeks?.includes(week) ? 2 : 1;
    if (batch && requested.length !== required) throw new PickError('The required number of picks changed');
    if (!batch && pickNumber > required) throw new PickError('This week only requires one pick');
    const { rows: [member] } = await client.query(
      `SELECT lm.*, u.display_name FROM league_members lm JOIN users u ON u.id = lm.user_id
       WHERE lm.league_id = $1 AND ${actor ? 'lm.id' : 'lm.user_id'} = $2 FOR UPDATE OF lm`,
      [leagueId, actor ? memberId : userId]);
    if (!member) throw new PickError('League member not found', 403);
    if (!actor && member.status !== 'active') throw new PickError('You have been eliminated from this league', 403);

    const { rows: picks } = await client.query(
      'SELECT * FROM picks WHERE league_id = $1 AND user_id = $2 AND (week = $3 OR team_id = ANY($4))',
      [leagueId, member.user_id, week, requested]);
    // Preserve the slot of a retained team when the commissioner edits the whole week.
    const availableSlots = [1, 2];
    if (batch) {
      for (const match of matchups) {
        const existing = picks.find(p => p.week === week && p.team_id === match.teamId && p.pick_number <= required);
        if (existing) {
          match.slot = existing.pick_number;
          availableSlots.splice(availableSlots.indexOf(match.slot), 1);
        }
      }
    }
    let strikeDelta = 0;
    const saved = [];
    for (const match of matchups) {
      const { teamId, game } = match;
      const slot = batch ? match.slot ?? availableSlots.shift() : pickNumber;
      const previous = picks.find(p => p.week === week && p.pick_number === slot);
      if (picks.some(p => p.team_id === teamId && p.id !== previous?.id)) throw new PickError('You already picked this team');
      if (!actor && (locked(game) || (previous && (previous.result !== 'pending' || locked(games.find(g => g.id === previous.game_id)))))) {
        throw new PickError('Cannot change a pick after its game starts');
      }
      let result = pickResult(provider, game, teamId);
      if (previous?.result !== 'pending' && previous?.game_id === game.id && previous.team_id === teamId && result === 'pending') {
        result = previous.result;
      }
      const { rows: [pick] } = await client.query(
        `INSERT INTO picks (league_id,user_id,week,pick_number,team_id,game_id,result)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (league_id,user_id,week,pick_number)
         DO UPDATE SET team_id=EXCLUDED.team_id,game_id=EXCLUDED.game_id,result=EXCLUDED.result,updated_at=NOW() RETURNING id`,
        [leagueId, member.user_id, week, slot, teamId, game.id, result]);
      if (actor) {
        const miss = await client.query('DELETE FROM survivor_missed_picks WHERE member_id=$1 AND week=$2 AND pick_number=$3',
          [member.id, week, slot]);
        strikeDelta += Number(result === 'loss') - Number(previous?.result === 'loss') - miss.rowCount;
        if (!previous || previous.team_id !== teamId || previous.result !== result || previous.game_id !== game.id) {
          await client.query(
            `INSERT INTO commissioner_actions(league_id,performed_by,action,target_user_id,target_user_name,week,team_id,reason)
             VALUES($1,$2,'pick_set',$3,$4,$5,$6,$7)`, [leagueId, actor, member.user_id, member.display_name, week, teamId, reason || null]);
        }
      }
      saved.push({ id: pick.id, week, pickNumber: slot, teamId, teamName: provider.getTeam(teamId)?.name,
        game: { id: game.id, date: game.date, opponent: game.homeTeam.id === teamId ? game.awayTeam : game.homeTeam } });
    }
    if (strikeDelta) await changeStrikes(client, member, strikeDelta, settings.max_strikes);
    return batch ? saved : saved[0];
  });
}

async function settlePick(pick, result) {
  return transaction(async client => {
    const { rows: [member] } = await client.query(
      `SELECT lm.*, l.max_strikes FROM league_members lm JOIN leagues l ON l.id = lm.league_id
       WHERE lm.league_id=$1 AND lm.user_id=$2 FOR SHARE OF l FOR UPDATE OF lm`, [pick.league_id, pick.user_id]);
    if (!member) return 0;
    const changed = await client.query(
      `UPDATE picks SET result=$1, updated_at=NOW()
       WHERE id=$2 AND result='pending' AND team_id=$3 AND game_id=$4`, [result, pick.id, pick.team_id, pick.game_id]);
    if (changed.rowCount && result === 'loss') await changeStrikes(client, member, 1, member.max_strikes);
    return changed.rowCount;
  });
}

async function closeWeek(leagueId, week, lastKickoff) {
  return transaction(async client => {
    const { rows: [league] } = await client.query('SELECT * FROM leagues WHERE id=$1 FOR UPDATE', [leagueId]);
    if (!league || week < league.start_week || league.misses_tracked_from > lastKickoff) return 0;
    const closed = await client.query(
      'INSERT INTO survivor_closed_weeks VALUES ($1,$2) ON CONFLICT DO NOTHING', [leagueId, week]);
    if (!closed.rowCount) return 0;
    const slots = league.double_pick_weeks?.includes(week) ? 2 : 1;
    const charged = await client.query(
      `WITH misses AS (
         INSERT INTO survivor_missed_picks(member_id,week,pick_number)
         SELECT m.id,$2,slot FROM league_members m CROSS JOIN generate_series(1,$3::int) slot
         WHERE m.league_id=$1 AND m.joined_at <= $4 AND
           (m.status='active' OR m.strikes - (SELECT count(*) FROM picks p WHERE p.league_id=$1
             AND p.user_id=m.user_id AND p.week >= $2 AND p.result='loss') < $5)
           AND NOT EXISTS (SELECT 1 FROM picks p WHERE p.league_id=$1 AND p.user_id=m.user_id
             AND p.week=$2 AND p.pick_number=slot)
         ON CONFLICT DO NOTHING RETURNING member_id
       ), counts AS (SELECT member_id,count(*)::int AS n FROM misses GROUP BY member_id)
       UPDATE league_members m SET strikes=m.strikes+c.n,
         status=CASE WHEN m.strikes+c.n >= $5 THEN 'eliminated' ELSE 'active' END
       FROM counts c WHERE m.id=c.member_id RETURNING c.n`,
      [leagueId, week, slots, lastKickoff, league.max_strikes]);
    return charged.rows.reduce((total, row) => total + row.n, 0);
  });
}

async function settleSurvivor() {
  const picks = await db.getAll(`SELECT p.*,l.season FROM picks p JOIN leagues l ON l.id=p.league_id
    WHERE l.sport_id='nfl' AND p.result='pending' ORDER BY l.season,p.week,p.id`);
  const provider = getProvider('nfl');
  const weeks = new Map();
  const gamesFor = async (season, week) => {
    const key = season + '/' + week;
    if (!weeks.has(key)) {
      const { espnWeek, seasonType } = provider.getProviderPeriodParams(week);
      weeks.set(key, provider.getSchedule(season, espnWeek, seasonType, { scoresOnly: true }));
    }
    return weeks.get(key);
  };
  let updated = 0;
  let missed = 0;
  const errors = new Set();
  for (const pick of picks) {
    let games;
    try { games = await gamesFor(pick.season, pick.week); }
    catch (error) { errors.add(error.message); continue; }
    const game = games.find(g => g.id === pick.game_id);
    const result = pickResult(provider, game, pick.team_id);
    if (result !== 'pending') updated += await settlePick(pick, result);
  }
  const leagues = await db.getAll(`SELECT l.*, ARRAY(SELECT week FROM survivor_closed_weeks WHERE league_id=l.id) AS closed
    FROM leagues l WHERE sport_id='nfl' AND status='active'
    AND misses_tracked_from < make_date(season+1,3,1) AND created_at <= now()`);
  const calendars = new Map();
  for (const league of leagues) {
    if (!calendars.has(league.season)) calendars.set(league.season, provider.getSeasonPeriods(league.season));
    let periods;
    try { periods = await calendars.get(league.season); }
    catch (error) { errors.add(error.message); continue; }
    for (const period of periods) {
      if (period.week < league.start_week || league.closed.includes(period.week) || period.end < league.misses_tracked_from) continue;
      // The Super Bowl is a one-game period. A final settles it immediately.
      const startedSuperBowl = period.week === provider.getMaxPeriod() && period.start <= Date.now();
      if (period.end >= Date.now() && !startedSuperBowl) continue;
      let games;
      try { games = await gamesFor(league.season, period.week); }
      catch (error) { errors.add(error.message); continue; }
      if (!games.length || !games.every(g => ['STATUS_FINAL', 'STATUS_CANCELED', 'STATUS_CANCELLED'].includes(g.status))) continue;
      const starts = games.filter(g => g.status === 'STATUS_FINAL').map(g => Date.parse(g.date));
      const lastKickoff = new Date(Math.max(...starts));
      if (Number.isFinite(lastKickoff.getTime()) && lastKickoff <= new Date()) {
        missed += await closeWeek(league.id, period.week, lastKickoff);
      }
    }
  }
  if (errors.size) throw new Error([...errors].join(', '));
  return { updated, missed };
}

module.exports = { PickError, locked, savePick, settleSurvivor, changeStrikes };
