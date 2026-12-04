import { useEffect, useState } from 'react';
import { nflAPI, scheduleAPI } from '../api';

export default function useTeamInfo(sport, teamId, externalData, externalLoading) {
  const key = sport + '/' + teamId;
  const [result, setResult] = useState({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!teamId || externalData || externalLoading) return;
    const controller = new AbortController();
    const fetchTeam = sport === 'nfl' ? nflAPI.getTeamInfo(teamId, controller.signal)
      : scheduleAPI.getTeamInfo(sport, teamId, controller.signal);
    fetchTeam.then(data => {
      if (controller.signal.aborted) return;
      setResult(previous => {
        const unavailable = data.unavailableSections || [];
        const merged = { ...data };
        const known = ['stats', 'news', 'schedule'].filter(section => {
          if (!unavailable.includes(section)) return true;
          if (previous.key !== key || !previous.known?.includes(section)) return false;
          merged[section] = previous.data[section];
          return true;
        });
        return { key, data: merged, known, unavailable };
      });
    }).catch(() => {
      if (!controller.signal.aborted) setResult(previous => ({ ...(previous.key === key ? previous : {}), key, error: true }));
    });
    return () => controller.abort();
  }, [key, sport, teamId, externalData, externalLoading, attempt]);
  const current = key === result.key ? result : {};
  return {
    data: externalData || current.data, loading: externalLoading ?? (!externalData && !current.data && !current.error),
    unavailable: tab => current.error || (externalData?.unavailableSections || current.unavailable || []).includes(tab),
    hasContent: tab => externalData ? !externalData.unavailableSections?.includes(tab) : current.known?.includes(tab),
    retry: () => setAttempt(n => n + 1)
  };
}
