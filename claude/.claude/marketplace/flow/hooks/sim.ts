// What every look shares: pure, no `$`, so tests can step them with a seeded random.

import type { Act, Outcome } from './classify'

export type Mode = 'work' | 'blocked'

// What the strip draws each frame; one implementation per look. The optional half is for looks that show commands.
export interface Sim {
  columns: number
  rows: number
  readonly isEmpty: boolean
  resize(columns: number, rows: number): void
  addWord(word: string): void
  step(dt: number, intensity: number, isWorking: boolean, mode: Mode): void
  cells(mode: Mode): Uint32Array
  newTurn?(): void
  endTurn?(): void
  start?(id: string, act: Act): void
  finish?(id: string, outcome: Outcome): void
  agentStart?(id: string): void
  agentAct?(id: string, act: Act): void
  agentEnd?(id: string): void
}

export const DEFAULT_COLOR = 0x01000000

export function toBase64(cells: Uint32Array): string {
  const bytes = new Uint8Array(cells.buffer, cells.byteOffset, cells.byteLength)
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}
