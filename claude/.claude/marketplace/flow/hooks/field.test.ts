import { describe, expect, test } from 'claude-code/testing'

import type { Act, Motion } from './classify'
import { Field } from './field'
import type { Mode } from './sim'

function seeded(seed: number) {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

const COLUMNS = 80
const ROWS = 12

function field(seed: number, columns = COLUMNS, rows = ROWS) {
  const it = new Field(columns, rows, seeded(seed))
  const run = (seconds: number, mode: Mode = 'work', isWorking = true) => {
    for (let t = 0; t < seconds; t += 0.066) it.step(0.066, 0.5, isWorking, mode)
  }
  return { it, run }
}

const act = (motion: Motion, more: Partial<Act> = {}): Act => ({ motion, lang: 'ts', ...more })
const codes = (it: Field) => [...it.cells()].filter((_, k) => k % 3 === 0)
const inks = (it: Field) => [...it.cells()].filter((_, k) => k % 3 === 1).filter(c => c < 0x01000000)
const lit = (it: Field, from: number, to: number) => codes(it).slice(from * COLUMNS, to * COLUMNS).filter(c => c !== 0x20).length

describe('the field', () => {
  test('fades in while working and out to empty after', async () => {
    const { it, run } = field(1)
    expect(it.isEmpty).toBe(true)
    run(2)
    expect(it.isEmpty).toBe(false)
    expect(lit(it, 0, ROWS)).toBeGreaterThan(20)
    run(1.2, 'work', false)
    expect(it.isEmpty).toBe(true)
  })

  test('a command of a few milliseconds still spells its name', async () => {
    const { it, run } = field(2)
    run(2)
    it.start('a', act('cd', { word: 'portal' }))
    it.finish('a', {})
    let isSeen = false
    for (let k = 0; k < 20 && !isSeen; k++) {
      run(0.06)
      isSeen = codes(it).map(c => String.fromCharCode(c)).join('').includes('p o r t a l')
    }
    expect(isSeen).toBe(true)
  })

  test('a long build settles into a pile on the floor', async () => {
    const { it, run } = field(3)
    run(1)
    it.start('a', act('build'))
    run(20)
    expect(lit(it, 9, 12)).toBeGreaterThan(COLUMNS * 2)
    expect(lit(it, 0, 3)).toBeLessThan(COLUMNS)
  })

  test('waiting on the person holds every dot still, in amber', async () => {
    const { it, run } = field(4)
    run(2)
    run(1, 'blocked')
    const before = codes(it)
    run(2, 'blocked')
    expect(codes(it)).toEqual(before)
    for (const c of inks(it)) {
      expect(c >> 16).toBeGreaterThanOrEqual((c >> 8) & 0xff)
      expect((c >> 8) & 0xff).toBeGreaterThanOrEqual(c & 0xff)
    }
    run(1)
    expect(codes(it)).not.toEqual(before)
  })

  test('a failed command leaves a red band until the next turn', async () => {
    const { it, run } = field(5)
    run(1)
    it.start('a', act('run'))
    it.finish('a', { isError: true })
    run(4)
    const corner = () => (it.cells()[(ROWS - 1) * COLUMNS * 3 + 1] ?? 0) & 0xffffff
    expect(corner() >> 16).toBeGreaterThan(((corner() >> 8) & 0xff) + 0x40)
    it.newTurn()
    run(2)
    expect(corner() >> 16).toBeLessThan(0x80)
  })

  test('a long history keeps to the bottom rows', async () => {
    const { it, run } = field(6)
    for (let k = 0; k < 400; k++) {
      it.start(String(k), act('run'))
      it.finish(String(k), {})
    }
    run(3)
    expect(lit(it, 11, 12)).toBeGreaterThan(COLUMNS / 3)
    expect(lit(it, 0, 9)).toBeLessThan(COLUMNS * 5)
  })

  test('finishing twice, or something never started, changes nothing', async () => {
    const { it, run } = field(7)
    it.finish('ghost', { matches: 5 })
    it.agentEnd('ghost')
    it.start('a', act('search'))
    it.finish('a', { matches: 3 })
    it.finish('a', { isError: true })
    run(4)
    expect(((it.cells()[(ROWS - 1) * COLUMNS * 3 + 1] ?? 0) & 0xffffff) >> 16).toBeLessThan(0x80)
  })
})

describe('what a Raster accepts', () => {
  const MOTIONS: Motion[] = ['cd', 'search', 'run', 'pull', 'git', 'edit', 'build', 'push']

  for (const [columns, rows] of [[1, 1], [7, 2], [80, 12], [200, 20]] as const) {
    test(`at ${columns} by ${rows}, in every motion at once and in turn`, async () => {
      const { it, run } = field(8, columns, rows)
      let most = 0
      const check = () => {
        const cells = it.cells()
        expect(cells.length).toBe(columns * rows * 3)
        most = Math.max(most, new Set(inks(it)).size)
        expect(codes(it).every(c => c === 0x20 || (c > 0x20 && c < 0x7f) || (c > 0x2800 && c <= 0x28ff))).toBe(true)
      }
      for (const id of ['x', 'y', 'z']) it.agentStart(id)
      it.agentAct('x', act('edit', { lang: 'ex' }))
      for (const motion of MOTIONS) {
        it.start(motion, act(motion, { word: 'quote.ts' }))
        run(0.3)
        check()
        it.finish(motion, { isError: motion === 'build', matches: 9, added: 900, removed: 20 })
        run(0.3)
        check()
      }
      for (const id of ['x', 'y', 'z']) it.agentEnd(id)
      for (const motion of MOTIONS) it.start(`${motion}2`, act(motion))
      run(0.5)
      check()
      it.resize(columns + 5, rows + 1)
      run(0.2)
      expect(it.cells().length).toBe((columns + 5) * (rows + 1) * 3)
      expect(most).toBeLessThan(1024)
    })
  }
})
