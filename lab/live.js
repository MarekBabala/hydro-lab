// Live valve lab: one valve, a real-time GPU flow solver and the controls.
// Uses page helpers defined in index.html ($, s, setText, notify, showDialog,
// update). Everything it adds to the page is built in install().
const Live = (() => {
  const TYPES = ['ball', 'gate', 'butterfly'], MODES = ['speed', 'vortices', 'pressure', 'ink']
  const COLORS = { ball: '#1266ec', gate: '#c2570c', butterfly: '#0f8a5f' } // validated for color vision
  const GRIDS = [24, 32, 40, 48, 64]    // cells across the bore
  const BUDGET_MS = 7                   // solver time per frame when choosing a grid
  const FEET = 3.280839895
  const defaults = { type: 'ball', open: 45, q: 5, p: 55, mode: 'speed', streaks: true, detail: 0 }
  const op = { ...defaults }
  const INKS = new Float32Array([1, .10, .32, .04, .50, 1, .08, .85, .42, 1, .55, .04, .56, .22, 1])

  let gl = null, flow = null, scene = null, solver = null, state = 'idle' // idle, building, ready, failed
  let glCanvas, hud, pen, dial, installed = false, on = false, reason = ''
  let W = 0, H = 0, ratio = 1, cam = null, cameraKey = '', moved = 0
  let shown = .45, rate = 9, C = 0, result = null, top = .1, steps = 8, nominal = 10, pace = 17, slowFrames = 0
  let press = [0, .02], rest = 0, profile = null, frame = 0, warm = 0, painted = 0, sweep = null, geometry = ''
  let solverDrop = null, hold = 0, still = 0, hover = null, chartAt = null, dragging = null, touched = false, sound = null
  const seen = new Set()
  const active = () => s.view === 'live'
  const clamp = Valves.clamp, el = id => document.getElementById(id)
  const calc = (open = shown, type = op.type) => Valves.operate({ type, open, fullGpm: op.q, supplyPsi: op.p })

  // ---------- missions ----------
  const MISSIONS = [
    ['dead', 'Move the lever without moving water', 'Ball valve, almost shut.',
      'A ball valve has a dead band. The bore must turn about 8° before its edge clears the seat.',
      r => op.type === 'ball' && op.open > 0 && r.area === 0],
    ['lazy', 'Cut the flow by just 10%', 'It takes far more handle travel than you expect.',
      'With one fixed supply pressure, the rest of the plumbing limits the flow until the valve is nearly shut. That is why these valves make poor throttles.',
      r => r.ratio > .88 && r.ratio < .92],
    ['jet', 'Make a jet faster than 60 km/h', 'Squeeze the flow through a small gap.',
      'Pressure becomes speed. At 55 psi, water can reach about 27 m/s, or 62 mph.',
      r => r.jet > 16.7 && r.gpm > .3],
    ['shed', 'Catch the disc shedding vortices', 'Butterfly valve, 35–70% open, Vortices view. Watch for five seconds.',
      'Each edge of the disc sheds curling vortices that link into loops downstream. They cause the buzz of a throttled valve.',
      () => hold > 5],
    ['heat', 'Turn pressure into 40 watts of heat', 'Heat = pressure drop × flow. Neither end of the travel works.',
      'Throttling turns pressure into turbulence and then heat. The peak falls where drop and flow are both large.',
      r => r.watts >= 40],
    ['boil', 'Find where cold water starts to boil', 'Bring the cavitation index below 1.5 with water still moving.',
      'Where pressure falls below 0.34 psi absolute, water boils at room temperature. The bubbles then collapse and pit the metal.',
      r => r.sigma < 1.5 && r.gpm > .3],
    ['race', 'Compare all three valves at 50%', 'Same handle position, three flow patterns.',
      'At half travel the gate has uncovered about 63% of the bore, the ball 36% and the disc 28%.',
      () => ['ball', 'gate', 'butterfly'].every(t => seen.has(t + 50))]
  ]
  const STORE = 'hydro-lab-missions'
  let done = new Set()
  try { done = new Set(JSON.parse(localStorage.getItem(STORE) || '[]')) } catch { /* storage can be blocked */ }
  // Passing through the target does not count. The valve must rest there.
  function checkMissions() {
    if (still < .8) return
    for (const [id, title, , why, test] of MISSIONS) {
      if (done.has(id) || !test(result)) continue
      done.add(id)
      try { localStorage.setItem(STORE, JSON.stringify([...done])) } catch { /* progress stays in memory */ }
      notify('✓ ' + title + '. ' + why, 9000); listMissions(id)
      return
    }
  }
  function listMissions(open) {
    setText('missionCount', done.size + ' of ' + MISSIONS.length)
    el('missions').innerHTML = MISSIONS.map(([id, title, hint, why]) =>
      `<details${id === open ? ' open' : ''} class="${done.has(id) ? 'done' : ''}"><summary><i>${done.has(id) ? '✓' : ''}</i>${title}</summary><p>${done.has(id) ? why : hint}</p></details>`).join('')
  }

  // ---------- page ----------
  function install() {
    installed = true
    const side = document.createElement('aside')
    side.id = 'liveControls'
    side.innerHTML = `
<section>
 <div class="row"><h2><i data-i="sliders"></i>Valve</h2><button class="link" id="liveMethod">Method</button></div>
 <div class="series" id="liveType" role="group" aria-label="Valve type"><button>Ball</button><button>Gate</button><button>Butterfly</button></div>
 <div id="liveDial"></div>
 <div class="series" id="livePreset" role="group" aria-label="Valve presets"><button>Shut</button><button>25</button><button>50</button><button>75</button><button>Open</button></div>
 <div class="pair"><button class="wide light" id="liveSlam">Slam shut</button><button class="wide light" id="liveSweep">Sweep</button></div>
</section>
<section>
 <h2><i data-i="drop"></i>Supply</h2>
 <label class="field"><span class="row">Flow when fully open<output id="liveQo"></output></span><input type="range" class="solverRange" id="liveQ" min="0.5" max="10" step="0.5"></label>
 <label class="field"><span class="row">Supply pressure<output id="livePo"></output></span><input type="range" class="solverRange" id="liveP" min="20" max="100" step="5"></label>
</section>
<section>
 <div class="row"><h2><i data-i="pulse"></i>Missions</h2><span id="missionCount"></span></div>
 <div id="missions"></div>
</section>
<section>
 <h2><i data-i="settings"></i>Display</h2>
 <div class="switches">
  <button class="toggle" id="liveStreaks" role="switch"><span>Flow tracers</span><b></b></button>
  <button class="toggle" id="liveSound" role="switch" aria-checked="false"><span>Valve noise</span><b></b></button>
 </div>
 <div class="field">Grid detail</div>
 <div class="series" id="liveDetail" role="group" aria-label="Cells across the bore"><button>Auto</button>${GRIDS.map(n => `<button>${n}</button>`).join('')}</div>
 <p class="readout" id="liveGrid"></p>
</section>`
    document.querySelector('main').prepend(side)
    side.querySelectorAll('i[data-i]').forEach(i => { i.innerHTML = icon(i.dataset.i) })

    glCanvas = Object.assign(document.createElement('canvas'), { id: 'liveGl' })
    hud = Object.assign(document.createElement('canvas'), { id: 'liveHud', tabIndex: 0 })
    hud.setAttribute('aria-label', '3D view of water flowing through the valve. Drag the red handle to turn the valve. Drag elsewhere to orbit. Press [ to close 5% and ] to open 5%.')
    pen = hud.getContext('2d')
    const bar = document.createElement('div')
    bar.id = 'liveBar'
    bar.innerHTML = `<div class="group" id="liveNudge"><button aria-label="Close 5%">−5</button><output id="liveOpen"></output><button aria-label="Open 5%">+5</button></div>
<div id="liveView"><div id="liveLegend"><span id="legendLow"></span><b id="legendBar"></b><span id="legendHigh"></span></div>
<div class="group" id="liveMode" role="group" aria-label="What the water shows"><button>Speed</button><button>Vortices</button><button>Pressure</button><button>Ink</button></div></div>`
    const status = Object.assign(document.createElement('div'), { id: 'liveStatus' })
    status.setAttribute('role', 'status')
    view.prepend(glCanvas, hud) // under the page's own buttons
    view.append(bar, status)

    const dash = document.createElement('div')
    dash.id = 'liveDash'
    dash.innerHTML = `
<div class="plot"><div class="row"><h2>Flow at each handle position</h2><span id="curveNote">% of full flow</span></div><div class="box"><canvas id="curve" aria-label="Flow against valve opening for three valve types. Click to set the valve."></canvas><div class="tip" id="curveTip" hidden></div></div><div class="legend" id="curveKey"></div></div>
<div class="plot"><div class="row"><h2>Along the pipe, live</h2><span id="pipeNote"></span></div><div class="box"><canvas id="along" aria-label="Pressure and fastest speed along the pipe, measured from the running simulation."></canvas></div></div>
<div id="liveStats">
 <div class="hero"><b id="liveFlow"></b><span>gpm</span><em id="liveShare"></em></div>
 <div class="row"><span>Pressure lost in valve</span><b id="liveDrop"></b></div>
 <div class="row"><span>3D solver’s estimate</span><b id="liveSolver"></b></div>
 <div class="row"><span>Jet speed</span><b id="liveJet"></b></div>
 <div class="row"><span>Heat made</span><b id="liveHeat"></b></div>
 <div class="row"><span>Cavitation index</span><b id="liveSigma"></b></div>
</div>`
    document.querySelector('article').append(dash)
    el('curveKey').innerHTML = TYPES.map(t => `<span><i style="background:${COLORS[t]}"></i>${Valves.TYPES[t].name}</span>`).join('')

    dial = createDial(el('liveDial'), { label: 'Valve', value: op.open, onInput: v => setOpen(v), describe: v => v + '% open, ' + calc(v / 100).gpm.toFixed(1) + ' gallons per minute' })
    group('liveType', i => { op.type = TYPES[i]; stopSweep(); restart(true); home(); sync() })
    group('livePreset', i => setOpen(i * 25))
    group('liveMode', i => { op.mode = MODES[i]; if (op.mode === 'ink' && flow) flow.clearDye(); sync() })
    group('liveDetail', i => { op.detail = i ? GRIDS[i - 1] : 0; if (state === 'ready') chooseGrid(); sync() })
    el('liveNudge').querySelectorAll('button').forEach((b, i) => { b.onclick = () => setOpen(op.open + (i ? 5 : -5)) })
    el('liveSlam').onclick = () => { setOpen(0); rate = 40; notify('Slammed. In a house, stopping the water this fast sends a pressure wave back up the pipe. See it in System.', 4500) }
    el('liveSweep').onclick = () => { if (sweep) stopSweep(); else { sweep = { at: 0, direction: op.open > 0 ? -1 : 1 }; el('liveSweep').textContent = 'Stop sweep' } }
    el('liveQ').oninput = e => { op.q = +e.target.value; sync() }
    el('liveP').oninput = e => { op.p = +e.target.value; sync() }
    el('liveStreaks').onclick = () => { op.streaks = !op.streaks; sync() }
    el('liveSound').onclick = toggleSound
    el('liveMethod').onclick = method
    bindView(); bindCurve(); listMissions()
  }
  function group(id, fn) { el(id).querySelectorAll('button').forEach((b, i) => { b.onclick = () => fn(i) }) }
  function pick(id, index) {
    el(id).querySelectorAll('button').forEach((b, i) => {
      b.classList.toggle(id === 'liveMode' ? 'active' : 'sel', i === index); b.setAttribute('aria-pressed', i === index)
    })
  }
  function sync() {
    if (!installed) return
    dial.set(op.open)
    pick('liveType', TYPES.indexOf(op.type)); pick('liveMode', MODES.indexOf(op.mode)); pick('liveDetail', op.detail ? GRIDS.indexOf(op.detail) + 1 : 0)
    pick('livePreset', op.open % 25 ? -1 : op.open / 25)
    for (const [id, key, unit, digits] of [['liveQ', 'q', ' gpm', 1], ['liveP', 'p', ' psi', 0]]) {
      const input = el(id), text = op[key].toFixed(digits) + unit
      input.value = op[key]; input.style.setProperty('--pct', 100 * (op[key] - input.min) / (input.max - input.min) + '%')
      input.setAttribute('aria-valuetext', text); setText(id + 'o', text)
    }
    el('liveStreaks').setAttribute('aria-checked', op.streaks)
    setText('liveOpen', op.open + '% open')
    painted = 0
  }
  function setOpen(pct, byUser = true) {
    const next = Valves.snap(pct)
    if (byUser) { stopSweep(); touched = true }
    if (next === op.open) return
    op.open = next; rate = 9; still = 0; sync()
    if (s.paused && byUser) { s.paused = false; update() }
  }
  function stopSweep() { if (sweep) { sweep = null; setText('liveSweep', 'Sweep') } }

  // ---------- engine ----------
  function start() {
    state = 'building'; status('Building the flow solver for your graphics card…')
    gl = glCanvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance' })
    if (!GpuFlow.supported(gl)) return fail('This device has no WebGL2 with float textures, which the live solver needs.')
    glCanvas.addEventListener('webglcontextlost', e => { e.preventDefault(); state = 'lost'; flow = scene = solver = null; status('The graphics device reset. Restarting…') })
    glCanvas.addEventListener('webglcontextrestored', () => { state = 'building'; build() })
    build()
  }
  function build() {
    try { solver = GpuFlow.programs(gl); scene = LiveScene.create(gl) } catch (err) { fail(err.message) }
  }
  function fail(message) {
    state = 'failed'; reason = message; flow = null
    console.warn('Live valve:', message)
    if (installed) el('liveBar').classList.add('offline')
    status(message + ' The dial, the curve and the other views still work.')
  }
  function status(text) { const box = el('liveStatus'); box.textContent = text; box.hidden = !text }
  // Shaders compile in the background where the browser allows it.
  function compiled() {
    const ext = gl.getExtension('KHR_parallel_shader_compile'), all = [...Object.values(solver), ...Object.values(scene.prog)]
    if (ext && !all.every(p => gl.getProgramParameter(p.program, ext.COMPLETION_STATUS_KHR))) return false
    all.forEach(p => p.check()); return true
  }
  // Time a small grid, then pick the finest one that fits the frame budget.
  function chooseGrid() {
    let n = op.detail
    if (!n) {
      const trial = GpuFlow.create(gl, solver, GRIDS[0]), pixel = new Float32Array(4)
      const settle = () => { trial.publish(false); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, pixel) } // forces the queue to finish
      const go = k => trial.advance(k, { speed: .05, reynolds: 2e4 })
      trial.setGeometry(0, .5); go(4); settle()
      const t0 = performance.now(); go(24); settle()
      const perCell = (performance.now() - t0) / 24 / trial.cells
      trial.dispose()
      const cells = N => 7 * N * (N + 2) * (1.54 * N + 4)
      n = GRIDS.filter(N => N <= 48 && perCell * cells(N) * paceFor(N) < BUDGET_MS).pop() || GRIDS[0]
      if (Math.min(innerWidth, innerHeight) < 500) n = Math.min(n, 32)
    }
    setGrid(n)
  }
  const paceFor = N => Math.round(N * .32)
  function setGrid(n) {
    if (flow) flow.dispose()
    try { flow = GpuFlow.create(gl, solver, n) } catch (err) {
      if (n > GRIDS[0]) return setGrid(GRIDS[GRIDS.indexOf(n) - 1])
      return fail(err.message)
    }
    nominal = paceFor(n); steps = Math.max(3, Math.round(nominal * .7)); slowFrames = 0
    scene.setParticles(n <= 24 ? 80 : n <= 32 ? 120 : n <= 40 ? 150 : 180, flow)
    restart(false); cameraKey = ''; W = 0
    setText('liveGrid', format(flow.cells) + ' cells, ' + (Valves.BORE * 1000 / n).toFixed(2) + ' mm each')
  }
  function restart(typeChanged) {
    if (!flow) return
    if (!typeChanged) shown = op.open / 100
    geometry = ''; result = calc(); C = Valves.speedScale(result.v, result.jet); profile = null; solverDrop = null; hold = 0
    top = colorTop(); rest = 0; press = [0, .02]
    flow.setGeometry(TYPES.indexOf(op.type), shown)
    // Start with the pipe already flowing, unless the gap is so small that the
    // moving water would hit it like a hammer. Then ease in.
    warm = result.area > .15 ? 1 : 0
    flow.reset(warm ? result.v / C : 0)
  }
  const colorTop = () => Math.max(result.v / C * 2, result.jet / C * 1.15, .03)

  function advance(dt) {
    if (sweep) {
      sweep.at += dt
      if (sweep.at > .9) {
        sweep.at = 0
        if (op.open + sweep.direction * 5 < 0 || op.open + sweep.direction * 5 > 100) sweep.direction *= -1
        setOpen(op.open + sweep.direction * 5, false)
      }
    }
    const goal = op.open / 100
    shown += (goal - shown) * (1 - Math.exp(-dt * rate))
    if (Math.abs(goal - shown) < .0015) shown = goal
    const g = op.type + shown.toFixed(4)
    if (g !== geometry) { geometry = g; flow.setGeometry(TYPES.indexOf(op.type), shown) }
    result = calc()
    const n = Math.max(1, Math.round(steps * s.rate)), want = Valves.speedScale(result.v, result.jet)
    // Fast jets need a larger speed unit at once. Relax it slowly, so old fast
    // water has left before the stored field is scaled back up.
    const next = clamp(want, C * .985, C * 1.10), rescale = (C / next) ** (1 / n)
    C = next; warm = Math.min(1, warm + n / 300)
    flow.advance(n, { speed: result.v / C * warm, reynolds: result.reynolds, rescale, rest })
    flow.publish(op.mode === 'vortices')
    if (op.mode === 'ink') flow.advectDye(n, 1, INKS)
    if (op.type === 'butterfly' && op.mode === 'vortices' && op.open >= 35 && op.open <= 70) hold += dt; else hold = 0
    still = goal === shown && !sweep ? still + dt : 0
    if (still > .8) seen.add(op.type + op.open)
    if (frame % 6 === 0) flow.requestPlanes()
    const planes = flow.takePlanes()
    if (planes) readPlanes(planes)
    return n
  }
  // Turn plane averages into pressure (psi) and peak speed (m/s) along x.
  function readPlanes(d) {
    const nx = flow.nx, unit = Valves.RHO * C * C / 3 / Valves.PSI, mean = i => d[i * 4 + 3] > 0 ? d[i * 4 + 2] / d[i * 4 + 3] : NaN
    if (!Number.isFinite(d[4 * 4 + 2])) { restart(false); return } // should not happen: recover instead of showing noise
    rest += (mean(3) - rest) * .25
    const base = mean(nx - 5), fresh = []
    let lo = Infinity, hi = -Infinity
    for (let i = 2; i < nx - 2; i++) {
      const m = mean(i)
      if (Number.isFinite(m)) { lo = Math.min(lo, m); hi = Math.max(hi, m) }
      fresh.push([((i + .5) / flow.R - flow.inlet) / 2, result.downstream + (m - base) * unit, d[i * 4 + 1] * C])
    }
    press = [press[0] + (lo - press[0]) * .2, press[1] + (hi - press[1]) * .2]
    if (!profile || profile.length !== fresh.length) profile = fresh
    else fresh.forEach((row, i) => row.forEach((v, k) => {
      if (Number.isFinite(v)) profile[i][k] = Number.isFinite(profile[i][k]) ? profile[i][k] + (v - profile[i][k]) * .12 : v
    }))
    const at = x => profile[Math.round((x * 2 + flow.inlet) * flow.R) - 2]?.[1]
    solverDrop = at(-1.4) - at(4.2)
  }
  // Hold the frame rate by trading simulated time, then resolution.
  function pacing(ms) {
    if (!ms || ms > 1500) return
    pace += (ms - pace) * .08
    if (frame % 12) return
    if (pace > 25) steps = Math.max(3, steps - (pace > 40 ? 2 : 1))
    else if (pace < 18.5 && steps < nominal) steps++
    slowFrames = pace > 45 && steps <= 3 ? slowFrames + 1 : 0
    if (slowFrames > 8 && !op.detail && flow.N > GRIDS[0]) { slowFrames = 0; setGrid(GRIDS[GRIDS.indexOf(flow.N) - 1]) }
  }

  let lastMs = 0
  function tick(ms) {
    if (!on) return
    const gap = lastMs ? ms - lastMs : 16; lastMs = ms
    if (state === 'building') {
      try { if (!compiled()) return; state = 'ready'; status(''); chooseGrid() } catch (err) { return fail(err.message) }
    }
    if (state === 'failed') return handbookOnly(ms)
    if (state !== 'ready' || !flow) return
    frame++; pacing(gap); measure()
    const n = s.paused || el('modal').open ? 0 : advance(Math.min(.1, gap / 1000))
    top += (colorTop() - top) * .06
    const pAbs = (result.downstream * Valves.PSI + Valves.ATM) / Valves.VAPOR
    scene.draw(flow, {
      type: TYPES.indexOf(op.type), open: shown, cutaway: s.cut, mode: MODES.indexOf(op.mode), streaks: op.streaks && op.mode !== 'ink',
      top, press: [press[0], Math.max(press[1], press[0] + 1e-4)], vapor: [pAbs, Valves.RHO * C * C / 3 / Valves.VAPOR],
      vortex: 1 / Math.max(result.v / C * 1.2, result.jet / C * .45, .012) ** 2,
      gauges: [op.p / 100, Math.round(result.downstream * 2) / 200], steps: n, cameraKey, glow: .35,
      moving: performance.now() - moved < 160 || shown !== op.open / 100,
      quality: { samples: flow.N <= 24 ? 6 : 12, march: flow.N <= 24 ? 40 : flow.N <= 32 ? 48 : 60 },
      trail: flow.N * 3.2, width: Math.max(1.1, ratio * 1.05), gain: op.mode === 'speed' ? .22 : .10
    })
    drawHud()
    if (ms - painted > 110) { painted = ms; readouts(); drawCurve(); drawAlong(); checkMissions(); if (sound) tuneSound() }
  }

  // Without the solver, the handbook model still drives the dial and curve.
  function handbookOnly(ms) {
    if (ms - painted < 110) return
    painted = ms; shown = op.open / 100; result = calc(); C = Valves.speedScale(result.v, result.jet); still += .11
    readouts(); drawCurve(); drawAlong(); checkMissions()
  }

  // ---------- view ----------
  const HOME = { ball: [.2, .5], butterfly: [.2, .5], gate: [.15, .2] }
  function home() {
    const [az, elv] = HOME[op.type], aspect = W / H || 1.6
    const lens = aspect > 1 ? [LiveScene.FOV * aspect, LiveScene.FOV] : [LiveScene.FOV, LiveScene.FOV / aspect]
    const dist = Math.max(8.3 / lens[0], 5 / lens[1])
    cam = { az, el: elv, dist, home: dist, target: [2.75, op.type === 'gate' ? 1.75 : 1.5, 0] }
    aim()
  }
  function aim() { if (scene && W) { cameraKey = scene.camera(cam); moved = performance.now() } }
  function measure() {
    const w = view.clientWidth, h = view.clientHeight
    const want = Math.min(devicePixelRatio || 1, flow.N <= 24 ? 1 : flow.N <= 32 ? 1.5 : 2)
    if (w === W && h === H && want === ratio && cameraKey) return
    const fresh = !cam || !W; W = w; H = h; ratio = want
    glCanvas.width = Math.round(w * ratio); glCanvas.height = Math.round(h * ratio)
    const r = Math.min(2, devicePixelRatio || 1)
    hud.width = Math.round(w * r); hud.height = Math.round(h * r); pen.setTransform(r, 0, 0, r, 0, 0)
    scene.resize(w, h, ratio, ratio > 1.4 ? .5 : .75)
    if (fresh) home(); else aim()
  }
  function zoom(f) { if (cam) { cam.dist = clamp(cam.dist / f, cam.home * .3, cam.home * 1.7); aim() } }
  const project = p => scene.project(p, W, H)
  // Lever end or handwheel rim: the point you grab in the scene.
  const leverPoint = (pct, r) => { const a = (1 - pct / 100) * Math.PI / 2; return [r * Math.cos(a), LiveScene.LEVER_Y, -r * Math.sin(a)] }
  const rulerPoint = pct => [2.05, 1.9 + pct / 100 * 2.7, 0]
  const grip = () => op.type === 'gate' ? project(rulerPoint(shown * 100)) : project(leverPoint(shown * 100, LiveScene.LEVER_END - .25))
  function nearGrip(x, y) {
    if (!flow || !cameraKey) return false
    const g = grip()
    if (Math.hypot(g[0] - x, g[1] - y) < 30) return true
    if (op.type === 'gate') { const w = project([0, LiveScene.WHEEL_Y, 0]); return Math.hypot(w[0] - x, w[1] - y) < 34 }
    const b = project(leverPoint(shown * 100, .4)), t = clamp(((x - b[0]) * (g[0] - b[0]) + (y - b[1]) * (g[1] - b[1])) / (Math.hypot(g[0] - b[0], g[1] - b[1]) ** 2 || 1))
    return Math.hypot(b[0] + (g[0] - b[0]) * t - x, b[1] + (g[1] - b[1]) * t - y) < 18
  }
  // Nearest detent on the drawn scale. Works from any camera angle.
  function detentAt(x, y) {
    let best = op.open, near = Infinity
    for (let pct = 0; pct <= 100; pct += Valves.STEP) {
      const p = op.type === 'gate' ? project(rulerPoint(pct)) : project(leverPoint(pct, LiveScene.LEVER_END - .25))
      const d = Math.hypot(p[0] - x, p[1] - y)
      if (d < near - .01) { near = d; best = pct }
    }
    return best
  }
  function bindView() {
    const pointers = new Map(), notch = wheelNotch()
    hud.addEventListener('pointerdown', e => {
      hud.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.offsetX, e.offsetY])
      if (pointers.size === 1 && nearGrip(e.offsetX, e.offsetY)) { dragging = e.pointerId; touched = true }
    })
    hud.addEventListener('pointermove', e => {
      const x = e.offsetX, y = e.offsetY
      if (!pointers.has(e.pointerId)) { hover = nearGrip(x, y); hud.style.cursor = hover ? 'grab' : 'move'; return }
      const [px, py] = pointers.get(e.pointerId)
      if (dragging === e.pointerId) { hud.style.cursor = 'grabbing'; if (flow) setOpen(detentAt(x, y)) }
      else if (pointers.size > 1) {
        const [a, b] = [...pointers].find(([i]) => i !== e.pointerId)[1]
        zoom(Math.hypot(a - x, b - y) / Math.max(1, Math.hypot(a - px, b - py)))
      } else if (cam) {
        if (e.shiftKey || e.buttons === 2) {
          const k = cam.dist * LiveScene.FOV * 2 / H, c = scene.camera3
          cam.target = cam.target.map((v, i) => v - (x - px) * k * c.right[i] + (y - py) * k * c.up[i])
        } else { cam.az -= (x - px) * .008; cam.el = clamp(cam.el + (y - py) * .006, -.5, 1.45) }
        aim()
      }
      pointers.set(e.pointerId, [x, y])
    })
    const end = e => { pointers.delete(e.pointerId); if (dragging === e.pointerId) dragging = null }
    hud.addEventListener('pointerup', end); hud.addEventListener('pointercancel', end)
    hud.addEventListener('contextmenu', e => e.preventDefault())
    hud.addEventListener('dblclick', () => home())
    hud.addEventListener('wheel', e => {
      e.preventDefault()
      if (nearGrip(e.offsetX, e.offsetY)) setOpen(op.open - notch(e) * 5)
      else zoom(Math.exp(-clamp(e.deltaY, -200, 200) * .0014))
    }, { passive: false })
    hud.addEventListener('keydown', e => {
      const turn = { ArrowLeft: [.15, 0], ArrowRight: [-.15, 0], ArrowUp: [0, .1], ArrowDown: [0, -.1] }[e.key]
      if (turn && cam) { cam.az += turn[0]; cam.el = clamp(cam.el + turn[1], -.5, 1.45); aim() }
      else if (e.key === '+' || e.key === '=') zoom(1.2)
      else if (e.key === '-') zoom(1 / 1.2)
      else return
      e.preventDefault()
    })
    document.addEventListener('keydown', e => {
      if (!active() || e.ctrlKey || e.metaKey || e.altKey || el('modal').open || !['[', ']'].includes(e.key)) return
      setOpen(op.open + (e.key === ']' ? 5 : -5)); e.preventDefault()
    })
  }

  function drawHud() {
    pen.clearRect(0, 0, W, H)
    const small = W < 620, font = small ? 11 : 12.5
    pen.lineCap = 'round'; pen.textAlign = 'center'; pen.textBaseline = 'middle'
    const gate = op.type === 'gate', r = LiveScene.LEVER_END + .45
    const at = (pct, k = 0) => gate ? project([rulerPoint(pct)[0] + k, rulerPoint(pct)[1], 0]) : project(leverPoint(pct, r + k))
    const line = (from, to, width, color) => {
      pen.beginPath()
      for (let i = 0; i <= 24; i++) { const p = at(from + (to - from) * i / 24); pen.lineTo(p[0], p[1]) }
      pen.lineWidth = width; pen.strokeStyle = color; pen.stroke()
    }
    const now = grip()
    line(0, 100, 5, 'rgba(120,160,205,.22)')
    if (shown > 0) line(0, shown * 100, 5, 'rgba(64,196,255,.95)')
    for (let pct = 0; pct <= 100; pct += 5) {
      const major = pct % 25 === 0, a = at(pct, .16), b = at(pct, major ? .5 : .32)
      pen.beginPath(); pen.moveTo(a[0], a[1]); pen.lineTo(b[0], b[1])
      pen.lineWidth = major ? 2 : 1.2; pen.strokeStyle = pct <= shown * 100 + .1 ? '#9fe3ff' : 'rgba(160,190,225,.55)'; pen.stroke()
      if (major && !(small && pct % 50)) {
        const c = at(pct, .95)
        if (Math.hypot(c[0] - now[0], c[1] - now[1] + 30) < 40) continue // the live value covers this one
        pen.font = `600 ${font}px Inter,"Segoe UI",Arial,sans-serif`; pen.fillStyle = '#cfe2f7'; pen.fillText(pct, c[0], c[1])
      }
    }
    // Grip ring, with a pulse until someone uses it.
    const g = now, hot = hover || dragging !== null
    if (!touched) {
      const t = (performance.now() / 1400) % 1
      pen.beginPath(); pen.arc(g[0], g[1], 14 + 20 * t, 0, 7); pen.lineWidth = 2; pen.strokeStyle = `rgba(120,215,255,${.8 * (1 - t)})`; pen.stroke()
    }
    pen.beginPath(); pen.arc(g[0], g[1], hot ? 16 : 13, 0, 7); pen.fillStyle = hot ? 'rgba(30,140,255,.55)' : 'rgba(10,30,60,.45)'; pen.fill()
    pen.lineWidth = 2.4; pen.strokeStyle = '#fff'; pen.stroke()
    pen.font = `700 ${font + 1}px Inter,"Segoe UI",Arial,sans-serif`
    tag(op.open + '%', g[0], g[1] - 30, '#fff', 'rgba(18,102,236,.95)')
    if (!touched) tag(gate ? 'Drag to raise the gate' : 'Drag the handle', g[0], g[1] + 32, '#dff1ff', 'rgba(8,24,48,.8)')
    if (!s.labels) return
    pen.font = `600 ${font}px Inter,"Segoe UI",Arial,sans-serif`
    const gaugeTop = LiveScene.GAUGE_Y + 1.35
    const before = project([LiveScene.GAUGES[0], gaugeTop, 0]), after = project([LiveScene.GAUGES[1], gaugeTop, 0])
    tag((small ? '' : 'Before ') + op.p.toFixed(0) + ' psi', before[0], before[1])
    tag((small ? '' : 'After ') + result.downstream.toFixed(1) + ' psi', after[0], after[1])
    const inlet = project([-3.7, -1.65, 0]); tag('Flow →', inlet[0], inlet[1])
    if (small) return
    for (const [text, point, dx, dy] of callouts()) {
      const p = project(point), x = clamp(p[0] + dx, 90, W - 110), y = clamp(p[1] + dy, 80, H - 122)
      pen.beginPath(); pen.moveTo(p[0], p[1]); pen.lineTo(x, y); pen.lineWidth = 1.2; pen.strokeStyle = 'rgba(200,225,250,.6)'; pen.stroke()
      pen.beginPath(); pen.arc(p[0], p[1], 3, 0, 7); pen.fillStyle = '#fff'; pen.fill()
      tag(text, x, y)
    }
  }
  function tag(text, x, y, color = '#e6f1fd', back = 'rgba(9,24,46,.78)') {
    const w = pen.measureText(text).width + 16
    pen.fillStyle = back; pen.beginPath(); pen.roundRect(x - w / 2, y - 11, w, 22, 6); pen.fill()
    pen.fillStyle = color; pen.fillText(text, x, y + .5)
  }
  // What is worth pointing at depends on the valve and how far it is open.
  function callouts() {
    const o = op.open, jet = 'Jet ' + result.jet.toFixed(1) + ' m/s'
    if (o === 0) return [['Shut: full pressure on this side', [-1.9, -.5, 0], -10, 120]]
    if (result.area === 0) return [['Dead band: the bore has not cleared the seat', [-1.1, -.4, 0], 30, 130]]
    if (result.gpm < .2) return [['The bore has only just cleared the seat', [-1.1, -.4, 0], 30, 130]]
    if (o >= 85) return [['Nearly clear bore', [1.8, -.5, 0], 40, 120]]
    if (op.type === 'gate') return [[jet, [.9, -1 + shown * .9, 0], 20, 110], ['Slow, swirling water behind the gate', [1.6, .55, 0], 175, 175]]
    if (op.type === 'butterfly') return [[jet, [.9, -.6, .5], 10, 125], ['Wake behind the disc', [1.5, .0, 0], 190, 150]]
    const a = (1 - shown) * Math.PI / 2
    return [['Jet enters the ball', [-1.3, -.3, .6 * Math.sin(a)], -40, 125], [jet, [1.75, -.3, -.6 * Math.sin(a)], 130, 145]]
  }

  // ---------- readouts and charts ----------
  function readouts() {
    const r = result, speed = v => v.toFixed(1) + ' m/s · ' + (v * FEET).toFixed(0) + ' ft/s'
    setText('liveFlow', r.gpm.toFixed(2)); setText('liveShare', Math.round(100 * r.ratio) + '% of full')
    setText('liveDrop', r.drop.toFixed(r.drop < 1 ? 2 : 1) + ' psi')
    const usable = r.gpm > .05 && solverDrop !== null && Number.isFinite(solverDrop) && warm >= 1 && flow
    setText('liveSolver', !usable ? '—' : resolved() ? Math.max(0, solverDrop).toFixed(solverDrop < 1 ? 2 : 1) + ' psi' : 'gap too fine')
    setText('liveJet', r.gpm > 0 ? speed(r.jet) : '—')
    setText('liveHeat', r.watts.toFixed(r.watts < 1 ? 2 : 0) + ' W')
    const sigma = !Number.isFinite(r.sigma) || r.gpm <= 0 ? '—' : r.sigma > 50 ? '>50 safe' : r.sigma.toFixed(1) + (r.sigma < 1.5 ? ' ▲ severe' : r.sigma < 2 ? ' ▲ likely' : ' safe')
    setText('liveSigma', sigma); el('liveSigma').className = r.gpm > 0 && r.sigma < 2 ? 'warn' : ''
    const slow = flow ? Valves.BORE / flow.N / C * steps * s.rate * 1000 / Math.max(pace, 1) : 0
    setText('pipeNote', flow && result.gpm > 0 && !resolved() ? 'Gap is finer than the grid' : slow ? 'Slow motion: 1/' + format(Math.max(1, Math.round(1 / slow))) + ' speed' : '')
    const legend = { speed: ['0', (top * C).toFixed(1) + ' m/s'], vortices: ['slow', 'fast'], pressure: [psi(press[0]), psi(press[1])], ink: ['', ''] }[op.mode]
    setText('legendLow', legend[0]); setText('legendHigh', legend[1])
    el('liveLegend').className = op.mode
  }
  const psi = d => (result.downstream + d * Valves.RHO * C * C / 3 / Valves.PSI).toFixed(1) + ' psi'
  // Narrowest opening in cells. Under about two, the grid cannot carry the jet.
  const resolved = () => result.area * flow.N >= 1.6

  function sheet(id) {
    const c = el(id), w = c.clientWidth, h = c.clientHeight
    if (!w || !h) return null
    if (c.width !== w * 2 || c.height !== h * 2) { c.width = w * 2; c.height = h * 2 }
    const x = c.getContext('2d'); x.setTransform(2, 0, 0, 2, 0, 0); x.clearRect(0, 0, w, h)
    x.font = '12px Inter,"Segoe UI",Arial,sans-serif'; x.textBaseline = 'middle'; x.lineJoin = 'round'
    return { x, w, h }
  }
  const PAD = { l: 34, r: 12, t: 8, b: 20 }
  function drawCurve() {
    const c = sheet('curve'); if (!c) return
    const { x, w, h } = c, X = v => PAD.l + v / 100 * (w - PAD.l - PAD.r), Y = v => h - PAD.b - v * (h - PAD.t - PAD.b)
    x.strokeStyle = '#e4ebf3'; x.lineWidth = 1; x.fillStyle = '#566880'
    for (const v of [0, .5, 1]) { x.beginPath(); x.moveTo(X(0), Y(v)); x.lineTo(X(100), Y(v)); x.stroke(); x.textAlign = 'right'; x.fillText(v * 100, PAD.l - 7, Y(v)) }
    x.textAlign = 'center'
    for (const v of [0, 25, 50, 75, 100]) x.fillText(v + (v === 100 ? '%' : ''), Math.min(X(v), w - 18), h - 7)
    for (const t of [...TYPES].sort(t => t === op.type ? 1 : -1)) {
      x.beginPath(); for (let v = 0; v <= 100; v += 1) x.lineTo(X(v), Y(Valves.flowRatio(t, v / 100, op.q, op.p)))
      x.strokeStyle = COLORS[t]; x.lineWidth = t === op.type ? 2.6 : 1.6; x.globalAlpha = t === op.type ? 1 : .6; x.stroke(); x.globalAlpha = 1
    }
    if (chartAt !== null) { x.beginPath(); x.moveTo(X(chartAt), PAD.t); x.lineTo(X(chartAt), h - PAD.b); x.strokeStyle = '#718cab'; x.stroke() }
    x.beginPath(); x.arc(X(shown * 100), Y(result.ratio), 7, 0, 7); x.fillStyle = '#fff'; x.fill()
    x.beginPath(); x.arc(X(shown * 100), Y(result.ratio), 5, 0, 7); x.fillStyle = COLORS[op.type]; x.fill()
  }
  function bindCurve() {
    const c = el('curve'), tip = el('curveTip')
    const at = e => Valves.snap((e.offsetX - PAD.l) / (c.clientWidth - PAD.l - PAD.r) * 100)
    const show = e => {
      chartAt = at(e); tip.hidden = false
      tip.textContent = chartAt + '% · ' + TYPES.map(t => Valves.TYPES[t].name + ' ' + (Valves.flowRatio(t, chartAt / 100, op.q, op.p) * op.q).toFixed(1)).join(' · ') + ' gpm'
      tip.style.left = clamp(e.offsetX + 10, 0, Math.max(0, c.clientWidth - tip.offsetWidth)) + 'px'
    }
    c.addEventListener('pointerdown', e => { c.setPointerCapture(e.pointerId); setOpen(at(e)); show(e) })
    c.addEventListener('pointermove', e => { show(e); if (c.hasPointerCapture(e.pointerId)) setOpen(at(e)) })
    c.addEventListener('pointerleave', () => { chartAt = null; tip.hidden = true })
  }
  function drawAlong() {
    const c = sheet('along'); if (!c) return
    const { x, w, h } = c
    if (!profile || warm < .5) {
      x.fillStyle = '#566880'; x.textAlign = 'center'; x.fillText(state === 'failed' ? 'Needs the 3D solver' : 'Measuring…', w / 2, h / 2)
      return
    }
    const x0 = profile[0][0], x1 = profile[profile.length - 1][0], X = v => PAD.l + (v - x0) / (x1 - x0) * (w - PAD.l - PAD.r)
    const half = (h - PAD.b) / 2
    // Two strips on one x axis. Different units never share a y axis.
    const strips = [[1, 'Pressure, psi', '#4a3aa7', 0], [2, 'Fastest water, m/s', '#0b7285', half]]
    x.fillStyle = '#f1f5fa'; x.fillRect(X(-.76), 4, X(.76) - X(-.76), h - PAD.b - 4)
    for (const [k, title, color, y0] of strips) {
      const values = profile.map(r => r[k]).filter(Number.isFinite)
      let lo = k === 2 ? 0 : Math.min(...values), hi = Math.max(...values)
      const least = k === 1 ? .1 : .5
      if (hi - lo < least) { const m = (hi + lo) / 2; lo = k === 2 ? 0 : m - least / 2; hi = k === 2 ? least : m + least / 2 }
      const digits = hi - lo < 1 ? 2 : hi - lo < 10 ? 1 : 0, Y = v => y0 + half - 5 - (v - lo) / (hi - lo) * (half - 24)
      x.strokeStyle = '#e4ebf3'; x.lineWidth = 1; x.beginPath(); x.moveTo(PAD.l, Y(lo)); x.lineTo(w - PAD.r, Y(lo)); x.stroke()
      x.fillStyle = '#566880'; x.textAlign = 'right'; x.fillText(hi.toFixed(digits), PAD.l - 6, Y(hi)); x.fillText(lo.toFixed(digits), PAD.l - 6, Y(lo) - 2)
      x.beginPath(); for (const r of profile) if (Number.isFinite(r[k])) x.lineTo(X(r[0]), Y(r[k]))
      x.strokeStyle = color; x.lineWidth = 2; x.stroke()
      x.textAlign = 'right'; x.fillStyle = '#23364f'; x.fillText(title, w - PAD.r, y0 + 9)
    }
    x.fillStyle = '#566880'; x.textAlign = 'center'; x.fillText('Valve', X(0), h - 8)
    x.textAlign = 'left'; x.fillText('Upstream', PAD.l, h - 8); x.textAlign = 'right'; x.fillText('Downstream', w - PAD.r, h - 8)
  }

  // ---------- sound ----------
  // Filtered noise. Loudness follows the power lost, pitch follows jet speed.
  function toggleSound() {
    const button = el('liveSound')
    if (sound) { sound.ctx.close(); sound = null; button.setAttribute('aria-checked', false); return }
    const ctx = new AudioContext(), length = ctx.sampleRate * 2, buffer = ctx.createBuffer(1, length, ctx.sampleRate), data = buffer.getChannelData(0)
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1
    const source = new AudioBufferSourceNode(ctx, { buffer, loop: true }), band = new BiquadFilterNode(ctx, { type: 'bandpass', Q: .7 }), gain = new GainNode(ctx, { gain: 0 })
    source.connect(band).connect(gain).connect(ctx.destination); source.start()
    sound = { ctx, band, gain }; button.setAttribute('aria-checked', true); tuneSound()
  }
  function tuneSound() {
    const t = sound.ctx.currentTime, quiet = s.paused || !on
    sound.gain.gain.setTargetAtTime(quiet ? 0 : Math.min(.22, .012 + .03 * Math.sqrt(result.watts)) * Math.min(1, result.gpm * 3), t, .12)
    sound.band.frequency.setTargetAtTime(250 + 190 * result.jet, t, .12)
  }

  // ---------- lifecycle ----------
  function mount() {
    const want = active()
    if (want && !installed) install()
    document.body.classList.toggle('live', want)
    if (want === on) return
    on = want; lastMs = 0
    if (sound && !on) tuneSound()
    if (!on) return
    document.querySelector('.sub').textContent = 'Live valve · 3D flow solved on your graphics card'
    sync()
    if (state === 'idle') start()
  }
  const available = () => {
    if (state === 'failed') return false
    if (gl) return true
    const probe = document.createElement('canvas').getContext('webgl2'), ok = GpuFlow.supported(probe)
    probe?.getExtension('WEBGL_lose_context')?.loseContext()
    return ok
  }
  const values = () => ({ type: op.type, open: op.open, q: op.q, p: op.p, mode: op.mode, tracers: +op.streaks, detail: op.detail })
  function load(p = new URLSearchParams()) {
    const num = (k, lo, hi, step, v) => p.has(k) && p.get(k) !== '' && Number.isFinite(+p.get(k)) ? clamp(Math.round(+p.get(k) / step) * step, lo, hi) : v
    op.type = TYPES.includes(p.get('type')) ? p.get('type') : defaults.type
    op.mode = MODES.includes(p.get('mode')) ? p.get('mode') : defaults.mode
    op.open = num('open', 0, 100, 5, defaults.open); op.q = num('q', .5, 10, .5, defaults.q); op.p = num('p', 20, 100, 5, defaults.p)
    op.streaks = p.get('tracers') !== '0'; op.detail = GRIDS.includes(+p.get('detail')) ? +p.get('detail') : 0
    stopSweep()
    if (flow) { if (op.detail && op.detail !== flow.N) setGrid(op.detail); restart(false); home() }
    sync()
  }
  function method() {
    showDialog('How the live valve works', `
<h3>What you are watching</h3><p>Your graphics card solves the flow in 3D while you watch. A lattice Boltzmann method (D3Q19, regularized, with a Smagorinsky subgrid model) moves 19 groups of particles between ${flow ? format(flow.cells) : 'the'} cells, several times per frame. Turn the valve and the walls of the simulation move with it. Nothing is prerecorded.</p>
<h3>Two models work together</h3><p>Handbook loss coefficients give the total flow, the gauges, the jet speed and the heat. That flow then feeds the 3D solver, which finds the pattern on its own: jets, wakes, vortices and local pressure. “3D solver’s estimate” is its own value for the pressure drop. Compare the two. A gap between them shows the error of a coarse grid.</p>
<h3>Why closing halfway does so little</h3><p>Flow = full flow ÷ √(1 + ΔK·½ρv²/P). ΔK is the extra loss of the valve, v the pipe speed at full opening and P the supply pressure. At 5 gpm, ½ρv² is 0.07 psi against 55 psi of supply, so ΔK must reach hundreds before the flow drops much.</p>
<h3>Vortices view</h3><p>The surfaces enclose water that spins more than it stretches (Q criterion). Color shows speed.</p>
<h3>Slow motion</h3><p>Water crosses this pipe in about 0.14 s. The solver keeps its fastest jet at the same lattice speed, so the slow-motion factor rises as the valve closes.</p>
<h3>Limits</h3><p>The walls are stair-stepped at the cell size. The smallest eddies are modeled, not resolved. Below about 15% opening the gap is close to one cell and the solver cannot carry the full jet. The moving valve does not drag water along. White haze marks pressure low enough for vapor, but bubbles do not feed back on the flow. The cavitation index is (P₁ − Pᵥ)/(P₁ − P₂). The 2 and 1.5 thresholds are rules of thumb and real limits come from the valve maker. Losses past the last published point are scaled from the open area. This is a teaching model. Do not use it to rate parts.</p>
<h3>Sources</h3><p><a href="https://neutrium.net/articles/fluid-flow/pressure-loss-from-fittings-excess-head-k-method/" target="_blank" rel="noopener">Loss coefficients for plug, gate and butterfly valves</a><br><a href="https://engineering.purdue.edu/~wassgren/teaching/ME30800/NotesAndReading/PipeFlows_Losses_LectureNotes.pdf" target="_blank" rel="noopener">Ball valve losses, Purdue ME 30800 notes</a><br><a href="https://arxiv.org/abs/physics/0506157" target="_blank" rel="noopener">Regularized lattice Boltzmann method</a></p>`)
  }
  return {
    active, mount, tick, zoom, home, values, load, available, get reason() { return reason },
    // For tests and debugging.
    get debug() { return { project, state, flow, steps, pace, C, shown, result, solverDrop, rest, press, top } }
  }
})()
