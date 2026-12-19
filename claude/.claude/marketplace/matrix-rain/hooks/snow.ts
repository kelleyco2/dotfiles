// The snow simulation: pure, no `$`, so tests can step it with a seeded random.

import { DEFAULT_COLOR } from './rain'
import type { Mode, Sim } from './rain'

type Flake = {
  x: number // column before sway, fractional
  y: number // row, fractional; starts above the strip
  speed: number // rows per second
  phase: number // where in its sway it started
  depth: number // 0 far, 1 mid, 2 near: nearer flakes are brighter and faster
}

type Word = { x: number; y: number; speed: number; text: string }

const GLYPHS = [0x2e, 0xb7, 0x2a] // . then middle dot then *, far to near
const DEPTH_SPEED = [0.5, 0.8, 1.2]
const FLAKE_COLORS: Record<Mode, number[]> = {
  work: [0x5f7fa8, 0xb4cdea, 0xffffff],
  blocked: [0x7a5a20, 0xc89030, 0xffc860],
}
const PILE_COLORS: Record<Mode, number> = { work: 0xe6eefc, blocked: 0xe0b860 }
const WORD_COLORS: Record<Mode, number> = { work: 0x8fd0ff, blocked: 0xffc860 }

const EIGHTHS = 8 // the snowbank's height is kept in eighths of a row, drawn with the block glyphs
const SETTLE = 0.5 // eighths one flake adds: a thick sky, yet a row of bank still takes most of a minute
const MELT_PER_SECOND = 48 // eighths: a full bank is gone in under a second once the turn ends

export class Snow implements Sim {
  columns: number
  rows: number
  private flakes: Flake[] = []
  private pile: number[]
  private word: Word | undefined
  private words: string[] = []
  private time = 0
  private random: () => number

  constructor(columns: number, rows: number, random: () => number = Math.random) {
    this.columns = columns
    this.rows = rows
    this.random = random
    this.pile = Array.from({ length: columns }, () => 0)
  }

  resize(columns: number, rows: number) {
    this.pile = Array.from({ length: columns }, (_, i) => this.pile[i] ?? 0)
    this.flakes = this.flakes.filter(f => f.y < rows)
    this.columns = columns
    this.rows = rows
  }

  // Real work to drift down among the flakes: file names, commands, patterns.
  addWord(word: string) {
    const clean = [...word].filter(ch => ch >= ' ' && ch <= '~').join('').trim()
    if (clean.length < 2) return
    this.words = [clean.slice(0, 24), ...this.words.filter(w => w !== clean)].slice(0, 8)
  }

  get isEmpty(): boolean {
    return this.flakes.length === 0 && this.word === undefined && this.pile.every(h => h <= 0)
  }

  // The bank stops at a third of the strip so there is always sky to fall through.
  private get cap(): number {
    return Math.max(1, Math.floor(this.rows / 3)) * EIGHTHS
  }

  private column(flake: Flake): number {
    const x = Math.round(flake.x + Math.sin(flake.phase + this.time * 1.5) * 0.8)
    return ((x % this.columns) + this.columns) % this.columns
  }

  private pileRows(x: number): number {
    return Math.ceil(Math.min(this.pile[x] ?? 0, this.cap) / EIGHTHS)
  }

  // A landing flake settles on the lowest of its column and the two beside it, so the bank mounds, not spikes.
  private land(x: number) {
    let at = x
    for (const n of [x - 1, x + 1]) {
      if (n < 0 || n >= this.columns) continue
      if ((this.pile[n] ?? 0) <= (this.pile[at] ?? 0) - 2) at = n
    }
    this.pile[at] = Math.min(this.cap, (this.pile[at] ?? 0) + SETTLE)
  }

  // Advance `dt` seconds. While `isRaining`, snow falls and settles; after, it drops out and the bank melts.
  step(dt: number, intensity: number, isRaining: boolean) {
    this.time += dt
    if (isRaining) {
      const expected = this.columns * (0.14 + 0.6 * intensity) * dt
      let count = Math.floor(expected)
      if (this.random() < expected - count) count++
      for (let i = 0; i < count; i++) {
        const depth = Math.floor(this.random() * 3)
        this.flakes.push({
          x: this.random() * this.columns,
          y: -1,
          speed: (1.5 + 4 * intensity) * (DEPTH_SPEED[depth] ?? 1) * (0.8 + this.random() * 0.4),
          phase: this.random() * Math.PI * 2,
          depth,
        })
      }
      if (!this.word && this.words.length > 0 && this.random() < 0.3 * dt) {
        const text = this.words[Math.floor(this.random() * this.words.length)] ?? ''
        const room = Math.max(1, this.columns - text.length)
        this.word = { x: Math.floor(this.random() * room), y: -1, speed: 1.5 + 2 * intensity, text }
      }
    } else {
      for (let x = 0; x < this.columns; x++) this.pile[x] = Math.max(0, (this.pile[x] ?? 0) - MELT_PER_SECOND * dt)
    }

    const wind = Math.sin(this.time * 0.35) * 1.5 * intensity
    const kept: Flake[] = []
    for (const flake of this.flakes) {
      flake.y += (isRaining ? flake.speed : Math.max(flake.speed * 3, 30)) * dt
      flake.x += wind * dt
      const x = this.column(flake)
      if (Math.floor(flake.y) < this.rows - this.pileRows(x)) kept.push(flake)
      else if (isRaining) this.land(x)
    }
    this.flakes = kept

    const word = this.word
    if (word) {
      word.y += (isRaining ? word.speed : 30) * dt
      let floor = this.rows
      for (let i = 0; i < word.text.length; i++) floor = Math.min(floor, this.rows - this.pileRows(word.x + i))
      if (Math.floor(word.y) >= floor) this.word = undefined
    }
  }

  // Row-major [codePoint, fg, bg] triplets, as a Raster's `cells` wants before base64.
  cells(mode: Mode): Uint32Array {
    const out = new Uint32Array(this.columns * this.rows * 3)
    for (let k = 0; k < this.columns * this.rows; k++) {
      out[k * 3] = 0x20
      out[k * 3 + 1] = DEFAULT_COLOR
      out[k * 3 + 2] = DEFAULT_COLOR
    }
    const put = (x: number, y: number, glyph: number, fg: number) => {
      if (x < 0 || x >= this.columns || y < 0 || y >= this.rows) return
      const k = (y * this.columns + x) * 3
      out[k] = glyph
      out[k + 1] = fg
    }
    const word = this.word
    if (word) {
      for (let i = 0; i < word.text.length; i++) put(word.x + i, Math.floor(word.y), word.text.charCodeAt(i), WORD_COLORS[mode])
    }
    for (const flake of this.flakes) {
      put(this.column(flake), Math.floor(flake.y), GLYPHS[flake.depth] ?? 0x2e, FLAKE_COLORS[mode][flake.depth] ?? 0xffffff)
    }
    for (let x = 0; x < this.columns; x++) {
      const eighths = Math.floor(Math.min(this.pile[x] ?? 0, this.cap))
      const full = eighths >> 3
      for (let r = 0; r < full; r++) put(x, this.rows - 1 - r, 0x2588, PILE_COLORS[mode])
      // U+2581 to U+2587: one to seven eighths of a cell, filled from the bottom.
      if (eighths & 7) put(x, this.rows - 1 - full, 0x2580 + (eighths & 7), PILE_COLORS[mode])
    }
    return out
  }
}
