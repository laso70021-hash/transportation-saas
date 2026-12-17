import { Link } from 'react-router-dom'
import { trackingPath } from '../lib/shipments'
import type { Row } from '../lib/types'
export function PackageThumbnail({ large = false }: { large?: boolean }) {
  const size = large ? 86 : 46
  return (
    <img
      className="carton"
      src="/assets/BOX.png"
      alt=""
      width={size}
      height={size}
      loading={large ? 'eager' : 'lazy'}
    />
  )
}
export function ShipmentLink({
  area,
  shipment,
  large = false,
}: {
  area: string
  shipment: Row
  large?: boolean
}) {
  return (
    <Link
      className="shipment-link"
      onClick={(e) => e.stopPropagation()}
      to={trackingPath(area, shipment.tracking_number)}
    >
      <PackageThumbnail large={large} />
      <b>{String(shipment.tracking_number)}</b>
    </Link>
  )
}
