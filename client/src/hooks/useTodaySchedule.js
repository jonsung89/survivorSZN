import { useEffect, useRef, useState } from 'react';
import { scheduleAPI } from '../api';
import { getLocalDateStr } from '../utils/schedule-date';
import { orderScheduleTabs, SPORT_TABS } from '../utils/schedule-tabs';

function untilMidnight(now) {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return Math.max(1, midnight.getTime() - now);
}

function nextRefresh(leagues) {
  const now = Date.now();
  let wait = 15 * 60000;
  for (const league of leagues) {
    if (league.unavailable || league.delayed) wait = 30000;
    for (const game of league.games || []) {
      if (game.state === 'live') wait = 30000;
      if (game.state === 'upcoming' && !game.timeTBA) {
        const untilStart = Date.parse(game.date) - now;
        if (Number.isFinite(untilStart)) wait = Math.min(wait, Math.max(30000, untilStart));
      }
    }
  }
  return Math.min(wait, untilMidnight(now));
}

export default function useTodaySchedule(followScores) {
  const [tabs, setTabs] = useState(SPORT_TABS);
  const rankedDate = useRef(null);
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
      // Sport pages only need the daily order. Their own schedules handle live updates.
      if (!followScores && rankedDate.current === date) {
        busy = false;
        timer = setTimeout(load, untilMidnight(Date.now()));
        return;
      }
      function retainLeague(old, league) {
        const previous = old.date === date && old.leagues?.find(l => l.sport === league.sport);
        return league.unavailable && previous?.games && Date.now() - previous.updatedAt <= 15 * 60000
          ? { ...previous, delayed: true } : league;
      }
      setBoard(old => old.date === date ? old : { date });
      let wait = 30000;
      try {
        const data = await scheduleAPI.getOverview(date, controller.signal);
        if (data.date !== date || !Array.isArray(data.leagues)) throw new Error('Invalid schedule');
        if (controller.signal.aborted) return;
        if (date !== getLocalDateStr()) {
          wait = 0;
          return;
        }
        if (rankedDate.current !== date) {
          rankedDate.current = date;
          setTabs(orderScheduleTabs(data.leagues));
        }
        setBoard(old => ({ date, leagues: data.leagues.map(l => retainLeague(old, l)) }));
        wait = followScores ? nextRefresh(data.leagues) : untilMidnight(Date.now());
      } catch {
        if (!controller.signal.aborted) setBoard(old => {
          const leagues = old.date === date && old.leagues?.map(l => retainLeague(old, { sport: l.sport, unavailable: true }));
          return leagues && leagues.some(l => l.delayed) ? { date, leagues } : { date, error: true };
        });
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
  }, [revision, followScores]);
  return { board, tabs, retry: () => setRevision(n => n + 1) };
}
