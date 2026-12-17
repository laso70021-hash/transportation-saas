import { useQuery } from '@tanstack/react-query'
import { useApi } from './api'
import type { Row } from './types'
import { gps, type Stop } from './journey'
import { useLive } from './live'
import type { SupabaseClient } from '@supabase/supabase-js'

export const trackingPath = (area: string, code: unknown) =>
  '/' + area + '/tracking?code=' + encodeURIComponent(String(code))
export const closed = (s: Row) => ['Delivered', 'Cancelled', 'Returned'].includes(String(s.status))
export const exception = (s: Row) =>
  ['Exception', 'Failed Delivery', 'Returned', 'Delayed'].includes(String(s.status))
export const shipmentFields =
  'id,workspace_id,order_id,tracking_number,origin,destination,weight,mode,status,eta,driver_id,recipient_name,recipient_phone,booking_id,latitude,longitude,gps_at,created_at,updated_at'

export async function allRows(
  db: SupabaseClient,
  table: string,
  columns: string,
  filters: Record<string, string> = {},
) {
  const result: Row[] = []
  for (let start = 0; ;) {
    let q = db
      .from(table)
      .select(columns, { count: 'exact' })
      .order('id')
      .range(start, start + 499)
    for (const [field, value] of Object.entries(filters)) q = q.eq(field, value)
    const { data, error, count } = await q
    if (error) throw Error(error.message)
    result.push(...(data as unknown as Row[]))
    start += data.length
    if (!data.length || start >= (count ?? start)) return result
  }
}
export function useShipments(scope?: string, enabled = true) {
  const api = useApi()
  return useQuery({
    queryKey: ['journeys', scope, api.session?.user.id],
    enabled: enabled && !!api.session,
    queryFn: async () => {
      const data = await allRows(
        api.db!,
        'sl_shipments',
        shipmentFields,
        scope ? { workspace_id: scope } : {},
      )
      return data.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    },
    refetchInterval: 20000,
  })
}
export function useShipment(code: string, scope?: string) {
  const api = useApi()
  return useQuery({
    queryKey: ['shipment', code, scope, api.session?.user.id],
    enabled: !!api.session && !!code,
    queryFn: async () => {
      if (code.length > 128 || /[\x00-\x1f]/.test(code)) throw Error('Enter a valid tracking number.')
      const find = async (value: string) => {
        let q = api.db!.from('sl_shipments').select(shipmentFields).eq('tracking_number', value)
        if (scope) q = q.eq('workspace_id', scope)
        const { data, error } = await q.maybeSingle()
        if (error) throw Error('Shipment lookup failed. ' + error.message)
        return data as Row | null
      }
      return (await find(code)) ?? (code !== code.toUpperCase() ? await find(code.toUpperCase()) : null)
    },
    refetchInterval: 15000,
  })
}
export function useJourney(s: Row) {
  const { db, session } = useApi()
  const live = useLive('watch', !closed(s) && s.driver_id ? s.id : undefined, s.driver_id)
  const query = useQuery({
    queryKey: ['journey', session?.user.id, s.id, s.workspace_id],
    refetchInterval: 15000,
    queryFn: async () => {
      const id = s.id
      async function one(table: string, key: string, value: unknown) {
        if (!value) return
        const { data, error } = await db!.from(table).select('*').eq(key, value).maybeSingle()
        if (error) throw Error(error.message)
        return data as Row | undefined
      }
      async function plan() {
        const { data, error } = await db!
          .from('sl_shipment_plans')
          .select('stops,updated_at')
          .eq('shipment_id', id)
          .maybeSingle()
        if (error && !['PGRST205', '42P01'].includes(error.code)) throw Error(error.message)
        return {
          available: !error,
          stops: (data?.stops || []) as Stop[],
          revision: data?.updated_at as string | undefined,
        }
      }
      const related = (table: string) => allRows(db!, table, '*', { shipment_id: id })
      const [events, packages, booking, order, task, proof, itinerary, locations] = await Promise.all([
        related('sl_tracking_events'),
        related('sl_shipment_packages'),
        one('sl_bookings', 'id', s.booking_id),
        one('sl_orders', 'id', s.order_id),
        one('sl_delivery_tasks', 'shipment_id', id),
        one('sl_delivery_proofs', 'shipment_id', id),
        plan(),
        related('sl_location_updates'),
      ])
      const pickups = task?.vehicle_id && task.driver_id ? [] : await related('sl_pickups')
      const pickup = pickups
        .filter((p) => p.status !== 'cancelled')
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0]
      const [vehicle, driver, client] = await Promise.all([
        one('sl_vehicles', 'id', task?.vehicle_id || pickup?.vehicle_id),
        one('sl_drivers', 'id', task?.driver_id || s.driver_id || pickup?.driver_id),
        one('sl_clients', 'id', order?.client_id),
      ])
      events.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
      return {
        events,
        recorded: gps(locations, s),
        packages,
        booking,
        order,
        task: task || pickup,
        proof,
        itinerary,
        vehicle,
        driver,
        client,
        quantity: Number((booking?.shipment_details as Row | undefined)?.package_count) || packages.length,
        cargo:
          booking?.description ||
          packages
            .map((p) => p.description)
            .filter(Boolean)
            .join(', ') ||
          order?.description,
        plate: vehicle?.plate_number ? String(vehicle.plate_number) : undefined,
      }
    },
  })
  return {
    ...query,
    data: query.data
      ? {
          ...query.data,
          ...live,
          status:
            live.status ||
            (closed(s) ? 'Tracking ended' : s.driver_id ? 'Connecting…' : 'No assigned driver'),
        }
      : undefined,
  }
}
export type Journey = NonNullable<ReturnType<typeof useJourney>['data']>
