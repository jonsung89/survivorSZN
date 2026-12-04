export default function RecentOpponentRank({ rank }) {
  if (!Number.isInteger(rank) || rank < 1 || rank > 25) return null;
  return (
    <span className="mr-1 whitespace-nowrap text-xs font-semibold text-fg/65" title="Opponent ranking at game time">
      <span aria-hidden="true">#{rank}</span>
      <span className="sr-only">ranked number {rank} at game time </span>
    </span>
  );
}
