import { useEffect, useId, useState } from 'react';
import { nflAPI, scheduleAPI } from '../api';
import BoxScore from './BoxScore';
import RecentOpponentRank from './RecentOpponentRank';
import './ScheduleGameDetails.css';

const minute = 60000;
const sides = ['away', 'home'];
const heading = 'mb-2.5 text-sm font-semibold text-fg';
const present = value => value != null && value !== '';
const basketballStats = { fieldGoalPct: 'Field goals', threePointPct: '3-pointers', freeThrowPct: 'Free throws', rebounds: 'Rebounds', assists: 'Assists', turnovers: 'Turnovers' };
const footballStats = { totalYards: 'Total yards', netPassingYards: 'Passing yards', passingYards: 'Passing yards', rushingYards: 'Rushing yards', firstDowns: 'First downs', thirdDownEff: 'Third downs', turnovers: 'Turnovers', possessionTime: 'Possession', possession: 'Possession' };
const statLabels = {
  nfl: footballStats, ncaaf: footballStats, nba: basketballStats, ncaab: basketballStats,
  nhl: { shotsOnGoal: 'Shots on goal', powerPlayGoals: 'Power-play goals', faceoffPct: 'Faceoffs won', hits: 'Hits', blockedShots: 'Blocked shots', penaltyMinutes: 'Penalty minutes' },
  mlb: { hits: 'Hits', runs: 'Runs', errors: 'Errors', leftOnBase: 'Left on base', strikeouts: 'Strikeouts' },
};

