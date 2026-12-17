import { LiveStatus } from '../components/LiveStatus'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Check,
  Copy,
  Download,
  Headphones,
  Navigation,
  Plus,
  RefreshCw,
  Share2,
  Truck,
  X,
  MapPin,
  ChevronRight,
  Route as RouteIcon,
} from 'lucide-react'
import { useApi, download } from '../lib/api'
import { useArea, useCurrentRole } from '../components/Shell'
import { Badge, Loading, ErrorState } from '../components/Empty'
import { Button } from '../components/ui/button'
import { PackageThumbnail } from '../components/PackageThumbnail'
import type { Row } from '../lib/types'
import { closed, trackingPath, type Journey, useJourney, useShipment } from '../lib/shipments'
import {
  dateTime,
  duration,
  fmt,
  km,
  missing,
  point,
  isRoad,
  progress,
  stages,
  telemetry,
  type Stop,
  type Fix,
} from '../lib/journey'
import { JourneyMap, useRoad } from './JourneyMap'
import { RouteEditor } from './RouteEditor'
import { ProofViewer } from './Proof'

export function LiveTracking() {
  const area = useArea(),
    api = useApi(),
    [params] = useSearchParams(),
    code = params.get('code')?.trim() || ''
  const lookup = useShipment(code, area === 'provider' ? api.workspace : undefined)
  if (!code)
    return (
      <section className="panel">
        <h1>Track shipment</h1>
        <p>Enter the tracking number from your shipment receipt.</p>
        <form className="button-row">
          <input name="code" aria-label="Tracking number" placeholder="Tracking number" required />
          <Button>Track shipment</Button>
        </form>
      </section>
    )
  if (lookup.isPending) return <Loading />
  if (lookup.error || !lookup.data)
    return (
      <section className="panel">
        <h1>Tracking unavailable</h1>
        <ErrorState
          error={
            lookup.error ||
            'No matching shipment was found for this account. Check the number or switch to an authorized account.'
          }
        />
        <div className="button-row">
          <Button variant="outline" onClick={() => void lookup.refetch()}>
            Retry
          </Button>
          <Link to={'/' + area + '/tracking'}>Try another number</Link>
        </div>
      </section>
    )
  return <ShipmentDetail key={lookup.data.id} s={lookup.data} />
}
export function ShipmentDetail({ s, close }: { s: Row; close?: () => void }) {
  const query = useJourney(s)
  if (query.error || !query.data)
    return (
      <section className="panel">
        {close && (
          <Button variant="outline" onClick={close}>
            Close
          </Button>
        )}
        {query.error ? (
          <>
            <ErrorState error={query.error} />
            <Button onClick={() => void query.refetch()}>Retry</Button>
          </>
        ) : (
          <Loading />
        )}
      </section>
    )
  return <JourneyContent key={s.id} s={s} j={query.data} close={close} />
}

