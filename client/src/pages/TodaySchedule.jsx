import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowRight, ChevronRight } from 'lucide-react';
import Loading from '../components/Loading';
import ScheduleMatchup from '../components/ScheduleMatchup';
import ScheduleGameDetails from '../components/ScheduleGameDetails';
import { getSportModule } from '../sports';

const dateLabel = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const timeZone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' });
const order = { live: 0, upcoming: 1, final: 2, other: 3 };

function sportUrl(sport, date, game) {
  const params = new URLSearchParams({ sport });
  if (sport !== 'nfl' && sport !== 'ncaaf') params.set('date', date);
  else if (game?.week != null) {
    params.set('week', game.week);
    if (game.season) params.set('season', game.season);
    if (game.seasonType) params.set('seasonType', game.seasonType);
  }
  if (game) params.set('game', game.id);
  return '/schedule?' + params;
}

function LeagueGames({ league, date, selected, onSelect }) {
  const { sport, games } = league;
  const twoColumns = games.length > 1;
  const [showAll, setShowAll] = useState(false);
  const module = getSportModule(sport);
  const title = sport === 'ncaab' ? "Men’s college basketball" : sport === 'ncaaf' ? 'College football' : module.name;
  const sorted = [...games].sort((a, b) => order[a.state] - order[b.state] || Date.parse(a.date) - Date.parse(b.date));
  // Keep an open game on screen when live scores reorder a long slate.
  const shown = showAll ? sorted : sorted.filter((game, index) => index < 4 || selected === sport + '-' + game.id);
  return (
    <section aria-label={title}>
      <div className="mb-2.5 flex items-center gap-2">
        <img src={module.logo} alt="" className="h-6 w-6 object-contain" />
        <h2 className="font-display text-xl font-semibold">{title}</h2>
        <span className="ml-1 text-sm text-fg/60">{games.length} {games.length === 1 ? 'game' : 'games'}</span>
        {league.delayed && <span className="text-xs text-amber-600 dark:text-amber-400">Updates delayed</span>}
        <Link to={sportUrl(sport, date)} aria-label={`Full ${title} schedule`}
          className="ml-auto flex items-center gap-1 rounded py-2 text-sm font-semibold text-fg/70 hover:text-fg">
          Schedule <ChevronRight aria-hidden="true" size={15} />
        </Link>
      </div>
      <div className={`grid items-start gap-2 ${twoColumns ? 'sm:grid-cols-2' : ''}`}>
        {shown.map(game => {
          const key = sport + '-' + game.id;
          const open = selected === key;
          return <div key={game.id} className={`min-w-0 ${open && twoColumns ? 'sm:col-span-2' : ''}`}>
            <ScheduleMatchup game={game} date={date} twoColumns={twoColumns && !open} delayed={league.delayed}
              onSelect={() => onSelect(open ? null : key)} expanded={open}>
              {open && <>
                <ScheduleGameDetails sport={sport} game={game} delayed={league.delayed} />
                <Link to={sportUrl(sport, date, game)} className="matchup-footer-link">
                  Open full matchup <ArrowRight size={14} aria-hidden="true" />
                </Link>
              </>}
            </ScheduleMatchup>
          </div>;
        })}
      </div>
      {games.length > 4 && <button onClick={() => {
        if (showAll && sorted.slice(4).some(game => selected === sport + '-' + game.id)) onSelect(null);
        setShowAll(!showAll);
      }} aria-expanded={showAll}
        className="mt-1 rounded px-1 py-2 text-sm font-semibold text-fg/70 hover:text-fg">
        {showAll ? 'Show fewer games' : `Show all ${games.length} games`}
      </button>}
    </section>
  );
}

export default function TodaySchedule({ board, retry, tabs }) {
  const { date, leagues, error } = board;
  const [params, setParams] = useSearchParams();
  const selected = params.get('matchup');
  function selectMatchup(key) {
    const next = new URLSearchParams(params);
    if (key) next.set('matchup', key);
    else next.delete('matchup');
    setParams(next, { replace: true, preventScrollReset: true });
  }
  const day = new Date(date + 'T12:00:00');
  const orderedLeagues = tabs.map(tab => leagues?.find(l => l.sport === tab.id)).filter(Boolean);
  const active = orderedLeagues.filter(l => l.games?.length);
  const liveCount = l => l.delayed ? 0 : l.games.filter(game => game.state === 'live').length;
  const live = active.reduce((sum, l) => sum + liveCount(l), 0);
  active.sort((a, b) => Number(liveCount(b) > 0) - Number(liveCount(a) > 0));
  const quiet = orderedLeagues.filter(l => !l.games?.length && (!l.offseason || l.delayed));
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
        </div>}
      </header>
      {error ? (
        <div role="alert" className="glass-card rounded-xl p-5">
          <p>Today’s schedule couldn’t load.</p>
          <button onClick={retry} className="mt-2 font-semibold underline">Try again</button>
        </div>
      ) : !leagues ? <div role="status" className="py-8"><Loading text="Loading today’s games…" /></div> : (
        <div className="space-y-6">
          {!active.length && !quiet.some(l => l.unavailable || l.delayed) && <p className="font-semibold">No games scheduled today.</p>}
          {active.map(league => <LeagueGames key={date + league.sport} date={date} league={league} selected={selected} onSelect={selectMatchup} />)}
          {quiet.length > 0 && <section aria-label="Other leagues">
            <div className="divide-y divide-fg/10 rounded-xl border border-fg/10 px-3.5">
              {quiet.map(l => <div key={l.sport} className="flex items-center gap-3 text-sm">
                <Link to={sportUrl(l.sport, date)} className="flex flex-1 items-center gap-2 py-3.5">
                  <img src={getSportModule(l.sport).logo} alt="" className="h-5 w-5 object-contain" />
                  <span className="font-semibold">{getSportModule(l.sport).name}</span>
                  <span className="ml-auto text-fg/65">{l.unavailable ? 'Schedule unavailable' : l.delayed ? 'Updates delayed' : 'No games today'}</span>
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
