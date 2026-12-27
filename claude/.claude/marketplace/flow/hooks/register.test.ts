import { expect, mock, test } from 'claude-code/testing'
import type { On, RenderElement } from 'claude-code'
import type { Engine } from 'claude-code/testing'

const BAND = {
  plugin: 'flow',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 10, bodyColumns: 60, scroll: { offset: 0, bodyRows: 10 }, view: {} },
} as const

function engine(on: On, store: Record<string, unknown> = {}, onBlit = (_cells: string) => {}, agents: () => unknown[] = () => []) {
  mock.store(on, store)
  const clock = mock.clock(on)
  on('session.start', async ($, e) => ({ cwd: e.cwd }))
  on('command.register', async ($, e) => ({ value: { command: e.name } }))
  on('turn.start', async ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', async ($, e) => ({ text: e.answer }))
  on('agent.list', async () => ({ value: agents() }) as never)
  on('ui.blit', async ($, e) => {
    if ('cells' in e && typeof e.cells === 'string') onBlit(e.cells)
    return { value: {} }
  })
  on('ui.render', async ($, e) => h($.ui.resolve(e).Box, {}) as RenderElement)
  return clock
}

const run = ($: Engine, args: string) =>
  $.command.run({ command: 'flow', args, origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 120 } })

const turn = ($: Engine, agentId?: string) => $.turn.start({ text: 'go', turnId: agentId ?? 'main', agentId })

async function start($: Engine) {
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
}

test('a prompt starts the strip; /flow off removes it and is remembered', async ($, on) => {
  const clock = engine(on)
  await start($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()

  await turn($)
  await clock.advance(1000)
  expect(await ui.find({ type: 'Raster' })).toBeDefined()

  expect((await run($, 'off')).text).toContain('Flow off')
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
})

test('a reload mid-turn clears the strip instead of leaving it blank', async ($, on) => {
  const clock = engine(on)
  await start($)
  await turn($)
  await clock.advance(500)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Raster' })).toBeDefined()

  await start($) // session.start fires again on every reload
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
})

test('/flow off carries into the next session', async ($, on) => {
  const clock = engine(on, { isOff: true })
  await start($)
  await turn($)
  await clock.advance(1000)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
})

test('/flow <rows> sets the height, capped by the band slot', async ($, on) => {
  const clock = engine(on)
  await start($)
  await turn($)
  await clock.advance(500)
  expect((await run($, '30')).text).toContain('30 rows')
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal', props: { ...BAND.props, maxRows: 18 } })
  // 18 rows of room, one of them the gap above the strip.
  expect((await ui.find({ type: 'Raster' }))?.props).toMatchObject({ rows: 17 })
})

test('the spinner hides while the strip shows and comes back when it is off', async ($, on) => {
  const clock = engine(on)
  await start($)
  const SPINNER = { plugin: 'flow', component: 'Spinner', surface: 'terminal' } as const
  const props = { word: 'Sauteing', message: null, suffix: '\u2026', mode: 'responding' } as const
  await turn($)
  await clock.advance(500)
  const hidden = await $.ui.mount({ ...SPINNER, props })
  expect(await hidden.find({ type: 'Box' })).toBeDefined()
  expect(await hidden.find({ type: 'Text', text: /Sauteing/ })).toBeUndefined()

  const waiting = await $.ui.mount({ ...SPINNER, props: { ...props, message: 'Waiting for permission' } })
  expect(await waiting.find({ type: 'Box' })).toBeDefined() // the engine stand-in drew, not the hide

  await run($, 'off')
  const back = await $.ui.mount({ ...SPINNER, props })
  expect(back).toBeDefined()
})

test('no strip on surfaces without a Raster', async ($, on) => {
  engine(on)
  await start($)
  await turn($)
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
})

test('/flow theme switches the look and is remembered', async ($, on) => {
  const clock = engine(on)
  await start($)
  expect((await run($, 'theme snow')).text).toBe('Theme snow.')
  await start($) // a reload reads the theme back from the store
  expect((await run($, 'theme')).text).toContain('Theme snow.')
  expect((await run($, 'matrix')).text).toBe('Theme matrix.')
  expect((await run($, 'theme')).text).toContain('braille, auto, matrix, red, holiday, snow')
  expect((await run($, 'theme auto')).text).toMatch(/^Theme auto \((matrix|holiday|snow) today\)\.$/)

  await run($, 'snow')
  await turn($)
  await clock.advance(1000)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Raster' })).toBeDefined()
})

// The colors a frame paints.
function inksOf(cells: string): number[] {
  const bytes = Uint8Array.from(atob(cells), c => c.charCodeAt(0))
  return [...new Uint32Array(bytes.buffer)].filter((word, k) => k % 3 === 1 && word < 0x01000000)
}

const isAmber = (inks: number[]) =>
  inks.length > 0 && inks.every(c => c >> 16 >= ((c >> 8) & 0xff) && ((c >> 8) & 0xff) >= (c & 0xff))

function gate() {
  let open = () => {}
  const wait = new Promise<void>(resolve => (open = resolve))
  return { wait, open }
}

test('a permission wait freezes the field until that very call is allowed', async ($, on) => {
  let last = ''
  const clock = engine(on, {}, cells => (last = cells))
  const asked = gate()
  const slow = gate()
  const ran = gate()
  on('classic.PermissionRequest', async () => ({}))
  // A call waits on the person inside its permission check, before it runs.
  on('tool.check', async ($, e) => {
    if (JSON.stringify(e.input).includes('rm x')) await asked.wait
    return { decision: 'allow' }
  })
  on('tool.run', async ($, e) => {
    if (e.tool === 'Bash') await (e.command === 'ls' ? slow : ran).wait
    return { result: { stdout: '' } }
  })
  await start($)
  await turn($)
  await $.ui.mount({ ...BAND, surface: 'terminal' })
  const asking = $.tool.call({ tool: 'Bash', command: 'rm x', tool_use_id: 'a' })
  await clock.advance(1000)
  expect(isAmber(inksOf(last))).toBe(false)

  await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'rm x' } })
  await clock.advance(1500)
  expect(isAmber(inksOf(last))).toBe(true)

  // Another call runs start to finish meanwhile.
  const other = $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'b' })
  await clock.advance(500)
  slow.open()
  await other
  await clock.advance(500)
  expect(isAmber(inksOf(last))).toBe(true)

  asked.open()
  await clock.advance(1500)
  expect(isAmber(inksOf(last))).toBe(false)
  ran.open()
  await asking
})

