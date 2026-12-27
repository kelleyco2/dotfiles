// The braille look: one field of dots that is always there, steered by forces. A command changes the forces, never
// the dots, so however short it is, its motion blends into the next.

import type { Act, Lang, Motion, Outcome } from './classify'
import { DEFAULT_COLOR } from './sim'
import type { Mode, Sim } from './sim'

type RGB = readonly [number, number, number]
type Pull = Motion | 'think' | 'agents'

type Dot = {
  x: number // columns; y is rows. A row is about two columns tall, hence the 2s in the round shapes below
  y: number
  vx: number
  vy: number
  homeX: number
  homeY: number
  speed: number
  phase: number
  depth: number // 0 far to 1 near: nearer dots are bigger, brighter and faster
  show: number // shows while below the current motion's share
  alpha: number
  lag: number // seconds it takes to follow a change of color or share, so changes ripple
  orbit: number
  color: [number, number, number]
  hit: number // lit as a search match, fading
  spark: number // flying free as an added or removed line, fading
  letter: number // which letter of the word it spells, or -1
  index: number
}

type Live = { id: string; motion: Motion; lang: Lang; start: number; until: number }
type Wave = { x: number; y: number; color: RGB; born: number }
type Band = { width: number; color: RGB; born: number }
type Letter = { code: number; lum: number; color: RGB }
// What is the same for every dot in one step.
type Frame = { w: Record<Pull, number>; intensity: number; share: number; buildStart: number; beam: number; langs: Lang[] }
type Sparks = { added: number; removed: number; start: number; sent: number }

const COLORS: Record<Lang, RGB> = {
  sh: [0, 255, 65],
  ts: [60, 145, 255],
  ex: [170, 110, 255],
  lua: [95, 90, 255],
  py: [0, 215, 215],
  web: [255, 110, 190],
  doc: [190, 205, 225],
}
const GREEN: RGB = [90, 255, 130]
const RED: RGB = [255, 40, 48]
const AMBER: RGB = [255, 176, 0]

const PULLS: readonly Pull[] = ['think', 'cd', 'search', 'run', 'pull', 'git', 'edit', 'build', 'push', 'agents']
// Share of the dots each motion shows.
const SHARE: Record<Pull, number> = {
  think: 0.45, cd: 0.3, search: 0.9, run: 0.4, pull: 0.3, git: 0.5, edit: 0.45, build: 0.06, push: 0.3, agents: 0.65,
}
// Seconds a command keeps steering at least, so one that took a few milliseconds still leaves a mark.
const HOLD: Record<Motion, number> = { cd: 0.4, search: 0.6, run: 0.6, pull: 0.6, git: 1, edit: 1.1, build: 0.6, push: 0.9 }
const WORD_HOLD = 0.9
const ATTACK = 0.12
const RELEASE = 0.3
const MAX_DOTS = 3000
const MAX_AGENTS = 8
const MAX_SPARKS = 60
const MAX_MATCHES = 60
// Braille packs 2 by 4 dots into a cell; these are its bits, row by row.
const WIDE = 2
const TALL = 4
const BITS = [0x01, 0x08, 0x02, 0x10, 0x04, 0x20, 0x40, 0x80]
const DIMMEST = 0.09

const ease = (dt: number, tau: number) => 1 - Math.exp(-dt / tau)
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const none = (): Record<Pull, number> => ({
  think: 0, cd: 0, search: 0, run: 0, pull: 0, git: 0, edit: 0, build: 0, push: 0, agents: 0,
})

export class Field implements Sim {
  columns: number
  rows: number
  private random: () => number
  private dots: Dot[] = []
  private slots: { x: number; y: number }[] = []
  private lums = new Float32Array(0)
  private inks = new Float32Array(0)
  private letters = new Map<number, Letter>()

