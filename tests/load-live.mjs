import { attachLive } from '../live/hub.mjs'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import assert from 'node:assert/strict'
const scope = crypto.randomUUID(),
  server = createServer()
const hub = attachLive(server, {
  origins: [],
  authorize: async ({ token }) => ({ workspace: scope, driver: token, available: true }),
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const peers = []
const start = performance.now()
async function frame(ws, i) {
  const reply = once(ws, 'message', { signal: AbortSignal.timeout(20000) })
  ws.send(JSON.stringify({ point: [39.25 + (i % 80) * 0.001, -6.8 + Math.floor(i / 80) * 0.001] }))
  assert.equal(JSON.parse((await reply)[0]).type, 'published')
}
async function driver(i) {
  const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/live')
  peers.push(ws)
  await once(ws, 'open')
  const reply = once(ws, 'message')
  ws.send(JSON.stringify({ kind: 'driver', scope, token: crypto.randomUUID() }))
  assert.equal(JSON.parse((await reply)[0]).type, 'ready')
  await frame(ws, i)
}
try {
  for (let n = 0; n < 5000; n += 100) await Promise.all(Array.from({ length: 100 }, (_, i) => driver(n + i)))
  assert.equal(hub.fleet.rows.size, 5000)
  console.log('Connected', hub.wss.clients.size, 'drivers in', Math.round(performance.now() - start), 'ms')
  await new Promise((r) => setTimeout(r, 1050))
  const clock = performance.now()
  await Promise.all(peers.map((ws, i) => frame(ws, i + 1)))
  console.log('5000 movement acknowledgements in', Math.round(performance.now() - clock), 'ms')
  const times = []
  for (let i = 0; i < 500; i++) {
    const t = performance.now()
    assert.equal(hub.fleet.nearby(scope, [39.26 + (i % 50) * 0.001, -6.78], Date.now()).length, 9)
    times.push(performance.now() - t)
  }
  console.log(
    'H3 lookup p95',
    times.sort((a, b) => a - b)[474].toFixed(2),
    'ms. Combined client and server RSS',
    Math.round(process.memoryUsage().rss / 1048576),
    'MiB',
  )
} finally {
  for (const ws of peers) ws.terminate()
  server.close()
  hub.close()
}
