const BaseSportProvider = require('../base-provider');
const nbaService = require('../../services/nba');

class NBAProvider extends BaseSportProvider {
  constructor() {
    super('nba', {
      apiBase: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba',
    });
  }

  async getCurrentSeason() {
    return nbaService.getCurrentSeason();
  }

  async getScheduleByDate(dateStr, options) {
    return nbaService.getScheduleByDate(dateStr, options);
  }

  async getTeams() {
    return nbaService.getTeams();
  }

  getTeam(teamId) {
    return null;
  }

  async getGameDetails(gameId, options) {
    return nbaService.getGameDetails(gameId, options);
  }

  async getTeamInfo(teamId) {
    return nbaService.getTeamInfo(teamId);
  }

  async getLeagueStatRankings(statKey) {
    return nbaService.getLeagueStatRankings(statKey);
  }

  clearCache() {}
}

module.exports = NBAProvider;
