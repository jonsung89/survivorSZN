import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronDown, ChevronLeft, ChevronRight, ExternalLink } from 'lucide-react';
import { scheduleAPI } from '../api';
import Loading from '../components/Loading';
import ScheduleMatchup from '../components/ScheduleMatchup';
import ScheduleGameDetails from '../components/ScheduleGameDetails';
import { getLocalDateStr } from '../utils/schedule-date';

const dayLabel = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const zone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' });
const minute = 60000;

function refreshDelay(games) {
  let wait = 15 * minute;
  for (const game of games) {
    if (game.state === 'live') return 30 * 1000;
    if (game.state === 'upcoming' && !game.timeTBA) {
      const untilStart = Date.parse(game.date) - Date.now();
      if (Number.isFinite(untilStart)) wait = Math.min(wait, Math.max(30000, untilStart));
    }
  }
  return wait;
}

function useFootballWeek(query) {
  const [snapshot, setSnapshot] = useState({});
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer;
    let busy = false;
    async function load() {
      if (busy || document.hidden || controller.signal.aborted) return;
      clearTimeout(timer);
      busy = true;
      let delay = 30000;
      try {
        const data = await scheduleAPI.getFootballWeek(query, controller.signal);
        if (controller.signal.aborted) return;
        const { season, currentSeason, periods } = data;
        setSnapshot({ query, data, calendar: { season, currentSeason, periods } });
        if (!data.delayed) delay = refreshDelay(data.games);
      } catch {
        if (!controller.signal.aborted) {
          setSnapshot(old => old.query === query && Date.now() - old.data?.updatedAt <= 15 * minute
            ? { ...old, data: { ...old.data, delayed: true } } : { query, calendar: old.calendar, error: true });
        }
      } finally {
        busy = false;
        if (!controller.signal.aborted) timer = setTimeout(load, delay);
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
  }, [query, revision]);
  // Opening a game can add an explicit season and week to the URL for sharing.
  // Keep the current card and its keyboard focus while the same week revalidates.
  const requested = new URLSearchParams(query);
  const sameWeek = snapshot.data && ['week', 'season', 'seasonType'].every(key =>
    requested.get(key) === String(snapshot.data[key]));
  const visible = snapshot.query === query || sameWeek ? snapshot : {};
  return { calendar: snapshot.calendar, ...visible, retry: () => setRevision(n => n + 1) };
}