test("a subagent's end leaves the strip up; the main turn's end takes it down", async ($, on) => {
  const clock = engine(on)
  on('agent.spawn', async () => ({ model: 'haiku', agentId: 'sub' }))
  await start($)
  await turn($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await turn($, 'sub')
  await clock.advance(1000)
  const done = { answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' } as const
  await $.turn.complete({ ...done, turnId: 'sub', agentId: 'sub' })
  await clock.advance(3000)
  expect(await ui.find({ type: 'Raster' })).toBeDefined()

  await $.turn.complete({ ...done, turnId: 'main' })
  await clock.advance(3000)
  expect(await ui.find({ type: 'Raster' })).toBeUndefined()
})

test('results, errors and denials pass through untouched, in every theme', async ($, on) => {
  engine(on)
  const answers: Record<string, object> = {
    ok: { result: { stdout: 'a\nb' } },
    bad: { deny: 'no' },
  }
  on('tool.call', async ($, e) => (e.tool === 'Bash' ? answers[e.command] : { deny: '?' }) as { deny: string })
  await start($)
  await turn($)
  for (const theme of ['braille', 'matrix', 'snow']) {
    await run($, `theme ${theme}`)
    for (const [command, answer] of Object.entries(answers)) {
      expect(await $.tool.call({ tool: 'Bash', command, tool_use_id: command })).toMatchObject(answer)
    }
  }
})

const ended = { answer: 'ok', durationMs: 1, isAborted: false, reason: 'answer' } as const
async function backgroundAgent($: Engine, on: On, agents: () => unknown[]) {
  const clock = engine(on, {}, () => {}, agents)
  on('agent.spawn', async () => ({ model: 'haiku', agentId: 'sub' }))
  await start($)
  await turn($)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await $.agent.spawn({ prompt: 'x', parentModel: 'haiku' } as never)
  await turn($, 'sub')
  await clock.advance(1000)
  await $.turn.complete({ ...ended, turnId: 'main' })
  return { clock, isUp: async () => (await ui.find({ type: 'Raster' })) !== undefined }
}

test('a background agent keeps the strip up past the turn, until it ends', async ($, on) => {
  const { clock, isUp } = await backgroundAgent($, on, () => [{ id: 'sub', status: 'running' }])
  await clock.advance(12000)
  expect(await isUp()).toBe(true)
  await $.turn.complete({ ...ended, turnId: 'sub', agentId: 'sub' })
  await clock.advance(3000)
  expect(await isUp()).toBe(false)
})

test('an agent that vanished without a word does not hold the strip up', async ($, on) => {
  let agents = [{ id: 'sub', status: 'running' }]
  const { clock, isUp } = await backgroundAgent($, on, () => agents)
  await clock.advance(6000)
  expect(await isUp()).toBe(true)
  agents = [{ id: 'sub', status: 'killed' }]
  await clock.advance(9000)
  expect(await isUp()).toBe(false)
})
