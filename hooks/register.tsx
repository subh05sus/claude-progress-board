import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderChildren } from 'claude-code'

import type { Activity, ActivityItem, Hud, MissionEntry, Plan, Step, StepStatus } from '../types'
import {
  addDir,
  addTask,
  agentEnded,
  agentStarted,
  contextColor,
  effortSymbol,
  fmtSession,
  fmtTokens,
  fmtUntil,
  fmtUsd,
  quotaColor,
  refreshAddedDirs,
  refreshGit,
  refreshModel,
  refreshTitle,
  refreshUsage,
  setEffort,
  setRequestTokens,
  setTodos,
  shortModel,
  updateTask,
} from './hud'
import { dismissSelection, pollSelection, quoteSelection, SELECTION_POLL_MS } from './reply'

const PLUGIN = 'progress-board'
const PANE = 'progress'
const EDIT_PANE = 'edit-plan'
const MISSION = 'mission'
const STORE_PREFIX = 'session:'
const ALIVE_MS = 60 * 1000
const HEARTBEAT_EVERY = 7 // ticks: ~14s
const REFRESH_EVERY = 3 // ticks: ~6s
const FORGET_MS = 24 * 60 * 60 * 1000
const HUD_USAGE_EVERY = 3 // ticks: ~6s
const HUD_GIT_EVERY = 8 // ticks: ~16s
const HUD_TITLE_EVERY = 30 // ticks: ~60s
const TOOL = 'progress'
const TOOL_FULL = `mcp__${PLUGIN}__${TOOL}`
const CHECK_IN_MS = 5 * 60 * 1000
const AUTO_OPEN_MIN_STEPS = 3
const TICK_MS = 2000
const RECENT_MAX = 40
const NOTE_MAX = 500
const NOTES_PER_STEP = 20
const SUMMARY_MAX = 800
const RECENT_SHARED = 3
const RECENT_TEXT_SHARED = 160
const STEP_PANE = /^step-(\d+)$/
const SESSION_PANE = /^session-(.+)$/
const SESSION_STEP_PANE = /^sstep-(\d+)-(.+)$/

const EMPTY_ACTIVITY: Activity = { files: [], commands: 0, recent: [] }

// Change a shape tag when that value's fields change: it declines what an
// earlier version stored, which outlives a reload. Optional fields added to a
// value keep its tag, so a board in progress survives the update.
const planAtom = atom({ plugin: 'progress-board', key: 'plan' } as const, null, { shape: 'plan-1' })
const activityAtom = atom({ plugin: 'progress-board', key: 'activity' } as const, EMPTY_ACTIVITY, {
  shape: 'activity-1',
})
const tickAtom = atom({ plugin: 'progress-board', key: 'tick' } as const, 0)
const sessionsAtom = atom({ plugin: 'progress-board', key: 'sessions' } as const, [], { shape: 'sessions-1' })
const selfAtom = atom({ plugin: 'progress-board', key: 'self' } as const, null, { shape: 'self-1' })
const workingAtom = atom({ plugin: 'progress-board', key: 'isWorking' } as const, false)
const hudAtom = atom({ plugin: 'progress-board', key: 'hud' } as const, { agents: [], todos: [] } as Hud, { shape: 'hud-1' })
const selectionAtom = atom({ plugin: 'progress-board', key: 'selection' } as const, null)
const sendStatusAtom = atom({ plugin: 'progress-board', key: 'sendStatus' } as const, null)
// The person's edit of the plan, waiting for Claude's next tool call while a turn runs.
const pendingEditAtom = atom({ plugin: 'progress-board', key: 'pendingEdit' } as const, null as string | null)
// What the last save of the edit tab did, and how many saves there were (a new field after each).
const editStatusAtom = atom({ plugin: 'progress-board', key: 'editStatus' } as const, null as { text: string; isOk: boolean; count: number } | null)

type Action = 'plan' | 'start' | 'done' | 'skip' | 'add' | 'note' | 'finish'

type ProgressArgs = {
  action?: Action
  title?: string
  steps?: Array<{ title?: string; weight?: number }>
  step?: number
  note?: string
  summary?: string
}

const GUIDE = `# Progress board
The user watches a live progress panel instead of asking you for status. Drive it with the \`${TOOL_FULL}\` tool:
- Before starting any task with 3 or more distinct steps (or one likely to take more than a few minutes), call it with action "plan": a short title and 3-10 steps, each at most 45 characters and named by its outcome, with a weight of 1-5 for relative effort.
- Call "start" with the step number when you begin a step, and "done" when it is finished and verified; the next pending step starts by itself. Use "skip" for a step no longer needed and "add" when new steps appear.
- Use "note" sparingly, for a milestone or decision the user should see (a sentence or two). It is saved with its time on the step in progress, or on the one you name with "step".
- With "done", pass "summary": one to three sentences on what you did and why. The user reads it by clicking the step.
- Call "finish" when the whole task is complete.
- Never mark a step done before it is actually done. Don't mention the panel in replies, and don't use it for quick questions or single-step tasks.
- If the user asks how far along you are, update the board first, then answer briefly.`

const CHECK_IN = `Progress board: you haven't updated ${TOOL_FULL} in over 5 minutes. If a step has finished or started since, update it now (and add a short "note" on what you're doing if useful), then continue.`

const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['plan', 'start', 'done', 'skip', 'add', 'note', 'finish'],
      description:
        'plan: set a new task (title + steps). start/done/skip: change one step (step = its 1-based number). add: append steps. note: a one-line update. finish: the task is complete.',
    },
    title: { type: 'string', description: 'Task title, for "plan" (at most 60 characters).' },
    steps: {
      type: 'array',
      description: 'For "plan" and "add": the steps in order.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'At most 45 characters.' },
          weight: { type: 'number', description: 'Relative effort, 1-5 (default 1).' },
        },
        required: ['title'],
      },
    },
    step: {
      type: 'integer',
      description: 'For start/done/skip: the 1-based step number. For note: the step to save it on (default: the step in progress).',
    },
    note: { type: 'string', description: `Optional note, saved with its time on the step and shown in the Recent feed (at most ${NOTE_MAX} characters).` },
    summary: {
      type: 'string',
      description: `For done: one to three sentences on what you did and why, shown when the user clicks the step (at most ${SUMMARY_MAX} characters).`,
    },
  },
  required: ['action'],
}

// ── helpers ──────────────────────────────────────────────────────────────

const clampWeight = (w: unknown) =>
  typeof w === 'number' && Number.isFinite(w) ? Math.min(5, Math.max(1, Math.round(w))) : 1

const toSteps = (raw: ProgressArgs['steps']): Step[] =>
  (raw ?? [])
    .filter(s => typeof s?.title === 'string' && s.title.trim() !== '')
    .map(s => ({ title: s.title!.trim().slice(0, 60), weight: clampWeight(s.weight), status: 'pending' as StepStatus }))

const totalWeight = (plan: Plan) => plan.steps.reduce((sum, s) => sum + s.weight, 0)
const doneWeight = (plan: Plan) =>
  plan.steps.reduce((sum, s) => sum + (s.status === 'done' || s.status === 'skipped' ? s.weight : 0), 0)

const percentOf = (plan: Plan) => {
  if (plan.finishedAt !== undefined) return 100
  const total = totalWeight(plan)
  return total === 0 ? 0 : Math.round((doneWeight(plan) / total) * 100)
}

const countDone = (plan: Plan) => plan.steps.filter(s => s.status === 'done' || s.status === 'skipped').length

