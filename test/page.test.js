// Checks on index.html itself: the files it loads, and the water hammer model
// embedded in it. The numbers are the ones published in README.md.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')

const ROOT = path.join(__dirname, '..')
const page = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')

function loadHydro() {
  const source = [...page.matchAll(/<script>\n([\s\S]*?)<\/script>/g)].map(m => m[1]).find(code => code.includes('const Hydro='))
  const module = { exports: {} }
  vm.runInNewContext(source, { module, Valves: require('../lab/valves.js') })
  return module.exports
}
const Hydro = loadHydro()
const setup = {
  source: 'fixed', fixed: 55, pressure: 55, demand: 4, length: 60, precharge: 30, volume: 60, closure: 50, life: 10000, radius: 1.5,
  valve: 100, house: 100, tap: 100, last: 100, law: 'linear', isolate: false, regen: false
}
const peaks = change => { const { bare, guard } = Hydro.pair({ ...setup, ...change }, false); return [bare.peak, guard.peak] }

test('every local file the page loads exists, with one shared version tag', () => {
  const links = [...page.matchAll(/(?:src|href)="(lab\/[^"?]+)\?v=(\d+)"/g)]
  assert.ok(links.length >= 6)
  for (const [, file] of links) assert.ok(fs.existsSync(path.join(ROOT, file)), file)
  assert.equal(new Set(links.map(m => m[2])).size, 1, 'version tags differ')
})

test('closure peaks match the table in README.md', () => {
  for (const [closure, bare, guard] of [[50, 159.9, 116.2], [150, 89.4, 95.2]]) {
    const got = peaks({ closure })
    assert.deepEqual(got.map(p => p.toFixed(1)), [bare, guard].map(p => p.toFixed(1)), closure + ' ms')
  }
})

test('ball valve closure peaks match the second table in README.md', () => {
  for (const [closure, bare] of [[50, 236.5], [150, 170.5], [300, 108.6]])
    assert.equal(peaks({ closure, law: 'ball' })[0].toFixed(1), bare.toFixed(1), closure + ' ms')
})

test('older saved states with tap: true still give the same flow', () => {
  assert.equal(Hydro.flow({ ...setup, tap: true }).feed, Hydro.flow(setup).feed)
  assert.equal(Hydro.flow({ ...setup, tap: false }).tap, 0)
})

test('the first half of a ball valve closure makes almost no pulse', () => {
  const first = Hydro.solve({ ...setup, valve: 100, stop: 50 }).surge, last = Hydro.solve({ ...setup, valve: 50, stop: 0 }).surge
  assert.ok(first < 10 && last > 80, `first ${first.toFixed(1)}, last ${last.toFixed(1)} psi`)
})

test('a real ball valve hits harder than an even ramp when the closure is slow', () => {
  const [even] = peaks({ closure: 150 }), [ball] = peaks({ closure: 150, law: 'ball' })
  assert.ok(ball > even + 20, `even ${even.toFixed(1)}, ball ${ball.toFixed(1)} psi`)
})

test('no flow means no pulse', () => {
  assert.equal(Hydro.solve({ ...setup, demand: 0, tap: 0 }).surge, 0)
})
