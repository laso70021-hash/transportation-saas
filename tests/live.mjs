import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { attachLive, Fleet, validPoint, authorizeWith } from '../live/hub.mjs'
const workspace = crypto.randomUUID(),
  driver = crypto.randomUUID(),
  point = [39.27, -6.81]
test('H3 workspace isolation, ring expansion, movement, availability and expiry', () => {
  const index = new Fleet()
  for (const bad of [null, [0, 91], [181, 0], [0, NaN], ['0', 0]]) assert.ok(!validPoint(bad))
  index.put({ workspace, driver, available: true }, [39.284, -6.81], 0)
  index.put({ workspace: 'foreign', driver, available: true }, point, 0)
  assert.ok(index.nearby(workspace, point, 100)[0].ring > 0)
  index.put({ workspace, driver, available: true }, point, 100)
  assert.equal(index.nearby(workspace, point, 100)[0].ring, 0)
  assert.deepEqual(index.nearby(workspace, point, 30100), [])
  index.put({ workspace, driver, available: false }, point, 200)
  assert.deepEqual(index.nearby(workspace, point, 201), [])
})
test('access RPC receives only authorization scope', async (t) => {
  t.mock.method(globalThis, 'fetch', async (_, args) => {
    assert.deepEqual(JSON.parse(args.body), { kind: 'driver', scope_id: workspace })
    return Response.json({ workspace, driver })
  })
  const grant = await authorizeWith({
    VITE_SUPABASE_URL: 'https://example.invalid',
    VITE_SUPABASE_PUBLISHABLE_KEY: 'test',
  })({ kind: 'driver', token: 'test', scope: workspace, point })
  assert.equal(grant.driver, driver)
})
test('real sockets authenticate, match, stream and clear positions', { timeout: 10000 }, async (t) => {
  const server = createServer()
  const hub = attachLive(server, {
    origins: [],
    ttl: 500,
    authorize: async ({ kind, token }) =>
      token === 'authorized'
        ? { workspace, driver: kind === 'dispatch' ? undefined : driver, available: true }
        : null,
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => {
    hub.close()
    server.close()
  })
  const receive = async (ws) => JSON.parse((await once(ws, 'message'))[0])
  async function open(kind, token = 'authorized') {
    const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/live')
    await once(ws, 'open')
    ws.send(JSON.stringify({ kind, scope: workspace, token }))
    if (token === 'authorized') assert.equal((await receive(ws)).type, 'ready')
    return ws
  }
  const rejected = await open('watch', 'bad')
  assert.equal((await once(rejected, 'close'))[0], 4403)
  const d = await open('driver'),
    w = await open('watch'),
    op = await open('dispatch')
  const fix = receive(w)
  d.send(JSON.stringify({ point, driver: 'ignored' }))
  assert.deepEqual((await fix).point, point)
  op.send(JSON.stringify({ point }))
  assert.equal((await receive(op)).matches[0].driver, driver)
  assert.equal((await receive(w)).type, 'offline')
  assert.equal(hub.fleet.rows.size, 0)
  const next = await open('driver')
  const update = receive(w)
  next.send(JSON.stringify({ point }))
  await update
  const stopped = receive(w)
  next.close()
  assert.equal((await stopped).type, 'offline')
  assert.equal(hub.fleet.cells.size, 0)
})

test('a changed assignment disconnects an existing viewer', { timeout: 5000 }, async (t) => {
  const server = createServer()
  let assigned = driver
  const hub = attachLive(server, {
    origins: [],
    refreshMs: 80,
    authorize: async () => ({ workspace, driver: assigned }),
  })
  t.after(() => {
    hub.close()
    server.close()
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const viewer = new WebSocket('ws://127.0.0.1:' + server.address().port + '/live')
  await once(viewer, 'open')
  viewer.send(JSON.stringify({ kind: 'watch', scope: crypto.randomUUID(), token: 'test' }))
  assert.equal(JSON.parse((await once(viewer, 'message'))[0]).type, 'ready')
  assigned = crypto.randomUUID()
  assert.equal((await once(viewer, 'close'))[0], 4403)
})
