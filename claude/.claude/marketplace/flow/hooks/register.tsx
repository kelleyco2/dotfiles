import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'

import { classify, outcomeOf } from './classify'
import { toBase64 } from './sim'
import type { Mode, Sim } from './sim'
import { create, isTheme, resolve, THEMES } from './themes'
import type { Look, Theme } from './themes'

// Mounts the strip: true from the start of a turn until the last of it fades, after the turn and its agents end.
const isShowing = atom({ plugin: 'flow', key: 'isShowing' } as const, false)
// /flow off, remembered across sessions in $.store.
const isOff = atom({ plugin: 'flow', key: 'isOff' } as const, false)
// Rows tall, /flow <rows>, remembered too. The band slot caps it at about half the terminal.
const height = atom({ plugin: 'flow', key: 'height' } as const, 12)
// /flow theme <name>, remembered too. `auto` follows the calendar.
const theme = atom({ plugin: 'flow', key: 'theme' } as const, 'braille' as Theme)

const DEFAULT_ROWS = 12
const MAX_ROWS = 60
const GAP = 1
const FRAME_MS = 66 // about 15 fps: smooth enough, light on CPU
const KEY = 'flow'
const AGENT_CHECK_FRAMES = 75 // about 5 seconds
// Tools that hold the turn on the person for as long as they run.
const QUESTIONS = new Set(['AskUserQuestion', 'ExitPlanMode'])

type Call = { agentId: string | undefined; tool: string; subject: string; isAsking: boolean; isAllowed: boolean }

// Module state: a hot reload starts it over.
let look: Look = 'braille'
let sim: Sim = create(look, 80, DEFAULT_ROWS)
let isWorking = false
let chars = 0 // output characters since the last frame
let rate = 0 // smoothed characters per second
let site: string | undefined // the band's requestId, once drawn
let ticker: Timer | undefined
const calls = new Map<string, Call>()
const spawned = new Set<string>()
const running = new Set<string>()
let frames = 0

const subjectOf = (input: Record<string, unknown>) => String(input.command ?? input.file_path ?? input.url ?? '')

function mode(): Mode {
  for (const call of calls.values()) if (call.isAsking) return 'blocked'
  return 'work'
}

// Background agents outlive the turn that started them; a look that shows agents stays up for them.
function isBusy(): boolean {
  return isWorking || (running.size > 0 && sim.agentStart !== undefined)
}

function intensity(): number {
  return isWorking ? Math.max(0.25, Math.min(1, rate / 300)) : 0.25
}

function stop() {
  ticker?.cancel()
  ticker = undefined
}

function frame($: EngineInterface) {
  const dt = FRAME_MS / 1000
  rate = 0.85 * rate + 0.15 * (chars / dt)
  chars = 0
  const now = mode()
  sim.step(dt, intensity(), isBusy(), now)
  if (running.size > 0 && ++frames % AGENT_CHECK_FRAMES === 0) void dropLostAgents($)
  if (!isBusy() && sim.isEmpty) {
    stop()
    void update($, isShowing, () => false)
    return
  }
  if (site) void $.ui.blit({ requestId: site, key: KEY, cells: toBase64(sim.cells(now)) })
}

// Swaps the simulation when the theme, or the date under `auto`, asks for another look.
async function applyTheme($: EngineInterface): Promise<Look> {
  const want = resolve(await read($, theme), await $.clock.now())
  if (want !== look) {
    look = want
    sim = create(look, sim.columns, sim.rows)
    for (const id of running) sim.agentStart?.(id)
  }
  return look
}

// Agents can end unheard, killed or lost to a reload; the session's own list settles who is left.
async function dropLostAgents($: EngineInterface) {
  const list = await $.agent.list().catch(() => undefined)
  if (!list) return
  const alive = new Set(list.filter(a => ['running', 'pending', 'waiting'].includes(a.status)).map(a => a.id))
  for (const id of running) if (!alive.has(id)) endAgent(id)
}

function startAgent(id: string) {
  running.add(id)
  sim.agentStart?.(id)
}

function endAgent(id: string) {
  running.delete(id)
  sim.agentEnd?.(id)
}

async function begin($: EngineInterface) {
  isWorking = true
  if (await read($, isOff)) return
  await applyTheme($)
  sim.newTurn?.()
  await show($)
}

async function show($: EngineInterface) {
  // Ticker first: setting isShowing redraws at once, and the strip draws only while the ticker runs.
  ticker ??= $.clock.every(FRAME_MS, () => frame($))
  await update($, isShowing, () => true)
}

