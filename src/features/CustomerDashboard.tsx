import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Package, Check, Truck, TriangleAlert, MapPin, ChevronRight, Headphones } from 'lucide-react'
import { useRows, useApi } from '../lib/api'
import { closed, exception, useShipments } from '../lib/shipments'
import { dateTime } from '../lib/journey'
import { PackageThumbnail } from '../components/PackageThumbnail'
import { Badge, ErrorState, Loading } from '../components/Empty'
import { ShipmentDetail } from './LiveTracking'
import { Alerts } from './OperationsHome'

export function CustomerDashboard() {
  const api = useApi(),
    shipments = useShipments(),
    addresses = useRows('sl_addresses'),
    orders = useRows('sl_orders')
  const [id, choose] = useState<string | null>()
  if (shipments.error) return <ErrorState error={shipments.error} />
  if (!shipments.data) return <Loading />
  const rows = shipments.data,
    active = rows.filter((s) => !closed(s))
  const selected =
    id === null ? null : rows.find((s) => s.id === id) || (id === undefined ? active[0] || rows[0] : null)
  const name = String(
    api.identity.data?.profile?.display_name || api.session?.user.email?.split('@')[0] || '',
  ).split(' ')[0]
  const cards = [
    ['Active Shipments', active.length, Package],
    ['Delivered', rows.filter((s) => s.status === 'Delivered').length, Check],
    ['In Transit', rows.filter((s) => s.status === 'In Transit').length, Truck],
    ['Exceptions', rows.filter(exception).length, TriangleAlert],
  ] as const
  return (
    <div
      className={'customer-home ' + (selected ? 'has-detail ' : '') + (id && selected ? 'chose-detail' : '')}
    >
      <div className="section-title customer-title">
        <div>
          <h1>Welcome back, {name}</h1>
          <p>Track your shipments and manage delivery updates.</p>
        </div>
        <div className="button-row">
          <Link className="ui-button primary" to="/account/tracking">
            <MapPin size={16} />
            Track Shipment
          </Link>
          <Link className="ui-button outline" to="/account/tickets?create=1">
            <Headphones size={16} />
            Contact Support
          </Link>
        </div>
      </div>
      <div className="customer-columns">
        <div className="customer-left">
          <div className="customer-counts">
            {cards.map(([label, n, Icon]) => (
              <article className="panel" key={label}>
                <i>
                  <Icon size={16} />
                </i>
                <span>{label}</span>
                <strong>{n}</strong>
              </article>
            ))}
          </div>
          <section className="panel">
            <div className="section-title">
              <h2>Active Shipments</h2>
              <Link to="/account/shipments">View all →</Link>
            </div>
            {active.map((s) => (
              <button
                key={s.id}
                className="active-package"
                aria-pressed={s.id === selected?.id}
                onClick={() => {
                  choose(s.id)
                  window.scrollTo(0, 0)
                }}
              >
                <PackageThumbnail />
                <span>
                  <b>{String(s.tracking_number)}</b>
                  <small>
                    {String(s.mode)} · {Number(s.weight) > 0 ? s.weight + ' kg' : 'Weight unavailable'}
                  </small>
                  <small>
                    {String(s.origin)} → {String(s.destination)}
                  </small>
                </span>
                <span>
                  <Badge value={s.status} />
                  <small>ETA · {dateTime(s.eta)}</small>
                </span>
                <ChevronRight size={14} />
              </button>
            ))}
            {!active.length && (
              <p>
                No active shipments. <Link to="/account/discover">Discover services</Link>
              </p>
            )}
          </section>
          <div className="customer-pair">
            <section className="panel">
              <div className="section-title">
                <h2>Recent Orders</h2>
                <Link to="/account/orders">View all</Link>
              </div>
              {orders.error ? (
                <ErrorState error={orders.error} />
              ) : orders.isPending ? (
                <Loading />
              ) : (
                orders.data.rows.slice(0, 3).map((o) => {
                  const s = rows.find((v) => v.order_id === o.id)
                  const content = (
                    <>
                      <PackageThumbnail />
                      <span>
                        <b>{String(s?.tracking_number || o.reference)}</b>
                        <small>{dateTime(o.created_at)}</small>
                      </span>
                    </>
                  )
                  return s ? (
                    <button
                      className="recent-order"
                      key={o.id}
                      onClick={() => {
                        choose(s.id)
                        window.scrollTo(0, 0)
                      }}
                    >
                      {content}
                    </button>
                  ) : (
                    <Link key={o.id} className="recent-order" to={'/account/orders?request=' + o.id}>
                      {content}
                    </Link>
                  )
                })
              )}
              {orders.data?.count === 0 && <p>No saved orders.</p>}
            </section>
            <section className="panel">
              <div className="section-title">
                <h2>Saved Addresses</h2>
                <Link to="/account/addresses">Manage</Link>
              </div>
              {addresses.error ? (
                <ErrorState error={addresses.error} />
              ) : (
                addresses.data?.rows.slice(0, 3).map((a) => (
                  <Link className="recent-order" key={a.id} to={'/account/addresses?request=' + a.id}>
                    <MapPin size={16} />
                    <span>
                      <b>{String(a.name)}</b>
                      <small>
                        {String(a.address)}, {String(a.city)}
                      </small>
                    </span>
                  </Link>
                ))
              )}
              {addresses.data?.count === 0 && <Link to="/account/addresses?create=1">Add an address →</Link>}
            </section>
          </div>
          <Alerts />
        </div>
        {selected && (
          <ShipmentDetail
            key={selected.id}
            s={selected}
            close={() => {
              choose(null)
              window.scrollTo(0, 0)
            }}
          />
        )}
      </div>
    </div>
  )
}
