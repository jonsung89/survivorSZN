const { apiBase } = require('../../services/college-football');
const { getFootballGameDetails } = require('../../services/college-football-details');

module.exports = {
  id: 'ncaaf', name: 'NCAAF', displayName: 'College football', gameType: 'schedule', scheduleType: 'weekly',
  provider: {
    config: { apiBase },
    getGameDetails: getFootballGameDetails,
    validatePeriod: () => ({ valid: false, error: 'College football is available on the schedule.' }),
  },
};
