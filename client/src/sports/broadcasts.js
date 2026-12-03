// The NFL publishes its partner marks at static.www.nfl.com/league/apps/web/global/logos/broadcaster/.
const logo = (file, tone) => ({ logo: '/logos/broadcast/' + file, tone });
const networks = {
  ABC: logo('abc.svg', 'slate'),
  CBS: logo('cbs.svg', 'slate'),
  FOX: logo('fox.svg', 'slate'),
  NBC: logo('nbc.svg', 'slate'),
  ESPN: logo('espn.svg', 'slate'),
  ESPN2: logo('espn2.svg', 'slate'),
  'ESPN+': logo('espn-plus.svg', 'slate'),
  'NFL NETWORK': logo('nfl-network.svg', 'slate'),
  PEACOCK: logo('peacock.svg', 'slate'),
  NETFLIX: logo('netflix.svg', 'slate'),
  'PRIME VIDEO': logo('prime-video.svg', 'slate'),

  // Channel lineup artwork from espn.com/watch.
  ESPNU: logo('espnu.png'),
  ESPNEWS: logo('espnews.png'),
  'ESPN DEPORTES': logo('espn-deportes.png'),
  ACCN: logo('acc-network.png'),
  ACCNX: logo('acc-extra.png'),
  'SEC NETWORK': logo('sec-network.png'),
  'SEC NETWORK+': logo('sec-plus.png'),
  'CW SPORTS': logo('cw-sports.png'),

  // Channel marks from the respective networks’ own sites.
  TBS: logo('tbs.png', 'white'),
  TNT: logo('tnt.png', 'white'),
  TRUTV: logo('trutv.png', 'white'),
  'DISNEY+': logo('disney-plus.png', 'white'),
  FLOSPORTS: logo('flosports.svg', 'dark'),
  'MLB NETWORK': logo('mlb-network.png'),
  // Header artwork in the official NHL Network 2026 Memorial Cup press release.
  'NHL NETWORK': logo('nhl-network.png'),

  // Partner marks from the channel lineup at tv.youtube.com/welcome/.
  'NBA TV': logo('nba-tv.png'),
  BTN: logo('btn.png'),
  FS1: logo('fs1.png'),
  FS2: logo('fs2.png'),
  BET: logo('bet.png'),
};

export const BROADCAST_NETWORKS = {
  ...networks,
  PRIME: networks['PRIME VIDEO'],
  AMAZON: networks['PRIME VIDEO'],
  'AMAZON PRIME': networks['PRIME VIDEO'],
  'AMAZON PRIME VIDEO': networks['PRIME VIDEO'],
  NFLN: networks['NFL NETWORK'],
  NBATV: networks['NBA TV'],
  MLBN: networks['MLB NETWORK'],
  NHLN: networks['NHL NETWORK'],
  'BIG TEN NETWORK': networks.BTN,
  'FOX SPORTS 1': networks.FS1,
  'FOX SPORTS 2': networks.FS2,
  'ACC NETWORK': networks.ACCN,
  SECN: networks['SEC NETWORK'],
  'SEC NETWORK +': networks['SEC NETWORK+'],
  'SECN+': networks['SEC NETWORK+'],
};
