// College basketball seasons are named for the year of the spring tournament.
export function tournamentSeason(date = new Date()) {
  return date.getFullYear() + (date.getMonth() >= 9 ? 1 : 0);
}
