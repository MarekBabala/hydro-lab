// Rotary valve control with 5% detents. Works by drag, wheel, buttons,
// keyboard and assistive technology (it is an ARIA slider).
//
//   const dial = createDial(host, { label, value, onInput, describe })
//   dial.set(45); dial.disable(true)
//
// onInput(percent) fires once per detent, only for changes made by the user.
// Turns wheel events into single clicks: -1, 0 or 1. A mouse sends one large
// event per notch. A trackpad sends dozens of small ones, so those add up first.
function wheelNotch(threshold = 45) {
  let sum = 0, last = 0
  return e => {
    const d = e.deltaMode ? e.deltaY * 40 : e.deltaY
    if (d * sum < 0 || e.timeStamp - last > 300) sum = 0
    last = e.timeStamp; sum += d
    if (Math.abs(sum) < threshold) return 0
    sum = 0
    return Math.sign(d)
  }
}
function createDial(host, { label, value = 100, onInput = () => {}, describe = v => v + '% open' }) {
  const STEP = Valves.STEP, START = 135, SWEEP = 270, MID = 60
  const polar = (pct, r) => {
    const a = (START + SWEEP * pct / 100) * Math.PI / 180
    return [MID + r * Math.cos(a), MID + r * Math.sin(a)]
  }
  const segments = Array.from({ length: 100 / STEP }, (_, i) => {
    const [x0, y0] = polar(i * STEP + .8, 50), [x1, y1] = polar((i + 1) * STEP - .8, 50)
    return `<path class="seg" d="M${x0.toFixed(2)} ${y0.toFixed(2)}A50 50 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}"/>`
  }).join('')
  host.classList.add('dial')
  host.innerHTML = `<div class="knob" role="slider" tabindex="0" aria-label="${label}" aria-valuemin="0" aria-valuemax="100">
<svg viewBox="0 0 120 112" aria-hidden="true">${segments}<circle class="cap" cx="60" cy="60" r="38"/><g class="pointer"><path d="M60 14l5 9h-10Z"/></g>
<text class="num" x="60" y="66"></text><text class="unit" x="60" y="81">% open</text></svg></div>
<div class="nudge"><button type="button" data-d="-1" aria-label="${label}: close 5%">−5</button><span class="name">${label}</span><button type="button" data-d="1" aria-label="${label}: open 5%">+5</button></div>`
  const knob = host.querySelector('.knob'), paths = [...host.querySelectorAll('.seg')]
  const num = host.querySelector('.num'), pointer = host.querySelector('.pointer')
  let current = value, disabled = false
  const notch = wheelNotch()

  function set(pct) {
    current = Valves.snap(pct)
    paths.forEach((p, i) => p.classList.toggle('on', (i + 1) * STEP <= current))
    num.textContent = current
    pointer.setAttribute('transform', `rotate(${START + 90 + SWEEP * current / 100} ${MID} ${MID})`)
    host.classList.toggle('shut', current === 0)
    knob.setAttribute('aria-valuenow', current)
    knob.setAttribute('aria-valuetext', describe(current))
  }
  function request(pct) {
    const next = Valves.snap(pct)
    if (disabled || next === current) return
    set(next)
    navigator.vibrate?.(6) // a small click on phones that support it
    onInput(next)
  }
  function fromPointer(e) {
    const b = knob.getBoundingClientRect(), k = 120 / b.width
    const x = (e.clientX - b.left) * k - MID, y = (e.clientY - b.top) * k - MID
    if (Math.hypot(x, y) < 9) return // too close to the centre to mean an angle
    let turn = Math.atan2(y, x) * 180 / Math.PI - START
    if (turn < 0) turn += 360
    // The gap at the bottom belongs to whichever end is nearer.
    const pct = turn > SWEEP ? (turn > (SWEEP + 360) / 2 ? 0 : 100) : turn / SWEEP * 100
    // Refuse to jump from one end stop to the other through that gap.
    if (Math.abs(pct - current) < 60 || e.type === 'pointerdown') request(pct)
  }
  knob.addEventListener('pointerdown', e => {
    if (disabled) return
    knob.setPointerCapture(e.pointerId); fromPointer(e)
  })
  knob.addEventListener('pointermove', e => { if (knob.hasPointerCapture(e.pointerId)) fromPointer(e) })
  knob.addEventListener('wheel', e => { e.preventDefault(); request(current - notch(e) * STEP) }, { passive: false })
  knob.addEventListener('keydown', e => {
    const move = { ArrowUp: STEP, ArrowRight: STEP, ArrowDown: -STEP, ArrowLeft: -STEP, PageUp: 25, PageDown: -25 }[e.key]
    if (move) request(current + move)
    else if (e.key === 'Home') request(0)
    else if (e.key === 'End') request(100)
    else return
    e.preventDefault()
  })
  host.querySelectorAll('.nudge button').forEach(b => { b.onclick = () => request(current + b.dataset.d * STEP) })
  set(value)
  return {
    set, get value() { return current },
    disable(state) {
      disabled = state
      host.classList.toggle('off', state)
      knob.setAttribute('aria-disabled', state)
      host.querySelectorAll('button').forEach(b => { b.disabled = state })
    }
  }
}
