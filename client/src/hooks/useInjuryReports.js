import { useEffect, useState } from 'react';
import { nflAPI } from '../api';

export default function useInjuryReports(teamIds) {
  const key = [...new Set(teamIds.filter(Boolean).map(String))].sort().join(',');
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({});
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const ids = key.split(',');
    function update(incoming) {
      if (controller.signal.aborted) return;
      setResult(previous => {
        const reports = previous.key === key ? { ...previous.reports } : {};
        const unavailableTeamIds = ids.filter(id => !Array.isArray(incoming[id]) || incoming.unavailableTeamIds?.includes(id));
        for (const id of ids) {
          if (Array.isArray(incoming[id])) reports[id] = incoming[id];
        }
        return { key, reports, unavailableTeamIds };
      });
    }
    nflAPI.getInjuriesForTeams(ids, controller.signal).then(update).catch(() => update({}));
    return () => controller.abort();
  }, [key, attempt]);
  const current = key && result.key === key ? result : {};
  return { reports: current.reports || {}, unavailable: current.unavailableTeamIds || [], retry: () => setAttempt(n => n + 1) };
}
