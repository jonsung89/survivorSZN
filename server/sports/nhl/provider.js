const BaseSportProvider = require('../base-provider');
const nhlService = require('../../services/nhl');

class NHLProvider extends BaseSportProvider {
  constructor() {
    super('nhl', {
      apiBase: 'https://site.api.espn.com/apis/site/v2/sports/hockey/nhl',
    });
  }

  async getCurrentSeason() {
    return nhlService.getCurrentSeason();
  }

  async getScheduleByDate(dateStr, options) {
    return nhlService.getScheduleByDate(dateStr, options);
  }

  async getTeams() {
    return nhlService.getTeams();
  }

  getTeam(teamId) {
    return null;
  }

  async getGameDetails(gameId, options) {
    return nhlService.getGameDetails(gameId, options);
  }

  async getTeamInfo(teamId) {
    return nhlService.getTeamInfo(teamId);
  }

  async getLeagueStatRankings(statKey) {
    return nhlService.getLeagueStatRankings(statKey);
  }

  clearCache() {}
}

module.exports = NHLProvider;
