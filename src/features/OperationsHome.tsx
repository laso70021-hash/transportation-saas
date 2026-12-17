import { LiveStatus } from '../components/LiveStatus'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  AreaChart,
  Area,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  PieChart,
  Pie,
  Cell,
} from 'recharts'
import { Boxes, Timer, Truck, Wallet, TriangleAlert, Bell, ArrowRight, MapPinOff } from 'lucide-react'
import { useApi, useRows, money } from '../lib/api'
import { useArea, useCurrentRole } from '../components/Shell'
import { Badge, Loading, ErrorState } from '../components/Empty'
import { useJourney, useShipments, trackingPath, closed, allRows } from '../lib/shipments'
import { dateTime } from '../lib/journey'
import type { Row } from '../lib/types'
import { ShipmentLink } from '../components/PackageThumbnail'
import { JourneyMap, useRoad } from './JourneyMap'

function Preview({ s }: { s: Row }) {
  const q = useJourney(s),
    j = q.data,
    stops = j?.itinerary.stops || []
  const road = useRoad(s, stops),
    area = useArea()
  if (q.error) return <ErrorState error={q.error} />
  if (!j) return <Loading />
  return (
    <>
      <JourneyMap
        compact
        position={j.fixes.at(-1)?.point}
        route={road.route}
        plate={j.plate}
        stops={stops}
        reason={road.reason}
      />
      <Link className="preview-footer" to={trackingPath(area, s.tracking_number)}>
        <Truck size={22} />
        <div>
          <b>{j.plate || String(s.tracking_number)}</b>
          <LiveStatus journey={j} />
        </div>
        <div>
          {String(s.origin)}
          <small>{dateTime(s.created_at)}</small>
        </div>
        <ArrowRight size={15} />
        <div>
          {String(s.destination)}
          <small>ETA · {dateTime(s.eta)}</small>
        </div>
      </Link>
    </>
  )
}
export function TrackingPreview({ rows }: { rows: Row[] }) {
  const [id, select] = useState('')
  const api = useApi(),
    area = useArea()
  const assignments = useQuery({
    queryKey: ['tracking-vehicles', api.session?.user.id, area, api.workspace],
    enabled: !!api.session && rows.length > 0 && ['provider', 'admin'].includes(area),
    refetchInterval: 30000,
    queryFn: async () => {
      const scope: Record<string, string> =
        area === 'provider' && api.workspace ? { workspace_id: api.workspace } : {}
      const [vehicles, tasks, pickups] = await Promise.all([
        allRows(api.db!, 'sl_vehicles', 'id,plate_number', scope),
        allRows(api.db!, 'sl_delivery_tasks', 'id,shipment_id,vehicle_id,status', scope),
        allRows(api.db!, 'sl_pickups', 'id,shipment_id,vehicle_id,status,created_at', scope),
      ])
      const plates = new Map(vehicles.map((v) => [v.id, v.plate_number]))
      return new Map(
        [...pickups.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))), ...tasks]
          .filter((t) => t.vehicle_id && t.status !== 'cancelled')
          .map((t) => [t.shipment_id, plates.get(String(t.vehicle_id))]),
      )
    },
  })
  const active = rows.filter((s) => !closed(s)),
    options = active.length ? active : rows
  const s = options.find((s) => s.id === id) || options.find((s) => s.driver_id) || options[0]
  return (
    <section className="panel tracking-preview">
      <div className="section-title">
        <h2>Live Tracking</h2>
        {s && (
          <select
            aria-label="Select shipment to track"
            title="Select a vehicle or shipment"
            value={s.id}
            onChange={(e) => select(e.target.value)}
          >
            {options.map((r) => (
              <option key={r.id} value={r.id}>
                {assignments.data?.get(r.id) ? String(assignments.data.get(r.id)) + ' · ' : ''}
                {String(r.tracking_number)} · {String(r.destination)}
              </option>
            ))}
          </select>
        )}
      </div>
      {s ? (
        <Preview s={s} key={s.id} />
      ) : (
        <div className="no-fix">
          <MapPinOff />
          <b>No shipments to track</b>
        </div>
      )}
    </section>
  )
}
function Overview({ rows, events }: { rows: Row[]; events: Row[] }) {
  const [period, set] = useState(7)
  const today = new Date()
  const bins = Array.from({ length: period }, (_, i) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - period + 1 + i)
    return {
      label: d.toLocaleDateString('en-GB', { month: 'short', day: 'numeric' }),
      date: d.toDateString(),
      Registered: 0,
      Delivered: 0,
    }
  })
  const lookup = new Map(bins.map((b) => [b.date, b]))
  for (const row of rows) {
    const day = lookup.get(new Date(String(row.created_at)).toDateString())
    if (day) day.Registered++
  }
  for (const e of events) {
    const day = lookup.get(new Date(String(e.created_at)).toDateString())
    if (day) day.Delivered++
  }
  return (
    <section className="panel overview-chart">
      <div className="section-title">
        <h2>Shipment Overview</h2>
        <select aria-label="Chart period" value={period} onChange={(e) => set(Number(e.target.value))}>
          {[7, 14, 30].map((n) => (
            <option key={n} value={n}>
              Last {n} days
            </option>
          ))}
        </select>
      </div>
      <div className="chart-box">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={bins} margin={{ top: 14, right: 16, left: -22, bottom: 0 }}>
            <defs>
              <linearGradient id="volume-fill" x1="0" x2="0" y1="0" y2="1">
                <stop stopColor="#8B5CF6" stopOpacity=".22" />
                <stop offset="1" stopColor="#8B5CF6" stopOpacity="0" />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 4" />
            <XAxis
              dataKey="label"
              axisLine={false}
              tickLine={false}
              fontSize={10}
              dy={5}
              minTickGap={12}
              stroke="var(--text-muted)"
            />
            <YAxis
              allowDecimals={false}
              tickLine={false}
              axisLine={false}
              fontSize={10}
              stroke="var(--text-muted)"
            />
            <Tooltip
              contentStyle={{ background: 'var(--surface)', borderColor: 'var(--line)', borderRadius: 8 }}
            />
            <Area
              isAnimationActive={false}
              type="linear"
              dataKey="Registered"
              stroke="#9974ff"
              strokeWidth={2.4}
              fill="url(#volume-fill)"
              dot={period < 15}
            />
            <Area
              isAnimationActive={false}
              type="linear"
              dataKey="Delivered"
              stroke="#8795b2"
              strokeWidth={2}
              fill="none"
              dot={period < 15}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="chart-key">
        <span>Registered</span>
        <span>Delivered</span>
      </div>
    </section>
  )
}
export function Alerts({ scope }: { scope?: string }) {
  const area = useArea(),
    q = useRows('sl_notifications', scope)
  return (
    <section className="panel">
      <div className="section-title">
        <h2>{area === 'account' ? 'Notifications' : 'Operational Alerts'}</h2>
        <Link to={'/' + area + '/notifications'}>View all</Link>
      </div>
      {q.error ? (
        <ErrorState error={q.error} />
      ) : q.isPending ? (
        <Loading />
      ) : q.data.rows.length ? (
        q.data.rows.slice(0, 4).map((n) => {
          const warn = /delay|fail|maintenance|exception|cancel/i.test(String(n.message))
          return (
            <Link key={n.id} to={'/' + area + '/notifications?request=' + n.id} className="alert-item">
              {warn ? <TriangleAlert size={17} /> : <Bell size={17} />}
              <div>
                {String(n.message)}
                <small>{dateTime(n.created_at)}</small>
              </div>
            </Link>
          )
        })
      ) : (
        <p>No recent alerts.</p>
      )}
    </section>
  )
}
function Fleet({ vehicles }: { vehicles: Row[] }) {
  const data = ['available', 'assigned', 'maintenance', 'inactive'].map((key, i) => ({
    key,
    value: vehicles.filter((v) => v.status === key).length,
    color: ['#22C55E', '#608AFF', '#F59E0B', '#637187'][i],
  }))
  return (
    <section className="panel">
      <div className="section-title">
        <h2>Fleet Status</h2>
      </div>
      <div className="fleet-status">
        <div>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                isAnimationActive={false}
                data={data}
                dataKey="value"
                nameKey="key"
                innerRadius="72%"
                outerRadius="96%"
                stroke="none"
                paddingAngle={2}
                startAngle={90}
                endAngle={-270}
              >
                {data.map((d) => (
                  <Cell key={d.key} fill={d.color} />
                ))}
              </Pie>
            </PieChart>
          </ResponsiveContainer>
          <strong>
            {vehicles.length}
            <small>Total</small>
          </strong>
        </div>
        <ul>
          {data.map((d) => (
            <li key={d.key}>
              <i style={{ background: d.color }} />
              {d.key}
              <b>{d.value}</b>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
export function OperationsHome() {
  const api = useApi(),
    area = useArea(),
    role = useCurrentRole(),
    scope = area === 'admin' ? undefined : api.workspace
  const assigned = api.identity.data?.enterpriseTools.find(
    (t) => t.workspace_id === api.workspace && t.user_id === (api.previewAccount || api.session?.user.id),
  )?.tools as string[] | undefined
  const finance = area === 'admin' || (role === 'admin' && (!assigned || assigned.includes('finance'))),
    fleet = area === 'admin' || !assigned || assigned.includes('fleet')
  const q = useShipments(scope)
  const stats = useQuery({
    queryKey: ['overview', api.session?.user.id, scope, finance, fleet],
    refetchInterval: 30000,
    queryFn: async () => {
      const filter: Record<string, string> = scope ? { workspace_id: scope } : {}
      const [events, vehicles, ledger] = await Promise.all([
        allRows(api.db!, 'sl_tracking_events', 'id,shipment_id,created_at', {
          ...filter,
          status: 'Delivered',
        }),
        fleet ? allRows(api.db!, 'sl_vehicles', 'id,status', filter) : [],
        finance
          ? allRows(api.db!, 'sl_ledger_entries', 'id,amount', { ...filter, account: 'gross_revenue' })
          : [],
      ])
      return { vehicles, ledger, events }
    },
  })
  if (q.error || stats.error) return <ErrorState error={q.error || stats.error} />
  if (!q.data || !stats.data) return <Loading />
  const rows = q.data,
    { events, vehicles, ledger } = stats.data
  const delivered = new Map(events.map((e) => [e.shipment_id, e]))
  const measured = rows.filter((s) => s.status === 'Delivered' && s.eta && delivered.has(s.id))
  const punctual = measured.filter(
    (s) => Date.parse(String(delivered.get(s.id)?.created_at)) <= Date.parse(String(s.eta)),
  )
  const cards = [
    ['Total Shipments', rows.length, rows.filter((s) => !closed(s)).length + ' active shipments', Boxes],
    [
      'On Time Delivery',
      measured.length ? ((100 * punctual.length) / measured.length).toFixed(1) + '%' : '—',
      measured.length
        ? punctual.length + ' of ' + measured.length + ' with an ETA'
        : 'No comparable deliveries',
      Timer,
    ],
    [
      'Active Vehicles',
      fleet ? vehicles.filter((v) => ['assigned', 'available'].includes(String(v.status))).length : '—',
      fleet ? 'Of ' + vehicles.length + ' fleet vehicles' : 'Restricted',
      Truck,
    ],
    [
      'Total Revenue',
      finance ? money(ledger.reduce((n, r) => n + Number(r.amount), 0)) : '—',
      finance ? 'Verified payments' : 'Restricted',
      Wallet,
    ],
  ] as const
  return (
    <div className="operations-home">
      <div className="command-metrics">
        {cards.map(([title, value, note, Icon]) => (
          <article className="panel" key={title}>
            <div>
              <span>{title}</span>
              <strong>{value}</strong>
              <small>{note}</small>
            </div>
            <i>
              <Icon size={23} />
            </i>
          </article>
        ))}
      </div>
      <div className="command-middle">
        <Overview rows={rows} events={Array.from(delivered.values())} />
        <TrackingPreview rows={rows} />
      </div>
      <div className="command-lower">
        <section className="panel">
          <div className="section-title">
            <h2>Recent Shipments</h2>
            <Link to={'/' + area + '/shipments'}>View all</Link>
          </div>
          {rows.slice(0, 5).map((r) => (
            <div className="recent-row" key={r.id}>
              <ShipmentLink area={area} shipment={r} />
              <span>
                {String(r.origin)} → {String(r.destination)}
              </span>
              <Badge value={r.status} />
            </div>
          ))}
          {!rows.length && <p>No recorded shipments.</p>}
        </section>
        {fleet ? (
          <Fleet vehicles={vehicles} />
        ) : (
          <section className="panel">
            <h2>Fleet Status</h2>
            <p>Restricted to fleet staff.</p>
          </section>
        )}
        <Alerts scope={scope} />
      </div>
    </div>
  )
}