  private now = 0
  private clock = 0 // stands still while blocked, so everything resumes exactly where it stopped
  private ice = 0
  private presence = 0
  private weight: Record<Pull, number> = { ...none(), think: 1 }
  private live: Live[] = []
  private lang: Lang = 'sh'
  private agents = new Map<string, Lang>()
  private word = { text: '', start: 0, until: 0, weight: 0, isTyped: false }
  private sparks: Sparks = { added: 0, removed: 0, start: 0, sent: 0 }
  private flash = { color: GREEN, weight: 0 }
  private loose = 0 // 1 right after a failed build: dots fly free, steering returns as it decays
  private waves: Wave[] = []
  private floor: Band[] = []

  constructor(columns: number, rows: number, random: () => number = Math.random) {
    this.columns = columns
    this.rows = rows
    this.random = random
    this.fill()
  }

  private fill() {
    const { columns, rows, random } = this
    this.lums = new Float32Array(columns * WIDE * rows * TALL)
    this.inks = new Float32Array(this.lums.length * 3)
    this.letters.clear()
    const count = Math.min(MAX_DOTS, Math.ceil(columns * rows * 0.42))
    this.dots = Array.from({ length: count }, (_, index) => ({
      x: random() * columns, y: random() * rows, vx: 0, vy: 0, homeX: random() * columns, homeY: random() * rows,
      speed: 0.6 + random() * 0.8, phase: random() * 6.28, depth: random() ** 1.6, show: random(), alpha: 0,
      lag: 0.08 + random() * 0.4, orbit: 0.25 + random() * 0.6, color: [...COLORS[this.lang]], hit: 0, spark: 0,
      letter: -1, index,
    }))
    // Where a build piles its dots, floor up; an uneven height per column gives the pile a skyline.
    this.slots = []
    for (let x = 0; x < columns; x++) {
      const height = rows * (0.42 + 0.18 * Math.sin(x / 7) + 0.13 * Math.sin(x / 2.7 + 1))
      for (let r = 0; r < height; r++) this.slots.push({ x: x + 0.5, y: rows - 0.5 - r })
    }
    const order = new Map(this.slots.map(slot => [slot, random()]))
    this.slots.sort((a, b) => b.y - a.y || (order.get(a) ?? 0) - (order.get(b) ?? 0))
  }

  resize(columns: number, rows: number) {
    this.columns = columns
    this.rows = rows
    this.fill()
  }

  // Names come with their command, through `start`.
  addWord() {}

  get isEmpty(): boolean {
    return this.presence < 0.02
  }

  newTurn() {
    this.floor = []
    this.live = []
  }

  endTurn() {
    this.live = []
  }

  start(id: string, act: Act) {
    this.live.push({ id, motion: act.motion, lang: act.lang, start: this.clock, until: Infinity })
    this.lang = act.lang
    this.shock(this.columns * (0.25 + this.random() * 0.5), this.rows / 2, COLORS[act.lang])
    if (act.word && act.word.length * 2 + 4 <= this.columns) this.spell(act.word, act.motion === 'edit')
  }

  finish(id: string, outcome: Outcome) {
    const command = this.live.find(l => l.id === id)
    if (!command || command.until !== Infinity) return
    command.until = Math.max(this.clock, command.start + HOLD[command.motion])
    const isError = outcome.isError === true
    this.floor.push({
      width: 1 + Math.min(6, Math.round(this.clock - command.start)),
      color: isError ? RED : COLORS[command.lang],
      born: this.clock,
    })
    if (outcome.matches) this.light(outcome.matches)
    if (outcome.added || outcome.removed) {
      this.sparks = { added: outcome.added ?? 0, removed: outcome.removed ?? 0, start: this.clock, sent: 0 }
    }
    if (command.motion === 'build') {
      this.flash = { color: isError ? RED : GREEN, weight: 1 }
      if (isError) this.burst()
    } else if (isError) this.shock(this.columns / 2, this.rows / 2, RED)
  }

