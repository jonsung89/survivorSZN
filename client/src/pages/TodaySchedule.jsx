import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { scheduleAPI } from '../api';
import Loading from '../components/Loading';
import BroadcastLogo from '../components/BroadcastLogo';
import { getSportModule } from '../sports';
import { useThemedLogo } from '../utils/logo';
import { getLocalDateStr } from '../utils/schedule-date';

const dateLabel = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const timeLabel = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const timeZone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' });
const order = { live: 0, upcoming: 1, final: 2, other: 3 };

function nextRefresh(leagues) {
  const now = Date.now();
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  let wait = 15 * 60000;
  for (const league of leagues) {
    if (league.unavailable) wait = 30000;
    for (const game of league.games || []) {
      if (game.state === 'live') wait = 30000;
      if (game.state === 'upcoming' && !game.timeTBA) {
        const untilStart = Date.parse(game.date) - now;
        if (Number.isFinite(untilStart)) wait = Math.min(wait, Math.max(30000, untilStart));
      }
    }
  }
  return Math.min(wait, midnight.getTime() - now);
}

function useTodaySchedule() {
  const [revision, setRevision] = useState(0);
  const [board, setBoard] = useState(() => ({ date: getLocalDateStr() }));
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    let busy = false;
    async function load() {
      if (busy || document.hidden || controller.signal.aborted) return;
      busy = true;
      clearTimeout(timer);
      const date = getLocalDateStr();
      setBoard(old => old.date === date ? old : { date });
      let wait = 30000;
      try {
        const data = await scheduleAPI.getOverview(date, controller.signal);
        if (data.date !== date || !Array.isArray(data.leagues)) throw new Error('Invalid schedule');
        if (controller.signal.aborted) return;
        if (date === getLocalDateStr()) setBoard(data);
        wait = date === getLocalDateStr() ? nextRefresh(data.leagues) : 0;
      } catch {
        if (!controller.signal.aborted) setBoard({ date, error: true });
      } finally {
        busy = false;
        if (!controller.signal.aborted) timer = setTimeout(load, wait);
      }
    }
    load();
    document.addEventListener('visibilitychange', load);
    window.addEventListener('focus', load);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', load);
      window.removeEventListener('focus', load);
    };
  }, [revision]);
  return { board, retry: () => setRevision(n => n + 1) };
}

function sportUrl(sport, date, game) {
  const params = new URLSearchParams({ sport });
  if (sport !== 'nfl') params.set('date', date);
  else if (game?.week) params.set('week', game.week);
  if (game) params.set('game', game.id);
  return '/schedule?' + params;
}

function TeamLogo({ team }) {
  const tl = useThemedLogo();
  const [failed, setFailed] = useState(false);
  return (
    <span className="flex h-6 w-6 shrink-0 items-center justify-center">
      {team.logo && !failed
        ? <img src={tl(team.logo)} alt="" loading="lazy" onError={() => setFailed(true)} className="h-full w-full object-contain" />
        : <span aria-hidden="true" className="text-[9px] font-bold text-fg/55">{team.abbreviation}</span>}
    </span>
  );
}

