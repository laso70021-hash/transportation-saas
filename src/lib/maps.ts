import type { Candidate } from './live'
import type { Point } from './journey'
import type { FeatureCollection, Polygon, MultiPolygon } from 'geojson'
const raw = import.meta.env.VITE_MAPBOX_TOKEN
export const mapToken: string = raw?.startsWith('pk.') ? raw : ''
export type Zone = FeatureCollection<Polygon | MultiPolygon>
export type Place = { name: string; point: Point }
async function request(path: string, args: Record<string, string>, signal: AbortSignal) {
  if (!mapToken) throw Error('Mapbox is not configured.')
  const url = new URL('https://api.mapbox.com/' + path)
  url.search = new URLSearchParams({ ...args, access_token: mapToken }).toString()
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    cache: 'no-store',
  })
  if (!response.ok) throw Error('Mapbox request failed (' + response.status + '). Check coverage and access.')
  return response.json()
}
export async function searchPlaces(q: string, signal: AbortSignal): Promise<Place[]> {
  const result = await request('search/geocode/v6/forward', { q, limit: '5', autocomplete: 'false' }, signal)
  return result.features.map(
    (f: { properties: { full_address: string; name: string }; geometry: { coordinates: Point } }) => ({
      name: f.properties.full_address || f.properties.name,
      point: f.geometry.coordinates,
    }),
  )
}
export async function serviceArea(point: Point, signal: AbortSignal): Promise<Zone> {
  const zone = await request(
    'isochrone/v1/mapbox/driving/' + point.join(','),
    { contours_minutes: '15', polygons: 'true' },
    signal,
  )
  if (!zone.features?.length) throw Error('No coverage for this pickup.')
  return zone
}
export async function rankDrivers(candidates: Candidate[], pickup: Point, signal: AbortSignal) {
  if (!candidates.length) return []
  const coords = [...candidates.map((d) => d.point), pickup].map((p) => p.join(',')).join(';')
  const data = await request(
    'directions-matrix/v1/mapbox/driving-traffic/' + coords,
    {
      sources: candidates.map((_, i) => String(i)).join(';'),
      destinations: String(candidates.length),
      annotations: 'duration,distance',
    },
    signal,
  )
  if (data.code !== 'Ok' || !data.durations) throw Error('No driving times available.')
  return candidates
    .map((d, i) => ({
      ...d,
      seconds: data.durations[i]?.[0] as number,
      metres: data.distances?.[i]?.[0] as number,
    }))
    .filter((d) => Number.isFinite(d.seconds) && d.seconds >= 0)
    .sort((a, b) => a.seconds - b.seconds)
}