// Time left: the pace is fixed when a step finishes, then counts down until the next one,
// so the estimate falls each second instead of growing while a step is in progress.
// Below zero means the work in progress is running over the estimate.
const etaOf = (plan: Plan, now: number): number | undefined => {
  if (plan.finishedAt !== undefined) return undefined
  const done = doneWeight(plan)
  const left = totalWeight(plan) - done
  if (done === 0 || left <= 0) return undefined
  const lastDoneAt = plan.steps.reduce(
    (latest, s) => (s.status === 'done' || s.status === 'skipped' ? Math.max(latest, s.doneAt ?? 0) : latest),
    plan.startedAt,
  )
  return ((lastDoneAt - plan.startedAt) / done) * left - (now - lastDoneAt)
}

const fmtDur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

const fmtClock = (ms: number) => {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const bar = (pct: number, width: number) => {
  const filled = Math.round((pct / 100) * width)
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

const shortPath = (p: string) => {
  const parts = p.split('/').filter(Boolean)
  return parts.length <= 3 ? parts.join('/') : `…/${parts.slice(-3).join('/')}`
}

const basename = (p: string) => p.split('/').filter(Boolean).pop() ?? p

const clip = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…`)

// "cd x && FOO=1 claude plugin list 2>&1 | grep y" -> "claude plugin list …"
const shortCommand = (command: string) => {
  const segments = command.split(/&&|\|\||;|\|/).map(s => s.trim()).filter(Boolean)
  const main = segments.find(s => !/^(cd|export|set|source|\.)\s/.test(s) && !/^\w+=\S*$/.test(s)) ?? segments[0] ?? command
  const words = main.split(/\s+/).filter(w => !/^\w+=/.test(w) && !/^\d?>/.test(w))
  const head = words.slice(0, 3).join(' ')
  return words.length > 3 || segments.length > 1 ? `${head} …` : head
}

const recentText = (item: ActivityItem) =>
  item.kind === 'Bash' ? shortCommand(item.text) : item.kind === 'Edit' || item.kind === 'Write' ? basename(item.text) : item.text

const startNext = (steps: Step[], now: number): Step[] => {
  if (steps.some(s => s.status === 'working')) return steps
  const i = steps.findIndex(s => s.status === 'pending')
  return i === -1 ? steps : steps.map((s, j) => (j === i ? { ...s, status: 'working', startedAt: now } : s))
}

const STEP_ICON: Record<StepStatus, string> = {
  done: '✔',
  working: '●',
  pending: '○',
  skipped: '–',
}

const stepTime = (s: Step, now: number) =>
  s.startedAt === undefined ? '' : fmtDur((s.doneAt ?? (s.status === 'working' ? now : s.startedAt)) - s.startedAt)

// ── state changes ────────────────────────────────────────────────────────

const addRecent = ($: EngineInterface, item: ActivityItem) =>
  update($, activityAtom, a => ({ ...a, recent: [...a.recent, item].slice(-RECENT_MAX) }))

const openPane = ($: EngineInterface, plan: Plan | null) =>
  $.ui.open({ id: PANE, title: plan ? `Progress · ${plan.project}` : 'Progress' })

const openEdit = ($: EngineInterface) => $.ui.open({ id: EDIT_PANE, title: 'Edit plan', focus: true })

const isPaneOpen = async ($: EngineInterface, id = PANE) => (await $.ui.panes()).some(p => p.id === id)

const openMission = ($: EngineInterface) => $.ui.open({ id: MISSION, title: 'Mission control' })

const stepTabTitle = (n: number, title: string) => `${n} · ${clip(title, 18)}`

const openStep = (plan: Plan, i: number, $: EngineInterface) =>
  $.ui.open({ id: `step-${i + 1}`, title: stepTabTitle(i + 1, plan.steps[i]!.title) })

const openSession = (entry: MissionEntry, $: EngineInterface) =>
  $.ui.open({ id: `session-${entry.id}`, title: clip(entry.project, 22) })

const openSessionStep = (entry: MissionEntry, plan: Plan, i: number, $: EngineInterface) =>
  $.ui.open({ id: `sstep-${i + 1}-${entry.id}`, title: `${clip(entry.project, 10)} ${stepTabTitle(i + 1, plan.steps[i]!.title)}` })

// A new plan has new steps: the tabs of the old ones would show the wrong step.
const closeStepTabs = async ($: EngineInterface) => {
  for (const pane of await $.ui.panes()) {
    if (STEP_PANE.test(pane.id)) await $.ui.close({ id: pane.id })
  }
}

// Which step a note or summary belongs to: the one named, else the one in progress, else the last.
const targetStep = (args: ProgressArgs, steps: Step[]) => {
  if (args.step !== undefined) return args.step - 1
  const working = steps.findIndex(s => s.status === 'working')
  return working === -1 ? steps.length - 1 : working
}

const withDetails = (steps: Step[], i: number, at: number, note?: string, summary?: string): Step[] =>
  steps.map((s, j) =>
    j !== i
      ? s
      : {
          ...s,
          ...(note && { notes: [...(s.notes ?? []), { at, text: note.trim().slice(0, NOTE_MAX) }].slice(-NOTES_PER_STEP) }),
          ...(summary && { summary: summary.trim().slice(0, SUMMARY_MAX) }),
        },
  )

// ── Mission control: every open session publishes itself to the shared store ──

type MissionStatus = 'working' | 'waiting' | 'done' | 'idle'

const statusOf = (s: MissionEntry): MissionStatus =>
  s.isWorking ? 'working' : s.title === undefined ? 'idle' : s.finishedAt === undefined ? 'waiting' : 'done'

const STATUS_ORDER: Record<MissionStatus, number> = { working: 0, waiting: 1, done: 2, idle: 3 }

const MISSION_ICON: Record<MissionStatus, string> = { working: '●', waiting: '◐', done: '✔', idle: '○' }
const MISSION_COLOR: Record<MissionStatus, string | undefined> = {
  working: 'claude',
  waiting: 'warning',
  done: 'success',
  idle: undefined,
}

async function publishSelf($: EngineInterface) {
  const self = await read($, selfAtom)
  if (self === null) return
  const plan = await read($, planAtom)
  const working = plan ? plan.steps.findIndex(s => s.status === 'working') : -1
  const activity = await read($, activityAtom)
  const entry: MissionEntry = {
    id: self.id,
    project: self.project,
    updatedAt: await $.clock.now(),
    isWorking: await read($, workingAtom),
    ...(plan && {
      title: plan.title,
      pct: percentOf(plan),
      done: countDone(plan),
      total: plan.steps.length,
      step: working === -1 ? undefined : working + 1,
      startedAt: plan.startedAt,
      finishedAt: plan.finishedAt,
    }),
  }
  // The details another session's tab draws. Too big for the store, the summary above still goes.
  const shared: MissionEntry = plan
    ? {
        ...entry,
        plan,
        fileCount: activity.files.length,
        commandCount: activity.commands,
        recent: activity.recent.slice(-RECENT_SHARED).map(item => ({ ...item, text: clip(item.text, RECENT_TEXT_SHARED) })),
      }
    : entry
  // Mission control is a nicety: a store that can't be read or written (a file a
  // crash left unreadable, say) must not fail the hook that called this.
  await $.store
    .set(STORE_PREFIX + self.id, shared)
    .catch(() => $.store.set(STORE_PREFIX + self.id, entry))
    .catch(() => undefined)
}

async function refreshSessions($: EngineInterface) {
  const now = await $.clock.now()
  const live: MissionEntry[] = []
  // An unreadable store lists no sessions; it never fails the caller.
  const keys = await $.store.keys().catch(() => [] as string[])
  for (const key of keys) {
    if (!key.startsWith(STORE_PREFIX)) continue
    const entry = (await $.store.get(key).catch(() => undefined)) as MissionEntry | undefined
    if (!entry || typeof entry.updatedAt !== 'number') continue
    if (now - entry.updatedAt > FORGET_MS) await $.store.delete(key).catch(() => undefined)
    else if (now - entry.updatedAt <= ALIVE_MS) live.push(entry)
  }
  live.sort((a, b) => STATUS_ORDER[statusOf(a)] - STATUS_ORDER[statusOf(b)] || a.project.localeCompare(b.project))
  await update($, sessionsAtom, () => live)
}

async function setWorking($: EngineInterface, isWorking: boolean) {
  await update($, workingAtom, () => isWorking)
  await publishSelf($)
  await refreshSessions($)
}

async function handleProgress($: EngineInterface, args: ProgressArgs) {
  const now = await $.clock.now()
  const current = await read($, planAtom)
  const fail = (text: string) => ({ deny: `progress: ${text}` })

  let next: Plan
  let recent: string | undefined

  switch (args.action) {
    case 'plan': {
      const steps = toSteps(args.steps)
      if (!args.title || steps.length === 0) return fail('"plan" needs a title and at least one step.')
      next = {
        title: args.title.trim().slice(0, 60),
        project: basename(await $.session.cwd()),
        steps: startNext(steps, now),
        startedAt: now,
        updatedAt: now,
      }
      await update($, activityAtom, () => EMPTY_ACTIVITY)
      recent = `Plan: ${next.title} (${steps.length} steps)`
      break
    }
    case 'start':
    case 'done':
    case 'skip': {
      if (current === null) return fail('no plan yet; call with action "plan" first.')
      const i = (args.step ?? 0) - 1
      if (i < 0 || i >= current.steps.length) return fail(`step must be 1-${current.steps.length}.`)
      const status: StepStatus = args.action === 'start' ? 'working' : args.action === 'done' ? 'done' : 'skipped'
      let steps = current.steps.map((s, j) =>
        j !== i
          ? s
          : {
              ...s,
              status,
              startedAt: s.startedAt ?? now,
              doneAt: status === 'working' ? undefined : now,
            },
      )
      if (status !== 'working') steps = startNext(steps, now)
      next = { ...current, steps, updatedAt: now, finishedAt: undefined }
      recent = `${STEP_ICON[status]} ${current.steps[i]!.title}`
      break
    }
    case 'add': {
      if (current === null) return fail('no plan yet; call with action "plan" first.')
      const added = toSteps(args.steps)
      if (added.length === 0) return fail('"add" needs at least one step.')
      next = { ...current, steps: startNext([...current.steps, ...added], now), updatedAt: now, finishedAt: undefined }
      recent = `Added ${added.length} step${added.length === 1 ? '' : 's'}`
      break
    }
    case 'note': {
      if (current === null) return fail('no plan yet; call with action "plan" first.')
      if (!args.note) return fail('"note" needs a note.')
      if (args.step !== undefined && (args.step < 1 || args.step > current.steps.length)) {
        return fail(`step must be 1-${current.steps.length}.`)
      }
      next = { ...current, updatedAt: now }
      break
    }
    case 'finish': {
      if (current === null) return fail('no plan to finish.')
      const steps = current.steps.map(s =>
        s.status === 'done' || s.status === 'skipped' ? s : { ...s, status: 'done' as StepStatus, startedAt: s.startedAt ?? now, doneAt: now },
      )
      next = { ...current, steps, updatedAt: now, finishedAt: now }
      recent = `Finished in ${fmtDur(now - current.startedAt)}`
      break
    }
    default:
      return fail('action must be one of plan, start, done, skip, add, note, finish.')
  }

  if (args.note || args.summary) {
    const detailArgs = args.action === 'plan' || args.action === 'add' || args.action === 'finish' ? { ...args, step: undefined } : args
    next = { ...next, steps: withDetails(next.steps, targetStep(detailArgs, next.steps), now, args.note, args.summary) }
  }

  if (args.action === 'plan') await closeStepTabs($)
  await update($, planAtom, () => next)
  if (recent) await addRecent($, { at: now, kind: 'Step', text: recent })
  if (args.note) await addRecent($, { at: now, kind: 'Note', text: args.note.trim().slice(0, 120) })
  await update($, tickAtom, () => now)
  await publishSelf($)

  if (args.action === 'plan' && next.steps.length >= AUTO_OPEN_MIN_STEPS) void openPane($, next)

  const pct = percentOf(next)
  const working = next.steps.findIndex(s => s.status === 'working')
  const tail = next.finishedAt
    ? 'Task finished.'
    : working === -1
      ? 'No step in progress.'
      : `Now on step ${working + 1}: ${next.steps[working]!.title}.`
  return { result: `Progress ${pct}% (${countDone(next)}/${next.steps.length} steps). ${tail}` }
}

// ── the HUD lines, drawn as claude-hud drew its status line ─────────────────

type Ui = ReturnType<EngineInterface['ui']['resolve']>

const HUD_BAR = 10
const MAX_AGENTS = 3
const AGENT_LINGER_MS = 60 * 1000

const agentElapsed = (ms: number) => {
  if (ms < 1000) return '<1s'
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  const secs = Math.floor(ms / 1000)
  const mins = Math.floor(secs / 60)
  return mins < 60 ? `${mins}m ${secs % 60}s` : `${Math.floor(mins / 60)}h ${mins % 60}m`
}

function drawHud(Box: Ui['Box'], Text: Ui['Text'], hud: Hud, now: number) {
  const sep = (thin = false) => <Text dimColor>{thin ? ' | ' : ' │ '}</Text>
  const joined = (parts: Array<RenderChildren | false | undefined>, thin = false): RenderChildren[] =>
    parts.filter((p): p is RenderChildren => Boolean(p)).flatMap((part, i) => (i === 0 ? [part] : [sep(thin), part]))
  const meter = (pct: number, color: string) => {
    const filled = Math.round((Math.min(100, Math.max(0, pct)) / 100) * HUD_BAR)
    return [<Text color={color}>{'█'.repeat(filled)}</Text>, <Text dimColor>{'░'.repeat(HUD_BAR - filled)}</Text>]
  }
  const resets = (resetsAt: number | undefined) =>
    resetsAt !== undefined && resetsAt > now ? <Text dimColor> (resets in {fmtUntil(resetsAt - now)})</Text> : null

  // Line 1: [Opus 5.5 ◑ high] │ folder git:(main*) │ session name │ ⏱️  48m │ Cost $16.68
  const effort = hud.effort ? ` ${[effortSymbol(hud.effort), hud.effort].filter(Boolean).join(' ')}` : ''
  const line1 = joined([
    hud.model !== undefined && <Text color="cyan">[{hud.model}{effort}]</Text>,
    hud.project !== undefined && (
      <Text>
        <Text color="yellow">{hud.project}</Text>
        {hud.branch !== undefined && (
          <Text color="magenta">
            {' '}git:({hud.branch}
            {hud.isDirty ? '*' : ''})
          </Text>
        )}
        {(hud.addedDirs ?? []).slice(0, 5).map(dir => (
          <Text dimColor> +{dir}</Text>
        ))}
        {(hud.addedDirs ?? []).length > 5 && <Text dimColor> +{(hud.addedDirs ?? []).length - 5} more</Text>}
      </Text>
    ),
    hud.title !== undefined && (
      <Text dimColor wrap="truncate-end">
        {hud.title}
      </Text>
    ),
    hud.startedAt !== undefined && <Text dimColor>⏱️  {fmtSession(now - hud.startedAt)}</Text>,
    hud.costUsd !== undefined && <Text dimColor>Cost {fmtUsd(hud.costUsd)}</Text>,
  ])

  // Line 2: Context ████░░░░░░ 42% │ Usage ░░░░░░░░░░ 2% (resets in 4h 51m) | Weekly ██░░░░░░░░ 23% (resets in 6d 6h)
  const ctx = hud.contextPct
  const context =
    ctx !== undefined && (
      <Text>
        <Text dimColor>Context </Text>
        {meter(ctx, contextColor(ctx))}
        <Text color={contextColor(ctx)}> {ctx}%</Text>
        {ctx >= 85 && hud.contextTokens !== undefined && hud.contextWindow !== undefined && (
          <Text dimColor>
            {' '}({fmtTokens(hud.contextTokens)}/{fmtTokens(hud.contextWindow)})
          </Text>
        )}
      </Text>
    )
  const { fiveHour, sevenDay } = hud
  const limitHit = fiveHour?.pct === 100 ? fiveHour : sevenDay?.pct === 100 ? sevenDay : undefined
  const usage = limitHit
    ? [
        <Text>
          <Text dimColor>Usage </Text>
          <Text color="red">⚠ Limit reached</Text>
          {resets(limitHit.resetsAt)}
        </Text>,
      ]
    : [
        fiveHour && (
          <Text>
            <Text dimColor>Usage </Text>
            {meter(fiveHour.pct, quotaColor(fiveHour.pct))}
            <Text color={quotaColor(fiveHour.pct)}> {fiveHour.pct}%</Text>
            {resets(fiveHour.resetsAt)}
          </Text>
        ),
        sevenDay && (
          <Text>
            <Text dimColor>Weekly </Text>
            {meter(sevenDay.pct, quotaColor(sevenDay.pct))}
            <Text color={quotaColor(sevenDay.pct)}> {sevenDay.pct}%</Text>
            {resets(sevenDay.resetsAt)}
          </Text>
        ),
        hud.spend && (
          <Text>
            <Text dimColor>Spend </Text>
            {meter(hud.spend.pct, quotaColor(hud.spend.pct))}
            <Text color={quotaColor(hud.spend.pct)}> {hud.spend.pct}%</Text>
            {resets(hud.spend.resetsAt)}
          </Text>
        ),
      ]
  const usageParts = usage.filter(Boolean)
  const line2 = joined([context, usageParts.length > 0 && <Text>{joined(usageParts, true)}</Text>])

  // Agents: running ones first, then those that finished in the last minute.
  const running = hud.agents.filter(a => a.endedAt === undefined).slice(-MAX_AGENTS)
  const recent = hud.agents
    .filter(a => a.endedAt !== undefined && now - a.endedAt <= AGENT_LINGER_MS)
    .slice(-Math.min(2, MAX_AGENTS - running.length))
  const agents = [...running, ...(running.length < MAX_AGENTS ? recent : [])]

  // Todos: the one in progress, or all done.
  const done = hud.todos.filter(t => t.status === 'completed').length
  const current = hud.todos.find(t => t.status === 'in_progress')

  return (
    <Box flexDirection="column">
      {line1.length > 0 && <Text wrap="truncate-end">{line1}</Text>}
      {line2.length > 0 && <Text wrap="truncate-end">{line2}</Text>}
      {agents.map(a => {
        const model = shortModel(a.model)
        return (
          <Text key={`agent-${a.id}`} wrap="truncate-end">
            {a.endedAt === undefined ? <Text color="yellow">◐</Text> : <Text color="green">✓</Text>}{' '}
            <Text color="magenta">{a.type}</Text>
            {model && <Text dimColor> [{model}]</Text>}
            {a.description && <Text dimColor>: {a.description.slice(0, 40)}</Text>}
            <Text dimColor> ({agentElapsed((a.endedAt ?? now) - a.startedAt)})</Text>
          </Text>
        )
      })}
      {current ? (
        <Text wrap="truncate-end">
          <Text color="yellow">▸</Text> {current.content.slice(0, 50)}
          <Text dimColor>
            {' '}({done}/{hud.todos.length})
          </Text>
        </Text>
      ) : (
        hud.todos.length > 0 &&
        done === hud.todos.length && (
          <Text>
            <Text color="green">✓</Text> All todos complete
            <Text dimColor>
              {' '}({done}/{hud.todos.length})
            </Text>
          </Text>
        )
      )}
    </Box>
  )
}

// ── editing the plan: one step a line, its status in brackets ──
const EDIT_MARK: Record<StepStatus, string> = { done: 'x', working: '>', pending: ' ', skipped: '-' }
const MARK_STATUS: Record<string, StepStatus> = { x: 'done', X: 'done', '>': 'working', ' ': 'pending', '': 'pending', '-': 'skipped' }
const EDIT_WORD: Record<StepStatus, string> = { done: 'done', working: 'in progress', pending: 'to do', skipped: 'skipped' }

/** The plan as the edit field holds it: `[x] Build`, one step a line. */
const planToText = (plan: Plan) => plan.steps.map(s => `[${EDIT_MARK[s.status]}] ${s.title}`).join('\n')

/**
 * The plan the person typed, read against the one on the board: a step whose title is unchanged keeps its weight,
 * times, notes and summary; its bracket sets its status. With what changed, in words for Claude.
 */
function applyPlanText(text: string, old: Plan, now: number): { plan: Plan; changes: string[] } | { error: string } {
  const lines = text.split('\n').map(l => l.trim()).filter(l => l !== '')
  if (lines.length === 0) return { error: 'A plan needs at least one step.' }
  const unused = old.steps.map((s, i) => ({ s, i }))
  const kept: number[] = []
  const changes: string[] = []
  const steps: Step[] = lines.map(line => {
    const m = /^\[(.?)\]\s*(.*)$/.exec(line)
    const status = m ? (MARK_STATUS[m[1]!] ?? 'pending') : 'pending'
    const title = clip((m ? m[2]! : line).trim() || 'Untitled step', 80)
    const at = unused.findIndex(u => u.s.title === title)
    if (at === -1) {
      changes.push(`added "${title}"`)
      return { title, weight: 1, status, ...(status !== 'pending' && { startedAt: now }), ...(status === 'done' && { doneAt: now }) }
    }
    const [{ s, i }] = unused.splice(at, 1)
    kept.push(i)
    if (s.status !== status) changes.push(`marked "${title}" ${EDIT_WORD[status]}`)
    return {
      ...s,
      status,
      ...(status === 'working' && s.startedAt === undefined && { startedAt: now }),
      ...(status === 'done' && s.doneAt === undefined && { doneAt: now }),
    }
  })
  for (const { s } of unused) changes.push(`removed "${s.title}"`)
  if (kept.some((i, k) => k > 0 && i < kept[k - 1]!)) changes.push('changed the order')
  return { plan: { ...old, steps, updatedAt: now }, changes }
}

/** What Claude reads about the person's edit. */
const editMessage = (plan: Plan, changes: string[]) =>
  [
    `The person edited your plan "${plan.title}" on the progress board (${changes.join('; ')}). Follow this plan from your next step. The board already shows it, so don't post it again; use these step numbers from now on:`,
    ...plan.steps.map((s, i) => `${i + 1}. ${s.title} (${EDIT_WORD[s.status]})`),
  ].join('\n')

type Dashboard = {
  plan: Plan
  fileCount: number
  commandCount: number
  recent: ActivityItem[]
  now: number
  cols: number
  rows: number
  onStep: (i: number) => unknown
}

const padding = (n: number) => ' '.repeat(Math.max(0, n))

const stepColor = (s: Step) => (s.status === 'done' ? 'success' : s.status === 'working' ? 'claude' : undefined)

function drawDashboard(Box: Ui['Box'], Text: Ui['Text'], Button: Ui['Button'], d: Dashboard) {
  const { plan, now, cols, rows } = d
  const pct = percentOf(plan)
  const eta = etaOf(plan, now)
  const isDone = plan.finishedAt !== undefined
  const elapsed = (plan.finishedAt ?? now) - plan.startedAt
  const inner = Math.max(20, cols - 2)
  const barWidth = Math.max(10, Math.min(40, inner - 6))
  const textWidth = Math.max(10, inner - 20)
  const titleWidth = Math.max(8, inner - 12 - 2)

  const summary = isDone
    ? `${countDone(plan)} of ${plan.steps.length} steps · done in ${fmtDur(elapsed)}`
    : `${countDone(plan)} of ${plan.steps.length} steps · ${fmtDur(elapsed)} elapsed` +
      (eta === undefined ? '' : eta > 0 ? ` · ~${fmtDur(eta)} left` : ' · running over')

  // What the working step is doing right now: the last command or edit since it started.
  const workingStep = plan.steps.find(s => s.status === 'working')
  const lastAction = workingStep
    ? [...d.recent].reverse().find(r => r.at >= (workingStep.startedAt ?? 0) && r.kind !== 'Note' && r.kind !== 'Step')
    : undefined
  const running = lastAction ? `${lastAction.kind === 'Bash' ? 'running' : 'editing'}: ${recentText(lastAction)}` : undefined

  // Fit the height: drop the connector lines first when the pane is short.
  const recent = d.recent.slice(-3).reverse()
  const fixedRows = 6 + (recent.length > 0 ? recent.length + 2 : 0) + 2 + (running ? 1 : 0)
  const hasConnectors = fixedRows + plan.steps.length * 2 + 1 <= rows

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold wrap="truncate-end">
        {plan.title}
      </Text>
      <Box flexDirection="row" gap={1}>
        <Text color={isDone ? 'success' : 'claude'}>{bar(pct, barWidth)}</Text>
        <Text bold>{pct}%</Text>
      </Box>
      <Text dimColor wrap="truncate-end">
        {summary}
      </Text>

      <Box flexDirection="column" marginTop={1}>
        {plan.steps.map((s, i) => {
          const isWorking = s.status === 'working'
          const isQuiet = s.status === 'pending' || s.status === 'skipped'
          const time = stepTime(s, now)
          const timeText = time === '' ? '' : isWorking ? `${time}…` : time
          const hasDetails = Boolean(s.summary) || (s.notes?.length ?? 0) > 0
          const shown = clip(s.title, titleWidth)
          return (
            <Box key={`step-${i}`} flexDirection="column">
              <Button key={`open-step-${i}`} plain label={`Step ${i + 1}: ${s.title}`} onPress={() => d.onStep(i)}>
                <Text color={stepColor(s)} dimColor={isQuiet}>
                  {STEP_ICON[s.status]}
                </Text>
                <Text>{'  '}</Text>
                <Text bold={isWorking} dimColor={isQuiet} strikethrough={s.status === 'skipped'}>
                  {shown}
                </Text>
                <Text color="suggestion">{hasDetails ? ' ✎' : '  '}</Text>
                <Text>{padding(titleWidth - shown.length + 9 - timeText.length)}</Text>
                <Text dimColor={!isWorking} color={isWorking ? 'claude' : undefined} tabular>
                  {timeText}
                </Text>
              </Button>
              {isWorking && running && (
                <Box flexDirection="row">
                  <Box width={3} flexShrink={0}>
                    <Text dimColor>│</Text>
                  </Box>
                  <Text dimColor wrap="truncate-end">
                    └ {clip(running, textWidth)}
                  </Text>
                </Box>
              )}
              {hasConnectors && <Text dimColor>│</Text>}
            </Box>
          )
        })}
        <Box flexDirection="row">
          <Box width={3} flexShrink={0}>
            <Text color={isDone ? 'success' : undefined} dimColor={!isDone}>
              {isDone ? '✔' : '○'}
            </Text>
          </Box>
          <Text dimColor={!isDone} color={isDone ? 'success' : undefined}>
            Done
          </Text>
        </Box>
      </Box>
      <Text dimColor wrap="truncate-end">
        Click a step for its notes and details
      </Text>

      {recent.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>Recent</Text>
          {recent.map((item, i) => (
            <Box key={`recent-${i}`} flexDirection="row">
              <Box width={7} flexShrink={0}>
                <Text dimColor tabular>
                  {fmtClock(item.at)}
                </Text>
              </Box>
              <Box width={6} flexShrink={0}>
                <Text color={item.kind === 'Note' ? 'suggestion' : item.kind === 'Step' ? 'claude' : undefined} dimColor={item.kind !== 'Note' && item.kind !== 'Step'}>
                  {item.kind}
                </Text>
              </Box>
              <Box flexGrow={1} flexShrink={1}>
                <Text wrap="truncate-end">{clip(recentText(item), textWidth)}</Text>
              </Box>
              {item.isOk === false && (
                <Box width={2} flexShrink={0}>
                  <Text color="error"> ✘</Text>
                </Box>
              )}
            </Box>
          ))}
        </Box>
      )}

      <Box marginTop={1}>
        <Text dimColor wrap="truncate-end">
          {d.fileCount} file{d.fileCount === 1 ? '' : 's'} · {d.commandCount} command
          {d.commandCount === 1 ? '' : 's'}
        </Text>
      </Box>
    </Box>
  )
}