function Matchup({ game, sport, date, twoColumns }) {
  const live = game.state === 'live';
  const hasScore = live || game.state === 'final';
  let label = game.detail || 'Status pending';
  if (game.state === 'upcoming') {
    const start = new Date(game.date);
    label = 'Time TBD';
    if (!game.timeTBA && Number.isFinite(start.getTime())) {
      const weekday = getLocalDateStr(start) === date ? '' : start.toLocaleDateString('en-US', { weekday: 'short' }) + ' ';
      label = weekday + timeLabel.format(start);
    }
  }
  const teamLabel = (team, venue) => [
    team.rank && `number ${team.rank}`,
    team.name,
    hasScore && team.score != null && String(team.score),
    team.record && `overall record ${team.record}`,
    team.venueRecord && `${venue} record ${team.venueRecord}`,
  ].filter(Boolean).join(' ');
  return (
    <Link to={sportUrl(sport, date, game)} aria-label={`${teamLabel(game.away, 'away')} at ${teamLabel(game.home, 'home')}, ${live ? 'Live, ' : ''}${label}`}
      className="today-matchup flex min-w-0 items-center gap-3 rounded-xl border border-fg/10 bg-surface px-3.5 py-3 hover:border-fg/30 focus-visible:ring-2 focus-visible:ring-fg/60">
      <div className="min-w-0 flex-1 space-y-1.5">
        {[game.away, game.home].map((team, i) => (
          <div key={i} className={`flex items-center gap-2 text-sm ${team.winner ? 'font-bold' : 'font-medium'}`}>
            <TeamLogo team={team} />
            <div className={`flex min-w-0 flex-wrap items-baseline gap-x-2 leading-tight ${twoColumns ? 'sm:flex-col sm:flex-nowrap sm:items-start sm:gap-y-0.5' : ''}`}>
              <span className="break-words">
                {team.rank && <span className="mr-1 text-xs font-semibold text-fg/65">#{team.rank}</span>}
                {team.name}
              </span>
              {(team.record || team.venueRecord) && (
                <span className="whitespace-nowrap text-xs font-normal tabular-nums text-fg/65">
                  {team.record && <span title="Overall record" className="font-semibold text-fg/85">{team.record}</span>}
                  {team.venueRecord && <span className="today-venue-record" title={i === 0 ? 'Away record' : 'Home record'}>
                    {team.record && ' '}({team.venueRecord} {i === 0 ? 'away' : 'home'})
                  </span>}
                </span>
              )}
            </div>
            {hasScore && <span className="ml-auto shrink-0 tabular-nums">{team.score ?? '–'}</span>}
          </div>
        ))}
      </div>
      <div className="flex w-20 shrink-0 flex-col items-end justify-center border-l border-fg/10 pl-2 text-right">
        {live && <span className="mb-0.5 flex items-center gap-1 text-xs font-bold text-rank-good"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />Live</span>}
        <span className="text-xs font-semibold text-fg/80">{label}</span>
        {game.state === 'upcoming' && game.broadcast && <span className="mt-1"><BroadcastLogo broadcast={game.broadcast} /></span>}
      </div>
    </Link>
  );
}

function LeagueGames({ league, date }) {
  const { sport, games } = league;
  const twoColumns = games.length > 1;
  const [expanded, setExpanded] = useState(false);
  const module = getSportModule(sport);
  const title = sport === 'ncaab' ? "Men’s college basketball" : module.name;
  const sorted = [...games].sort((a, b) => order[a.state] - order[b.state] || Date.parse(a.date) - Date.parse(b.date));
  const shown = expanded ? sorted : sorted.slice(0, 4);
  return (
    <section aria-label={title}>
      <div className="mb-2.5 flex items-center gap-2">
        <img src={module.logo} alt="" className="h-6 w-6 object-contain" />
        <h2 className="font-display text-xl font-semibold">{title}</h2>
        <span className="ml-1 text-sm text-fg/60">{games.length} {games.length === 1 ? 'game' : 'games'}</span>
        <Link to={sportUrl(sport, date)} aria-label={`Full ${title} schedule`}
          className="ml-auto flex items-center gap-1 rounded py-2 text-sm font-semibold text-fg/70 hover:text-fg">
          Schedule <ChevronRight aria-hidden="true" size={15} />
        </Link>
      </div>
      <div className={`grid gap-2 ${twoColumns ? 'sm:grid-cols-2' : ''}`}>
        {shown.map(game => <Matchup key={game.id} game={game} sport={sport} date={date} twoColumns={twoColumns} />)}
      </div>
      {games.length > 4 && <button onClick={() => setExpanded(!expanded)} aria-expanded={expanded}
        className="mt-1 rounded px-1 py-2 text-sm font-semibold text-fg/70 hover:text-fg">
        {expanded ? 'Show fewer games' : `Show all ${games.length} games`}
      </button>}
    </section>
  );
}

export default function TodaySchedule() {
  const { board, retry } = useTodaySchedule();
  const { date, leagues, error } = board;
  const day = new Date(date + 'T12:00:00');
  const active = (leagues || []).filter(l => l.games?.length);
  const liveCount = l => l.games.filter(game => game.state === 'live').length;
  const live = active.reduce((sum, l) => sum + liveCount(l), 0);
  active.sort((a, b) => Number(liveCount(b) > 0) - Number(liveCount(a) > 0));
  const offseason = (leagues || []).filter(l => l.offseason);
  const quiet = (leagues || []).filter(l => !l.games?.length && !l.offseason);
  const total = active.reduce((sum, l) => sum + l.games.length, 0);
  const zone = timeZone.formatToParts(day).find(part => part.type === 'timeZoneName')?.value;

  return (
    <>
      <header className="mb-5 border-b border-fg/10 pb-4">
        <p className="mb-1 text-sm font-semibold text-fg/65">{dateLabel.format(day)}</p>
        <h1 className="font-display text-3xl font-bold sm:text-4xl">Today’s games</h1>
        {leagues && <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg/65">
          {active.length > 0 && <span>{total} {total === 1 ? 'game' : 'games'} across {active.length} {active.length === 1 ? 'league' : 'leagues'}</span>}
          {live > 0 && <span className="font-semibold text-rank-good">{live} live now</span>}
          {active.length > 0 && <span>Times in {zone}</span>}
          {offseason.map(l => <Link key={l.sport} to={sportUrl(l.sport, date)}
            className="inline-flex items-center gap-1 rounded-md bg-fg/5 px-2 py-0.5 font-semibold hover:bg-fg/10">
            {getSportModule(l.sport).name} offseason <ChevronRight size={13} aria-hidden="true" />
          </Link>)}
        </div>}
      </header>
      {error ? (
        <div role="alert" className="glass-card rounded-xl p-5">
          <p>Today’s schedule couldn’t load.</p>
          <button onClick={retry} className="mt-2 font-semibold underline">Try again</button>
        </div>
      ) : !leagues ? <div role="status" className="py-8"><Loading text="Loading today’s games…" /></div> : (
        <div className="space-y-6">
          {!active.length && !quiet.some(l => l.unavailable) && <p className="font-semibold">No games scheduled today.</p>}
          {active.map(league => <LeagueGames key={date + league.sport} date={date} league={league} />)}
          {quiet.length > 0 && <section aria-label="Other leagues">
            <div className="divide-y divide-fg/10 rounded-xl border border-fg/10 px-3.5">
              {quiet.map(l => <div key={l.sport} className="flex items-center gap-3 text-sm">
                <Link to={sportUrl(l.sport, date)} className="flex flex-1 items-center gap-2 py-3.5">
                  <img src={getSportModule(l.sport).logo} alt="" className="h-5 w-5 object-contain" />
                  <span className="font-semibold">{getSportModule(l.sport).name}</span>
                  <span className="ml-auto text-fg/65">{l.unavailable ? 'Schedule unavailable' : 'No games today'}</span>
                  <ArrowRight size={14} className="text-fg/50" />
                </Link>
                {l.unavailable && <button onClick={retry} aria-label={'Retry ' + l.sport.toUpperCase()} className="py-2 underline">Retry</button>}
              </div>)}
            </div>
          </section>}
        </div>
      )}
    </>
  );
}
