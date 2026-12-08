import { expect, mock, test } from 'claude-code/testing'

const TOOL = 'mcp__progress-board__progress'
const START = { cwd: '/Users/me/projects/my-app', surface: 'terminal', isInteractive: true } as const
const NOW = Date.UTC(2026, 9, 25, 10, 0, 0)

const pane = (requestId: string) =>
  ({
    plugin: 'progress-board',
    component: 'Pane',
    requestId,
    surface: 'terminal',
    props: {
      title: requestId,
      isFocused: false,
      bodyColumns: 70,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  }) as const

type On = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1]

const OTHER_PLAN = {
  title: 'Fix the gradebook',
  project: 'sparkmentis',
  startedAt: NOW - 60_000,
  updatedAt: NOW,
  steps: [
    { title: 'Audit routes', weight: 1, status: 'done', startedAt: NOW - 60_000, doneAt: NOW - 30_000, summary: 'Found two open routes.' },
    { title: 'Patch routes', weight: 2, status: 'working', startedAt: NOW - 30_000, notes: [{ at: NOW - 10_000, text: 'Adding the owner check' }] },
  ],
}

const OTHER = {
  id: 'other-session',
  project: 'sparkmentis',
  updatedAt: NOW,
  isWorking: true,
  title: 'Fix the gradebook',
  pct: 33,
  done: 1,
  total: 2,
  step: 2,
  startedAt: NOW - 60_000,
  plan: OTHER_PLAN,
  fileCount: 3,
  commandCount: 5,
  recent: [],
}

