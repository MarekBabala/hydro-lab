// Valve physics shared by the live valve lab and the house system.
// Pure functions only: no DOM and no WebGL, so `node --test` can check them.
//
// Conventions
//   open   opening as a fraction of handle travel, 0 (shut) to 1 (full)
//   K      loss coefficient, pressure drop = K * rho * v^2 / 2, v in the pipe
//   Lengths in the valve geometry are in pipe-bore radii.
const Valves = (() => {
  const RHO = 998.2            // kg/m3, water at 20 C
  const PSI = 6894.757293      // Pa
  const GPM = 0.003785411784 / 60 // m3/s
  const BORE = 0.785 * 0.0254  // m, 3/4 inch Type L copper
  const AREA = Math.PI * BORE * BORE / 4
  const ATM = 101325           // Pa
  const VAPOR = 2339           // Pa absolute, water at 20 C
  const STEP = 5               // handle detent, percent of travel

  // Ball radius in bore radii. It sets the angle where the bore first uncovers
  // the seat: shut above 2*asin(1/RB) = 82.3 degrees of rotation from open.
  const RB = 1.52
  const GATE_TRAVEL = 2.06
  const DISC = 0.985

  // K against opening. Sources: Neutrium excess-head table (plug, butterfly by
  // closing angle, gate by fraction open) and Purdue ME30800 notes for the ball
  // valve one third closed (5.5) and fully open (0.05).
  const angle = deg => 1 - deg / 90
  const TYPES = {
    ball: {
      name: 'Ball', stages: 2,
      table: [[1, .05], [angle(5), .05], [angle(10), .29], [angle(20), 1.56], [angle(30), 5.5], [angle(40), 17.3], [angle(60), 206]]
    },
    gate: {
      name: 'Gate', stages: 1,
      table: [[1, .17], [.75, .9], [.5, 4.5], [.25, 24]]
    },
    butterfly: {
      name: 'Butterfly', stages: 1,
      table: [[1, .24], [angle(5), .24], [angle(10), .52], [angle(20), 1.54], [angle(40), 10.8], [angle(60), 118]]
    }
  }
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x))
  const snap = (pct, step = STEP) => clamp(Math.round(pct / step) * step, 0, 100)

  // Fraction of the bore that is open, looking along the pipe.
  const areaCache = new Map()
  function openArea(type, open) {
    open = clamp(open)
    const key = type + Math.round(open * 1000)
    if (areaCache.has(key)) return areaCache.get(key)
    let result
    if (type === 'gate') {
      // Pipe circle minus its overlap with an equal disc raised by d radii.
      const d = Math.min(2, GATE_TRAVEL * open)
      result = 1 - (2 * Math.acos(d / 2) - d / 2 * Math.sqrt(4 - d * d)) / Math.PI
    } else if (type === 'butterfly') {
      result = 1 - DISC * DISC * Math.cos(open * Math.PI / 2) - (1 - DISC * DISC)
    } else {
      // Points on the ball surface that lie inside both the seat and the bore.
      const phi = (1 - open) * Math.PI / 2, c = Math.cos(phi), s = Math.sin(phi), n = 160
      let inside = 0, both = 0
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
        const y = 2 * (i + .5) / n - 1, z = 2 * (j + .5) / n - 1
        if (y * y + z * z >= 1) continue
        inside++
        const x = Math.sqrt(RB * RB - y * y - z * z), across = s * x + c * z
        if (across * across + y * y < 1) both++
      }
      result = both / inside
    }
    result = clamp(result)
    areaCache.set(key, result)
    return result
  }

  // Interpolate ln K between published points. Past the last one, scale from it
  // with the open area, K ~ 1/area^2, which reaches infinity at shut-off.
  function lossK(type, open) {
    const t = TYPES[type].table
    open = clamp(open)
    for (let i = 1; i < t.length; i++) {
      const [hi, k0] = t[i - 1], [lo, k1] = t[i]
      if (open >= lo) return Math.exp(Math.log(k1) + (Math.log(k0) - Math.log(k1)) * (open - lo) / (hi - lo))
    }
    const [last, k] = t[t.length - 1], area = openArea(type, open)
    return area > 0 ? k * (openArea(type, last) / area) ** 2 : Infinity
  }

  const velocity = gpm => gpm * GPM / AREA
  const dynamicPsi = gpm => RHO * velocity(gpm) ** 2 / 2 / PSI

  // Installed characteristic. At full opening the whole supply pressure is
  // spent on the rest of the line, which behaves like a fixed resistance. Added
  // valve loss shares that same pressure, so flow falls as 1/sqrt(1 + ratio).
  function flowRatio(type, open, fullGpm, supplyPsi) {
    const extra = lossK(type, open) - lossK(type, 1)
    if (!Number.isFinite(extra)) return 0
    if (!(fullGpm > 0) || !(supplyPsi > 0)) return 1
    return 1 / Math.sqrt(1 + extra * dynamicPsi(fullGpm) / supplyPsi)
  }

  function operate({ type, open, fullGpm, supplyPsi }) {
    const K = lossK(type, open), ratio = flowRatio(type, open, fullGpm, supplyPsi)
    const gpm = fullGpm * ratio, v = velocity(gpm)
    const drop = ratio > 0 ? K * dynamicPsi(gpm) : supplyPsi
    const downstream = Math.max(0, supplyPsi - drop)
    // Borda-Carnot: each stage of the valve loses (v_jet - v)^2 / 2.
    const jet = ratio > 0 ? v * (1 + Math.sqrt(K / TYPES[type].stages)) : 0
    const sigma = drop > 1e-6 ? (supplyPsi * PSI + ATM - VAPOR) / (drop * PSI) : Infinity
    return {
      K, ratio, gpm, v, drop, downstream, jet, sigma,
      area: openArea(type, open),
      cv: ratio > 0 && drop > 0 ? gpm / Math.sqrt(drop) : 0,
      reynolds: v * BORE / 1.004e-6,
      watts: drop * PSI * gpm * GPM
    }
  }

  // Lattice speed limits: bulk flow, fastest jet. The conversion factor (m/s
  // per lattice unit) rises with the jet so the solver stays nearly
  // incompressible, and the slow-motion factor on screen changes with it.
  const LATTICE = { bulk: .07, jet: .15, floor: 2 }
  const speedScale = (v, jet) => Math.max(v / LATTICE.bulk, jet / LATTICE.jet, LATTICE.floor)

  // Flow split in the house: main valve, then a house branch and an RO branch
  // whose tap sits behind a membrane. All valves open reproduces the original
  // prescribed demand and tap relation exactly.
  const TAP_SEAT = 32.6 // psi/gpm^2 at full opening, about 4 psi at 0.35 gpm
  function network({ pressure, demand, main = 1, house = 1, tap = 1, tapOn = true }) {
    const extraMain = lossK('ball', main) - lossK('ball', 1)
    const branch = flowRatio('ball', house, demand, pressure)
    const houseAt = p => demand * branch * Math.sqrt(Math.max(0, p) / pressure)
    const tapAt = p => {
      const head = p - 10
      if (!tapOn || tap <= 0 || head <= 0) return 0
      const linear = 50 / .35, seat = TAP_SEAT * (1 / (tap * tap) - 1)
      return seat < 1e-9 ? head / linear : 2 * head / (linear + Math.sqrt(linear * linear + 4 * seat * head))
    }
    const total = p => houseAt(p) + 3 * tapAt(p)
    let p = pressure
    if (!Number.isFinite(extraMain)) p = 0
    else if (extraMain > 0) {
      let lo = 0, hi = pressure
      for (let i = 0; i < 48; i++) {
        p = (lo + hi) / 2
        if (p + extraMain * dynamicPsi(total(p)) > pressure) hi = p; else lo = p
      }
    }
    const h = houseAt(p), t = tapAt(p)
    return { node: p, house: h, tap: t, feed: h + 3 * t }
  }

  return {
    TYPES, STEP, RB, GATE_TRAVEL, DISC, BORE, RHO, PSI, GPM, ATM, VAPOR, LATTICE,
    clamp, snap, openArea, lossK, flowRatio, operate, velocity, dynamicPsi, speedScale, network
  }
})()
if (typeof module !== 'undefined') module.exports = Valves
