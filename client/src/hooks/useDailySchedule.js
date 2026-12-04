import { useEffect, useState } from 'react';
import { scheduleAPI } from '../api';

const EMPTY = [];
const MINUTE = 60000;

export default function useDailySchedule(sport, date) {
  const [refresh, setRefresh] = useState(0);
  const [state, setState] = useState({});
  const key = sport + '/' + date;

  useEffect(() => {
    if (!sport) return;
    const controller = new AbortController();
    let cancelled = false;
    let busy = false;
    let timer;
    const load = async () => {
      if (cancelled || busy || document.hidden) return;
      clearTimeout(timer);
      busy = true;
      let delay = 30000;
      try {
        const { games, delayed, updatedAt } = await scheduleAPI.getScheduleByDate(sport, date, { allowStale: true, signal: controller.signal });
        if (!Array.isArray(games)) throw new Error('Invalid schedule');
        if (cancelled) return;
        setState(old => ({ key, games: delayed && old.key === key && old.updatedAt === updatedAt ? old.games : games,
          delayed, updatedAt: updatedAt ?? Date.now() }));
        if (delayed) return;
        // Recheck starts and live games promptly, with a bounded timer even months ahead.
        delay = games.reduce((wait, game) => {
          if (game.completed) return wait;
          if (game.status === 'STATUS_SCHEDULED') {
            const untilStart = Date.parse(game.date) - Date.now();
            return Number.isFinite(untilStart) ? Math.min(wait, Math.max(30000, untilStart)) : wait;
          }
          return game.status === 'STATUS_POSTPONED' ? wait : Math.min(wait, 30000);
        }, 15 * MINUTE);
      } catch {
        if (!cancelled) setState(old => old.key === key && old.games && Date.now() - old.updatedAt <= 15 * MINUTE
          ? { ...old, delayed: true } : { key, error: true });
      } finally {
        busy = false;
        if (!cancelled) timer = setTimeout(load, delay);
      }
    };
    const resume = () => { if (!document.hidden) load(); };
    load();
    document.addEventListener('visibilitychange', resume);
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [sport, date, key, refresh]);

  return { games: state.key === key ? state.games || EMPTY : EMPTY, loading: state.key !== key,
    delayed: state.key === key && state.delayed, error: state.key === key && state.error, retry: () => setRefresh(n => n + 1) };
}
