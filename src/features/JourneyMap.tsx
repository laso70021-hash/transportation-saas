import { mapToken, type Zone } from '../lib/maps'
import 'mapbox-gl/dist/mapbox-gl.css'
import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import workerURL from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'

import { LocateFixed, MapPinOff, Truck, Maximize2, Minimize2 } from 'lucide-react'
import type { Map as MapType, GeoJSONSource } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { Row } from '../lib/types'
import { type Point, type Stop, type Route, point, km, progress, requestRoad, isRoad } from '../lib/journey'

const endpoint = import.meta.env.VITE_ROAD_ROUTING_URL as string | undefined
export function useRoad(shipment: Row, stops: Stop[]) {
  const supported = isRoad(shipment.mode)
  const reason = !supported
    ? 'Route geometry unavailable for this transport mode.'
    : stops.length < 2
      ? 'Route unavailable. Origin and destination coordinates are required.'
      : !endpoint && !mapToken
        ? 'Road routing is not configured.'
        : ''
  const q = useQuery({
    queryKey: ['road', shipment.id, endpoint, stops.map(point)],
    enabled: !reason,
    queryFn: ({ signal }) => requestRoad(endpoint || '', stops, signal, mapToken),
    staleTime: 300000,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  const [choice, choose] = useState(0)
  const routes = reason || q.error ? [] : q.data || []
  return {
    route: routes[choice] || (routes[0] as Route | undefined),
    routes,
    choice: routes[choice] ? choice : 0,
    choose,
    refresh: q.refetch,
    reason: reason || q.error?.message || (q.isPending ? 'Calculating route…' : ''),
  }
}
type Props = {
  stops: Stop[]
  position?: Point
  plate?: string
  route?: Route
  reason?: string
  zone?: Zone
  compact?: boolean
  children?: React.ReactNode
}
const line = (points?: Point[]) => ({
  type: 'FeatureCollection' as const,
  features:
    points && points.length > 1
      ? [
          {
            type: 'Feature' as const,
            properties: {},
            geometry: { type: 'LineString' as const, coordinates: points },
          },
        ]
      : [],
})

async function mapLibrary() {
  if (mapToken) {
    const box = (await import('mapbox-gl')).default
    return box as unknown as typeof import('maplibre-gl')
  }
  return import('maplibre-gl')
}
export function JourneyMap({ stops, position, plate, route, reason, compact, zone, children }: Props) {
  const div = useRef<HTMLDivElement>(null),
    truck = useRef<SVGSVGElement>(null)
  const activeMap = useRef<MapType | undefined>(undefined)
  const [map, setMap] = useState<MapType>(),
    [error, fail] = useState(''),
    [retry, reset] = useState(0),
    [full, expand] = useState(false)
  const visible = !!position || stops.length > 0
  const fixedKey = JSON.stringify(stops),
    gpsKey = JSON.stringify(position)
  const path = route?.points
  const match = position && route ? progress(route, position) : undefined
  function center() {
    if (!map || activeMap.current !== map) return
    const coords = [...(path || []), ...stops.map(point), position].filter((p): p is Point => !!p)
    if (!coords.length) return
    if (zone && !path)
      for (const feature of zone.features)
        for (const p of feature.geometry.type === 'Polygon'
          ? feature.geometry.coordinates.flat()
          : feature.geometry.coordinates.flat(2))
          coords.push([p[0], p[1]])
    const [w, s, e, n] = coords.reduce(
      ([w, s, e, n], [x, y]) => [Math.min(w, x), Math.min(s, y), Math.max(e, x), Math.max(n, y)],
      [180, 90, -180, -90],
    )
    const narrow = map.getContainer().clientWidth < 600
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      {
        padding: { top: 50, right: 65, bottom: narrow || (compact && !full) ? 60 : 90, left: 65 },
        maxZoom: 14,
        duration: 0,
      },
    )
  }
  useEffect(() => {
    if (!visible || !div.current) return
    let m: MapType | undefined,
      disposed = false
    fail('')
    mapLibrary()
      .then((lib) => {
        if (disposed) return
        if (!mapToken) lib.setWorkerUrl(workerURL)
        const node = div.current!
        m = new lib.Map({
          ...(mapToken ? { accessToken: mapToken, logoPosition: 'bottom-left' as const } : {}),
          container: node,
          attributionControl: false,
          center: position || point(stops[0])!,
          zoom: 10,
          scrollZoom: false,
          style: mapToken
            ? 'mapbox://styles/mapbox/dark-v11'
            : {
                version: 8,
                sources: {
                  osm: {
                    type: 'raster',
                    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
                    tileSize: 256,
                    maxzoom: 19,
                    attribution:
                      '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors</a>',
                  },
                },
                layers: [
                  {
                    id: 'streets',
                    type: 'raster',
                    source: 'osm',
                    paint: {
                      'raster-saturation': -0.92,
                      'raster-brightness-min': 0.96,
                      'raster-brightness-max': 0.025,
                      'raster-contrast': 0.14,
                    },
                  },
                ],
              },
        })
        m.addControl(new lib.NavigationControl({ showCompass: false }), 'top-right')
        m.addControl(new lib.AttributionControl({ compact: true }), 'bottom-right')
        m.on('error', () => {
          if (!disposed) fail('Map tiles unavailable. Check your connection.')
        })
        m.on('style.load', () => {
          if (disposed || !m || m.getSource('plan')) return
          m.addSource('area', { type: 'geojson', data: line() })
          m.addLayer({
            id: 'coverage',
            source: 'area',
            type: 'fill',
            paint: { 'fill-color': '#8B5CF6', 'fill-opacity': 0.23, 'fill-outline-color': '#b197ff' },
          })
          for (const id of ['plan', 'covered']) {
            m.addSource(id, { type: 'geojson', data: line() })
            m.addLayer({
              id,
              type: 'line',
              source: id,
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: { 'line-width': 5, 'line-color': id === 'plan' ? '#8B5CF6' : '#22C55E' },
            })
          }
          activeMap.current = m
          setMap(m)
        })
      })
      .catch(() => {
        if (!disposed) fail('Interactive map unavailable. Check WebGL and your connection.')
      })
    return () => {
      disposed = true
      activeMap.current = undefined
      setMap(undefined)
      m?.remove()
    }
  }, [visible, retry])
  useEffect(() => {
    if (!map || activeMap.current !== map || !div.current) return
    const observer = new ResizeObserver(() => {
      if (activeMap.current !== map) return
      map.resize()
      center()
    })
    observer.observe(div.current)
    center()
    return () => observer.disconnect()
  }, [map, path, fixedKey, full, !!position, zone])
  useEffect(() => {
    if (!map || activeMap.current !== map) return
    if (position && !map.getBounds().contains(position)) center()
    ;(map.getSource('plan') as GeoJSONSource)?.setData(line(path))
    ;(map.getSource('covered') as GeoJSONSource)?.setData(line(match?.completed))
  }, [map, path, gpsKey])
  useEffect(() => {
    if (map && map === activeMap.current) (map.getSource('area') as GeoJSONSource)?.setData(zone || line())
  }, [map, zone])
  useEffect(() => {
    if (!map || activeMap.current !== map) return
    const clean: Array<() => void> = []
    let active = true
    mapLibrary().then(({ Marker, Popup }) => {
      if (!active || map !== activeMap.current) return
      function add(xy: Point, title: string, kind: string, index?: number) {
        const el = document.createElement('button')
        el.type = 'button'
        el.className = 'journey-pin ' + kind
        el.setAttribute('aria-label', title)
        if (kind === 'vehicle' && truck.current) el.appendChild(truck.current.cloneNode(true))
        else el.textContent = String(index)
        if (kind !== 'stop') {
          const label = document.createElement('span')
          label.textContent = title
          el.appendChild(label)
        }
        const marker = new Marker({ element: el })
          .setLngLat(xy)
          .setPopup(new Popup({ offset: 22, closeButton: false }).setText(title))
          .addTo(map!)
        clean.push(() => {
          marker.remove()
        })
      }
      stops.forEach((p, i) => {
        const xy = point(p)
        if (xy) add(xy, p.name, i === 0 ? 'origin' : i === stops.length - 1 ? 'destination' : 'stop', i + 1)
      })
      if (position) add(position, plate || 'Last GPS', 'vehicle')
    })
    return () => {
      active = false
      clean.forEach((f) => f())
    }
  }, [map, fixedKey, gpsKey, plate])
  useEffect(() => {
    if (!full) return
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') expand(false)
    }
    window.addEventListener('keydown', close)
    return () => window.removeEventListener('keydown', close)
  }, [full])
  return (
    <div className={'journey-map ' + (compact ? 'small-map ' : '') + (full ? 'map-full' : '')}>
      {visible ? (
        <>
          <span hidden>
            <Truck size={16} ref={truck} />
          </span>
          <div className="map-canvas" ref={div} aria-label="Shipment map" />
          <div className="map-tools">
            <button title="Recenter" aria-label="Recenter" onClick={center}>
              <LocateFixed size={16} />
            </button>
            <button aria-label={full ? 'Exit full screen' : 'Full screen map'} onClick={() => expand(!full)}>
              {full ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            </button>
          </div>
          {error ? (
            <div className="map-fault" role="alert">
              {error} <button onClick={() => reset((n) => n + 1)}>Retry</button>
            </div>
          ) : (
            <>
              {reason && <span className="map-fault">{reason}</span>}
              {route && (
                <div className="road-key">
                  <span>Planned route</span>
                  {match && (
                    <>
                      <span>Covered</span>
                      <b>{km(match.remaining)} left</b>
                    </>
                  )}
                </div>
              )}
              {children}
            </>
          )}
        </>
      ) : (
        <div className="no-fix">
          <MapPinOff size={23} />
          <strong>No live GPS signal</strong>
          <span>{reason || 'Route coordinates unavailable.'}</span>
        </div>
      )}
    </div>
  )
}