  agentStart(id: string) {
    if (!this.agents.has(id)) this.agents.set(id, this.lang)
  }

  agentAct(id: string, act: Act) {
    if (!this.agents.has(id)) return
    this.agents.set(id, act.lang)
    this.shock(this.agentX([...this.agents.keys()].indexOf(id)), this.rows / 2, COLORS[act.lang])
  }

  agentEnd(id: string) {
    const lang = this.agents.get(id)
    if (!lang) return
    this.shock(this.agentX([...this.agents.keys()].indexOf(id)), this.rows / 2, COLORS[lang])
    this.agents.delete(id)
  }

  private get orbits(): number {
    return Math.min(MAX_AGENTS, this.agents.size)
  }

  private agentX(k: number): number {
    const count = Math.max(1, this.orbits)
    return (this.columns * (Math.min(k, count - 1) + 0.5)) / count
  }

  private get wordY(): number {
    return Math.floor(this.rows / 2) + 0.5 // a row's center, or letters flicker between two rows
  }

  private letterX(k: number): number {
    return Math.floor(this.columns / 2 - this.word.text.length) + 2 * k + 0.5
  }

  private shock(x: number, y: number, color: RGB) {
    this.waves = [...this.waves, { x, y, color, born: this.clock }].slice(-6)
  }

  private burst() {
    this.loose = 1
    for (const dot of this.dots) {
      dot.vx = (this.random() - 0.5) * 70
      dot.vy = -this.random() * 2.2 * this.rows
    }
  }

  // One lit dot per match.
  private light(matches: number) {
    const pool = this.dots.filter(d => d.show < SHARE.search && d.y >= 0 && d.letter < 0)
    for (let k = 0; k < Math.min(matches, MAX_MATCHES) && pool.length > 0; k++) {
      const [dot] = pool.splice(Math.floor(this.random() * pool.length), 1)
      if (dot) dot.hit = 1
    }
  }

  // The nearest visible dots become the letters, so a name condenses out of the field.
  private spell(text: string, isTyped: boolean) {
    for (const dot of this.dots) dot.letter = -1
    this.word = { text, start: this.clock, until: this.clock + WORD_HOLD + (isTyped ? text.length * 0.05 : 0), weight: this.word.weight, isTyped }
    for (let k = 0; k < text.length; k++) {
      let best: Dot | undefined
      let score = Infinity
      for (const dot of this.dots) {
        if (dot.letter >= 0 || dot.show > SHARE.cd) continue
        const distance = Math.abs(dot.x - this.letterX(k)) + 3 * Math.abs(dot.y - this.wordY)
        if (distance < score) {
          score = distance
          best = dot
        }
      }
      if (best) best.letter = k
    }
  }

  // One spark per line changed, scaled down for a big edit: added lines fly up, removed ones fall.
  private emit() {
    const { added, removed } = this.sparks
    const total = Math.min(MAX_SPARKS, added + removed)
    const due = Math.min(total, Math.ceil(((this.clock - this.sparks.start) / 0.8) * total))
    for (; this.sparks.sent < due; this.sparks.sent++) {
      // Unseen dots are borrowed, and rejoin the field as the spark fades.
      const dot = this.dots.find(d => d.spark < 0.05 && d.alpha < 0.05 && d.letter < 0)
      if (!dot) continue
      const isAdded = ((this.sparks.sent + 1) * added) % (added + removed) < added
      const up = isAdded ? -1 : 1
      dot.x = clamp(this.columns / 2 + (this.random() - 0.5) * 2 * (this.word.text.length + 2), 0, this.columns - 1)
      dot.y = clamp(this.wordY + up * 1.3, 0, this.rows - 0.1)
      dot.vx = (this.random() - 0.5) * 26
      dot.vy = up * (0.75 + this.random() * 0.75) * this.rows
      dot.spark = 1
      dot.color = [...(isAdded ? GREEN : RED)]
    }
  }

