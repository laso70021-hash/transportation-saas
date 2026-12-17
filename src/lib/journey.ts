import type { Row } from './types'
export type Point = [number, number]
export type Stop = { name: string; latitude: number; longitude: number; planned_at?: string | null }
export type Fix = { point: Point; time: number }
export type Leg = { distance: number; duration: number; steps: string[] }
export type Route = { points: Point[]; distance: number; duration: number; legs: Leg[] }
export const missing = 'Not recorded'
export const fmt = (v: unknown) =>
  (typeof v === 'string' && v.trim()) || (typeof v === 'number' && String(v)) || missing
export const dateTime = (v: unknown) =>
  v && Number.isFinite(new Date(String(v)).valueOf())
    ? new Date(String(v)).toLocaleString('en-GB', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })
    : missing
export const km = (m?: number) =>
  m == null ? missing : (m / 1000).toLocaleString('en-GB', { maximumFractionDigits: 2 }) + ' km'
export function duration(seconds?: number) {
  if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return missing
  const mins = Math.ceil(seconds / 60)
  if (mins >= 1440) return Math.floor(mins / 1440) + 'd ' + Math.floor((mins % 1440) / 60) + 'h'
  return mins >= 60 ? Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm' : mins + ' min'
}
export function point(p: { latitude?: unknown; longitude?: unknown } | Row): Point | undefined {
  const { latitude: y, longitude: x } = p
  if (typeof x === 'number' && typeof y === 'number' && Math.abs(x) <= 180 && Math.abs(y) <= 90) return [x, y]
}
export function gps(history: Row[], shipment: Row) {
  const fixes: Fix[] = []
  for (const row of [...history, { ...shipment, created_at: String(shipment.gps_at) }]) {
    const xy = point(row),
      time = Date.parse(String(row.created_at))
    if (xy && Number.isFinite(time)) fixes.push({ point: xy, time })
  }
  return fixes.sort((a, b) => a.time - b.time).filter((v, i, a) => i === 0 || v.time !== a[i - 1].time)
}
export function metres(a: Point, b: Point) {
  const r = Math.PI / 180
  const h =
    Math.sin(((a[1] - b[1]) * r) / 2) ** 2 +
    Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((a[0] - b[0]) * r) / 2) ** 2
  return 12742000 * Math.asin(Math.min(1, Math.sqrt(h)))
}
export function telemetry(fixes: Fix[]) {
  if (fixes.length < 2) return {}
  let distance = 0,
    speed
  for (let i = 1; i < fixes.length; i++) {
    const delta = metres(fixes[i - 1].point, fixes[i].point)
    distance += delta
    speed = (delta * 3600) / (fixes[i].time - fixes[i - 1].time)
  }
  return { distance, speed, average: (distance * 3600) / (fixes.at(-1)!.time - fixes[0].time) }
}
// Project a recorded fix onto the closest road segment. Never advance from a shipment status.
export function progress(route: Route, fix: Point) {
  const points = route.points,
    cos = Math.cos((fix[1] * Math.PI) / 180)
  let total = 0,
    at = 0,
    index = 0,
    best = Infinity,
    match = points[0]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i],
      dx = (b[0] - a[0]) * cos,
      dy = b[1] - a[1]
    const t = Math.max(
      0,
      Math.min(1, ((fix[0] - a[0]) * cos * dx + (fix[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)),
    )
    const mid: Point = [a[0] + (b[0] - a[0]) * t, a[1] + dy * t]
    const dist = metres(fix, mid),
      length = metres(a, b)
    if (dist < best) {
      best = dist
      at = total + length * t
      index = i
      match = mid
    }
    total += length
  }
  if (best > 150 || !total) return
  const remaining = route.distance * (1 - at / total)
  let seconds = 0,
    left = remaining
  for (const leg of [...route.legs].reverse()) {
    if (left <= 0) break
    seconds += leg.duration * Math.min(1, left / (leg.distance || 1))
    left -= leg.distance
  }
  return { completed: [...points.slice(0, index), match], remaining, seconds }
}
export const isRoad = (mode: unknown) =>
  /^(road( freight| transport)?|truck(ing)?|last.mile)$/i.test(String(mode).trim())
