import { useCallback, useEffect, useRef, useState } from 'react';
import { nflAPI, scheduleAPI } from '../api';

// The full card and the tournament dialog have different Gamecast controls, but
// share one request per open matchup and never cache an unsuccessful response.
export default function useExpandedGameDetails(sport, id, phase, pollMs) {
  const key = id && [sport, id, phase].join('/');
  const cache = useRef(new Map());
  const reader = useRef(null);
  const [result, setResult] = useState(null);
  const refresh = useCallback(options => reader.current?.(options) ?? Promise.resolve(null), []);

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    let pending;
    let timer;
    let lastSuccess = cache.current.get(key);
    const fresh = lastSuccess && Date.now() - lastSuccess.time < 15 * 60_000;
    if (!fresh) lastSuccess = null;
    setResult({ key, data: lastSuccess?.data, loading: !lastSuccess });
    function read({ live = phase === 'live' } = {}) {
      if (pending) return pending;
      if (controller.signal.aborted) return Promise.resolve(null);
      clearTimeout(timer);
      const options = { live, final: phase === 'final', signal: controller.signal };
      const request = sport === 'nfl' ? nflAPI.getGameDetails(id, options) : scheduleAPI.getGameDetails(sport, id, options);
      let next = pollMs;
      pending = request.then(data => {
        if (controller.signal.aborted) return null;
        lastSuccess = { data, time: Date.now() };
        cache.current.delete(key);
        if (cache.current.size >= 32) cache.current.delete(cache.current.keys().next().value);
        cache.current.set(key, lastSuccess);
        setResult({ key, data });
        return data;
      }).catch(() => {
        if (!controller.signal.aborted) {
          if (lastSuccess && Date.now() - lastSuccess.time >= 15 * 60_000) lastSuccess = null;
          if (lastSuccess) cache.current.set(key, { ...lastSuccess, retry: true });
          setResult({ key, data: lastSuccess?.data, error: true });
          next = pollMs || 30_000;
        }
        return null;
      }).finally(() => {
        pending = null;
        if (!controller.signal.aborted && next) timer = setTimeout(resume, next);
      });
      return pending;
    }
    function resume() {
      if (!document.hidden) read();
    }
    reader.current = read;
    if (!lastSuccess || lastSuccess.retry || phase !== 'final') read();
    document.addEventListener('visibilitychange', resume);
    return () => {
      controller.abort();
      clearTimeout(timer);
      reader.current = null;
      document.removeEventListener('visibilitychange', resume);
    };
  }, [key, sport, id, phase, pollMs]);

  return { ...(key && result?.key === key ? result : { loading: !!key }), refresh };
}
