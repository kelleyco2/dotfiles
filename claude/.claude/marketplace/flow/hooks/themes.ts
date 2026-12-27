import { Field } from './field'
import { Rain } from './rain'
import type { Sim } from './sim'
import { Snow } from './snow'
import type { FlowTheme } from '../types'

export type Theme = FlowTheme
export type Look = Exclude<Theme, 'auto'>

export const THEMES: readonly Theme[] = ['braille', 'auto', 'matrix', 'red', 'holiday', 'snow']

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
}

// What `auto` shows on a date: red and green up to Christmas, snow for the rest of winter, the film otherwise.
export function seasonal(month: number, day: number): Look {
  if (month === 12) return day <= 25 ? 'holiday' : 'snow'
  if (month <= 2) return 'snow'
  return 'matrix'
}

export function resolve(theme: Theme, nowMs: number): Look {
  if (theme !== 'auto') return theme
  const date = new Date(nowMs)
  return seasonal(date.getMonth() + 1, date.getDate())
}

export function create(look: Look, columns: number, rows: number, random: () => number = Math.random): Sim {
  if (look === 'braille') return new Field(columns, rows, random)
  if (look === 'snow') return new Snow(columns, rows, random)
  return new Rain(columns, rows, random, look)
}