// Drawing only while the ticker runs: `isShowing` lives in $.state and survives a reload, the ticker does not.
// Both reads run every time: a read is what subscribes the drawing to redraw when the value changes.
async function isDrawn($: EngineInterface): Promise<boolean> {
  const showing = await read($, isShowing)
  const off = await read($, isOff)
  return showing && !off && ticker !== undefined
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // Fires again on every reload: clear a strip a reload left mounted mid-turn.
    stop()
    isWorking = false
    calls.clear()
    running.clear()
    await update($, isShowing, () => false)
    await $.command.register({
      name: 'flow',
      description: 'Motion above the prompt while Claude works: on, off, height, or theme (remembered across sessions)',
      argumentHint: `[on|off|<rows>|theme <${THEMES.join('|')}>]`,
      immediate: true,
    })
    const stored = (await $.store.get('isOff').catch(() => false)) === true
    await update($, isOff, () => stored)
    const rows = await $.store.get('height').catch(() => undefined)
    if (typeof rows === 'number') await update($, height, () => rows)
    const name = await $.store.get('theme').catch(() => undefined)
    if (isTheme(name)) await update($, theme, () => name)

    return next(e)
  })

  on('command.run', { command: 'flow' }, async ($, e) => {
    const arg = e.args.trim()
    if (/^\d+$/.test(arg)) {
      const rows = Math.max(1, Math.min(MAX_ROWS, Number(arg)))
      await $.store.set('height', rows)
      await update($, height, () => rows)
      return { text: `Flow height ${rows} rows (capped at what the space above the prompt allows).` }
    }
    const words = arg.split(/\s+/)
    const name = words[0] === 'theme' ? words[1] : arg
    if (words[0] === 'theme' && !isTheme(name)) {
      return { text: `Theme ${await read($, theme)}. Choose one of: ${THEMES.join(', ')}.` }
    }
    if (isTheme(name)) {
      await $.store.set('theme', name)
      await update($, theme, () => name)
      const shown = await applyTheme($)
      return { text: name === 'auto' ? `Theme auto (${shown} today).` : `Theme ${name}.` }
    }
    const off = arg === 'off' ? true : arg === 'on' ? false : !(await read($, isOff))
    await $.store.set('isOff', off)
    await update($, isOff, () => off)
    if (off) {
      stop()
      await update($, isShowing, () => false)
    } else if (isBusy()) await show($)

    return { text: off ? 'Flow off. /flow on to bring it back.' : 'Flow on. It moves while Claude works.' }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      await begin($)
      void dropLostAgents($)
    } else if (spawned.has(e.agentId)) {
      startAgent(e.agentId)
      if (isBusy() && !(await read($, isOff))) await show($)
    }
    return next(e)
  })

  // Output speed drives the drift: count streamed text as it arrives.
  on('turn.step', async function* ($, e, next) {
    const stream = next(e)
    for await (const chunk of stream) {
      if (chunk.kind === 'text' || chunk.kind === 'thinking') chars += chunk.text.length
      yield chunk
    }
    return stream.result
  })

  on('tool.call', async ($, e, next) => {
    const input = e as unknown as Record<string, unknown>
    const tool = String(e.tool)
    const id = String(e.tool_use_id)
    const act = classify(tool, input)
    const name = typeof input.file_path === 'string' ? input.file_path.split('/').pop() : undefined
    sim.addWord(name ?? (subjectOf(input) || tool))
    // A subagent's calls move its own orbit; only the main loop steers the whole field.
    if (act && e.agentId !== undefined) sim.agentAct?.(e.agentId, act)
    const isMine = act !== undefined && e.agentId === undefined
    if (isMine) sim.start?.(id, act)
    calls.set(id, { agentId: e.agentId, tool, subject: subjectOf(input), isAsking: QUESTIONS.has(tool), isAllowed: false })
    try {
      const answer = await next(e)
      if (isMine) sim.finish?.(id, outcomeOf(act, { result: answer.result, isError: answer.isError }))
      return answer
    } finally {
      calls.delete(id)
      // Settles a call that threw; one already finished is left alone.
      if (isMine) sim.finish?.(id, {})
    }
  })

  // The request names no call id, so it is matched to the call it holds: that one alone thaws the field, not
  // whichever parallel call happens to finish first.
  on('classic.PermissionRequest', async ($, e, next) => {
    const subject = subjectOf((e.tool_input ?? {}) as Record<string, unknown>)
    const waiting = [...calls.values()].filter(c => c.tool === e.tool_name && !c.isAllowed)
    const call = waiting.find(c => c.subject === subject) ?? waiting[0]
    if (call) call.isAsking = true
    return next(e)
  })

  // Runs once a call is allowed.
  on('tool.run', async ($, e, next) => {
    const call = calls.get(String(e.tool_use_id))
    if (call) {
      call.isAllowed = true
      call.isAsking = QUESTIONS.has(call.tool)
    }
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const answer = await next(e)
    if (answer.agentId !== undefined) {
      spawned.add(answer.agentId)
      startAgent(answer.agentId)
    }
    return answer
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      isWorking = false
      for (const [id, call] of calls) if (call.agentId === undefined) calls.delete(id)
      sim.endTurn?.()
    } else endAgent(e.agentId)
    return next(e)
  })

  // The strip says Claude is working, so the rotating spinner word goes while it shows.
  // A state message (`message`, such as a wait) still draws, as does the spinner when the strip is off.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.message !== null) return next(e)
    if (!(await isDrawn($))) return next(e)
    const { Box } = $.ui.resolve(e)

    return <Box />
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.hasSurvey) return next(e)
    if (!(await isDrawn($))) return next(e)

    const columns = Math.max(1, Math.min(512, e.props.bodyColumns))
    // One blank row above keeps streamed text off the strip; the gap counts against the band's room.
    const rows = Math.max(1, Math.min(await read($, height), e.props.maxRows - GAP))
    if (columns !== sim.columns || rows !== sim.rows) sim.resize(columns, rows)
    site = e.requestId
    const { Box, Raster } = $.ui.resolve(e)

    return (
      <Box flexDirection="column" marginTop={GAP}>
        <Raster key={KEY} columns={columns} rows={rows} cells={toBase64(sim.cells(mode()))} />
      </Box>
    )
  })
}