  // Advance `dt` seconds. Output speed (`intensity`) drives the drift while thinking.
  step(dt: number, intensity: number, isWorking: boolean, mode: Mode) {
    this.now += dt
    this.presence += ((isWorking ? 1 : 0) - this.presence) * ease(dt, 0.2)
    const isBlocked = isWorking && mode === 'blocked'
    this.ice += ((isBlocked ? 1 : 0) - this.ice) * ease(dt, isBlocked ? 0.07 : 0.2)
    dt *= 1 - this.ice
    if (dt < 1e-4) return
    this.clock += dt

    this.live = this.live.filter(l => l.until > this.clock)
    const active = new Set<Pull>(this.live.map(l => l.motion))
    if (this.agents.size > 0) active.add('agents')
    if (active.size === 0) active.add('think')
    let total = 0
    for (const pull of PULLS) {
      const want = active.has(pull) ? 1 / active.size : 0
      this.weight[pull] += (want - this.weight[pull]) * ease(dt, want > this.weight[pull] ? ATTACK : RELEASE)
      total += this.weight[pull]
    }
    const w = none()
    for (const pull of PULLS) w[pull] = this.weight[pull] / total

    this.word.weight += ((this.clock < this.word.until ? 1 : 0) - this.word.weight) * ease(dt, 0.14)
    this.flash.weight *= Math.exp(-dt / 0.45)
    this.loose *= Math.exp(-dt / 0.35)
    this.waves = this.waves.filter(s => this.clock - s.born < 1.3)
    if (this.sparks.sent < Math.min(MAX_SPARKS, this.sparks.added + this.sparks.removed)) this.emit()

    const fade = Math.exp(-dt / 0.22)
    for (let k = 0; k < this.lums.length; k++) this.lums[k] = (this.lums[k] ?? 0) * fade
    this.letters.clear()
    let share = 0
    for (const pull of PULLS) share += w[pull] * SHARE[pull]
    const sweep = (this.clock / 0.9) % 2
    const frame: Frame = {
      w,
      intensity,
      share,
      buildStart: this.live.find(l => l.motion === 'build')?.start ?? -Infinity,
      beam: (sweep < 1 ? sweep : 2 - sweep) * this.columns,
      langs: [...this.agents.values()],
    }
    for (const dot of this.dots) this.move(dot, dt, frame)
    this.drawFloor()
  }

