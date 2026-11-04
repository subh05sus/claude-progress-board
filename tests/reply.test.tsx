import { expect, mock, test } from 'claude-code/testing'

import { quoteOf } from '../hooks/reply'

const BAND = {
  plugin: 'progress-board',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

type On = Parameters<Extract<Parameters<typeof test>[1], (...args: never[]) => unknown>>[1]

// Stands in for the engine: what is selected, and what lands in the prompt box. `poll` lets the
// once-a-second selection check run.
const engine = (on: On) => {
  const clock = mock.clock(on, { now: Date.UTC(2026, 9, 25, 10, 0, 0) })
  mock.store(on)
  const box = {
    selected: undefined as string | undefined,
    draft: '',
    cursor: 0,
    isFilled: true,
    filled: [] as string[],
    poll: () => clock.advance(1000),
  }
  on('session.id', () => ({ value: 'this-session' }))
  on('session.cwd', () => ({ value: '/Users/me/projects/my-app' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__progress-board__${e.name}` } }))
  on('command.register', () => ({ value: { command: 'quote' } }))
  on('ui.selection', () => ({ value: box.selected === undefined ? undefined : { text: box.selected } }))
  on('prompt.read', () => ({ value: { text: box.draft, cursor: box.cursor } }))
  on('prompt.fill', (_, e) => {
    if (box.isFilled) box.filled.push(e.text)
    return { isFilled: box.isFilled, text: box.draft, cursor: box.cursor }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine band</Text>
  })
  return box
}

const START = { cwd: '/Users/me/projects/my-app', surface: 'terminal', isInteractive: true } as const

test('a selection shows the button with its first line, above what else is in the band', async ($, on) => {
  const box = engine(on)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'reply' })).toBeUndefined()

  box.selected = 'first line\nsecond line'
  await box.poll()
  expect(await ui.find({ type: 'Button', key: 'reply' })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /first line/ }))?.text).toBe('first line')
  expect((await ui.find({ type: 'Text', text: /engine band/ }))?.text).toBe('engine band')
  await ui.unmount()
})

test('pressing it quotes every line into the prompt and hides the button', async ($, on) => {
  const box = engine(on)
  await $.session.start(START)
  box.selected = 'first line\nsecond line'
  await box.poll()

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'reply' })
  expect(box.filled).toEqual(['> first line\n> second line\n\n'])
  expect(await ui.find({ type: 'Button', key: 'reply' })).toBeUndefined()

  // The engine keeps answering with the same text; the button must not come back.
  await box.poll()
  expect(await ui.find({ type: 'Button', key: 'reply' })).toBeUndefined()

  // Selected anew, it does, even for the same words once the old selection has gone.
  box.selected = undefined
  await box.poll()
  box.selected = 'first line\nsecond line'
  await box.poll()
  expect(await ui.find({ type: 'Button', key: 'reply' })).toBeDefined()
  await ui.unmount()
})

test('the button goes when the selection does, and yields to a survey', async ($, on) => {
  const box = engine(on)
  await $.session.start(START)
  box.selected = 'some text'
  await box.poll()

  const survey = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'terminal' })
  expect(await survey.find({ type: 'Button', key: 'reply' })).toBeUndefined()
  await survey.unmount()

  box.selected = undefined
  await box.poll()
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'reply' })).toBeUndefined()
  await ui.unmount()
})

test('a blank selection offers nothing', async ($, on) => {
  const box = engine(on)
  await $.session.start(START)
  box.selected = '  \n  '
  await box.poll()
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'reply' })).toBeUndefined()
  await ui.unmount()
})

test('/quote quotes the selection, and says so when there is none or the box is unavailable', async ($, on) => {
  const box = engine(on)
  await $.session.start(START)
  const none = await $.command.run({ command: 'quote' })
  expect(none.text).toContain('Nothing is selected')

  box.selected = 'hello'
  const quoted = await $.command.run({ command: 'quote' })
  expect(quoted.text).toBe('Quoted the selection.')
  expect(box.filled).toEqual(['> hello\n\n'])

  box.selected = 'other'
  box.isFilled = false
  const blocked = await $.command.run({ command: 'quote' })
  expect(blocked.text).toContain("Couldn't quote it")
})

test('a quote starts on its own line after typed text', async () => {
  expect(quoteOf('hi', '')).toBe('> hi\n\n')
  expect(quoteOf('hi', 'see this')).toBe('\n> hi\n\n')
  expect(quoteOf('hi', 'see this\n')).toBe('> hi\n\n')
})

test('nothing asks about the selection outside an interactive terminal', async ($, on) => {
  const box = engine(on)
  await $.session.start({ ...START, surface: 'desktop' })
  box.selected = 'some text'
  await box.poll()
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await ui.find({ type: 'Button', key: 'reply' })).toBeUndefined()
  await ui.unmount()
})