function useDetails(sport, gameId, state) {
  const key = [sport, gameId, state].join('/');
  const [result, setResult] = useState({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const live = state === 'live';
    let pending = false;
    let timer;
    let lastRead = 0;
    async function read() {
      if (pending || document.hidden || controller.signal.aborted) return;
      pending = true;
      clearTimeout(timer);
      let refresh = live ? 30000 : state === 'upcoming' ? 5 * minute : null;
      try {
        const options = { live, final: state === 'final', compact: true, signal: controller.signal };
        const data = sport === 'nfl' ? await nflAPI.getGameDetails(gameId, options) : await scheduleAPI.getGameDetails(sport, gameId, options);
        if (!data || data.error || data.success === false) throw new Error('Game details unavailable');
        if (controller.signal.aborted) return;
        lastRead = Date.now();
        setResult({ key, data, received: lastRead });
      } catch {
        if (controller.signal.aborted) return;
        setResult(old => {
          const retained = old.key === key && Date.now() - old.received <= 15 * minute;
          return retained ? { ...old, error: true } : { key, error: true };
        });
        refresh = 30000;
      } finally {
        pending = false;
        if (!controller.signal.aborted && refresh !== null) timer = setTimeout(read, refresh);
      }
    }
    function resume() {
      if (Date.now() - lastRead >= (live ? 10000 : minute)) read();
    }
    read();
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [sport, gameId, state, key, attempt]);
  return { ...(result.key === key ? result : {}), retry: () => setAttempt(n => n + 1) };
}

function TeamLabel({ game, side }) {
  return <span className="inline-flex items-center gap-1.5 font-semibold text-fg">
    <span aria-hidden="true" className="h-2.5 w-1 rounded-full" style={{ background: `var(--matchup-${side}, currentColor)` }} />
    {game[side].abbreviation || game[side].name}
  </span>;
}

function Comparison({ title, game, rows }) {
  if (!rows.length) return null;
  return (
    <table className="w-full table-fixed text-sm tabular-nums">
      <caption className={heading + ' text-left'}>{title}</caption>
      <colgroup><col className="w-[26%]" /><col className="w-[48%]" /><col className="w-[26%]" /></colgroup>
      <thead><tr className="border-y border-fg/10 bg-fg/[.035] text-[11px]">
        <th scope="col" className="py-1.5 pl-2.5 text-left"><TeamLabel game={game} side="away" /></th>
        <th scope="col"><span className="sr-only">Statistic</span></th>
        <th scope="col" className="py-1.5 pr-2.5 text-right"><TeamLabel game={game} side="home" /></th>
      </tr></thead>
      <tbody>{rows.map(([label, away, home]) => <tr key={label} className="border-b border-fg/[.07] last:border-0">
        <td className="py-2 pl-2.5 text-left font-semibold">{present(away) ? away : '–'}</td>
        <th scope="row" className="px-1.5 text-center text-xs font-normal leading-tight text-fg/65">{label}</th>
        <td className="py-2 pr-2.5 text-right font-semibold">{present(home) ? home : '–'}</td>
      </tr>)}</tbody>
    </table>
  );
}

function seasonRows(game, data) {
  const averages = data?.seasonAverages;
  const rows = [['Overall record', game.away.record, game.home.record]];
  if (!game.neutralSite && !data?.neutralSite) rows.push(['Away / home record', game.away.venueRecord, game.home.venueRecord]);
  rows.push(['Last 10', averages?.away?.lastTen, averages?.home?.lastTen]);
  const keys = new Set(sides.flatMap(side => Object.keys(averages?.[side]?.stats || {})));
  for (const key of keys) {
    const [away, home] = sides.map(side => averages?.[side]?.stats?.[key]);
    const label = (away || home)?.label;
    if (label && label !== key && !rows.some(([name]) => name === label)) rows.push([label, away?.displayValue, home?.displayValue]);
    if (rows.length >= 8) break;
  }
  return rows.filter(([,away,home]) => present(away) || present(home));
}

function periodLabel(sport, number, seasonType) {
  if (sport === 'mlb') return number;
  if (sport === 'nhl' && number === 5 && Number(seasonType) === 2) return 'SO';
  const regulation = sport === 'ncaab' ? 2 : sport === 'nhl' ? 3 : 4;
  if (number > regulation) return number === regulation + 1 ? 'OT' : (number - regulation) + 'OT';
  const prefix = sport === 'ncaab' ? 'H' : sport === 'nhl' ? 'P' : 'Q';
  return prefix + number;
}

export function LineScore({ game, sport, lines }) {
  const count = Math.max(...sides.map(side => lines?.[side]?.scores?.length || 0));
  const columns = Array.from({ length: count }, (_, i) => periodLabel(sport, i + 1, game.seasonType));
  return (
    <div className="min-w-0 max-w-full overflow-x-auto">
      <table className="w-full text-sm tabular-nums">
        <caption className={heading + ' text-left'}>Line score</caption>
        <thead><tr className="border-y border-fg/10 bg-fg/[.035] text-[11px] text-fg/65">
          <th scope="col" className="px-2.5 py-1.5 text-left">Team</th>
          {columns.map((col, i) => <th key={i} scope="col" className="px-1.5">{col}</th>)}
          <th scope="col" className="border-l border-fg/10 px-2.5">Total</th>
        </tr></thead>
        <tbody>{sides.map(side => <tr key={side} className="border-b border-fg/[.07] last:border-0">
          <th scope="row" className="px-2.5 py-2 text-left text-xs"><TeamLabel game={game} side={side} /></th>
          {columns.map((_, i) => <td key={i} className="px-1.5 text-center">{lines[side]?.scores?.[i] ?? '–'}</td>)}
          <td className="border-l border-fg/10 bg-fg/[.025] px-2.5 text-center font-bold">{lines[side]?.total ?? game[side].score ?? '–'}</td>
        </tr>)}</tbody>
      </table>
    </div>
  );
}

function PlayerRow({ item, team }) {
  return (
    <li className="flex items-center gap-2.5 py-2">
      <span aria-hidden="true" className="relative grid h-10 w-10 shrink-0 place-items-center overflow-hidden rounded-full bg-fg/[.065] text-xs font-semibold text-fg/65">
        {item.player.position || item.player.name.split(' ').map(part => part[0]).filter(Boolean).slice(0, 2).join('')}
        {item.player.headshot && <img key={item.player.headshot} src={item.player.headshot} alt="" loading="lazy"
          onError={event => { event.currentTarget.hidden = true; }} className="absolute inset-0 h-full w-full bg-inset object-cover object-top" />}
      </span>
      <div className="min-w-0">
        {(team || item.displayName) && <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-fg/65">
          {team && <span className="font-bold">{team}</span>}{item.displayName}
        </p>}
        <p className="font-semibold leading-snug">{item.player.name}</p>
        <p className="text-xs font-medium leading-relaxed text-fg/80">{item.value}</p>
      </div>
    </li>
  );
}

function Leaders({ game, leaders }) {
  const groups = new Map();
  for (const side of sides) {
    const team = game[side].abbreviation;
    if (team) groups.set(team, []);
  }
  for (const player of leaders) {
    const team = player.player.team || '';
    if (!groups.has(team)) groups.set(team, []);
    groups.get(team).push(player);
  }
  return <div className="matchup-detail-columns">
    {[...groups].filter(([, players]) => players.length).map(([team, players]) => {
      const side = sides.find(side => game[side].abbreviation === team);
      return <section key={team}>
        <h4 className={heading}>{side ? <TeamLabel game={game} side={side} /> : team || 'Leaders'}</h4>
        <ul className="divide-y divide-fg/10 border-t border-fg/10">{players.map((item, i) =>
          <PlayerRow key={item.player.name + '-' + i} item={item} />)}</ul>
      </section>;
    })}
  </div>;
}

function hasOdds(odds) {
  return odds && [odds.spread, odds.overUnder, odds.homeMoneyLine, odds.awayMoneyLine].some(present);
}

function Betting({ odds, game }) {
  if (!hasOdds(odds)) return null;
  const moneylines = sides.filter(side => present(odds[side + 'MoneyLine']));
  return <section><h4 className={heading}>Betting lines</h4>
    <dl className="flex divide-x divide-fg/10 rounded-lg border border-fg/10 bg-fg/[.025] py-2.5 text-sm tabular-nums">
      {present(odds.spread) && <div className="min-w-0 flex-1 px-2.5"><dt className="text-xs text-fg/65">Spread</dt><dd className="mt-1 font-bold">{odds.spread}</dd></div>}
      {present(odds.overUnder) && <div className="min-w-0 flex-1 px-2.5"><dt className="text-xs text-fg/65">Total</dt><dd className="mt-1 font-bold">{odds.overUnder}</dd></div>}
      {moneylines.length > 0 && <div className="min-w-0 flex-1 px-2.5"><dt className="text-xs text-fg/65">Moneyline</dt>
        {moneylines.map(side => { const value = odds[side + 'MoneyLine']; return <dd key={side} className="mt-0.5 text-xs font-semibold">
          {game[side].abbreviation} {Number(value) > 0 ? '+' + Number(value) : value}
        </dd>; })}
      </div>}
    </dl>
  </section>;
}

function probabilityValues(probability) {
  return sides.map(side => {
    const value = probability?.[side + 'WinPct'];
    const number = Number(value);
    return present(value) && Number.isFinite(number) && number >= 0 && number <= 100 ? number : null;
  });
}

function WinProbability({ game, values }) {
  if (!values.some(present)) return null;
  const total = values[0] + values[1];
  return <section className="matchup-projection">
    <h4 className={heading}>Win probability</h4>
    <div className="flex justify-between">{sides.map((side, i) => <div key={side} className={i === 1 ? 'text-right' : ''}>
      <div className="text-xs"><TeamLabel game={game} side={side} /></div>
      <div className="mt-0.5 font-display text-2xl font-bold leading-none tabular-nums">{present(values[i]) ? Math.round(values[i]) + '%' : '–'}</div>
    </div>)}</div>
    {values.every(present) && total > 0 && <div aria-hidden="true" className="mt-2.5 flex h-1.5 overflow-hidden rounded-full bg-fg/10">
      {sides.map((side, i) => <span key={side} className={side === 'home' ? 'matchup-probability-home' : ''}
        style={{ width: values[i] / total * 100 + '%', backgroundColor: `var(--matchup-${side}, currentColor)` }} />)}
    </div>}
  </section>;
}

const recentDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const resultLabels = { W: 'Win', L: 'Loss', T: 'Tie', OTL: 'Overtime loss', SOL: 'Shootout loss' };
const venueDescriptions = { vs: 'Home against', '@': 'Away at' };

function teamHistory(game, lastFiveGames) {
  return sides.flatMap(side => {
    const team = game[side];
    const games = (lastFiveGames?.[team.abbreviation] || [])
      .filter(g => g && Object.hasOwn(resultLabels, g.result))
      .sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0))
      .slice(0, 5);
    return games.length ? [{ side, name: team.shortName || team.abbreviation || team.name, games }] : [];
  });
}