  private move(dot: Dot, dt: number, frame: Frame) {
    const { w } = frame
    const { columns, rows, clock, random } = this
    const speed = dot.speed * (0.45 + 1.2 * dot.depth)
    const drift = 1.6 * Math.sin(dot.x * 0.07 + clock * 0.5 + dot.phase)
    const centerX = columns / 2
    const middle = rows / 2

    let vx = w.think * speed * (2 + 6 * frame.intensity) + w.cd * 75 * speed
    let vy = w.think * drift + (w.pull - w.push) * 3.5 * rows * speed

    // A weak pull to a scattered home refills whatever the last command emptied.
    const settle = w.think + w.search * 0.6 + w.run * 0.4
    vx += (w.think + w.search * 0.6) * clamp((dot.homeX - dot.x) * 0.9, -16, 16)
    vy += settle * clamp((dot.homeY - dot.y) * 1.2, -10, 10)

    vx += w.search * 7 * Math.sin(dot.y * 0.8 + clock * 2 + dot.phase)
    vy += w.search * 2.5 * Math.cos(dot.x * 0.15 + clock * 1.7 + dot.phase)

    // Running code: rows stream past each other like belts.
    vx += w.run * (Math.floor(dot.y) % 2 === 0 ? 26 : -26) * speed

    // A build has no known length, so its pile nears full without ever claiming to be done.
    const slot = this.slots[dot.index]
    const isPiled = slot !== undefined && w.build > 0.02 && dot.index / Math.min(this.dots.length, this.slots.length) < ease(clock - frame.buildStart, 9)
    if (isPiled) {
      vx += w.build * (slot.x - dot.x) * 9
      vy += w.build * (slot.y - dot.y) * 9
    } else vy += w.build * 1.5 * rows * speed

    // Editing: a whirl drawing in around the name.
    const ex = dot.x - centerX
    const ey = (dot.y - this.wordY) * 2
    const far = Math.hypot(ex, ey) || 1
    const inward = far > 14 ? 14 : -6
    vx += (w.edit * (-ex * inward - ey * 16)) / far
    vy += (w.edit * (-ey * inward + ex * 16)) / far / 2

    // Git: three lanes leave one trunk and merge back into it.
    const open = clamp(Math.sin((dot.x / columns) * Math.PI) * 1.7 - 0.45, 0, 1)
    vx += w.git * 38 * speed
    vy += w.git * (middle + ((dot.index % 3) - 1) * (rows / 3) * open + Math.sin(dot.phase) * 0.6 - dot.y) * 10

    const agent = this.orbits > 0 ? dot.index % this.orbits : -1
    if (agent >= 0) {
      const ox = dot.x - this.agentX(agent)
      const oy = (dot.y - middle) * 2
      const radius = Math.hypot(ox, oy) || 1
      const reach = dot.orbit * Math.min(rows, columns / this.orbits / 2)
      const pull = clamp((reach - radius) * 5, -90, 90)
      vx += (w.agents * (ox * pull - oy * 24)) / radius
      vy += (w.agents * (oy * pull + ox * 24)) / radius / 2
    }

    const word = this.word
    const isLetter = dot.letter >= 0 && dot.letter < word.text.length && (!word.isTyped || clock > word.start + dot.letter * 0.05)
    if (isLetter) {
      vx += (12 * (this.letterX(dot.letter) - dot.x) - vx) * word.weight
      vy += (12 * (this.wordY - dot.y) - vy) * word.weight
    }
    if (word.weight < 0.03 && clock > word.until) dot.letter = -1

    const grip = ease(dt, 0.09 + this.loose * 1.2) * (1 - 0.9 * Math.min(1, dot.spark * 1.5))
    dot.vx += (vx - dot.vx) * grip
    dot.vy += (vy - dot.vy) * grip + this.loose * 5 * rows * dt

    let ring = 0
    for (const wave of this.waves) {
      const age = clock - wave.born
      const dx = dot.x - wave.x
      const dy = (dot.y - wave.y) * 2
      const distance = Math.hypot(dx, dy) || 1
      const off = distance - age * 60
      if (off > 9 || off < -9) continue
      const edge = Math.exp(-((off / 3) ** 2) - age / 0.45)
      if (edge < 0.02) continue
      ring = Math.max(ring, edge)
      dot.vx += (dx / distance) * edge * 22
      dot.vy += (dy / distance) * edge * 7
      // The wave carries the new color outward with it.
      if (dot.spark < 0.1) tint(dot.color, wave.color, Math.min(1, edge * 1.5))
    }

    const fromX = dot.x
    const fromY = dot.y
    dot.x += dot.vx * dt
    dot.y += dot.vy * dt
    let isJump = false
    // Piled dots meet a solid floor; wrapping an overshoot would drop them from the top again.
    if (isPiled && w.build > 0.3 && dot.y > slot.y) {
      dot.y = slot.y
      dot.vy = 0
    }
    if (dot.x < 0 || dot.x >= columns) {
      dot.x = ((dot.x % columns) + columns) % columns
      isJump = true
    }
    if (dot.y < 0 && w.push > 0.3) {
      dot.y = rows - 0.01 - random() * rows * 0.3
      dot.x = random() * columns
      isJump = true
    } else if (dot.y >= rows) {
      // Staggered re-entry, or a released pile would come back as one sheet.
      dot.y = -random() * rows * 0.8
      dot.x = random() * columns
      dot.spark = 0
      isJump = true
    } else if (dot.y < 0 && dot.vy < 2 && this.loose < 0.05) dot.vy += 30 * dt

    dot.hit *= Math.exp(-dt / 0.9)
    dot.spark *= Math.exp(-dt / 0.5)
    dot.alpha += (Math.max(dot.show < frame.share ? 1 : 0, isPiled ? w.build : 0) - dot.alpha) * ease(dt, dot.lag)
    const agentLang = w.agents > 0.3 && agent >= 0 ? frame.langs[agent] : undefined
    if (dot.spark < 0.1) tint(dot.color, COLORS[agentLang ?? this.lang], ease(dt, dot.lag * 2))

    const swept = w.search * Math.exp(-(((dot.x - frame.beam) / 3) ** 2))
    const breath = 1 - w.think * (0.3 - 0.3 * Math.sin(dot.x * 0.09 - clock * 1.6))
    const near = isPiled && w.build > 0.3 ? 1 : 0.45 + 0.7 * dot.depth
    const base = (0.75 - 0.4 * w.search - 0.1 * w.build) * breath * near
    const lum = Math.min(1.4, dot.alpha * (base + swept) + dot.hit * 0.9 + ring * 0.8 + dot.spark * 1.1) * this.presence

    if (isLetter && word.weight > 0.15 && Math.abs(dot.x - this.letterX(dot.letter)) < 0.6 && Math.abs(dot.y - this.wordY) < 0.6) {
      this.letters.set(Math.floor(this.wordY) * columns + Math.floor(dot.x), {
        code: word.text.charCodeAt(dot.letter),
        lum: (0.4 + word.weight) * this.presence,
        color: [...dot.color],
      })
      return
    }
    const isBig = dot.hit > 0.3 || dot.spark > 0.3 || dot.depth > 0.6 || (isPiled && w.build > 0.3)
    this.trace(isJump ? dot.x : fromX, isJump ? dot.y : fromY, dot, lum, isBig)
  }

