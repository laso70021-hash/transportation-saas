import type { Journey } from '../lib/shipments'

export function LiveStatus({ journey }: { journey: Journey }) {
  const last = journey.fixes.at(-1)
  return (
    <span className="live-status" role="status" data-live={!!last}>
      <span>{journey.status}</span>
      {last && (
        <time dateTime={new Date(last.time).toISOString()} aria-live="off" title="Last GPS update">
          {new Date(last.time).toLocaleTimeString('en-GB')}
        </time>
      )}
    </span>
  )
}
