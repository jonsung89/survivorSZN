import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

export const FIRST_NFL_SCHEDULE_SEASON = 2020;

const phases = [
  { id: 1, name: 'Preseason' },
  { id: 2, name: 'Regular season' },
  { id: 3, name: 'Playoffs' },
];

function InlineSelect({ label, value, onChange, children }) {
  return (
    <label className="nfl-inline-select">
      <select aria-label={label} value={value} onChange={e => onChange(Number(e.target.value))}>{children}</select>
      <ChevronDown size={13} aria-hidden="true" />
    </label>
  );
}

export default function NFLWeekNavigation({ season, week, seasonType, current, periods, onSelect }) {
  const sameSeason = season === current.season;
  const currentPhase = sameSeason && seasonType === current.seasonType;
  const postseason = seasonType === 3;
  const isCurrent = currentPhase && (postseason || week === current.week);
  const offseason = current.isSeasonOver || current.displayName === 'Offseason';
  const years = Array.from({ length: current.season - FIRST_NFL_SCHEDULE_SEASON + 1 }, (_, i) => current.season - i);
  const available = periods.filter(p => p.seasonType === seasonType);
  // The previous API returned games only. Keep navigation usable until a calendar is available.
  const weeks = available.length ? available : Array.from({ length: seasonType === 1 ? 5 : 18 }, (_, i) => ({
    week: i + 1, label: 'Week ' + (i + 1), dates: '',
  }));
  const index = weeks.findIndex(p => p.week === week);
  const selected = weeks[index];
  const goToCurrent = () => onSelect(current.season, current.seasonType, current.week);

  return (
    <header className="nfl-schedule-header" aria-labelledby="nfl-schedule-title">
      <div>
        <h1 id="nfl-schedule-title" className="font-display text-3xl sm:text-4xl font-bold">NFL schedule</h1>
        <div className="nfl-season-controls">
          <InlineSelect label="NFL season" value={season} onChange={year =>
            year === current.season ? goToCurrent() : onSelect(year, 2, 1)}>
            {years.map(year => <option key={year} value={year}>{year} season</option>)}
          </InlineSelect>
          <InlineSelect label="Season phase" value={seasonType} onChange={type => {
            const first = periods.find(p => p.seasonType === type);
            onSelect(season, type, sameSeason && type === current.seasonType ? current.week : first?.week ?? 1);
          }}>
            {phases.filter(phase => phase.id !== 1 || seasonType === 1 || periods.some(p => p.seasonType === 1))
              .map(phase => <option key={phase.id} value={phase.id}>{phase.name}</option>)}
          </InlineSelect>
        </div>
      </div>
      <div className="nfl-week-controls">
        {!postseason && (
          <div className="nfl-week-stepper" role="group" aria-label="Week navigation">
            <button type="button" aria-label="Previous week" disabled={index <= 0}
              onClick={() => onSelect(season, seasonType, weeks[index - 1].week)}><ChevronLeft size={18} /></button>
            <label>
              <span className="nfl-week-title" aria-hidden="true">{selected?.label || 'Week ' + week}<ChevronDown size={14} /></span>
              <span className="nfl-week-dates" aria-hidden="true">
                {isCurrent && !offseason && 'This week'}{isCurrent && !offseason && selected?.dates && ' · '}{selected?.dates}
              </span>
              <select aria-label="NFL week" value={week} onChange={e => onSelect(season, seasonType, Number(e.target.value))}>
                {weeks.map(p => <option key={p.week} value={p.week}>
                  {p.label}{p.dates && ' · ' + p.dates}{currentPhase && p.week === current.week && !offseason && ' (this week)'}
                </option>)}
              </select>
            </label>
            <button type="button" aria-label="Next week" disabled={index < 0 || index >= weeks.length - 1}
              onClick={() => onSelect(season, seasonType, weeks[index + 1].week)}><ChevronRight size={18} /></button>
          </div>
        )}
        {!isCurrent && <button type="button" className="nfl-back-current" onClick={goToCurrent}>
          {offseason ? 'Latest schedule' : current.seasonType === 3 ? 'Current playoffs' : 'Back to this week'}
        </button>}
      </div>
    </header>
  );
}