function RecentGames({ teams }) {
  const [selected, setSelected] = useState('away');
  const active = teams.some(team => team.side === selected) ? selected : teams[0].side;
  const headingId = useId();
  return <section aria-labelledby={headingId} className="matchup-history">
    <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-x-3">
      <h4 id={headingId} className="text-sm font-semibold">Recent games</h4>
      {teams.some(team => team.games.some(g => g.opponentRank != null)) &&
        <span className="text-xs text-fg/60">Rankings at game time</span>}
    </div>
    {teams.length > 1 && <div className="history-team-switch" role="group" aria-label="Choose a team’s recent games">
      {teams.map(team => <button type="button" key={team.side} aria-pressed={active === team.side}
        onClick={() => setSelected(team.side)}>{team.name}</button>)}
    </div>}
    <div className="history-teams">
      {teams.map(({ side, name, games }) => <div key={side} className="history-team" data-current={side === active}>
        <h5 className={teams.length > 1 ? 'history-team-name' : 'history-team-name always-visible'}>
          <span aria-hidden="true" style={{ background: `var(--matchup-${side})` }} />{name}
        </h5>
        <ol aria-label={name + ' recent games'} className="divide-y divide-fg/10">
          {games.map((g, i) => {
            const timestamp = Date.parse(g.date);
            const opponent = g.opponentShortName || g.opponentName || g.opponent;
            return <li key={i} className="history-result">
              <span className="text-xs leading-tight text-fg/65">
                {Number.isFinite(timestamp) && <time dateTime={g.date} className="block">{recentDate.format(timestamp)}</time>}
              </span>
              <span className="min-w-0 font-medium leading-tight" title={g.opponentName}>
                {(g.atVs === 'vs' || g.atVs === '@') && <>
                  <span className="sr-only">{venueDescriptions[g.atVs]} </span>
                  <span aria-hidden="true" className="text-xs font-normal text-fg/65">{g.atVs}</span>{' '}
                </>}
                <RecentOpponentRank rank={g.opponentRank} />
                {opponent && opponent !== '?' ? opponent : 'Opponent unavailable'}
                {g.atVs === 'neutral' && <span className="text-xs font-normal text-fg/65"> (neutral site)</span>}
              </span>
              <span className="flex items-center justify-end gap-1.5 whitespace-nowrap font-semibold tabular-nums">
                <span aria-label={resultLabels[g.result]} className={`text-xs font-bold ${g.result === 'W' ? 'text-rank-good' : 'text-fg/70'}`}>{g.result}</span>
                {g.score}
              </span>
            </li>;
          })}
        </ol>
      </div>)}
    </div>
  </section>;
}

