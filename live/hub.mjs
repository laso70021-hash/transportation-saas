import { latLngToCell, gridDiskDistances } from 'h3-js'
import { WebSocketServer, WebSocket } from 'ws'

export const lifetime = 30000
export const validPoint = (p) =>
  Array.isArray(p) &&
  p.length === 2 &&
  p.every(Number.isFinite) &&
  Math.abs(p[0]) <= 180 &&
  Math.abs(p[1]) <= 90
const cellOf = ([lon, lat]) => latLngToCell(lat, lon, 8)
const key = (workspace, id) => workspace + ':' + id
const send = (ws, obj) => {
  if (ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 32768) ws.send(JSON.stringify(obj))
}

export class Fleet {
  rows = new Map()
  cells = new Map()
  remove(id) {
    const row = this.rows.get(id)
    if (!row) return
    const set = this.cells.get(row.cell)
    set?.delete(id)
    if (!set?.size) this.cells.delete(row.cell)
    this.rows.delete(id)
  }
  put({ workspace, driver, available }, point, time) {
    if (!validPoint(point)) throw new Error('Invalid point')
    const id = key(workspace, driver),
      cell = key(workspace, cellOf(point))
    this.remove(id)
    this.rows.set(id, { driver, point, time, cell, available })
    if (!available) return
    if (!this.cells.has(cell)) this.cells.set(cell, new Set())
    this.cells.get(cell).add(id)
  }
  nearby(workspace, point, now) {
    const matches = []
    for (const [ring, cells] of gridDiskDistances(cellOf(point), 12).entries()) {
      for (const cell of cells) {
        for (const id of this.cells.get(key(workspace, cell)) || []) {
          const row = this.rows.get(id)
          if (row?.available && now - row.time < lifetime) {
            const [x, y] = row.point
            const d = ((x - point[0]) * Math.cos((point[1] * Math.PI) / 180)) ** 2 + (y - point[1]) ** 2
            matches.push({ driver: row.driver, point: row.point, ring, d })
          }
        }
      }
      if (matches.length >= 9) break
    }
    // Traffic Matrix allows nine sources plus the pickup.
    return matches
      .sort((a, b) => a.d - b.d)
      .slice(0, 9)
      .map(({ d, ...m }) => m)
  }
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function authorizeWith(env) {
  return async ({ token, kind, scope }) => {
    if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_PUBLISHABLE_KEY) throw Error('Missing configuration')
    const response = await fetch(env.VITE_SUPABASE_URL + '/rest/v1/rpc/sl_live_access', {
      method: 'POST',
      headers: {
        apikey: env.VITE_SUPABASE_PUBLISHABLE_KEY,
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ kind, scope_id: scope }),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    })
    if (response.status >= 500) throw Error('Auth unavailable')
    return response.ok ? response.json() : null
  }
}

export function attachLive(server, { authorize, origins, ttl = lifetime, refreshMs = undefined }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 8192, perMessageDeflate: false })
  const fleet = new Fleet(),
    owners = new Map(),
    viewers = new Map()
  function broadcast(id, fix) {
    for (const w of viewers.get(id) || [])
      send(w, fix ? { type: 'fix', point: fix.point, time: fix.time } : { type: 'offline' })
  }
  function drop(id) {
    fleet.remove(id)
    broadcast(id)
  }
  function upgrade(req, socket, head) {
    if (req.url !== '/live') return
    if (req.headers.origin && !origins.includes(req.headers.origin)) return socket.destroy()
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws))
  }
  server.on('upgrade', upgrade)
  const sweep = setInterval(
    () => {
      for (const [id, row] of fleet.rows) if (Date.now() - row.time >= ttl) drop(id)
      for (const ws of wss.clients) {
        if (ws.alive === false) {
          ws.terminate()
          continue
        }
        ws.alive = false
        ws.ping()
      }
    },
    Math.min(10000, ttl),
  )
  wss.on('connection', (ws) => {
    let login,
      auth,
      id,
      timer,
      busy = false,
      last = 0,
      validUntil = 0
    const deadline = setTimeout(() => ws.close(4401), 12000)
    ws.on('pong', () => {
      ws.alive = true
    })
    async function refresh() {
      try {
        const grant = await authorize(login)
        if (ws.readyState !== WebSocket.OPEN) return
        if (!grant?.workspace || (login.kind !== 'dispatch' && !grant.driver)) return ws.close(4403)
        const next = key(grant.workspace, grant.driver)
        if (auth && id !== next) return ws.close(4403)
        validUntil = Date.now() + 30000
        if (!auth) {
          id = next
          clearTimeout(deadline)
          if (login.kind === 'driver') {
            owners.get(id)?.close(4409)
            drop(id)
            owners.set(id, ws)
          } else if (login.kind === 'watch') {
            if (!viewers.has(id)) viewers.set(id, new Set())
            viewers.get(id).add(ws)
          }
          send(ws, { type: 'ready' })
          const row = fleet.rows.get(id)
          if (login.kind === 'watch' && row && Date.now() - row.time < ttl)
            send(ws, { type: 'fix', point: row.point, time: row.time, age: Date.now() - row.time })
        } else if (login.kind === 'driver' && auth.available !== grant.available && owners.get(id) === ws) {
          const row = fleet.rows.get(id)
          if (row) fleet.put(grant, row.point, row.time)
        }
        auth = grant
        timer = setTimeout(refresh, refreshMs ?? 15000 + Math.random() * 5000)
      } catch {
        ws.close(1013)
      }
    }
    ws.on('message', (bytes, binary) => {
      try {
        if (binary || ws.readyState !== WebSocket.OPEN) return ws.close(4400)
        const m = JSON.parse(bytes.toString())
        if (!login) {
          if (
            !['driver', 'watch', 'dispatch'].includes(m.kind) ||
            !uuid.test(m.scope) ||
            typeof m.token !== 'string' ||
            !m.token
          )
            return ws.close(4401)
          login = { kind: m.kind, scope: m.scope, token: m.token }
          void refresh()
          return
        }
        const now = Date.now()
        if (!auth || now > validUntil || !validPoint(m.point)) return ws.close(4400)
        if (login.kind === 'driver' && owners.get(id) === ws) {
          if (now - last < 900) return
          last = now
          fleet.put(auth, m.point, now)
          broadcast(id, fleet.rows.get(id))
          send(ws, { type: 'published', time: now })
        } else if (login.kind === 'dispatch') {
          if (now - last < 1000) return ws.close(4429)
          last = now
          send(ws, { type: 'nearby', matches: fleet.nearby(auth.workspace, m.point, now) })
        } else ws.close(4403)
      } catch {
        ws.close(4400)
      }
    })
    ws.on('close', () => {
      clearTimeout(timer)
      clearTimeout(deadline)
      if (owners.get(id) === ws) {
        owners.delete(id)
        drop(id)
      }
      const set = viewers.get(id)
      set?.delete(ws)
      if (set?.size === 0) viewers.delete(id)
    })
    ws.on('error', () => ws.terminate())
  })
  const close = () => {
    clearInterval(sweep)
    server.off('upgrade', upgrade)
    for (const ws of wss.clients) ws.terminate()
    wss.close()
  }
  server.once('close', close)
  return { fleet, wss, close }
}
