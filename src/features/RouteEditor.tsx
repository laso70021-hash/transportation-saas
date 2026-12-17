import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import type { Row } from '../lib/types'
import { Modal } from '../components/Forms'
import { Button } from '../components/ui/button'
import { ErrorState } from '../components/Empty'
import { useApi, useOptions } from '../lib/api'
import type { Journey } from '../lib/shipments'
import type { Stop } from '../lib/journey'

function localDate(iso?: string | null) {
  if (!iso) return ''
  const time = new Date(iso)
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
type Draft = { name: string; latitude: string; longitude: string; planned_at: string }
const blank = (name = ''): Draft => ({ name, latitude: '', longitude: '', planned_at: '' })
const draft = (p: Stop): Draft => ({
  name: p.name,
  latitude: String(p.latitude ?? ''),
  longitude: String(p.longitude ?? ''),
  planned_at: localDate(p.planned_at),
})

export function RouteEditor({
  s,
  plan,
  add,
  close,
}: {
  s: Row
  plan: Journey['itinerary']
  add: boolean
  close: () => void
}) {
  const api = useApi(),
    routes = useOptions('sl_routes', s.workspace_id)
  const [revision] = useState(plan.revision)
  const [rows, change] = useState(() => {
    const list = plan.stops.length
      ? plan.stops.map(draft)
      : [blank(String(s.origin)), blank(String(s.destination))]
    if (add) list.splice(-1, 0, blank())
    return list
  })
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function importRoute(id: string) {
    if (!id) return
    setBusy(true)
    setError('')
    try {
      const { data, error } = await api
        .db!.from('sl_route_stops')
        .select('name,latitude,longitude')
        .eq('workspace_id', s.workspace_id)
        .eq('route_id', id)
        .order('position')
      if (error) throw Error(error.message)
      const inner = data.map(draft)
      if (!inner.length || inner.length > 23)
        throw Error('Select a template with 1 to 23 intermediate stops.')
      change([rows[0], ...inner, rows.at(-1)!])
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal wide title="Plan shipment route" close={close}>
      <p>
        Enter verified coordinates in travel order. The first and last stops represent {String(s.origin)} and{' '}
        {String(s.destination)}. Times use your local time zone.
      </p>
      {routes.data?.some((r) => r.active) && (
        <label>
          Replace intermediate stops from a company route
          <select value="" disabled={busy} onChange={(e) => void importRoute(e.target.value)}>
            <option value="">Choose saved route</option>
            {routes.data
              .filter((r) => r.active)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {String(r.name)} · {String(r.origin)} → {String(r.destination)}
                </option>
              ))}
          </select>
        </label>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          setBusy(true)
          setError('')
          try {
            await api.rpc('sl_plan_shipment', {
              shipment: s.id,
              waypoints: rows.map((r) => ({
                ...r,
                latitude: Number(r.latitude),
                longitude: Number(r.longitude),
                planned_at: r.planned_at ? new Date(r.planned_at).toISOString() : null,
              })),
              previous: revision || null,
            })
            close()
          } catch (e) {
            setError(String(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        {rows.map((row, i) => (
          <div className="stop-input" key={i}>
            {(['name', 'latitude', 'longitude', 'planned_at'] as const).map((key, j) => (
              <label key={key}>
                {
                  [
                    i === 0 ? 'Origin' : i === rows.length - 1 ? 'Destination' : 'Stop ' + (i + 1),
                    'Latitude',
                    'Longitude',
                    'Planned arrival',
                  ][j]
                }
                <input
                  value={row[key]}
                  required={j !== 3}
                  type={['text', 'number', 'number', 'datetime-local'][j]}
                  step={j === 1 || j === 2 ? 'any' : undefined}
                  min={j === 1 ? -90 : j === 2 ? -180 : undefined}
                  max={j === 1 ? 90 : j === 2 ? 180 : undefined}
                  onChange={(e) =>
                    change(rows.map((v, k) => (k === i ? { ...v, [key]: e.target.value } : v)))
                  }
                />
              </label>
            ))}
            {i > 0 && i < rows.length - 1 && (
              <Button
                type="button"
                variant="outline"
                aria-label={'Remove stop ' + (i + 1)}
                onClick={() => change(rows.filter((_, k) => k !== i))}
              >
                <Trash2 size={14} />
              </Button>
            )}
          </div>
        ))}
        {error && <ErrorState error={error} />}
        <div className="button-row">
          <Button
            variant="outline"
            type="button"
            disabled={busy || rows.length >= 25}
            onClick={() => change([...rows.slice(0, -1), blank(), rows.at(-1)!])}
          >
            <Plus size={14} />
            Add stop
          </Button>
          <Button disabled={busy}>Save route</Button>
        </div>
      </form>
    </Modal>
  )
}