const STATUS_WORD: Record<StepStatus, string> = { done: 'done', working: 'in progress', pending: 'not started', skipped: 'skipped' }

const stepStatusLine = (s: Step, now: number) => {
  const parts = [`${STEP_ICON[s.status]} ${STATUS_WORD[s.status]}`]
  const time = stepTime(s, now)
  if (time !== '') parts.push(time)
  if (s.startedAt !== undefined) {
    parts.push(s.doneAt !== undefined ? `${fmtClock(s.startedAt)} → ${fmtClock(s.doneAt)}` : `started ${fmtClock(s.startedAt)}`)
  }
  parts.push(`effort ${s.weight}/5`)
  return parts.join(' · ')
}

// One step's tab: its status and timing, Claude's summary, then a timeline of its notes.
function drawStep(Box: Ui['Box'], Text: Ui['Text'], plan: Plan | undefined, i: number, now: number) {
  const s = plan?.steps[i]
  if (plan === undefined || s === undefined) {
    return (
      <Box flexDirection="column" paddingX={1}>
        <Text bold>This step is no longer on the board</Text>
        <Text dimColor>A new task has replaced it. You can close this tab.</Text>
      </Box>
    )
  }

  const timeline = [
    ...(s.startedAt !== undefined ? [{ at: s.startedAt, kind: 'Start', text: 'Step started', order: 0 }] : []),
    ...(s.notes ?? []).map(note => ({ at: note.at, kind: 'Note', text: note.text, order: 1 })),
    ...(s.doneAt !== undefined ? [{ at: s.doneAt, kind: s.status === 'skipped' ? 'Skip' : 'Done', text: s.status === 'skipped' ? 'Step skipped' : 'Step finished', order: 2 }] : []),
  ].sort((a, b) => a.at - b.at || a.order - b.order)

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold>
        Step {i + 1} of {plan.steps.length}: {s.title}
      </Text>
      <Text color={stepColor(s)} dimColor={stepColor(s) === undefined}>
        {stepStatusLine(s, now)}
      </Text>

      <Box flexDirection="column" marginTop={1}>
        <Text bold>Summary</Text>
        {s.summary ? <Text>{s.summary}</Text> : <Text dimColor>{s.status === 'done' ? 'Claude left no summary for this step.' : 'Claude writes this when the step is done.'}</Text>}
      </Box>

      <Box flexDirection="column" marginTop={1}>
        <Text bold>Timeline</Text>
        {timeline.length === 0 && <Text dimColor>Nothing yet: this step hasn't started.</Text>}
        {timeline.map((row, j) => (
          <Box key={`row-${j}`} flexDirection="row">
            <Box width={7} flexShrink={0}>
              <Text dimColor tabular>
                {fmtClock(row.at)}
              </Text>
            </Box>
            <Box width={6} flexShrink={0}>
              <Text color={row.kind === 'Note' ? 'suggestion' : undefined} dimColor={row.kind !== 'Note'}>
                {row.kind}
              </Text>
            </Box>
            <Box flexGrow={1} flexShrink={1}>
              <Text>{row.text}</Text>
            </Box>
          </Box>
        ))}
        {timeline.length > 0 && (s.notes?.length ?? 0) === 0 && <Text dimColor>No notes on this step.</Text>}
      </Box>
    </Box>
  )
}

