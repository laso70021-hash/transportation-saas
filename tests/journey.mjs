import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gps, isRoad, progress, requestRoad, stages, telemetry } from '../src/lib/journey.ts'

test('GPS history sorts valid samples and counts the mirrored shipment fix once', () => {
  const first = { longitude: 0, latitude: 0, created_at: '2026-01-01T10:00Z' }
  const last = { longitude: 0.01, latitude: 0, created_at: '2026-01-01T10:02Z' }
  const fixes = gps([last, first, { ...first, latitude: 91 }], { ...last, gps_at: last.created_at })
  assert.equal(fixes.length, 2)
  assert.deepEqual(telemetry(fixes.slice(0, 1)), {})
  const { distance, speed, average } = telemetry(fixes)
  assert.ok(distance > 1111 && distance < 1113)
  assert.equal(speed, average)
  assert.ok(speed > 33 && speed < 34)
})

test('remaining time uses leg durations and excludes off-route fixes', () => {
  const route = {
    points: [
      [0, 0],
      [0.01, 0],
      [0.02, 0],
    ],
    distance: 2200,
    legs: [
      { distance: 1100, duration: 120 },
      { distance: 1100, duration: 300 },
    ],
  }
  const halfway = progress(route, [0.01, 0])
  assert.equal(halfway.remaining, 1100)
  assert.equal(halfway.seconds, 300)
  assert.equal(progress(route, [0.02, 0]).remaining, 0)
  assert.equal(progress(route, [0, 1]), undefined)
})

test('missing coordinates and mixed transport cannot produce a driving route', async (t) => {
  assert.ok(isRoad('Road Freight'))
  for (const mode of ['Sea', 'Air', 'Road + Sea', null]) assert.equal(isRoad(mode), false)
  const url = 'https://test.invalid'
  const stops = [
    { longitude: 0, latitude: 0 },
    { longitude: 1, latitude: 1 },
  ]
  await assert.rejects(requestRoad(url, [stops[0], {}]), /coordinates/)
  await assert.rejects(requestRoad('', stops), /not configured/)
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      code: 'Ok',
      routes: [
        {
          distance: 100,
          duration: 10,
          geometry: {
            type: 'LineString',
            coordinates: [
              [0, 0],
              [1, 1],
            ],
          },
          legs: [{ distance: 100, duration: 10, steps: [{ mode: 'ferry' }] }],
        },
      ],
    }),
  )
  await assert.rejects(requestRoad(url, stops), /all-road/)
})

test('a missing pickup stays unrecorded and a delivery failure never completes the timeline', () => {
  const events = [{ status: 'In Transit' }, { status: 'Out for Delivery' }, { status: 'Failed Delivery' }]
  assert.equal(stages({ status: 'In Transit' }, events.slice(0, 1))[1].skipped, true)
  for (const status of ['Failed Delivery', 'Returned', 'Cancelled', 'Exception', 'Delayed']) {
    const timeline = stages({ status }, events)
    assert.equal(timeline.at(-1).done, false)
    assert.equal(timeline.at(-1).active, false)
  }
  assert.equal(stages({ status: 'Delivered' }, events.concat({ status: 'Delivered' })).at(-1).done, true)
})
