import { useEffect, useRef, useState } from 'react'
import { Search, Route, Timer, MapPinned } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useApi, useOptions } from '../lib/api'
import type { Row } from '../lib/types'
import { duration, km, point, type Stop } from '../lib/journey'
import { mapToken, rankDrivers, searchPlaces, serviceArea, type Place, type Zone } from '../lib/maps'
import { nearby } from '../lib/live'
import { JourneyMap, useRoad } from './JourneyMap'
import { Button } from '../components/ui/button'

type Matches = Awaited<ReturnType<typeof rankDrivers>>
export function DispatchMatch({ row, pickup, done }: { row: Row; pickup: boolean; done: () => void }) {
  const api = useApi(),
    scope = String(row.workspace_id)
  const drivers = useOptions('sl_drivers', scope),
    vehicles = useOptions('sl_vehicles', scope)
  const plan = useQuery({
    queryKey: ['pickup-coordinates', row.shipment_id, api.session?.user.id],
    queryFn: async () => {
      const { data, error } = await api
        .db!.from('sl_shipment_plans')
        .select('stops')
        .eq('shipment_id', row.shipment_id)
        .maybeSingle()
      if (error) throw error
      return (data?.stops?.[0] as Stop | undefined) || null
    },
  })
  const [search, input] = useState(''),
    [choices, show] = useState<Place[]>([]),
    [place, pick] = useState<Place>()
  const [matches, set] = useState<Matches>([]),
    [index, select] = useState(0),
    [zone, shade] = useState<Zone>(),
    [vehicle, choose] = useState('')
  const [busy, wait] = useState(false),
    [message, tell] = useState(''),
    [warning, warn] = useState('')
  const controller = useRef<AbortController | null>(null)
  const target =
    place || (plan.data && point(plan.data) ? { name: plan.data.name, point: point(plan.data)! } : undefined)
  const driver = matches[index]
  const stops: Stop[] = target
    ? [{ name: target.name, longitude: target.point[0], latitude: target.point[1] }]
    : []
  if (driver) stops.unshift({ name: 'Driver', longitude: driver.point[0], latitude: driver.point[1] })
  const road = useRoad({ id: row.id, mode: 'Road Freight' }, stops)
  useEffect(() => () => controller.current?.abort(), [])
  useEffect(() => {
    if (!matches.length) return
    const t = setTimeout(() => {
      set([])
      tell('Driver positions expired. Search again.')
    }, 30000)
    return () => clearTimeout(t)
  }, [matches])
  async function run(fn: (s: AbortSignal) => Promise<void>) {
    controller.current?.abort()
    const c = (controller.current = new AbortController())
    wait(true)
    tell('')
    try {
      await fn(c.signal)
    } catch (e) {
      if (!c.signal.aborted) tell(e instanceof Error ? e.message : 'Dispatch unavailable.')
    } finally {
      if (!c.signal.aborted) wait(false)
    }
  }
  function reset() {
    set([])
    select(0)
    shade(undefined)
    warn('')
    tell('')
    show([])
    pick(undefined)
  }
  if (!mapToken)
    return (
      <p className="small-note">
        Mapbox is required for nearby driver estimates. Manual assignment is available below.
      </p>
    )
  return (
    <section className="dispatch-box">
      <h3>
        <MapPinned size={17} /> Find a driver
      </h3>
      <p>Choose where the driver should collect this shipment.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!search.trim()) return
          reset()
          void run(async (signal) => {
            const list = await searchPlaces(search.trim(), signal)
            show(list)
            if (!list.length) tell('No places found.')
          })
        }}
      >
        <input
          disabled={busy}
          value={search}
          aria-label="Search pickup address"
          placeholder="Search pickup address"
          onChange={(e) => {
            input(e.target.value)
            reset()
          }}
        />
        <Button variant="outline" disabled={busy || !search.trim()} aria-label="Search places">
          <Search size={16} />
        </Button>
      </form>
      {choices.map((p, i) => (
        <button
          className="dispatch-place"
          key={i}
          onClick={() => {
            reset()
            pick(p)
            input(p.name)
          }}
        >
          {p.name}
        </button>
      ))}
      {target && !choices.length && (
        <>
          <small>
            {place ? 'Selected pickup' : 'Planned origin'} · {target.name}
          </small>
          <JourneyMap
            compact
            stops={stops}
            position={driver?.point}
            plate={driver ? 'Driver' : undefined}
            route={road.route}
            zone={zone}
            reason={driver ? road.reason : undefined}
          />
          {zone && <small>Shaded area · 15 minutes by road from pickup</small>}
          <Button
            disabled={busy}
            onClick={() =>
              void run(async (signal) => {
                set([])
                select(0)
                shade(undefined)
                warn('')
                const list = await nearby(api.session!.access_token, scope, target.point, signal)
                const [ranked, area] = await Promise.all([
                  rankDrivers(list, target.point, signal),
                  serviceArea(target.point, signal).catch(() => undefined),
                ])
                if (signal.aborted) return
                shade(area)
                if (!area) warn('Travel area unavailable.')
                set(ranked)
                if (!ranked.length)
                  tell(list.length ? 'No reachable drivers.' : 'No available drivers nearby.')
              })
            }
          >
            <Route size={15} /> {busy ? 'Checking…' : 'Find nearby drivers'}
          </Button>
        </>
      )}
      {warning && <small>{warning}</small>}
      {matches.map((d, i) => (
        <button
          key={d.driver}
          className="dispatch-choice"
          aria-pressed={index === i}
          onClick={() => select(i)}
        >
          <span>
            {String(drivers.data?.find((r) => r.id === d.driver)?.name || 'Driver ' + d.driver.slice(0, 8))}
            <small>
              {i === 0 ? 'Fastest pickup · ' : ''}
              {km(d.metres ?? undefined)}
            </small>
          </span>
          <Timer size={14} />
          {duration(d.seconds)}
        </button>
      ))}
      {driver && (
        <>
          <select
            aria-label="Vehicle for nearby driver"
            value={vehicle}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">Select available vehicle</option>
            {vehicles.data
              ?.filter((v) => v.status === 'available')
              .map((v) => (
                <option value={v.id} key={v.id}>
                  {String(v.plate_number)} · {String(v.capacity_kg)} kg
                </option>
              ))}
          </select>
          <Button
            disabled={!vehicle || busy || !navigator.onLine}
            onClick={() =>
              void run(async () => {
                const r = await api.db!.rpc('sl_assign_task', {
                  task: row.id,
                  task_type: pickup ? 'pickup' : 'delivery',
                  vehicle,
                  driver: driver.driver,
                })
                if (r.error) throw Error(r.error.message)
                reset()
                done()
              })
            }
          >
            Assign driver & vehicle
          </Button>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </section>
  )
}
