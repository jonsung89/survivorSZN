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
    let cancelled = false;
    let busy = false;
    let timer;
    const load = async () => {
      if (cancelled || busy) return;
      clearTimeout(timer);
      busy = true;
      let delay = 30000;
      try {
        const { games } = await scheduleAPI.getScheduleByDate(sport, date);
        if (!Array.isArray(games)) throw new Error('Invalid schedule');
        if (cancelled) return;
        setState({ key, games });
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
        if (!cancelled) setState({ key, error: true });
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
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [sport, date, key, refresh]);

  return { games: state.key === key ? state.games || EMPTY : EMPTY, loading: state.key !== key,
    error: state.key === key && state.error, retry: () => setRefresh(n => n + 1) };
}
