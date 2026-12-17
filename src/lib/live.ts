import { useEffect, useState } from 'react'
import { useApi } from './api'
import type { Fix, Point } from './journey'

export type Candidate = { driver: string; point: Point; ring: number }
function socket() {
  const url = new URL(import.meta.env.VITE_LIVE_URL || '/live', location.href)
  if (url.protocol === 'https:') url.protocol = 'wss:'
  if (url.protocol === 'http:') url.protocol = 'ws:'
  if (
    url.protocol !== 'wss:' &&
    !(url.protocol === 'ws:' && ['localhost', '127.0.0.1'].includes(url.hostname))
  )
    throw Error('A secure tracking connection is required.')
  return new WebSocket(url)
}

export function nearby(token: string, scope: string, point: Point, signal: AbortSignal) {
  return new Promise<Candidate[]>((resolve, reject) => {
    const ws = socket()
    const finish = () => ws.close()
    signal.addEventListener('abort', finish, { once: true })
    const timer = setTimeout(finish, 12000)
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'dispatch', scope, token }))
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data)
      if (m.type === 'ready') ws.send(JSON.stringify({ point }))
      if (m.type === 'nearby') {
        resolve(m.matches)
        finish()
      }
    }
    ws.onclose = (e) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      reject(
        Error(e.code === 4403 ? 'Dispatch access required.' : 'Live dispatch unavailable. Please retry.'),
      )
    }
  })
}

export function useLive(kind: 'watch' | 'driver', scope?: string, assignment?: unknown) {
  const token = useApi().session?.access_token
  const [state, set] = useState<{
    scope?: string
    token?: string
    assignment?: unknown
    fixes: Fix[]
    status: string
  }>({ fixes: [], status: '' })
  useEffect(() => {
    if (!scope || !token) {
      set({ fixes: [], status: '' })
      return
    }
    let disposed = false,
      ws: WebSocket | undefined,
      retry = 0,
      stale = 0,
      gps: number | undefined,
      pulse = 0,
      latest: GeolocationPosition | undefined
    function status(status: string, fixes: Fix[] = []) {
      if (!disposed) set({ scope, token, assignment, fixes, status })
    }
    function clear() {
      if (gps !== undefined) navigator.geolocation.clearWatch(gps)
      latest = undefined
      gps = undefined
      clearInterval(pulse)
      clearTimeout(stale)
    }
    function start() {
      status('Connecting…')
      try {
        ws = socket()
      } catch {
        status('Secure connection required')
        return
      }
      const channel = ws
      channel.onopen = () => channel.send(JSON.stringify({ kind, scope, token }))
      channel.onmessage = (e) => {
        if (disposed || channel !== ws) return
        const m = JSON.parse(e.data)
        if (m.type === 'ready') {
          if (kind === 'watch') {
            status('Waiting for driver')
            return
          }
          if (!navigator.geolocation) {
            channel.close(4400)
            return
          }
          status('Waiting for GPS')
          const send = () => {
            if (channel.readyState === 1 && latest && Date.now() - latest.timestamp < 25000)
              channel.send(JSON.stringify({ point: [latest.coords.longitude, latest.coords.latitude] }))
          }
          const report = (p: GeolocationPosition) => {
            if (disposed || channel.readyState !== 1 || (latest && p.timestamp <= latest.timestamp)) return
            latest = p
            send()
          }
          const onError = (error: GeolocationPositionError) => {
            if (disposed || channel.readyState !== 1) return
            if (error.code === 1) channel.close(4400)
            else if (!latest || Date.now() - latest.timestamp > 25000) status('Waiting for GPS')
          }
          gps = navigator.geolocation.watchPosition(report, onError, {
            enableHighAccuracy: true,
            maximumAge: 5000,
          })
          pulse = window.setInterval(() => {
            if (!latest || Date.now() - latest.timestamp >= 10000) {
              navigator.geolocation.getCurrentPosition(report, onError, {
                enableHighAccuracy: true,
                timeout: 10000,
                maximumAge: 0,
              })
            }
          }, 12000)
        }
        if (m.type === 'offline') {
          clearTimeout(stale)
          status('Driver offline')
        }
        if (m.type === 'fix' || m.type === 'published') {
          clearTimeout(stale)
          stale = window.setTimeout(() => status('Signal lost'), 31000 - (m.age || 0))
          if (m.type === 'published') status('Online')
          else
            set((prev) => ({
              scope,
              token,
              assignment,
              status: 'Live',
              fixes: [...prev.fixes.slice(-29), { point: m.point, time: m.time }],
            }))
        }
      }
      channel.onclose = (e) => {
        clear()
        if (disposed) return
        if (e.code === 4400) {
          status('Allow location access to go online')
          return
        }
        if (e.code === 4409) {
          status('Sharing on another device')
          return
        }
        status(e.code === 4403 ? 'No active assignment' : 'Reconnecting…')
        if (e.code === 4403 && kind === 'driver') {
          status('Linked driver account required')
          return
        }
        retry = window.setTimeout(start, e.code === 4403 ? 20000 : 4000 + Math.random() * 3000)
      }
    }
    start()
    return () => {
      disposed = true
      clear()
      clearTimeout(retry)
      ws?.close()
    }
  }, [kind, scope, token, assignment])
  return state.assignment === assignment && state.token === token && state.scope === scope
    ? { fixes: state.fixes, status: state.status }
    : { fixes: [], status: '' }
}