function Facts({ items }: { items: [string, unknown][] }) {
  return (
    <dl className="journey-facts">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{fmt(value)}</dd>
        </div>
      ))}
    </dl>
  )
}
function History({ events }: { events: Row[] }) {
  return events.length ? (
    <ol className="tracking-log">
      {events.map((e) => (
        <li key={e.id}>
          <b>{fmt(e.status)}</b>
          <time>{dateTime(e.created_at)}</time>
          <div>
            {String(e.location || '')} {String(e.message || '')}
          </div>
        </li>
      ))}
    </ol>
  ) : (
    <p>No recorded events.</p>
  )
}
function Progress({ s, j }: { s: Row; j: Journey }) {
  return (
    <ol className="shipment-progress" aria-label="Shipment progress">
      {stages(s, j.events).map((step, i) => (
        <li
          key={step.name}
          className={step.done ? 'done' : step.active ? 'current' : ''}
          aria-current={step.active ? 'step' : undefined}
        >
          <span>{step.done ? <Check size={15} /> : step.active ? <Truck size={15} /> : i + 1}</span>
          <b>{step.name}</b>
          <small>
            {step.time
              ? dateTime(step.time)
              : step.skipped
                ? missing
                : step.done || step.active
                  ? 'Time unavailable'
                  : closed(s)
                    ? '—'
                    : 'Pending'}
            {step.location ? ' · ' + String(step.location) : ''}
          </small>
        </li>
      ))}
    </ol>
  )
}
function Parcel({ s, j }: { s: Row; j: Journey }) {
  const area = useArea(),
    [copied, set] = useState('')
  return (
    <div className="package-header">
      <Link to={trackingPath(area, s.tracking_number)} aria-label={'Open ' + s.tracking_number}>
        <PackageThumbnail large />
      </Link>
      <div>
        <div className="inline-tools">
          <Link to={trackingPath(area, s.tracking_number)}>
            <strong>{fmt(s.tracking_number)}</strong>
          </Link>
          <button
            aria-label="Copy tracking number"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(fmt(s.tracking_number))
                set('Copied')
              } catch {
                set('Select the number to copy it')
              }
            }}
          >
            <Copy size={14} />
          </button>
          <small role="status">{copied}</small>
        </div>
        <div>{fmt(j.cargo)}</div>
        <small>
          {j.quantity ? j.quantity + ' package' + (j.quantity > 1 ? 's' : '') : 'Quantity not recorded'} ·{' '}
          {Number(s.weight) > 0 ? s.weight + ' kg' : 'Weight unavailable'}
        </small>
      </div>
      <Badge value={s.status} />
    </div>
  )
}
function Actions({ s, j }: { s: Row; j: Journey }) {
  const [message, set] = useState('')
  async function share() {
    const url = location.origin + '/tracking?code=' + encodeURIComponent(String(s.tracking_number))
    try {
      if (navigator.share) await navigator.share({ title: 'Swahivo Logistics', url })
      else {
        await navigator.clipboard.writeText(url)
        set('Tracking link copied. Sign-in is required.')
      }
    } catch (e) {
      if ((e as Error).name !== 'AbortError') set(url)
    }
  }
  function receipt() {
    const fields = [
      ['Tracking', s.tracking_number],
      ['Order', j.order?.reference],
      ['Registered', s.created_at],
      ['From', s.origin],
      ['To', s.destination],
      ['Cargo', j.cargo],
      ['Packages', j.quantity || missing],
      ['Weight (kg)', s.weight],
      ['Status', s.status],
      ['Estimated delivery', s.eta],
      ['Received by', j.proof?.recipient_name],
    ]
    download(
      [
        'Swahivo Logistics — Shipment receipt',
        ...fields.map(([k, v]) => k + '  ' + fmt(v)),
        ...j.events.map((e) => fmt(e.created_at) + '  ' + fmt(e.status)),
      ].join('\n'),
      fmt(s.tracking_number) + '-receipt.txt',
    )
  }
  return (
    <>
      <div className="button-row journey-actions">
        <Button variant="outline" onClick={() => void share()}>
          <Share2 size={14} />
          Share Tracking
        </Button>
        <Button variant="outline" onClick={receipt}>
          <Download size={14} />
          Download Receipt
        </Button>
        <Link className="ui-button primary" to="/account/tickets?create=1">
          <Headphones size={14} />
          Contact Support
        </Link>
      </div>
      {message && <p role="status">{message}</p>}
    </>
  )
}
function stopVisits(stops: Stop[], events: Row[]) {
  return stops.map((stop) => {
    const recorded = events.filter((e) => e.location === stop.name)
    const arrival = recorded.find((e) => e.status === 'Arrived'),
      depart = recorded.find(
        (e) => e.status === 'Departed' && String(e.created_at) > String(arrival?.created_at),
      )
    return { arrival, depart }
  })
}
function JourneyContent({ s, j, close }: { s: Row; j: Journey; close?: () => void }) {
  const area = useArea(),
    role = useCurrentRole(),
    api = useApi()
  const [tab, setTab] = useState('Overview'),
    [edit, setEdit] = useState(''),
    [reroute, replan] = useState<{ fix: Fix; next: number }>()
  const { itinerary: plan, vehicle, driver, booking, fixes, order, events, proof, plate, task } = j
  const last = fixes.at(-1),
    position = last?.point
  useEffect(() => {
    if (!last) replan(undefined)
  }, [!!last])
  const stops =
    reroute && last
      ? [
          {
            name: 'GPS · ' + dateTime(new Date(reroute.fix.time).toISOString()),
            longitude: reroute.fix.point[0],
            latitude: reroute.fix.point[1],
          },
          ...plan.stops.slice(reroute.next),
        ]
      : plan.stops
  const road = useRoad(s, stops),
    route = road.route
  const match = route && last ? progress(route, last.point) : undefined
  const metrics = telemetry(fixes)
  const arrival = match && last && !closed(s) ? last.time + match.seconds * 1000 : undefined
  const planned = s.eta || plan.stops.at(-1)?.planned_at
  const gpsTime = last ? dateTime(new Date(last.time).toISOString()) : missing
  const info: [string, unknown][] = [
    ['Sender', booking?.sender_name || j.client?.name],
    ['Receiver', booking?.recipient_name || s.recipient_name],
    ['Origin', s.origin],
    ['Destination', s.destination],
    ['Order date', dateTime(order?.created_at || s.created_at)],
    ['Service', s.mode],
  ]
  const delivery: [string, unknown][] = [
    ['Estimated delivery', dateTime(s.eta)],
    [
      'Estimated duration',
      s.eta ? duration((Date.parse(String(s.eta)) - Date.parse(String(s.created_at))) / 1000) : missing,
    ],
  ]
  const dispatch =
    area === 'provider' &&
    s.workspace_id === api.workspace &&
    ['admin', 'dispatcher', 'operator'].includes(role) &&
    !closed(s) &&
    plan.available
  const destination = stops.at(-1)
  const link = destination && isRoad(s.mode) && route ? '#directions' : ''
  const docs = proof ? <ProofViewer proof={proof} /> : <p>Proof of delivery · {missing}</p>
  const map = (
    <JourneyMap
      compact={!!close}
      route={route}
      stops={stops}
      reason={road.reason}
      position={position}
      plate={plate}
    >
      {!close && route && (
        <div className="journey-overlay">
          <Facts
            items={[
              ['GPS distance', km(metrics.distance)],
              ['Remaining', km(match?.remaining)],
              ['Planned arrival', dateTime(planned)],
              ['ETA at last fix', arrival ? dateTime(new Date(arrival).toISOString()) : missing],
              ...(arrival && planned && arrival > Date.parse(String(planned))
                ? [
                    ['Estimated delay', duration((arrival - Date.parse(String(planned))) / 1000)] as [
                      string,
                      string,
                    ],
                  ]
                : []),
            ]}
          />
        </div>
      )}
    </JourneyMap>
  )
  if (close)
    return (
      <section className="panel customer-detail">
        <div className="section-title">
          <h2>Shipment Details</h2>
          <LiveStatus journey={j} />
          <button onClick={close} aria-label="Close shipment details">
            <X size={18} />
          </button>
        </div>
        <Parcel s={s} j={j} />
        <Progress s={s} j={j} />
        <Facts items={delivery} />
        {map}
        <div className="section-title">
          <h2>Shipment information</h2>
          <Link to={trackingPath(area, s.tracking_number)}>Live tracking →</Link>
        </div>
        <Facts items={info} />
        {docs}
        <Actions s={s} j={j} />
      </section>
    )
  const visits = stopVisits(plan.stops, events)
  const speed = (n?: number) => (n == null ? missing : n.toFixed(1) + ' km/h')
  const performance: [string, unknown][] = [
    ['Distance covered', km(metrics.distance)],
    ['Est. time remaining', duration(match?.seconds)],
    ['Average speed', speed(metrics.average)],
    ['Fuel used', s.fuel_used],
  ]
  return (
    <div className="tracking-workspace">
      <div className="inline-tools crumb">
        <Link to={'/' + area + '/dashboard'}>Dashboard</Link>
        <ChevronRight size={13} />
        <Link to={'/' + area + '/shipments'}>Shipments</Link>
        <ChevronRight size={13} />
        Live Tracking
      </div>
      <div className="section-title">
        <h1>Live Tracking</h1>
        <div className="inline-tools">
          {link && (
            <a
              href={link}
              onClick={() =>
                document
                  .querySelectorAll<HTMLDetailsElement>('.journey-layout details.route-leg')
                  .forEach((n) => (n.open = true))
              }
              className="ui-button outline"
            >
              <Navigation size={14} />
              Driving directions
            </a>
          )}
          <Actions s={s} j={j} />
        </div>
      </div>
      <section className="panel">
        <div className="section-title">
          <Parcel s={s} j={j} />
          <div className="tracking-meta">
            <b>
              {fmt(s.origin)} → {fmt(s.destination)}
            </b>
            <small>
              <LiveStatus journey={j} /> · {plate || 'Vehicle unavailable'}
            </small>
          </div>
        </div>
        {map}
        <div className="inline-tools route-controls">
          {dispatch && (
            <>
              <Button variant="outline" onClick={() => setEdit('add')}>
                <Plus size={14} />
                Add Stop
              </Button>
              <Button variant="outline" onClick={() => setEdit('edit')}>
                <RouteIcon size={14} />
                Edit Route
              </Button>
            </>
          )}
          {road.routes.length > 1 && (
            <select
              aria-label="Route alternative"
              value={road.choice}
              onChange={(e) => road.choose(+e.target.value)}
            >
              {road.routes.map((r, i) => (
                <option key={i} value={i}>
                  {i ? 'Alternative ' + i : 'Primary route'} · {km(r.distance)}
                </option>
              ))}
            </select>
          )}
          {route && (
            <b>
              {km(route.distance)} · {duration(route.duration)} driving
            </b>
          )}
          {dispatch &&
            last &&
            plan.stops.length > 1 &&
            isRoad(s.mode) &&
            (import.meta.env.VITE_MAPBOX_TOKEN || import.meta.env.VITE_ROAD_ROUTING_URL) &&
            !road.reason && (
              <select
                aria-label="Reroute from live GPS"
                value=""
                onChange={(e) => {
                  if (e.target.value) {
                    road.choose(0)
                    replan({ fix: last, next: Number(e.target.value) })
                  }
                }}
              >
                <option value="">Reroute from last GPS to…</option>
                {plan.stops.slice(1).map((p, i) => (
                  <option key={i} value={i + 1}>
                    {p.name}
                  </option>
                ))}
              </select>
            )}
          {reroute && (
            <Button variant="outline" onClick={() => replan(undefined)}>
              Restore saved route
            </Button>
          )}
          {route && last && !match && <span>GPS is off the planned route.</span>}
          {road.reason &&
            stops.length > 1 &&
            (import.meta.env.VITE_MAPBOX_TOKEN || import.meta.env.VITE_ROAD_ROUTING_URL) &&
            road.reason !== 'Calculating route…' &&
            /road/i.test(String(s.mode)) && (
              <Button variant="outline" onClick={() => void road.refresh()}>
                <RefreshCw size={14} />
                Retry route
              </Button>
            )}
        </div>
        {edit && (
          <RouteEditor
            s={s}
            add={edit === 'add'}
            plan={plan}
            close={() => {
              setEdit('')
              replan(undefined)
            }}
          />
        )}
      </section>
      <div className="journey-layout">
        <div>
          <section className="panel">
            <h2>Route stops</h2>
            {plan.stops.length ? (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {[
                        '#',
                        'Stop location',
                        'Planned arrival',
                        'Actual arrival',
                        'Dwell time',
                        'Status',
                      ].map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {plan.stops.map((p, i) => {
                      const { arrival, depart } = visits[i]
                      return (
                        <tr key={i}>
                          <td>{i + 1}</td>
                          <td>{p.name}</td>
                          <td>{dateTime(p.planned_at)}</td>
                          <td>{dateTime(arrival?.created_at)}</td>
                          <td>
                            {arrival && depart
                              ? duration(
                                  (Date.parse(String(depart.created_at)) -
                                    Date.parse(String(arrival.created_at))) /
                                    1000,
                                )
                              : missing}
                          </td>
                          <td>{depart ? 'Departed' : arrival ? 'Arrived' : 'Planned'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p>
                {plan.available
                  ? 'No stops have been saved.'
                  : 'Route planning is unavailable for this database.'}
              </p>
            )}
            <h3 id="directions">Route segments {reroute ? '· GPS reroute preview' : ''}</h3>
            {route ? (
              route.legs.map((l, i) => {
                const before = route.legs.slice(0, i).reduce((a, v) => a + v.distance, 0)
                return (
                  <details className="route-leg" key={i}>
                    <summary>
                      {stops[i].name} → {stops[i + 1].name} · {km(l.distance)} · {duration(l.duration)} ·{' '}
                      {match && l.distance
                        ? Math.round(
                            Math.max(
                              0,
                              Math.min(1, (route.distance - match.remaining - before) / l.distance),
                            ) * 100,
                          ) + '% estimated'
                        : 'Progress unavailable'}
                    </summary>
                    <ol>
                      {l.steps.map((step, k) => (
                        <li key={k}>{step}</li>
                      ))}
                    </ol>
                  </details>
                )
              })
            ) : (
              <p>{road.reason}</p>
            )}
          </section>
          <section className="panel">
            <h2>Vehicle information</h2>
            <div className="status-tabs">
              {['Overview', 'Performance', 'Logs', 'Documents'].map((n) => (
                <button
                  className={n === tab ? 'active' : ''}
                  key={n}
                  aria-pressed={n === tab}
                  onClick={() => setTab(n)}
                >
                  {n}
                </button>
              ))}
            </div>
            {tab === 'Overview' && (
              <Facts
                items={[
                  ['Vehicle ID', vehicle?.id],
                  ['Truck type', vehicle?.type],
                  ['Registration', plate],
                  ['Trailer', vehicle?.trailer],
                  ['Load type', j.cargo],
                  ['Cargo weight', Number(s.weight) > 0 ? s.weight + ' kg' : missing],
                  ['Capacity', vehicle?.capacity_kg ? vehicle.capacity_kg + ' kg' : missing],
                  ['Current load', vehicle?.current_load_kg],
                  ['Temperature', vehicle?.temperature],
                  ['Last GPS', gpsTime],
                  ['Last interval speed', speed(metrics.speed)],
                  ['Current speed', vehicle?.current_speed],
                ]}
              />
            )}
            {tab === 'Performance' && (
              <p>
                Distance and average speed use the gaps between {fixes.length} live GPS samples. Remaining
                time uses the closest point on the road route at the last update. Driving estimates exclude
                stop time.
              </p>
            )}
            {tab === 'Logs' && (
              <>
                <History events={events} />
                <details>
                  <summary>GPS history · latest samples · {fixes.length}</summary>
                  {fixes.map((f) => (
                    <p key={f.time}>
                      {dateTime(new Date(f.time).toISOString())} · {f.point[1]}, {f.point[0]}
                    </p>
                  ))}
                </details>
                {j.recorded.length > 0 && (
                  <details>
                    <summary>Previously recorded locations · {j.recorded.length}</summary>
                    {j.recorded.map((f) => (
                      <p key={f.time}>
                        {dateTime(new Date(f.time).toISOString())} · {f.point[1]}, {f.point[0]}
                      </p>
                    ))}
                  </details>
                )}
              </>
            )}
            {tab === 'Documents' && docs}
            <div className="performance-grid">
              {performance.map(([title, v]) => (
                <div key={title}>
                  <small>{title}</small>
                  <strong>{fmt(v)}</strong>
                </div>
              ))}
            </div>
            <small>Calculated from live GPS samples and the selected route.</small>
          </section>
        </div>
        <div>
          <section className="panel">
            <h2>Driver information</h2>
            <Facts
              items={[
                ['Assigned driver', driver?.name],
                ['Contact', driver?.phone],
                ['Registration', plate],
                ['Assignment', task?.status],
                ['Delay or exception', task?.reason],
              ]}
            />
          </section>
          <section className="panel">
            <h2>Shipment timeline</h2>
            <Progress s={s} j={j} />
            <History events={events} />
          </section>
          <section className="panel">
            <h2>Shipment details</h2>
            <Facts items={[...info, ...delivery]} />
            {proof && (
              <Button
                variant="outline"
                onClick={() => {
                  setTab('Documents')
                  document.querySelector('.journey-layout .status-tabs')?.scrollIntoView({ block: 'center' })
                }}
              >
                View proof of delivery
              </Button>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}