const engine = (on: On, store: Record<string, unknown> = {}) => {
  const clock = mock.clock(on, { now: NOW })
  const kept = new Map(Object.entries(store))
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', (_, e) => {
    kept.set(e.key, JSON.parse(JSON.stringify(e.value)))
    return { value: undefined }
  })
  on('store.delete', (_, e) => {
    kept.delete(e.key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...kept.keys()] }))
  const world = {
    clock,
    kept,
    opened: [] as string[],
    closed: [] as string[],
    panes: [] as Array<{ id: string }>,
    sent: [] as Array<{ to: string; text: string }>,
    refuse: undefined as string | undefined,
  }
  on('session.id', () => ({ value: 'this-session' }))
  on('session.cwd', () => ({ value: '/Users/me/projects/my-app' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__progress-board__${e.name}` } }))
  on('command.register', () => ({ value: { command: 'x' } }))
  on('tool.call', () => ({ result: {} }))
  on('ui.open', (_, e) => {
    world.opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.panes', () => ({ value: world.panes }))
  on('ui.close', (_, e) => {
    world.closed.push(e.id)
    return { value: undefined }
  })
  on('session.send', (_, e) => {
    if (world.refuse) return { isDelivered: false, reason: world.refuse }
    world.sent.push({ to: e.to, text: e.text })
    return { isDelivered: true }
  })
  return world
}

const plan = ($: Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[0]) =>
  $.tool.call({ tool: TOOL, action: 'plan', title: 'Ship it', steps: [{ title: 'Build', weight: 2 }, { title: 'Test' }] })

test('clicking a step opens its tab, with status, timing, summary and timed notes', async ($, on) => {
  const world = engine(on)
  await $.session.start(START)
  await plan($)
  await world.clock.advance(60_000)
  await $.tool.call({ tool: TOOL, action: 'note', note: 'Chose the small refactor because the types were already there' })
  await world.clock.advance(60_000)
  await $.tool.call({ tool: TOOL, action: 'done', step: 1, summary: 'Built the feature and kept the old route.' })

  const board = await $.ui.mount(pane('progress'))
  await board.press({ key: 'open-step-0' })
  expect(world.opened).toEqual(expect.arrayContaining(['step-1']))
  await board.unmount()

  const ui = await $.ui.mount(pane('step-1'))
  const text = async (re: RegExp) => (await ui.find({ type: 'Text', text: re }))?.text
  expect(await text(/Step 1 of 2/)).toBe('Step 1 of 2: Build')
  expect(await text(/done · 2m 00s/)).toContain('effort 2/5')
  expect(await text(/Built the feature/)).toBe('Built the feature and kept the old route.')
  expect(await text(/Chose the small refactor/)).toBe('Chose the small refactor because the types were already there')
  expect(await text(/^Step started$/)).toBe('Step started')
  expect(await text(/^Step finished$/)).toBe('Step finished')
  await ui.unmount()
})

test('a note goes on the step named, and a bad step number is refused', async ($, on) => {
  const world = engine(on)
  await $.session.start(START)
  await plan($)
  await $.tool.call({ tool: TOOL, action: 'note', note: 'About testing', step: 2 })
  const refused = await $.tool.call({ tool: TOOL, action: 'note', note: 'Nowhere', step: 9 })
  expect(String(refused.deny)).toContain('step must be 1-2')

  const first = await $.ui.mount(pane('step-1'))
  expect(await first.find({ type: 'Text', text: /About testing/ })).toBeUndefined()
  await first.unmount()
  const second = await $.ui.mount(pane('step-2'))
  expect((await second.find({ type: 'Text', text: /About testing/ }))?.text).toBe('About testing')
  await second.unmount()
  expect(world.closed).toEqual([])
})

test('a step not started says so, and one that is gone says it can be closed', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await plan($)
  const waiting = await $.ui.mount(pane('step-2'))
  expect(await waiting.find({ type: 'Text', text: /hasn't started/ })).toBeDefined()
  await waiting.unmount()
  const gone = await $.ui.mount(pane('step-9'))
  expect(await gone.find({ type: 'Text', text: /no longer on the board/ })).toBeDefined()
  await gone.unmount()
})

test('a new plan closes the tabs of the old steps and leaves other tabs open', async ($, on) => {
  const world = engine(on)
  await $.session.start(START)
  await plan($)
  world.panes = [{ id: 'step-1' }, { id: 'progress' }, { id: 'session-other-session' }]
  await plan($)
  expect(world.closed).toEqual(['step-1'])
})

test('clicking another session opens its live tab, and clicking this one opens the dashboard', async ($, on) => {
  const world = engine(on, { 'session:other-session': OTHER })
  await $.session.start(START)

  const mission = await $.ui.mount(pane('mission'))
  await mission.press({ key: 'session-other-session' })
  expect(world.opened).toEqual(['session-other-session'])
  await mission.press({ key: 'session-this-session' })
  expect(world.opened).toEqual(['session-other-session', 'progress'])
  await mission.unmount()

  const tab = await $.ui.mount(pane('session-other-session'))
  expect((await tab.find({ type: 'Text', text: /Fix the gradebook/ }))?.text).toBe('Fix the gradebook')
  expect((await tab.find({ type: 'Text', text: /3 files/ }))?.text).toContain('5 commands')
  await tab.press({ key: 'open-step-1' })
  expect(world.opened).toContain('sstep-2-other-session')
  await tab.unmount()

  const step = await $.ui.mount(pane('sstep-2-other-session'))
  expect((await step.find({ type: 'Text', text: /Adding the owner check/ }))?.text).toBe('Adding the owner check')
  await step.unmount()
})

test('a session tab sends a message, says so, and shows why when it cannot', async ($, on) => {
  const world = engine(on, { 'session:other-session': OTHER })
  await $.session.start(START)
  const tab = await $.ui.mount(pane('session-other-session'))

  await tab.input({ key: 'send-0', text: '   ' })
  expect(world.sent).toEqual([])

  await tab.input({ key: 'send-0', text: 'please stop after this file' })
  expect(world.sent).toHaveLength(1)
  expect(world.sent[0]!.text).toContain('please stop after this file')
  expect(world.sent[0]!.text).toContain('typed in Mission control')
  expect(await tab.find({ type: 'Text', text: /^Sent at / })).toBeDefined()

  // The field starts afresh after a send, and keeps its text after a refusal.
  world.refuse = 'the recipient is gone'
  await tab.input({ key: 'send-1', text: 'hello?' })
  expect((await tab.find({ type: 'Text', text: /^Not sent/ }))?.text).toBe('Not sent: the recipient is gone')
  expect(await tab.find({ key: 'send-1' })).toBeDefined()
  await tab.unmount()
})

test('a closed session and one on an older version each explain themselves', async ($, on) => {
  const { plan: _plan, ...older } = OTHER
  engine(on, { 'session:older': { ...older, id: 'older' } })
  await $.session.start(START)

  const closed = await $.ui.mount(pane('session-nobody'))
  expect(await closed.find({ type: 'Text', text: /has closed/ })).toBeDefined()
  await closed.unmount()

  const old = await $.ui.mount(pane('session-older'))
  expect(await old.find({ type: 'Text', text: /restart that session/ })).toBeDefined()
  await old.unmount()
})

test('this session shares its plan so other sessions can draw it', async ($, on) => {
  const world = engine(on)
  await $.session.start(START)
  await plan($)
  await $.tool.call({ tool: TOOL, action: 'note', note: 'Shared note' })
  const entry = world.kept.get('session:this-session') as { plan?: { steps: Array<{ notes?: Array<{ text: string }> }> } }
  expect(entry.plan?.steps[0]?.notes?.[0]?.text).toBe('Shared note')
})

test('the pen opens the plan to edit; a save redraws the board and reaches Claude', async ($, on) => {
  const world = engine(on)
  const prompts: Array<{ text: string; asUser?: boolean }> = []
  const answer = (_: unknown, e: { text: string; origin: unknown }) => {
    prompts.push({ text: e.text, asUser: (e as { asUser?: boolean }).asUser ?? (e.origin as { asUser?: boolean } | undefined)?.asUser })
    return { text: e.text }
  }
  on('prompt.submit', { plugin: '*' }, answer)
  on('prompt.submit', answer)
  await $.session.start(START)
  await plan($)
  await $.tool.call({ tool: TOOL, action: 'start', step: 1 })

  const board = await $.ui.mount(pane('progress'))
  await board.press({ key: 'edit-plan' })
  expect(world.opened).toEqual(expect.arrayContaining(['edit-plan']))
  await board.unmount()

  const edit = await $.ui.mount(pane('edit-plan'))
  expect(String((await edit.find({ key: 'edit-0' }))?.props?.value ?? '')).toContain('[>] Build')

  await edit.input({ key: 'edit-0', text: '' })
  expect((await edit.find({ type: 'Text', text: /at least one step/ }))?.text).toBe('A plan needs at least one step.')

  // Claude is idle: the edit goes as the person's own prompt.
  await edit.input({ key: 'edit-0', text: '[>] Build\n[ ] Test\n[ ] Write the docs' })
  expect(prompts).toHaveLength(1)
  expect(prompts[0]!.asUser).toBe(true)
  expect(prompts[0]!.text).toContain('added "Write the docs"')
  expect(prompts[0]!.text).toContain('3. Write the docs (to do)')
  expect(await edit.find({ type: 'Text', text: /^Sent to Claude at / })).toBeDefined()

  // Claude is working: the next edit waits for its next tool call, and goes once.
  await $.prompt.submit({ text: 'keep going' })
  await edit.input({ key: 'edit-1', text: '[>] Build\n[ ] Write the docs\n[-] Test' })
  expect(await edit.find({ type: 'Text', text: /next step\.$/ })).toBeDefined()
  await edit.unmount()
  const ran = JSON.stringify(await $.tool.call({ tool: 'Bash', command: 'ls' }))
  expect(ran).toContain('The person edited your plan')
  expect(ran).toContain('marked \\"Test\\" skipped')
  expect(ran).toContain('changed the order')
  expect(JSON.stringify(await $.tool.call({ tool: 'Bash', command: 'ls' }))).not.toContain('edited your plan')

  const after = await $.ui.mount(pane('progress'))
  expect(await after.find({ key: 'open-step-2' })).toBeDefined()
  await after.unmount()
})
