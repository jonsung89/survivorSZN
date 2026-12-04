const BaseSportProvider = require('../base-provider');
const ncaabService = require('../../services/ncaab');

class NCAABProvider extends BaseSportProvider {
  constructor() {
    super('ncaab', {
      apiBase: 'https://site.api.espn.com/apis/site/v2/sports/basketball/mens-college-basketball',
    });
  }

  async getCurrentSeason() {
    return ncaabService.getCurrentSeason();
  }

  async getScheduleByDate(dateStr, options) {
    return ncaabService.getScheduleByDate(dateStr, options);
  }

  async getTeams() {
    return ncaabService.getTeams();
  }

  getTeam(teamId) {
    return null;
  }

  async getGameDetails(gameId, options) {
    return ncaabService.getGameDetails(gameId, options);
  }

  async getTeamInfo(teamId) {
    return ncaabService.getTeamInfo(teamId);
  }

  async getLeagueStatRankings(statKey) {
    return ncaabService.getLeagueStatRankings(statKey);
  }

  validatePeriod(period, league) {
    return { valid: true };
  }

  getPeriodLabel(period) {
    return `Day ${period}`;
  }

  getMaxPeriod() {
    return 365;
  }

  getValidStartPeriods() {
    return [{ value: 1, label: 'Tournament Start' }];
  }

  clearCache() {}
}

module.exports = NCAABProvider;
