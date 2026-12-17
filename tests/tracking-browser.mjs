import { chromium } from 'playwright-core'
import { createServer, loadEnv } from 'vite'
import { createServer as httpServer } from 'node:http'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import fs from 'node:fs'
import assert from 'node:assert/strict'

// Real WebSocket server, local PostgreSQL authorization, isolated account sessions.
export async function runTracking({ w, shipmentId, driverId, accounts, authorize }) {
  const mapbox = process.env.TEST_MAPBOX === '1'
  const routing = mapbox || !!process.env.TEST_OSRM
  const mapToken = mapbox ? loadEnv('test', process.cwd()).VITE_MAPBOX_TOKEN : ''
  if (mapbox) assert.ok(mapToken?.startsWith('pk.'), 'Set a public Mapbox token')
  const rpc = httpServer(async (req, res) => {
    try {
      assert.equal(req.url, '/rest/v1/rpc/sl_live_access')
      assert.equal(req.headers.apikey, 'sb_publishable_test')
      let body = ''
      for await (const chunk of req) body += chunk
      const args = JSON.parse(body)
      assert.deepEqual(Object.keys(args).sort(), ['kind', 'scope_id'])
      const grant = await authorize(req.headers.authorization.slice(7), args.kind, args.scope_id)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(grant))
    } catch {
      res.writeHead(500)
      res.end()
    }
  })
  rpc.listen(0, '127.0.0.1')
  await once(rpc, 'listening')
  process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:' + rpc.address().port
  process.env.VITE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_test'
  const server = await createServer({
    mode: 'test',
    server: { host: '127.0.0.1', port: 5297, strictPort: true },
    define: {
      'import.meta.env.VITE_LIVE_URL': JSON.stringify('/live'),
      'import.meta.env.VITE_MAPBOX_TOKEN': JSON.stringify(mapToken),
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://tracking.invalid'),
      'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('sb_publishable_test'),
      'import.meta.env.VITE_ROAD_ROUTING_URL': JSON.stringify(
        process.env.TEST_OSRM ? 'http://127.0.0.1:5298' : '',
      ),
    },
  })
  await server.listen()
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-swiftshader'] })
  const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, serviceWorkers: 'block' })
  const errors = []
  page.setDefaultTimeout(30000)
  page.on('console', (m) => {
    if (m.type() === 'error' && /worker failed|unmount a root|TypeError|ReferenceError/i.test(m.text()))
      errors.push(m.text().slice(0, 100))
  })
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message)
  })
  const date = (n) => new Date(Date.now() - n * 86400000).toISOString()
  const places = ['Berlin', 'Mitte', 'Moabit', 'Tiergarten', 'Kreuzberg', 'Charlottenburg']
  const shipments = ['In Transit', 'Picked Up', 'Delivered', 'Exception', 'Delivered', 'Processing'].map(
    (status, i) => ({
      id: crypto.randomUUID(),
      workspace_id: w,
      order_id: 'o' + i,
      tracking_number: 'SW-TEST-' + i,
      mode: 'Road Freight',
      status,
      weight: 12,
      origin: places[i],
      destination: places[(i + 1) % 6],
      created_at: date(i + 2),
      updated_at: date(i),
      eta: date(i - 2),
    }),
  )
  const s = shipments[0],
    stops = [
      { name: 'Berlin', latitude: 52.517037, longitude: 13.38886 },
      { name: 'Mitte', latitude: 52.529407, longitude: 13.397634 },
    ]
  s.id = shipmentId
  s.driver_id = driverId
  let role = 'provider',
    records = shipments,
    bad = false
  const data = (role, user) => ({
    sl_drivers: [
      {
        id: driverId,
        workspace_id: w,
        user_id: accounts.get('driver'),
        name: 'Test driver',
        status: 'assigned',
      },
    ],
    sl_workspaces: [{ id: w, name: 'Test company', status: 'active' }],
    sl_memberships: ['provider', 'driver'].includes(role)
      ? [{ user_id: user.id, workspace_id: w, role: role === 'driver' ? 'driver' : 'admin' }]
      : [],
    sl_platform_admins: role === 'admin' ? [{ user_id: user.id }] : [],
    sl_profiles: [{ id: user.id, display_name: 'Alex Example' }],
    sl_shipments: records,
    sl_orders: records.map((r, i) => ({
      id: r.order_id,
      reference: 'Order ' + i,
      description: 'Test parcel',
      created_at: r.created_at,
    })),
    sl_shipment_plans: [{ shipment_id: s.id, stops, updated_at: date(1) }],
    sl_tracking_events: records.map((r, i) => ({
      id: r.id,
      shipment_id: r.id,
      status: r.status,
      created_at: date(i),
      message: 'Recorded checkpoint',
    })),
    sl_shipment_packages: [{ shipment_id: s.id, description: 'Test parcel' }],
    sl_vehicles: ['assigned', 'available', 'maintenance', 'inactive'].map((status, i) => ({
      id: 'v' + i,
      plate_number: 'TEST-' + i,
      status,
      type: 'Truck',
      capacity_kg: 500,
    })),
    sl_delivery_tasks: [{ shipment_id: s.id, driver_id: driverId, vehicle_id: 'v0', status: 'accepted' }],
    sl_ledger_entries: [{ account: 'gross_revenue', amount: 145000 }],
    sl_addresses: [{ id: 'office', name: 'Office', city: 'Berlin', address: 'Mitte' }],
    sl_notifications: records.slice(0, 3).map((r) => ({
      id: r.id,
      workspace_id: w,
      message: r.tracking_number + ' · ' + r.status,
      created_at: r.created_at,
    })),
  })
  const base = 'http://127.0.0.1:5297'
  const folder = '.development/tracking-tests' + (mapbox ? '/mapbox' : routing ? '' : '/no-routing')
  fs.mkdirSync(folder, { recursive: true })
  async function session(page, getRole) {
    await page.addInitScript((accounts) => {
      const role = location.pathname.split('/')[1]
      const token = accounts[role] ? role : 'account'
      const user = { id: accounts[token], email: token + '@example.invalid' }
      localStorage.setItem(
        'sb-tracking-auth-token',
        JSON.stringify({
          user,
          access_token: token,
          refresh_token: 'test',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        }),
      )
      localStorage.setItem('sl.cookie-choice', 'essential')
    }, Object.fromEntries(accounts))
    await page.route('https://tracking.invalid/**', async (route) => {
      const req = route.request(),
        url = new URL(req.url()),
        table = url.pathname.split('/').at(-1)
      if (bad && table === 'sl_shipments')
        return route.fulfill({ status: 503, json: { message: 'Connection unavailable' } })
      if (table === 'sl_location_updates' && !['GET','OPTIONS','HEAD'].includes(req.method())) errors.push('Unexpected location write via '+req.method())
      let rows = data(getRole(), { id: accounts.get(getRole()) })[table] || []
      for (const [key, v] of url.searchParams)
        if (v.startsWith('eq.'))
          rows = rows.filter((r) => String(r[key] ?? (key === 'workspace_id' ? w : '')) === v.slice(3))
      await route.fulfill({
        json: rows,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-expose-headers': 'content-range',
          'content-range': '0-' + Math.max(0, rows.length - 1) + '/' + rows.length,
        },
      })
    })
    await page.routeWebSocket(/tracking\.invalid/, () => {})
  }
  const phone = await browser.newPage({
    permissions: ['geolocation'],
    geolocation: { latitude: stops[0].latitude, longitude: stops[0].longitude },
    viewport: { width: 390, height: 844 },
    serviceWorkers: 'block',
  })
  let locationIndex = 0
  const sample = () =>
    phone
      .context()
      .setGeolocation({ latitude: stops[locationIndex].latitude, longitude: stops[locationIndex].longitude })
  // The browser emulator otherwise supplies only a single timestamp for a stationary device.
  const sampling = setInterval(() => sample().catch((e) => errors.push(e.name)), 5000)
  phone.setDefaultTimeout(20000)
  phone.on('pageerror', (e) => errors.push(e.message))
  try {
    await session(page, () => role)
    await session(phone, () => 'driver')
    // Exercise a real routing response only when explicitly running the integration test.
    if (process.env.TEST_OSRM) {
      const path =
        '/route/v1/driving/13.38886,52.517037;13.397634,52.529407?steps=true&overview=full&geometries=geojson&alternatives=true'
      const response = await fetch(process.env.TEST_OSRM.replace(/\/+$/, '') + path, {
        signal: AbortSignal.timeout(15000),
      })
      const geometry = await response.json()
      assert.ok(geometry.routes[0].geometry.coordinates.length > 5)
      await page.route('http://127.0.0.1:5298/**', (r) =>
        r.fulfill({ json: geometry, headers: { 'access-control-allow-origin': '*' } }),
      )
    }
    async function shot(name, selector) {
      await page.locator(selector).first().waitFor()
      await page.evaluate(() => document.fonts.ready)
      for (const width of [1440, 1101, 910, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 940 })
        await page.waitForTimeout(width === 1440 ? 1800 : 160)
        if (name === 'journey' && routing) {
          const legend = await page.locator('.road-key').boundingBox()
          const credit = await page.locator('.maplibregl-ctrl-attrib, .mapboxgl-ctrl-attrib').boundingBox()
          if (
            !legend ||
            !credit ||
            (legend.y < credit.y + credit.height && legend.x + legend.width > credit.x)
          ) {
            await page.screenshot({ path: folder + '/failed-' + width + '.jpg' })
            assert.fail(
              'Map attribution overlaps route legend at ' + width + ': ' + JSON.stringify({ legend, credit }),
            )
          }
        }
        const extra = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
        if (extra) errors.push(name + ' overflow at ' + width + ' by ' + extra)
        if ([1440, 390].includes(width))
          await page.screenshot({ path: folder + '/' + name + width + '.jpg', quality: 85 })
      }
      await page.setViewportSize({ width: 1440, height: 940 })
      console.log('Checked', name, errors)
    }
    const denied = new WebSocket('ws://127.0.0.1:5297/live', { origin: base })
    await once(denied, 'open')
    denied.send(JSON.stringify({ kind: 'watch', scope: s.id, token: 'outsider' }))
    assert.equal((await once(denied, 'close', { signal: AbortSignal.timeout(8000) }))[0], 4403)
    await phone.goto(base + '/driver/dashboard')
    await phone.getByRole('button', { name: 'Go online' }).click()
    await phone.locator('.driver-share').getByText('Online', { exact: true }).waitFor()
    await phone.screenshot({ path: folder + '/driver390.jpg', quality: 85 })
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
    await page.goto(base + '/provider/dashboard')
    await page.locator('.tracking-preview .live-status[data-live=true]').waitFor()
    await page.locator('.journey-pin.vehicle').waitFor()
    await shot('operations', '.command-metrics')
    const marker = page.locator('.tracking-preview .journey-pin.vehicle')
    const transform = await marker.evaluate((el) => el.style.transform)
    locationIndex = 1
    await sample()
    await page.waitForFunction((before) => {
      const el = document.querySelector('.tracking-preview .journey-pin.vehicle')
      return el?.style.transform && el.style.transform !== before
    }, transform)
    locationIndex = 0
    await sample()
    assert.match(await page.getByLabel('Select shipment to track').innerText(), /TEST-0 · SW-TEST-0/)
    assert.equal(await page.locator('.command-metrics strong').first().textContent(), '6')
    await page.getByLabel('Select shipment to track').selectOption(shipments[1].id)
    await page.getByText('No assigned driver', { exact: true }).waitFor()
    assert.equal(await page.locator('.journey-pin.vehicle').count(), 0)
    await page.getByLabel('Search tracking number').fill('sw-test-0')
    await page.getByLabel('Search tracking number').press('Enter')
    await page.locator('.tracking-workspace').waitFor()
    if (routing) {
      await page.locator('.road-key').waitFor()
      await page.locator('.journey-pin.vehicle').waitFor()
      await page.waitForFunction(
        () => document.querySelector('.maplibregl-canvas, .mapboxgl-canvas')?.width > 0,
      )
      await page.waitForTimeout(1800)
      assert.equal(await page.getByText(/Map tiles unavailable/).count(), 0)
      assert.ok((await page.locator('.journey-layout details li').count()) > 1)
      await page.getByLabel('Full screen map').click()
      await page.keyboard.press('Escape')
    } else {
      await page.locator('.map-fault').filter({ hasText: 'Road routing is not configured.' }).waitFor()
      assert.equal(await page.locator('.road-key').count(), 0)
    }
    await shot('journey', '.journey-layout')
    await page.getByRole('button', { name: 'Logs', exact: true }).click()
    await page.getByText('GPS history', { exact: false }).waitFor()
    await page.getByRole('button', { name: 'Add Stop', exact: true }).click()
    await page.getByText('Plan shipment route').waitFor()
    await page.keyboard.press('Escape')
    await page.goto(base + '/provider/shipments')
    await shot('table', '.records-panel .shipment-link')
    await page.locator('.records-panel .shipment-link img').first().click()
    await page.locator('.tracking-workspace').waitFor()
    role = 'account'
    await page.goto(base + '/account/dashboard')
    await page.locator('.customer-detail .live-status[data-live=true]').waitFor()
    await page.locator('.customer-detail .journey-pin.vehicle').waitFor()
    await shot('customer', '.customer-home .customer-detail')
    assert.ok(await page.locator('.customer-detail img.carton').evaluate((i) => i.naturalWidth > 0))
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.active-package').nth(1).click()
    await page.locator('.customer-detail').getByText('SW-TEST-1').waitFor()
    await page.getByLabel('Close shipment details').click()
    assert.equal(await page.locator('.customer-detail').count(), 0)
    await page.setViewportSize({ width: 1440, height: 940 })
    await page.goto(base + '/account/tracking?code=DENIED')
    await page.getByText(/No matching shipment/).waitFor()
    await page.goto(base + '/tracking?code=SW-TEST-0')
    await page.locator('.tracking-workspace').waitFor()
    await page.locator('.package-header').getByText('In Transit', { exact: true }).waitFor()
    if (routing) await page.locator('.road-key b').waitFor()
    const initialDistance = await page.locator('.road-key b').allTextContents()
    if (routing) assert.notEqual(initialDistance[0], '0 km left')
    const initialDocument = await page.evaluate(() => performance.timeOrigin)
    await page.locator('.live-status[data-live=true]').waitFor()
    locationIndex = 1
    await sample()
    await page.getByRole('button', { name: 'Logs', exact: true }).click()
    await page.getByText(/GPS history/).click()
    await page
      .getByText(/52\.529407, 13\.397634/)
      .first()
      .waitFor()
    s.status = 'Out for Delivery'
    await page
      .locator('.package-header')
      .getByText('Out for Delivery', { exact: true })
      .waitFor({ timeout: 25000 })
    await page.locator('.shipment-progress [aria-current=step]').getByText('Out for Delivery').waitFor()
    if (routing) await page.getByText('0 km left', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => performance.timeOrigin), initialDocument)
    console.log('Checked in-place shipment status and tracking updates')
    await phone.getByRole('button', { name: 'Go offline' }).click()
    await page.getByText('Driver offline', { exact: true }).waitFor()
    await phone.locator('.driver-share').getByText('Offline', { exact: true }).waitFor()
    await page.locator('.journey-pin.vehicle').waitFor({ state: 'detached' })
    assert.equal(await page.locator('.road-key b').count(), 0)
    await phone.getByRole('button', { name: 'Go online' }).click()
    await page.locator('.live-status[data-live=true]').waitFor()
    await page.locator('.journey-pin.vehicle').waitFor()
    console.log('PASS Driver, operations and customer sockets, denial, movement, disconnect and reconnect')
    role = 'admin'
    await page.goto(base + '/admin/dashboard')
    await shot('platform', '.command-metrics')
    role = 'account'
    records = []
    await page.goto(base + '/account/dashboard')
    await page.getByText(/No active shipments/).waitFor()
    bad = true
    await page.goto(base + '/account/tracking?code=ERROR')
    await page.getByText(/Shipment lookup failed/).waitFor()
    assert.deepEqual(errors, [])
    console.log('Tracking browser checks passed')
  } catch (e) {
    console.error((await phone.locator('body').innerText()).slice(0, 350))
    console.error((await page.locator('body').innerText()).slice(-650))
    throw e
  } finally {
    clearInterval(sampling)
    await browser.close()
    await server.close()
    rpc.close()
  }
}