// A message typed in a session's tab. The receiver sees it as coming from another session, so say who typed it.
async function sendToSession($: EngineInterface, entry: MissionEntry, typed: string) {
  const text = typed.trim()
  if (text === '') return
  const count = (await read($, sendStatusAtom))?.count ?? 0
  const failed = (reason: string) => update($, sendStatusAtom, () => ({ to: entry.id, text: `Not sent: ${reason}`, isOk: false, count }))
  try {
    const sent = await $.session.send({
      to: { sessionId: entry.id },
      text: `From the person, typed in Mission control in another Claude session: ${text}`,
    })
    if (!sent.isDelivered) return await failed(sent.reason)
    const at = fmtClock(await $.clock.now())
    await update($, sendStatusAtom, () => ({ to: entry.id, text: `Sent at ${at}: ${clip(text, 60)}`, isOk: true, count: count + 1 }))
  } catch (err) {
    await failed(err instanceof Error ? err.message : 'the session could not be reached')
  }
}

// Saves the person's edit: the board shows it at once, and Claude gets it with its next tool call, or as the person's
// prompt when it isn't working.
async function saveEdit($: EngineInterface, typed: string) {
  const plan = await read($, planAtom)
  const count = (await read($, editStatusAtom))?.count ?? 0
  const say = (text: string, isOk: boolean) => update($, editStatusAtom, () => ({ text, isOk, count: isOk ? count + 1 : count }))
  if (plan === null || plan.finishedAt !== undefined) return say('There is no task in progress to edit.', false)
  const now = await $.clock.now()
  const edited = applyPlanText(typed, plan, now)
  if ('error' in edited) return say(edited.error, false)
  if (edited.changes.length === 0) return say('Nothing changed.', false)
  await update($, planAtom, () => edited.plan)
  await update($, activityAtom, a => ({
    ...a,
    recent: [...a.recent, { at: now, kind: 'Note', text: `You edited the plan: ${edited.changes.join('; ')}` } as ActivityItem].slice(-RECENT_MAX),
  }))
  const message = editMessage(edited.plan, edited.changes)
  if (await read($, workingAtom)) {
    await update($, pendingEditAtom, () => message)
    await say(`Saved at ${fmtClock(now)}. Claude gets it with its next step.`, true)
  } else {
    await $.prompt.submit({ text: message, asUser: true })
    await say(`Sent to Claude at ${fmtClock(now)}.`, true)
  }
}

