const BaseSportProvider = require('../base-provider');
const { MAX_WEEK, SKIP_WEEKS, REGULAR_SEASON_WEEKS } = require('./constants');
const { getEspnWeekParams, getWeekLabel, validateWeek, getValidStartPeriods, espnToAppWeek } = require('./week-utils');

// Import existing NFL service functions (thin wrapper — avoids rewriting 1700+ lines)
const nflService = require('../../services/nfl');

class NFLProvider extends BaseSportProvider {
  constructor() {
    super('nfl', {
      apiBase: 'https://site.api.espn.com/apis/site/v2/sports/football/nfl',
      teamCount: 32
    });
  }

  async getCurrentSeason() {
    return nflService.getCurrentSeason();
  }

  getSeasonPeriods(season) {
    return nflService.getSeasonPeriods(season);
  }

  async getSchedule(season, period, periodType, options) {
    return nflService.getWeekSchedule(season, period, periodType, options);
  }

  async getTeams() {
    return nflService.getTeams();
  }

  getTeam(teamId) {
    return nflService.getTeam(teamId);
  }

  hasGameStarted(gameDate) {
    return nflService.hasGameStarted(gameDate);
  }

  getGameWinner(game) {
    return nflService.getGameWinner(game);
  }

  validatePeriod(period, league) {
    return validateWeek(period, league);
  }

  getPeriodLabel(period) {
    return getWeekLabel(period);
  }

  getProviderPeriodParams(period) {
    return getEspnWeekParams(period);
  }

  getValidStartPeriods() {
    return getValidStartPeriods();
  }

  getMaxPeriod() {
    return MAX_WEEK;
  }

  getSkipPeriods() {
    return SKIP_WEEKS;
  }

  espnToAppWeek(espnWeek, seasonType) {
    return espnToAppWeek(espnWeek, seasonType);
  }

  getRegularSeasonPeriods() {
    return REGULAR_SEASON_WEEKS;
  }

  async getGameDetails(gameId) {
    return nflService.getGameDetails(gameId);
  }

  async getTeamInjuries(teamId) {
    return nflService.getTeamInjuries(teamId);
  }

  async getInjuriesForTeams(teamIds) {
    return nflService.getInjuriesForTeams(teamIds);
  }

  async getTeamInfo(teamId) {
    return nflService.getTeamInfo(teamId);
  }

  async getLeagueStatRankings(statKey) {
    return nflService.getLeagueStatRankings(statKey);
  }

  async getTeamGameStatus(teamId, period, season, weekGames) {
    return nflService.getTeamGameStatus(teamId, period, season, weekGames);
  }

  async getTeamSeasonResults(teamId, season) {
    return nflService.getTeamSeasonResults(teamId, season);
  }

  async isSeasonOver(season) {
    const now = new Date();
    // A season beginning in September ends the following calendar year.
    if (now >= new Date(Date.UTC(Number(season) + 1, 2, 1))) return true;
    if (now.getUTCFullYear() <= Number(season) || now.getUTCMonth() === 0) return false;
    const games = await nflService.getWeekSchedule(season, 5, 3, { scoresOnly: true });
    return games.length > 0 && games.every(game => game.status === 'STATUS_FINAL');
  }

  clearCache() {
    nflService.clearCache();
  }
}

module.exports = NFLProvider;