export async function requestRoad(
  base: string,
  stops: Stop[],
  signal?: AbortSignal,
  token?: string,
): Promise<Route[]> {
  if (!base && !token) throw Error('Road routing is not configured.')
  if (stops.length < 2 || stops.some((s) => !point(s))) throw Error('Route coordinates are missing.')
  const root = base.replace(/\/+$/, '').replace(/\/route\/v1\/driving$/, '')
  const url = new URL(
    (token ? 'https://api.mapbox.com/directions/v5/mapbox/driving-traffic/' : root + '/route/v1/driving/') +
      stops.map((s) => point(s)!.join(',')).join(';'),
  )
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname))
    throw Error('The routing provider requires HTTPS.')
  url.search = new URLSearchParams({
    ...(token ? { access_token: token, exclude: 'ferry', language: 'en' } : {}),
    steps: 'true',
    overview: 'full',
    geometries: 'geojson',
    alternatives: stops.length === 2 ? 'true' : 'false',
  }).toString()
  const resp = await fetch(url, {
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'strict-origin-when-cross-origin',
  })
  if (!resp.ok) throw Error('Road routing unavailable. Check the provider and retry.')
  const data = await resp.json()
  const valid = (v: number) => Number.isFinite(v) && v >= 0
  if (
    data.code !== 'Ok' ||
    !Array.isArray(data.routes) ||
    !data.routes.length ||
    data.waypoints?.some((w: { distance: number }) => w.distance > 1000)
  )
    throw Error('No matching road route. Verify the stops and transport mode.')
  const routes: Route[] = []
  for (const r of data.routes) {
    const points: Point[] = r.geometry?.coordinates
    if (
      r.geometry?.type !== 'LineString' ||
      !Array.isArray(points) ||
      points.length < 2 ||
      points.some((p) => !Array.isArray(p) || !point({ longitude: p[0], latitude: p[1] })) ||
      !valid(r.distance) ||
      !valid(r.duration) ||
      r.legs?.length !== stops.length - 1
    )
      continue
    const legs: Leg[] = []
    for (const leg of r.legs) {
      if (
        !valid(leg.distance) ||
        !valid(leg.duration) ||
        !Array.isArray(leg.steps) ||
        leg.steps.some((s: { mode: string }) => s.mode !== 'driving')
      )
        break
      const steps = leg.steps.map(
        (s: {
          maneuver: { type: string; modifier?: string; exit?: number; instruction?: string }
          name: string
          distance: number
        }) => {
          const m = s.maneuver
          if (m.instruction) return m.instruction + ' · ' + km(s.distance)
          return [
            m.type.replaceAll('_', ' '),
            m.modifier,
            m.exit ? 'exit ' + m.exit : '',
            s.name ? '· ' + s.name : '',
            km(s.distance),
          ]
            .filter(Boolean)
            .join(' ')
        },
      )
      legs.push({ steps, distance: leg.distance, duration: leg.duration })
    }
    if (legs.length === stops.length - 1)
      routes.push({ points, distance: r.distance, duration: r.duration, legs })
  }
  if (!routes.length)
    throw Error('No supported all-road route. Ferry, air and sea segments require separate geometry.')
  return routes
}
export const milestones = ['Order Created', 'Picked Up', 'In Transit', 'Out for Delivery', 'Delivered']
export function stages(s: Row, events: Row[]) {
  const current = ['Pending', 'Processing'].includes(String(s.status))
    ? 0
    : milestones.indexOf(String(s.status))
  return milestones.map((name, i) => {
    const event = [...events].reverse().find((e) => e.status === name)
    const done = i === 4 ? s.status === 'Delivered' : i !== current && (!i || !!event)
    return {
      name,
      done,
      active: i === current && i !== 4,
      skipped: i < current && !done,
      time: !i ? s.created_at : event?.created_at,
      location: event?.location,
    }
  })
}
