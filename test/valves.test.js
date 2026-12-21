// Run every test from the repository root with:  node --test
const test = require('node:test')
const assert = require('node:assert/strict')
const Valves = require('../lab/valves.js')

const SUPPLY_PSI = 55, FULL_GPM = 5
const DETENTS = Array.from({ length: 100 / Valves.STEP + 1 }, (_, i) => i * Valves.STEP)
const near = (actual, expected, tolerance, label) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual} is not ${expected} ± ${tolerance}`)

test('snap() only returns 5% detents inside 0 to 100', () => {
  assert.equal(DETENTS.length, 21)
  for (const [raw, want] of [[37, 35], [38, 40], [-20, 0], [140, 100], [2.4, 0], [2.6, 5]]) assert.equal(Valves.snap(raw), want)
})

for (const type of Object.keys(Valves.TYPES)) {
  test(`${type}: opening further never reduces flow or raises loss`, () => {
    let flow = -1, loss = Infinity
    for (const pct of DETENTS) {
      const k = Valves.lossK(type, pct / 100), r = Valves.flowRatio(type, pct / 100, FULL_GPM, SUPPLY_PSI)
      assert.ok(k <= loss + 1e-9 && r >= flow - 1e-9, `${type} at ${pct}%`)
      loss = k; flow = r
    }
  })
  test(`${type}: shut passes nothing, open passes everything`, () => {
    const shut = Valves.operate({ type, open: 0, fullGpm: FULL_GPM, supplyPsi: SUPPLY_PSI })
    assert.equal(shut.gpm, 0); assert.equal(shut.watts, 0); assert.equal(shut.jet, 0); assert.equal(shut.drop, SUPPLY_PSI)
    near(Valves.flowRatio(type, 1, FULL_GPM, SUPPLY_PSI), 1, 1e-12, 'ratio')
  })
  test(`${type}: loss is continuous where the published table ends`, () => {
    const table = Valves.TYPES[type].table, [last, k] = table[table.length - 1]
    near(Valves.lossK(type, last - 1e-3) / k, 1, .03, 'K just below the last point')
  })
}

test('published loss coefficients are reproduced', () => {
  const closing = degrees => 1 - degrees / 90
  for (const [type, open, k] of [['ball', closing(30), 5.5], ['ball', closing(60), 206], ['gate', .5, 4.5], ['gate', .25, 24], ['butterfly', closing(40), 10.8]])
    near(Valves.lossK(type, open), k, k * 1e-6, type)
})

test('a ball valve has a dead band near shut-off', () => {
  assert.equal(Valves.openArea('ball', .05), 0)
  assert.ok(Valves.openArea('ball', .15) > 0)
})

test('energy and pressure bookkeeping agree', () => {
  const r = Valves.operate({ type: 'ball', open: .3, fullGpm: FULL_GPM, supplyPsi: SUPPLY_PSI })
  near(r.drop + r.downstream, SUPPLY_PSI, 1e-9, 'pressure')
  near(r.watts, r.drop * Valves.PSI * r.gpm * Valves.GPM, 1e-9, 'power')
})

test('house network: all valves open gives the original demand and tap relation', () => {
  const n = Valves.network({ pressure: 55, demand: 4 })
  near(n.house, 4, 1e-9, 'house'); near(n.tap, .35 * (55 - 10) / 50, 1e-9, 'tap')
})

test('house network: flow is conserved and closing any valve reduces feed', () => {
  const full = Valves.network({ pressure: 55, demand: 4 })
  for (const key of ['main', 'house', 'tap']) {
    let last = full.feed + 1e-9
    for (const pct of [...DETENTS].reverse()) {
      const n = Valves.network({ pressure: 55, demand: 4, [key]: pct / 100 })
      near(n.feed, n.house + 3 * n.tap, 1e-9, 'conservation')
      assert.ok(n.feed <= last + 1e-6, `${key} at ${pct}%`)
      last = n.feed
    }
  }
})