  // Draws the whole path since the last step, so fast motion leaves a streak rather than separate dots.
  private trace(fromX: number, fromY: number, dot: Dot, lum: number, isBig: boolean) {
    if (lum < 0.05) return
    const dx = (dot.x - fromX) * WIDE
    const dy = (dot.y - fromY) * TALL
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))))
    const size = isBig ? 2 : 1
    for (let s = 1; s <= steps; s++) {
      const t = s / steps
      const x = Math.floor(dot.x * WIDE - dx * (1 - t))
      const y = Math.floor(dot.y * TALL - dy * (1 - t))
      const isUnderWord =
        this.word.weight > 0.3 &&
        Math.abs(Math.floor(y / TALL) + 0.5 - this.wordY) < 1.1 &&
        Math.abs(x / WIDE - this.columns / 2) < this.word.text.length + 2
      // The field parts around the name so it reads.
      const seen = isUnderWord ? lum * (1 - Math.min(1, this.word.weight * 1.1)) : lum * (0.6 + 0.4 * t)
      for (let a = 0; a < size; a++) for (let b = 0; b < size; b++) this.put(x + a, y + b, seen, dot.color)
    }
  }

  private put(x: number, y: number, lum: number, color: RGB) {
    if (x < 0 || x >= this.columns * WIDE || y < 0 || y >= this.rows * TALL) return
    const k = y * this.columns * WIDE + x
    if (lum < (this.lums[k] ?? 0)) return
    this.lums[k] = lum
    this.inks.set(color, k * 3)
  }

  // The turn so far: a band per finished command, oldest first, wider the longer it ran, red if it failed.
  private drawFloor(): void {
    const layers = clamp(Math.floor(this.rows / 4), 1, 3)
    let x = 0
    let layer = 0
    const spots = this.floor.map(band => {
      if (x + band.width > this.columns) {
        x = 0
        layer++
      }
      const spot = { band, x, layer }
      x += band.width + 1
      return spot
    })
    if (layer >= layers) {
      this.floor = spots.filter(s => s.layer > 0).map(s => s.band)
      return this.drawFloor()
    }
    for (const spot of spots) {
      const rest = this.rows * TALL - 2 - 3 * spot.layer
      const age = this.clock - spot.band.born
      const y = Math.floor(Math.min(rest, rest * 0.4 + 112 * age * age))
      const lum = (0.55 + 0.6 * Math.exp(-age / 0.6)) * this.presence
      for (let a = 0; a < spot.band.width * WIDE; a++) {
        for (let b = 0; b < 2; b++) this.put(spot.x * WIDE + a, y + b, lum, spot.band.color)
      }
    }
  }

  // Row-major [codePoint, fg, bg] triplets, as a Raster's `cells` wants before base64.
  cells(): Uint32Array {
    const { columns, rows, lums, inks, ice, flash } = this
    const out = new Uint32Array(columns * rows * 3)
    const pulse = 0.6 + 0.4 * Math.sin(this.now * 4.5)
    for (let cell = 0; cell < columns * rows; cell++) {
      const cx = cell % columns
      const cy = Math.floor(cell / columns)
      let code = 0x20
      let lum = 0
      let red = 0
      let green = 0
      let blue = 0
      const letter = this.letters.get(cell)
      if (letter) {
        code = letter.code
        lum = letter.lum
        ;[red, green, blue] = letter.color
      } else {
        const corner = cy * TALL * columns * WIDE + cx * WIDE
        for (let n = 0; n < 8; n++) lum = Math.max(lum, lums[corner + (n >> 1) * columns * WIDE + (n & 1)] ?? 0)
        if (lum >= DIMMEST) {
          // One color per cell: the mean of the dots that show, brightest counting most.
          const least = Math.max(DIMMEST, lum * 0.3)
          let bits = 0
          let sum = 0
          for (let n = 0; n < 8; n++) {
            const k = corner + (n >> 1) * columns * WIDE + (n & 1)
            const dot = lums[k] ?? 0
            if (dot < least) continue
            bits |= BITS[n] ?? 0
            sum += dot
            red += (inks[k * 3] ?? 0) * dot
            green += (inks[k * 3 + 1] ?? 0) * dot
            blue += (inks[k * 3 + 2] ?? 0) * dot
          }
          code = 0x2800 + bits
          red /= sum
          green /= sum
          blue /= sum
        }
      }
      out[cell * 3] = code
      out[cell * 3 + 1] = DEFAULT_COLOR
      out[cell * 3 + 2] = DEFAULT_COLOR
      if (code === 0x20) continue
      const lit = lum * (1 - ice) + (0.55 + 0.6 * lum) * pulse * ice
      const hot = clamp(lit - 0.75, 0, 1) * (1 - ice)
      const bright = Math.min(1, lit + flash.weight * 0.3)
      const flashed = Math.min(1, flash.weight * 1.3)
      // 4 bits a channel: a Raster paints at most 1024 color pairs at once.
      const channel = (own: number, burst: number, amber: number) => {
        const mixed = own + (burst - own) * flashed
        const shade = (mixed + (amber - mixed) * ice) * bright
        return Math.min(255, Math.round((shade + (255 - shade) * hot) / 17) * 17)
      }
      const rgb =
        (channel(red, flash.color[0], AMBER[0]) << 16) |
        (channel(green, flash.color[1], AMBER[1]) << 8) |
        channel(blue, flash.color[2], AMBER[2])
      out[cell * 3 + 1] = rgb
    }
    return out
  }
}

function tint(color: [number, number, number], toward: RGB, amount: number) {
  color[0] += (toward[0] - color[0]) * amount
  color[1] += (toward[1] - color[1]) * amount
  color[2] += (toward[2] - color[2]) * amount
}