function Scoring({ game, sport, plays }) {
  return <ol className="divide-y divide-fg/10">{plays.map((play,i) =>
    <li className="grid grid-cols-[minmax(3rem,auto)_1fr] gap-3 py-2.5 first:pt-0" key={i}>
      <div className="text-xs font-semibold text-fg/65">
        <div>{play.periodLabel || (play.quarter && periodLabel(sport, play.quarter, game.seasonType))}</div>
        <div className="tabular-nums">{play.time || play.clock?.displayValue}</div>
      </div>
      <div>
        {play.awayScore != null && play.homeScore != null && <p className="mb-0.5 text-xs font-bold tabular-nums">{game.away.abbreviation} {play.awayScore}
          <span className="mx-1.5 font-normal text-fg/40">/</span>{game.home.abbreviation} {play.homeScore}</p>}
        <p className="text-sm leading-snug text-fg/80">{play.description || play.text}</p>
      </div>
    </li>)}</ol>;
}

const labels = { matchup: 'Matchup', overview: 'Overview', leaders: 'Leaders', box: 'Box score', scoring: 'Scoring' };

export default function ScheduleGameDetails({ sport, game, delayed }) {
  const { data, error, retry } = useDetails(sport, game.id, game.state);
  const [selection, setSelection] = useState(null);
  const groupId = useId();
  const preview = game.state === 'upcoming';
  const underway = game.state === 'live' || game.state === 'final';
  const leaders = (data?.leaders || []).filter(item => item.player?.name && present(item.value));
  const plays = (data?.scoringPlays || []).filter(play => play.description || play.text);
  const stats = [];
  for (const [key, label] of Object.entries(statLabels[sport] || {})) {
    const values = sides.map(side => data?.teamStats?.[side]?.[key]);
    if (values.some(present) && !stats.some(([name]) => name === label)) stats.push([label, ...values]);
  }
  const recordRows = preview ? seasonRows(game, data) : [];
  const lines = data?.linescores || game.linescores;
  const hasScores = sides.some(side => lines?.[side]?.scores?.length);
  const odds = data?.betting || game.odds;
  const probabilities = probabilityValues(data?.winProbability);
  const history = preview ? teamHistory(game, data?.lastFiveGames) : [];
  const hasOutlook = probabilities.some(present) || hasOdds(odds) || Boolean(data?.probablePitchers?.length);
  const firstPerTeam = sides.map(side => leaders.find(leader => game[side].abbreviation && leader.player.team === game[side].abbreviation));
  const sections = [];
  if (preview && (recordRows.length || hasOutlook || history.length)) sections.push('matchup');
  if (underway && (hasScores || stats.length)) sections.push('overview');
  if ((preview || underway) && leaders.length) sections.push('leaders');
  if (underway && data?.playerStats?.teams?.length > 1) sections.push('box');
  if (underway && plays.length) sections.push('scoring');
  const active = selection?.game === game.id && sections.includes(selection.id) ? selection.id : sections[0];

  function select(id) { setSelection({game:game.id, id}); }
  function handleTabKey(event, i) {
    const count = sections.length;
    const indices = { ArrowRight: (i + 1) % count, ArrowLeft: (i + count - 1) % count, Home: 0, End: count - 1 };
    if (!(event.key in indices)) return;
    event.preventDefault();
    const next = sections[indices[event.key]];
    select(next);
    document.getElementById(groupId + '-tab-' + next)?.focus();
  }

  return <div className="matchup-detail-body min-w-0 text-sm">
    {!game.note && data?.note && <p className="mb-1 font-semibold">{data.note}</p>}
    {!game.venue && data?.venue && <p className="mb-2 text-fg/65">{data.venue}{data.neutralSite && ' (neutral site)'}</p>}
    {sections.length > 1 && <div role="tablist" aria-label="Game details" className="mb-4 flex border-b border-fg/10">
      {sections.map((id, i) => <button key={id} id={groupId + '-tab-' + id} type="button" role="tab" aria-selected={active === id}
        aria-controls={groupId + '-panel-' + id} tabIndex={active === id ? 0 : -1} onKeyDown={e => handleTabKey(e, i)} onClick={() => select(id)}
        className={`min-h-11 min-w-0 flex-1 whitespace-nowrap border-b-2 px-1.5 text-xs font-semibold focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] sm:flex-none sm:px-4 sm:text-sm ${active === id ? 'border-fg text-fg' : 'border-transparent text-fg/65 hover:text-fg'}`}>
        {labels[id]}
      </button>)}
    </div>}
    {error ? <p role="status" className="mb-3 text-fg/65">
      {data ? 'Game updates are delayed.' : 'Game details couldn’t load.'}{' '}
      <button type="button" className="font-semibold underline" onClick={retry}>Try again</button>
    </p> : !data ? <p role="status" className="mb-3 text-fg/65">Loading game details…</p> :
      delayed && game.state === 'live' && <p className="mb-3 text-fg/65">Schedule updates are delayed.</p>}
    {sections.map(id => <div key={id} hidden={id !== active} role={sections.length > 1 ? 'tabpanel' : undefined}
      id={groupId + '-panel-' + id} aria-labelledby={sections.length > 1 ? groupId + '-tab-' + id : undefined} tabIndex={sections.length > 1 && id === active ? 0 : undefined}
      className="min-w-0 rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-fg/60">
      {id === active && <>
        {id === 'matchup' && <div className="matchup-detail-columns">
          <Comparison game={game} title="Season comparison" rows={recordRows} />
          {hasOutlook && <div className="matchup-detail-stack">
            <WinProbability game={game} values={probabilities} />
            <Betting game={game} odds={odds} />
            {!!data?.probablePitchers?.length && <section><h4 className={heading}>Probable pitchers</h4>
              {data.probablePitchers.map((p,i) => <p key={i} className="mb-1 text-sm"><span className="mr-2 text-xs text-fg/65">{p.team?.abbreviation}</span><strong>{p.name}</strong></p>)}
            </section>}
          </div>}
        </div>}
        {id === 'matchup' && history.length > 0 && <RecentGames teams={history} />}
        {id === 'overview' && <div className="matchup-detail-columns">
          {hasScores && <div className="matchup-detail-stack">
            <LineScore game={game} sport={sport} lines={lines} />
            {firstPerTeam.every(Boolean) && <section className="matchup-players-preview">
              <h4 className={heading}>Player leaders</h4>
              <ul className="divide-y divide-fg/10 border-t border-fg/10">
                {firstPerTeam.map((item, i) => <PlayerRow key={sides[i]} item={item} team={item.player.team} />)}
              </ul>
            </section>}
          </div>}
          <Comparison title="Team stats" game={game} rows={stats} />
        </div>}
        {id === 'leaders' && <Leaders game={game} leaders={leaders} />}
        {id === 'box' && <BoxScore playerStats={data.playerStats} game={{id:game.id, awayTeam:game.away, homeTeam:game.home}} alwaysExpanded />}
        {id === 'scoring' && <Scoring sport={sport} game={game} plays={plays} />}
      </>}
    </div>)}
    {!sections.length && data && !error && <p className="text-fg/65">
      {preview || underway ? 'Game stats are unavailable.' : game.detail || 'Game details are unavailable.'}{' '}
      {underway && <button type="button" className="font-semibold underline" onClick={retry}>Try again</button>}
    </p>}
  </div>;
}
