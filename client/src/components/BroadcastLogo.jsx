import { useState } from 'react';
import { BROADCAST_NETWORKS } from '../sports/broadcasts';

export default function BroadcastLogo({ broadcast }) {
  const [failedLogo, setFailedLogo] = useState(null);
  if (!broadcast) return null;
  const network = BROADCAST_NETWORKS[broadcast.trim().toUpperCase()];
  if (!network?.logo || failedLogo === network.logo) {
    return <span className="text-xs font-medium leading-tight text-fg/65">{broadcast}</span>;
  }

  return (
    <img
      src={network.logo}
      alt={broadcast}
      title={broadcast}
      data-tone={network.tone}
      className="broadcast-logo"
      onError={() => setFailedLogo(network.logo)}
    />
  );
}