export default function CollegeFootballSchedule() {
  const [params, setParams] = useSearchParams();
  const query = new URLSearchParams();
  for (const key of ['season','seasonType','week']) if (params.has(key)) query.set(key, params.get(key));
  const { data, calendar, error, retry } = useFootballWeek(query.toString());
  const gameId = params.get('game');
  const selectedGame = useRef(null);
  const selectedIsVisible = Boolean(data?.games.some(g => String(g.id) === gameId));
  useEffect(() => {
    if (selectedIsVisible) selectedGame.current?.scrollIntoView({ block: 'nearest' });
  }, [gameId, selectedIsVisible]);

  function select(season, period, game) {
    const next = new URLSearchParams({ sport: 'ncaaf', season: String(season) });
    if (period) {
      next.set('seasonType', period.seasonType);
      next.set('week', period.week);
    }
    if (game) next.set('game', game);
    setParams(next);
  }

  // Keep the controls mounted during navigation. Only show weeks from the selected season.
  const season = data?.season ?? (query.has('season') ? Number(query.get('season')) : calendar?.currentSeason);
  const periods = calendar && calendar.season === season ? calendar.periods : [];
  const week = data?.week ?? (query.has('week') ? Number(query.get('week')) : null);
  const seasonType = data?.seasonType ?? Number(query.get('seasonType'));
  const index = periods.findIndex(p => p.week === week && p.seasonType === seasonType);
  const period = periods[index];
  const days = new Map();
  for (const game of [...(data?.games || [])].sort((a,b) => Date.parse(a.date) - Date.parse(b.date))) {
    const at = new Date(game.date);
    const date = Number.isFinite(at.getTime()) ? getLocalDateStr(at) : 'TBD';
    if (!days.has(date)) days.set(date, []);
    days.get(date).push(game);
  }
  const firstKickoff = Date.parse(data?.games[0]?.date);
  const timezone = zone.formatToParts(Number.isFinite(firstKickoff) ? firstKickoff : Date.now()).find(p => p.type === 'timeZoneName')?.value;
  const weekArrow = 'flex w-11 shrink-0 items-center justify-center hover:bg-fg/5 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 aria-disabled:cursor-default aria-disabled:opacity-30';

  return (
    <section aria-labelledby="college-football-heading">
      <header className="mb-4 flex flex-wrap items-center justify-between gap-x-5 gap-y-3 border-b border-fg/10 pb-4">
        <div>
          <h1 id="college-football-heading" className="font-display text-3xl font-bold sm:text-4xl">College football</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-fg/65">
            {calendar && <label className="relative inline-flex items-center rounded-md text-fg/80 hover:text-fg focus-within:outline focus-within:outline-2">
              <select aria-label="College football season" value={season}
                className="min-h-8 cursor-pointer appearance-none rounded-md bg-transparent pr-5 font-semibold focus:outline-none"
                onChange={e => select(Number(e.target.value))}>
                {Array.from({ length: 6 }, (_, i) => calendar.currentSeason - i).map(year =>
                  <option key={year} value={year} className="bg-surface text-fg">{year} season</option>)}
              </select>
              <ChevronDown aria-hidden="true" size={13} className="pointer-events-none absolute right-0.5" />
            </label>}
            <span>FBS schedule{timezone && ` · Times in ${timezone}`}</span>
          </div>
        </div>
        {calendar && <div role="group" aria-label="Week navigation"
          className="flex min-h-14 w-full max-w-full overflow-hidden rounded-xl border border-fg/15 bg-surface sm:w-60">
          <button type="button" aria-label="Previous week" aria-disabled={index <= 0} className={weekArrow}
            onClick={() => { if (index > 0) select(season, periods[index - 1]); }}><ChevronLeft aria-hidden="true" size={18} /></button>
          <div className="relative flex min-w-0 flex-1 items-center justify-center border-x border-fg/10 px-1.5 py-1.5 text-center focus-within:outline focus-within:outline-2 focus-within:-outline-offset-2">
            <div aria-hidden="true" className="pointer-events-none">
              <div className="flex items-center justify-center gap-1 text-[15px] font-bold leading-tight">
                {period?.label ?? (data || error ? 'Choose week' : 'Loading weeks…')}<ChevronDown size={14} />
              </div>
              {period?.detail && <div className="mt-0.5 text-xs font-medium leading-tight text-fg/65">{period.detail}</div>}
            </div>
            <select aria-label="College football week" value={index} disabled={!periods.length}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              onChange={e => select(season, periods[Number(e.target.value)])}>
              {index < 0 && <option value={-1} disabled>Choose week</option>}
              {[2,3].map(type => <optgroup key={type} label={type === 2 ? 'Regular season' : 'Postseason'}>
                {periods.map((p,i) => p.seasonType === type && <option key={p.week} value={i}>
                  {p.label}{p.detail && ` (${p.detail})`}
                </option>)}
              </optgroup>)}
            </select>
          </div>
          <button type="button" aria-label="Next week" aria-disabled={index < 0 || index >= periods.length - 1} className={weekArrow}
            onClick={() => { if (index >= 0 && index < periods.length - 1) select(season, periods[index + 1]); }}><ChevronRight aria-hidden="true" size={18} /></button>
        </div>}
      </header>
      {error ? <div role="alert" className="glass-card rounded-xl p-5">
        <p>This college football schedule couldn’t load.</p>
        <button onClick={retry} className="mt-2 font-semibold underline">Try again</button>
        {query.size > 0 && <Link to="/schedule?sport=ncaaf" className="ml-4 underline">Current schedule</Link>}
      </div> : !data ? <div role="status" className="py-8"><Loading text="Loading college football…" /></div> : (
        <div className="space-y-5">
          {data.delayed && <p role="status" className="text-sm text-amber-600 dark:text-amber-400">Scores may be delayed</p>}
          {data.isOffseason && <p className="text-sm text-fg/70">College football is in the offseason.</p>}
          {!days.size && <p className="glass-card rounded-xl p-5">No FBS games scheduled for {period?.label || 'this week'}.</p>}
          {[...days].map(([date, games]) => <section key={date} aria-label={date}>
            <h2 className="mb-2 text-sm font-semibold text-fg/70">{date === 'TBD' ? 'Date TBD' : dayLabel.format(new Date(date + 'T12:00:00'))}</h2>
            <div className={`grid items-start gap-2 ${games.length > 1 ? 'sm:grid-cols-2' : ''}`}>
              {games.map(game => {
                const expanded = gameId === String(game.id);
                return <div key={game.id} ref={expanded ? selectedGame : undefined} className={`min-w-0 scroll-mt-20 ${expanded && games.length > 1 ? 'sm:col-span-2' : ''}`}>
                  <ScheduleMatchup game={game} date={date} delayed={data.delayed} twoColumns={games.length > 1 && !expanded}
                    onSelect={() => select(data.season, period, expanded ? null : game.id)} expanded={expanded}>
                    {expanded && <>
                      <ScheduleGameDetails sport="ncaaf" game={game} delayed={data.delayed} />
                      <a href={`https://www.espn.com/college-football/game/_/gameId/${encodeURIComponent(game.id)}`}
                        target="_blank" rel="noopener noreferrer" className="matchup-footer-link">
                        Game details on ESPN <ExternalLink size={13} aria-hidden="true" />
                      </a>
                    </>}
                  </ScheduleMatchup>
                </div>;
              })}
            </div>
          </section>)}
        </div>
      )}
    </section>
  );
}
