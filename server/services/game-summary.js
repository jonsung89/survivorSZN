function teamColor(value) {
  if (typeof value !== 'string' || !/^#?[0-9a-f]{6}$/i.test(value)) return null;
  return '#' + value.replace('#', '').toLowerCase();
}

function teamSummary(side, sport, showVenue) {
  const team = side?.team;
  const score = side?.score;
  const records = Array.isArray(side?.records) ? side.records : [];
  const recordFor = (...types) => records.find(record =>
    [record?.type, record?.name].some(label => types.includes(label?.toLowerCase()))
  )?.summary || null;
  const rank = (sport === 'ncaab' || sport === 'ncaaf') ? Number(side?.curatedRank?.current) : null;
  return {
    name: team?.displayName || team?.shortDisplayName || team?.abbreviation || 'TBD',
    shortName: typeof team?.shortDisplayName === 'string' && team.shortDisplayName.trim() || null,
    color: teamColor(team?.color),
    alternateColor: teamColor(team?.alternateColor),
    logo: team?.logo || null,
    abbreviation: team?.abbreviation || '',
    record: recordFor('total', 'overall'),
    venueRecord: showVenue ? (side?.homeAway === 'home' ? recordFor('home', 'homerecord') : recordFor('road', 'away', 'awayrecord')) : null,
    rank: Number.isInteger(rank) && rank >= 1 && rank <= 25 ? rank : null,
    score: typeof score === 'object' ? score?.displayValue ?? score?.value ?? null : score ?? null,
    winner: side?.winner === true,
  };
}

function periodScores(competitors = [], sport) {
  const scoresFor = side => {
    const team = competitors.find(c => c.homeAway === side);
    if (!team) return null;
    const points = value => value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value);
    return {
      team: { abbreviation: team.team?.abbreviation, logo: team.team?.logo },
      scores: (team.linescores || []).map(score => {
        const value = score?.displayValue ?? score?.value;
        return sport === 'mlb' && String(value).toUpperCase() === 'X' ? 'X' : points(value);
      }),
      total: points(team.score),
    };
  };
  const away = scoresFor('away');
  const home = scoresFor('home');
  return away && home && (away.scores.some(v => v != null) || home.scores.some(v => v != null)) ? { away, home } : null;
}

function gameSummary(event, sport) {
  const competition = event.competitions?.[0];
  const teams = competition?.competitors || [];
  const status = competition?.status?.type || event.status?.type || {};
  const broadcasts = competition?.broadcasts || [];
  const featuredBroadcast = broadcasts.find(b => b.market === 'national') || broadcasts[0];
  const interrupted = /POSTPONED|CANCELED|CANCELLED|SUSPENDED|DELAYED|ABANDONED/.test(status.name);
  let state = 'other';
  if (!interrupted) {
    if (status.completed || status.name === 'STATUS_FINAL') state = 'final';
    else if (status.state === 'in') state = 'live';
    else if (status.name === 'STATUS_SCHEDULED' || status.state === 'pre') state = 'upcoming';
  }
  return {
    id: event.id, date: event.date, week: event.week?.number, season: event.season?.year, seasonType: event.season?.type, state,
    linescores: periodScores(teams, sport),
    timeTBA: competition?.timeValid === false || event.timeValid === false,
    detail: status.shortDetail || status.description || '',
    broadcast: featuredBroadcast?.names?.[0] || '',
    venue: competition?.venue?.fullName || '',
    note: competition?.notes?.find(note => note?.headline)?.headline || '',
    neutralSite: competition?.neutralSite === true,
    away: teamSummary(teams.find(t => t.homeAway === 'away'), sport, competition?.neutralSite === false),
    home: teamSummary(teams.find(t => t.homeAway === 'home'), sport, competition?.neutralSite === false),
  };
}

module.exports = { gameSummary, periodScores };