/** The person's edit of the plan, once: handed to Claude with a tool call's result. */
async function takePendingEdit($: EngineInterface): Promise<string | null> {
  const pending = await read($, pendingEditAtom)
  if (pending !== null) await update($, pendingEditAtom, () => null)
  return pending
}

export const register: Register = on => {
  let lastNudgeAt = 0
  let ticks = 0

  on('session.start', async ($, e, next) => {
    const id = await $.session.id()
    await update($, selfAtom, () => ({ id, project: basename(e.cwd) }))
    await update($, workingAtom, () => false)
    await $.command.register({
      name: 'sessions',
      description: 'Open or close Mission control: every open Claude session and its progress',
      immediate: true,
    })
    await $.tool.register({
      name: TOOL,
      description:
        'Update the live progress panel the user watches: post a plan for a multi-step task, mark steps started/done, add notes, finish.',
      inputSchema: INPUT_SCHEMA,
      isDeferred: false,
    })
    await $.command.register({
      name: 'progress',
      description: 'Open or close the live progress dashboard',
      immediate: true,
    })
    await $.command.register({
      name: 'quote',
      description: 'Quote the text selected in the conversation into the prompt, to reply to it',
      immediate: true,
    })

    // Only the fullscreen terminal answers cheaply; elsewhere /quote still works.
    if (e.surface === 'terminal' && e.isInteractive) {
      $.clock.every(SELECTION_POLL_MS, async () => {
        await pollSelection($).catch(() => undefined)
      })
    }

    $.clock.every(TICK_MS, async () => {
      ticks += 1
      if (ticks % HEARTBEAT_EVERY === 0) await publishSelf($)
      if (ticks % REFRESH_EVERY === 0) await refreshSessions($)
      if (ticks % HUD_USAGE_EVERY === 0) await refreshUsage($)
      if (ticks % HUD_GIT_EVERY === 0) await refreshGit($)
      if (ticks % HUD_TITLE_EVERY === 0) await refreshTitle($)
      const plan = await read($, planAtom)
      if (plan === null || plan.finishedAt !== undefined) return
      const now = await $.clock.now()
      await update($, tickAtom, () => now)
    })

    // The bar under the prompt is the one summary; clear the status-line
    // entry earlier versions pinned there.
    $.ui.status(undefined)
    await publishSelf($)
    await refreshSessions($)
    await Promise.allSettled([refreshModel($), refreshUsage($), refreshGit($), refreshTitle($), refreshAddedDirs($)])

    return next(e)
  })

  // A folder added with /add-dir joins the HUD's folder part.
  on('classic.DirectoryAdded', async ($, e, next) => {
    await addDir($, e.directory)
    return next(e)
  })

  // The effort each main-loop request is sent with, for the HUD's model badge.
  on('turn.step', async function* ($, e, next) {
    if (e.agentId === undefined) await setEffort($, e.effort)
    const result = yield* next(e)
    if (e.agentId === undefined && result.usage) await setRequestTokens($, result.usage)
    return result
  })

  // Working or waiting, as Mission control shows it.
  on('prompt.submit', async ($, e, next) => {
    await setWorking($, true)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (e.agentId === undefined) {
      await setWorking($, false)
      await Promise.allSettled([refreshModel($), refreshUsage($), refreshGit($), refreshTitle($)])
    }
    return done
  })

  on('session.end', async ($, e, next) => {
    const self = await read($, selfAtom)
    if (self !== null) await $.store.delete(STORE_PREFIX + self.id).catch(() => undefined)
    return next(e)
  })

  on('command.run', { command: 'sessions' }, async $ => {
    if (await isPaneOpen($, MISSION)) {
      await $.ui.close({ id: MISSION })
      return { text: 'Mission control closed.' }
    }
    await refreshSessions($)
    const opened = await openMission($)
    return { text: opened.isPlaced ? 'Mission control opened.' : `Mission control is waiting: ${opened.reason}` }
  })

  // Tell the model how to use the board, only where it has the tool.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (!e.tools.includes(TOOL_FULL)) return composed

    return { sections: [...composed.sections, { id: `${PLUGIN}:guide`, text: GUIDE, scope: 'session' as const }] }
  })

  on('command.run', { command: 'progress' }, async $ => {
    if (await isPaneOpen($)) {
      await $.ui.close({ id: PANE })
      return { text: 'Progress dashboard closed.' }
    }
    const opened = await openPane($, await read($, planAtom))
    return { text: opened.isPlaced ? 'Progress dashboard opened.' : `Progress dashboard is waiting: ${opened.reason}` }
  })

  on('command.run', { command: 'quote' }, async $ => {
    const outcome = await quoteSelection($)
    if (outcome === 'nothing') return { text: 'Nothing is selected. Select text in the conversation first.' }
    if (outcome === 'blocked') return { text: "Couldn't quote it: the prompt box isn't available right now." }
    return { text: 'Quoted the selection.' }
  })

  // ── Reply to selection: a button above the prompt while text is selected ──
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const selected = await read($, selectionAtom)
    const band = await next(e)
    if (selected === null || e.props.hasSurvey) return band

    const { Box, Button, Text } = $.ui.resolve(e)
    const firstLine = selected.split('\n')[0]!.trim()

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Button
            key="reply"
            label="Reply to selection"
            hotkey="r"
            onPress={async () => {
              if ((await quoteSelection($, selected)) === 'blocked') $.ui.toast("Couldn't quote it: the prompt box isn't available right now.")
            }}
          />
          <Button key="clear-selection" label="Clear selection" hotkey="x" onPress={() => dismissSelection($, selected)} />
          <Box flexShrink={1}>
            <Text dimColor wrap="truncate-end">
              {firstLine}
            </Text>
          </Box>
        </Box>
        {band}
      </Box>
    )
  })

  // Serves the board tool, and records edits and commands while a plan runs.
  on('tool.call', async ($, e, next) => {
    // Always answer the board's own tool. A hook that throws is skipped, and the
    // engine then fails the call as "no hook answered this call", which hides
    // what went wrong (in 0.6.1: a store file a crash had left unreadable).
    if (e.tool === TOOL_FULL) {
      try {
        const answered: { deny?: string; context?: string[] } = await handleProgress($, e as unknown as ProgressArgs)
        const edit = e.agentId === undefined && answered.deny === undefined ? await takePendingEdit($) : null
        return edit ? { ...answered, context: [...(answered.context ?? []), edit] } : answered
      } catch (error) {
        return { deny: `progress: the board failed to update: ${error instanceof Error ? error.message : String(error)}` }
      }
    }

    // Agents and todos for the HUD, whether or not a plan is on the board.
    const agentId = e.tool === 'Agent' ? (e.tool_use_id ?? `agent-${await $.clock.now()}`) : undefined
    if (e.tool === 'Agent' && agentId) {
      await agentStarted($, {
        id: agentId,
        type: e.subagent_type ?? 'agent',
        description: e.description,
        model: e.model,
        startedAt: await $.clock.now(),
      })
    } else if (e.tool === 'TodoWrite') {
      await setTodos($, e.todos.map(t => ({ content: t.content, status: t.status })))
    }

    const ran = await next(e)

    if (agentId) await agentEnded($, agentId, await $.clock.now())
    if (e.tool === 'TaskCreate' && ran.deny === undefined && ran.isError !== true) {
      const id = (ran.result as { task?: { id?: string } } | undefined)?.task?.id
      await addTask($, { id, content: e.subject, status: 'pending' })
    } else if (e.tool === 'TaskUpdate' && ran.deny === undefined && ran.isError !== true) {
      await updateTask($, e.taskId, e.status, e.subject)
    }

    // The person's edit of the plan reaches Claude with this result.
    if (e.agentId === undefined && ran.deny === undefined) {
      const edit = await takePendingEdit($)
      if (edit) return { ...ran, context: [...(ran.context ?? []), edit] }
    }

    const plan = await read($, planAtom)
    if (plan === null || plan.finishedAt !== undefined) return ran

    const now = await $.clock.now()
    const isFailed = ran.deny === undefined && ran.isError === true

    if (e.tool === 'Edit' || e.tool === 'Write') {
      const file = e.file_path
      await update($, activityAtom, a => ({
        ...a,
        files: a.files.includes(file) ? a.files : [...a.files, file],
        recent: [...a.recent, { at: now, kind: e.tool, text: shortPath(file), isOk: !isFailed } as ActivityItem].slice(-RECENT_MAX),
      }))
    } else if (e.tool === 'Bash') {
      const command = e.command.replace(/\s+/g, ' ').trim()
      await update($, activityAtom, a => ({
        ...a,
        commands: a.commands + 1,
        recent: [...a.recent, { at: now, kind: 'Bash', text: command, isOk: !isFailed } as ActivityItem].slice(-RECENT_MAX),
      }))
    }

    // Check in: remind the main agent if the board has gone quiet.
    const quietSince = Math.max(plan.updatedAt, lastNudgeAt)
    if (e.agentId === undefined && ran.deny === undefined && now - quietSince >= CHECK_IN_MS) {
      lastNudgeAt = now
      return { ...ran, context: [...(ran.context ?? []), CHECK_IN] }
    }

    return ran
  })

  // ── the bar under the prompt, above the engine's hint line ─────────────
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const plan = await read($, planAtom)
    const sessions = await read($, sessionsAtom)
    const hud = await read($, hudAtom)
    await read($, tickAtom)
    const engineLine = await next(e)

    // The bar shows whenever there is a task, a finished one included. Earlier
    // versions had a Hide button; the flag it stored is no longer read.
    const showsPlan = plan !== null
    const showsSessions = sessions.length > 1

    const { Box, Button, Text } = $.ui.resolve(e)
    const now = await $.clock.now()
    const hudLines = drawHud(Box, Text, hud, now)
    const isOpen = await isPaneOpen($)
    const isMissionOpen = await isPaneOpen($, MISSION)
    const width = Math.max(8, Math.min(20, Math.floor(((e.viewport?.columns ?? 100) - 80) / 2)))
    const working = sessions.filter(s => statusOf(s) === 'working').length

    return (
      <Box flexDirection="column">
        {(showsPlan || showsSessions) && (
        <Box flexDirection="row" gap={1}>
          {showsPlan && plan !== null && (
            <Box flexDirection="row" gap={1} flexShrink={1}>
              <Text color={plan.finishedAt !== undefined ? 'success' : 'claude'}>{plan.finishedAt !== undefined ? '✔' : '▸'}</Text>
              <Text bold wrap="truncate-end">
                {plan.title}
              </Text>
              <Text color={plan.finishedAt !== undefined ? 'success' : 'claude'}>{bar(percentOf(plan), width)}</Text>
              <Text bold>{percentOf(plan)}%</Text>
              <Text dimColor>
                · {countDone(plan)}/{plan.steps.length} · {fmtDur((plan.finishedAt ?? now) - plan.startedAt)}
              </Text>
              <Button
                key="toggle"
                label={isOpen ? 'Close' : 'Open'}
                hotkey="p"
                onPress={() => (isOpen ? $.ui.close({ id: PANE }) : openPane($, plan))}
              />
            </Box>
          )}
          <Button
            key="sessions"
            label={`Sessions ${sessions.length}${working > 0 ? ` · ${working} working` : ''}`}
            hotkey="s"
            onPress={async () => {
              if (isMissionOpen) return $.ui.close({ id: MISSION })
              await refreshSessions($)
              await openMission($)
            }}
          />
        </Box>
        )}
        {hudLines}
        {engineLine}
      </Box>
    )
  })

  // ── Mission control: every open session in one panel ────────────────────
  on('ui.render', { component: 'Pane', requestId: MISSION }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const sessions = await read($, sessionsAtom)
    const self = await read($, selfAtom)
    await read($, tickAtom)
    const now = await $.clock.now()
    const cols = e.props.bodyColumns
    const showsBar = cols >= 70
    // Icon 2, project 17, bar 11, percent 5, detail 23, inside the padding.
    const titleWidth = Math.max(6, cols - 2 - 2 - 17 - (showsBar ? 11 : 0) - 5 - 23 - 1)

    const count = (status: MissionStatus) => sessions.filter(s => statusOf(s) === status).length
    const summary = (['working', 'waiting', 'done', 'idle'] as const)
      .filter(status => count(status) > 0)
      .map(status => `${count(status)} ${status}`)
      .join(' · ')

    const detail = (s: MissionEntry) => {
      const status = statusOf(s)
      if (status === 'waiting') return 'waiting for you'
      if (status === 'done') return `done ${fmtClock(s.finishedAt ?? s.updatedAt)}`
      if (status === 'idle') return 'idle'
      if (s.step !== undefined && s.total !== undefined && s.startedAt !== undefined)
        return `step ${s.step}/${s.total} · ${fmtDur(now - s.startedAt)}`
      return 'working'
    }

    return (
      <Box flexDirection="column" paddingX={1}>
        <Box flexDirection="row" justifyContent="space-between">
          <Text bold>Sessions</Text>
          <Text dimColor>{summary || 'none'}</Text>
        </Box>
        <Box flexDirection="column" marginTop={1}>
          {sessions.length === 0 && <Text dimColor>No open sessions yet.</Text>}
          {sessions.map(s => {
            const status = statusOf(s)
            const isSelf = s.id === self?.id
            const project = clip(s.project, 16)
            const title = clip(s.title ?? '—', titleWidth)
            const pct = s.pct === undefined ? '' : `${s.pct}%`
            const about = clip(`${detail(s)}${isSelf ? ' · this' : ''}`, 22)
            return (
              <Button
                key={`session-${s.id}`}
                plain
                label={`Open ${s.project}`}
                onPress={async () => {
                  await refreshSessions($)
                  await (isSelf ? openPane($, await read($, planAtom)) : openSession(s, $))
                }}
              >
                <Text color={MISSION_COLOR[status]} dimColor={status === 'idle'}>
                  {MISSION_ICON[status]}
                </Text>
                <Text> </Text>
                <Text bold={isSelf}>{project}</Text>
                <Text>{padding(17 - project.length)}</Text>
                <Text dimColor={s.title === undefined}>{title}</Text>
                <Text>{padding(titleWidth - title.length + 1)}</Text>
                {showsBar && (
                  <Text color={MISSION_COLOR[status]} dimColor={s.pct === undefined}>
                    {bar(s.pct ?? 0, 10)}
                  </Text>
                )}
                <Text>{padding(5 - pct.length + (showsBar ? 1 : 0))}</Text>
                <Text bold>{pct}</Text>
                <Text> </Text>
                <Text dimColor>{about}</Text>
              </Button>
            )
          })}
          {sessions.length > 0 && (
            <Box marginTop={1}>
              <Text dimColor wrap="truncate-end">
                Click a session to open it in a tab
              </Text>
            </Box>
          )}
        </Box>
      </Box>
    )
  })

  // ── the dashboard pane: a stepper timeline ─────────────────────────────
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const plan = await read($, planAtom)
    const activity = await read($, activityAtom)
    await read($, tickAtom)

    if (plan === null) {
      return (
        <Box flexDirection="column" paddingX={1}>
          <Text bold>No task in progress</Text>
          <Text dimColor>Claude posts a plan here when it starts a multi-step task.</Text>
        </Box>
      )
    }

    const isRunning = plan.finishedAt === undefined
    const board = drawDashboard(Box, Text, Button, {
      plan,
      fileCount: activity.files.length,
      commandCount: activity.commands,
      recent: activity.recent,
      now: await $.clock.now(),
      cols: e.props.bodyColumns,
      rows: (e.viewport?.rows ?? 24) - (isRunning ? 1 : 0),
      onStep: i => openStep(plan, i, $),
    })
    if (!isRunning) return board
    return (
      <Box flexDirection="column">
        {board}
        <Box flexDirection="row" justifyContent="flex-end" paddingX={1}>
          <Button key="edit-plan" label="✎ Edit plan" hotkey="e" onPress={() => openEdit($)} />
        </Box>
      </Box>
    )
  })

  // ── the person's edit of the plan, for Claude to follow ──
  on('ui.render', { component: 'Pane', requestId: EDIT_PANE }, async ($, e) => {
    const { Box, Input, Text } = $.ui.resolve(e)
    const plan = await read($, planAtom)
    const status = await read($, editStatusAtom)
    if (plan === null || plan.finishedAt !== undefined) {
      return (
        <Box flexDirection="column" paddingX={1}>
          <Text bold>No task to edit</Text>
          <Text dimColor>A plan can be edited while Claude works on it. You can close this tab.</Text>
        </Box>
      )
    }
    return (
      <Box flexDirection="column" paddingX={1}>
        <Text bold wrap="truncate-end">
          Edit the plan · {plan.title}
        </Text>
        <Text dimColor wrap="wrap">
          One step a line: [x] done · [&gt;] in progress · [ ] to do · [-] skip. Rename, reorder, add or delete lines, then
          press Enter; Claude follows it from its next step.
        </Text>
        <Input
          key={`edit-${status?.count ?? 0}`}
          label="Plan"
          rows={Math.min(16, plan.steps.length + 3)}
          value={planToText(plan)}
          submitLabel="send to Claude"
          autoFocus
          onSubmit={typed => saveEdit($, typed)}
        />
        {status && (
          <Text color={status.isOk ? 'success' : 'error'} wrap="truncate-end">
            {status.text}
          </Text>
        )}
      </Box>
    )
  })

  // ── the tabs opened by a click: a step, another session, another session's step ──
  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    const step = STEP_PANE.exec(e.requestId)
    const sessionStep = SESSION_STEP_PANE.exec(e.requestId)
    const session = SESSION_PANE.exec(e.requestId)
    if (!step && !sessionStep && !session) return next(e)

    const { Box, Button, Input, Text } = $.ui.resolve(e)
    await read($, tickAtom)
    const now = await $.clock.now()

    if (step) {
      const plan = await read($, planAtom)
      return drawStep(Box, Text, plan ?? undefined, Number(step[1]) - 1, now)
    }

    const sessions = await read($, sessionsAtom)
    const entry = sessions.find(s => s.id === (sessionStep ? sessionStep[2] : session![1]))

    if (entry === undefined) {
      return (
        <Box flexDirection="column" paddingX={1}>
          <Text bold>This session has closed</Text>
          <Text dimColor>It stopped reporting in, so there is nothing live to show. You can close this tab.</Text>
        </Box>
      )
    }

    if (sessionStep) return drawStep(Box, Text, entry.plan, Number(sessionStep[1]) - 1, now)

    const status = statusOf(entry)
    const sent = await read($, sendStatusAtom)
    const sentHere = sent?.to === entry.id ? sent : null

    return (
      <Box flexDirection="column">
        <Box flexDirection="column" paddingX={1}>
          <Text wrap="truncate-end">
            <Text color={MISSION_COLOR[status]} dimColor={status === 'idle'}>
              {MISSION_ICON[status]}
            </Text>
            <Text bold> {entry.project}</Text>
            <Text dimColor> · {status === 'waiting' ? 'waiting for you' : status}</Text>
          </Text>
          <Input
            key={`send-${sentHere?.count ?? 0}`}
            label="Message"
            placeholder="Send this session a message"
            submitLabel="send"
            onSubmit={typed => sendToSession($, entry, typed)}
          />
          {sentHere && (
            <Text color={sentHere.isOk ? 'success' : 'error'} wrap="truncate-end">
              {sentHere.text}
            </Text>
          )}
        </Box>
        <Box marginTop={1}>
          {entry.plan ? (
            drawDashboard(Box, Text, Button, {
              plan: entry.plan,
              fileCount: entry.fileCount ?? 0,
              commandCount: entry.commandCount ?? 0,
              recent: entry.recent ?? [],
              now,
              cols: e.props.bodyColumns,
              rows: (e.viewport?.rows ?? 24) - 4,
              onStep: i => openSessionStep(entry, entry.plan!, i, $),
            })
          ) : (
            <Box flexDirection="column" paddingX={1}>
              <Text bold>{entry.title ?? 'No task on its board yet'}</Text>
              <Text dimColor>
                {entry.title
                  ? `${entry.pct ?? 0}% · restart that session to see its steps here`
                  : 'Its steps show here when it starts a multi-step task.'}
              </Text>
            </Box>
          )}
        </Box>
      </Box>
    )
  })
}
