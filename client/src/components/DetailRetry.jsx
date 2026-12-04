export default function DetailRetry({ onRetry, children = 'Game details are temporarily unavailable.' }) {
  return <div className="flex flex-wrap items-center gap-2 py-2 text-sm text-fg/70" role="status">
    {children}
    <button type="button" className="font-semibold text-fg underline underline-offset-2"
      onClick={event => { event.stopPropagation(); onRetry(); }}>Try again</button>
  </div>;
}
