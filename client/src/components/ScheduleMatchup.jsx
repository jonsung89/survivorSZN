import { useId, useState } from 'react';
import { ChevronDown, MapPin } from 'lucide-react';
import BroadcastLogo from './BroadcastLogo';
import { useThemedLogo } from '../utils/logo';
import { getLocalDateStr } from '../utils/schedule-date';
import './ScheduleMatchup.css';

const timeLabel = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });

function TeamLogo({ team, large = false }) {
  const themedLogo = useThemedLogo();
  const [failed, setFailed] = useState([]);
  const url = [themedLogo(team.logo), team.logo].find(src => src && !failed.includes(src));
  return <span className={large ? 'matchup-team-logo' : 'flex h-6 w-6 shrink-0 items-center justify-center'}>
    {url
      ? <img src={url} alt="" loading={large ? 'eager' : 'lazy'} onError={() => setFailed(old => [...old, url])}
          className="h-full w-full object-contain" />
      : <span aria-hidden="true" className={large ? 'font-display text-base font-semibold' : 'text-[9px] font-bold text-fg/55'}>{team.abbreviation}</span>}
  </span>;
}

function ScoreboardTeam({ team, side }) {
  return <span className={'matchup-team matchup-team-' + side}>
    <TeamLogo team={team} large />
    <span className="min-w-0">
      <span className="matchup-team-name">
        {team.rank && <span className="mr-1 align-middle font-body text-xs font-semibold text-fg/65">#{team.rank}</span>}
        <span className={team.shortName ? 'matchup-full-name' : undefined}>{team.name}</span>
        {team.shortName && <span className="matchup-short-name">{team.shortName}</span>}
      </span>
      {(team.record || team.venueRecord) && <span className="matchup-record">
        {team.record && <strong title="Overall record" className="font-semibold">{team.record}</strong>}
        {team.venueRecord && <span className="matchup-record-split">({team.venueRecord} {side})</span>}
      </span>}
    </span>
  </span>;
}

function Scoreboard({ game, label, delayed }) {
  const scored = game.state === 'live' || game.state === 'final';
  const showLive = game.state === 'live' && !delayed;
  return <span className="matchup-scoreboard">
    <span className="matchup-context">
      <span className="min-w-0 text-left">
        {game.note && <span className="block text-sm font-semibold leading-tight">{game.note}</span>}
        {game.venue && <span className="inline-flex items-center gap-1 text-xs text-fg/65">
          <MapPin size={12} aria-hidden="true" className="shrink-0" />
          {game.venue}{game.neutralSite && ' (neutral site)'}
        </span>}
      </span>
      <span className="matchup-collapse"><ChevronDown aria-hidden="true" size={16} className="rotate-180" /></span>
    </span>
    <span className="matchup-scoreline">
      <ScoreboardTeam team={game.away} side="away" />
      <span className="matchup-status">
        {scored && <span className="matchup-score">
          <span className={game.home.winner ? 'text-fg/55' : ''}>{game.away.score ?? '–'}</span>
          <span className="px-1 text-base font-normal text-fg/40">–</span>
          <span className={game.away.winner ? 'text-fg/55' : ''}>{game.home.score ?? '–'}</span>
        </span>}
        {showLive && <span className="inline-flex items-center gap-1 text-xs font-bold text-rank-good">
          <span className="h-1.5 w-1.5 rounded-full bg-current" />Live
        </span>}
        <span className={scored ? 'text-xs font-semibold text-fg/70' : 'matchup-start-time'}>{label}</span>
        {(game.state === 'upcoming' || game.state === 'live') && game.broadcast && <span className="mt-1"><BroadcastLogo broadcast={game.broadcast} /></span>}
      </span>
      <ScoreboardTeam team={game.home} side="home" />
    </span>
  </span>;
}

export default function ScheduleMatchup({ game, date, twoColumns, delayed, onSelect, expanded, children }) {
  const panelId = useId();
  const live = game.state === 'live';
  const hasScore = live || game.state === 'final';
  let label = game.detail || 'Status pending';
  if (game.state === 'upcoming') {
    const start = new Date(game.date);
    label = 'Time TBD';
    if (!game.timeTBA && Number.isFinite(start.getTime())) {
      const weekday = getLocalDateStr(start) === date ? '' : start.toLocaleDateString('en-US', { weekday: 'short' }) + ' ';
      label = weekday + timeLabel.format(start);
    }
  }
  const teamLabel = (team, venue) => [
    team.rank && `number ${team.rank}`,
    team.name,
    hasScore && team.score != null && String(team.score),
    team.record && `overall record ${team.record}`,
    team.venueRecord && `${venue} record ${team.venueRecord}`,
  ].filter(Boolean).join(' ');
  return (
    <div style={expanded ? {
      '--away-primary': game.away.color || game.away.alternateColor || '#62748b',
      '--home-primary': game.home.color || game.home.alternateColor || '#8a71bb',
    } : undefined} className={`min-w-0 rounded-xl border bg-surface ${expanded ? 'matchup-open border-fg/20 shadow-sm' : 'border-fg/10 hover:border-fg/30'}`}>
      <button type="button" onClick={onSelect} aria-expanded={expanded} aria-controls={expanded ? panelId : undefined} aria-label={`${teamLabel(game.away, 'away')} at ${teamLabel(game.home, 'home')}, ${live && !delayed ? 'Live, ' : ''}${label}`}
        className={`today-matchup w-full min-w-0 rounded-xl text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 ${expanded ? 'block' : 'flex items-center gap-2 px-3.5 py-3'}`}>
        {expanded ? <Scoreboard game={game} label={label} delayed={delayed} /> : <>
          <div className="min-w-0 flex-1 space-y-1.5">
            {[game.away, game.home].map((team, i) => (
              <div key={i} className={`flex items-center gap-2 text-sm ${team.winner ? 'font-bold' : 'font-medium'}`}>
                <TeamLogo team={team} />
                <div className={`flex min-w-0 flex-wrap items-baseline gap-x-2 leading-tight ${twoColumns ? 'sm:flex-col sm:flex-nowrap sm:items-start sm:gap-y-0.5' : ''}`}>
                  <span className="break-words">
                    {team.rank && <span className="mr-1 text-xs font-semibold text-fg/65">#{team.rank}</span>}
                    {team.name}
                  </span>
                  {(team.record || team.venueRecord) && (
                    <span className="whitespace-nowrap text-xs font-normal tabular-nums text-fg/65">
                      {team.record && <span title="Overall record" className="font-semibold text-fg/85">{team.record}</span>}
                      {team.venueRecord && <span className="today-venue-record" title={i === 0 ? 'Away record' : 'Home record'}>
                        {team.record && ' '}({team.venueRecord} {i === 0 ? 'away' : 'home'})
                      </span>}
                    </span>
                  )}
                </div>
                {hasScore && <span className="ml-auto shrink-0 tabular-nums">{team.score ?? '–'}</span>}
              </div>
            ))}
          </div>
          <div className="flex w-20 shrink-0 flex-col items-end justify-center border-l border-fg/10 pl-2 text-right">
            {live && !delayed && <span className="mb-0.5 flex items-center gap-1 text-xs font-bold text-rank-good"><span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current" />Live</span>}
            <span className="text-xs font-semibold text-fg/80">{label}</span>
            {game.state === 'upcoming' && game.broadcast && <span className="mt-1"><BroadcastLogo broadcast={game.broadcast} /></span>}
          </div>
          <ChevronDown aria-hidden="true" size={15} className="shrink-0 text-fg/55" />
        </>}
      </button>
      {expanded && <div id={panelId} className="border-t border-fg/10 px-3.5 pb-2 pt-3 sm:px-5 sm:pt-4">{children}</div>}
    </div>
  );
}
