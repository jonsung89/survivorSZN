const BaseSportProvider = require('../base-provider');
const mlbService = require('../../services/mlb');

class MLBProvider extends BaseSportProvider {
  constructor() {
    super('mlb', {
      apiBase: 'https://site.api.espn.com/apis/site/v2/sports/baseball/mlb',
    });
  }

  async getCurrentSeason() {
    return mlbService.getCurrentSeason();
  }

  async getScheduleByDate(dateStr, options) {
    return mlbService.getScheduleByDate(dateStr, options);
  }

  async getTeams() {
    return mlbService.getTeams();
  }

  getTeam(teamId) {
    return null;
  }

  async getGameDetails(gameId, options) {
    return mlbService.getGameDetails(gameId, options);
  }

  async getTeamInfo(teamId) {
    return mlbService.getTeamInfo(teamId);
  }

  async getLeagueStatRankings(statKey) {
    return mlbService.getLeagueStatRankings(statKey);
  }

  clearCache() {}
}

module.exports = MLBProvider;
