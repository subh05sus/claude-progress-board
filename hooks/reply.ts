import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

// Reply to selection: text selected in the fullscreen transcript can be quoted into the prompt.
// The engine raises no event when a selection changes, so the session asks about once a second.

export const SELECTION_POLL_MS = 1000

// The text the Reply button offers, or null to hide the button.
const selectionAtom = atom({ plugin: 'progress-board', key: 'selection' } as const, null)
// The selection last quoted or cleared. The engine keeps answering with it after the highlight clears, so
// without this the button would come straight back after a press.
const quotedAtom = atom({ plugin: 'progress-board', key: 'selectionQuoted' } as const, null)

const cleaned = (text: string | undefined) => {
  const trimmed = text?.replace(/^\s*\n/, '').trimEnd()
  return trimmed ? trimmed : null
}

// "> line" per line, a blank line to type under, starting on its own line when the cursor sits
// after typed text.
export const quoteOf = (text: string, before: string) =>
  `${before === '' || before.endsWith('\n') ? '' : '\n'}${text.replace(/^/gm, '> ')}\n\n`

export async function pollSelection($: EngineInterface) {
  const text = cleaned((await $.ui.selection())?.text)
  const quoted = await read($, quotedAtom)
  if (text === null && quoted !== null) await update($, quotedAtom, () => null)
  const offered = text === quoted ? null : text
  if (offered !== (await read($, selectionAtom))) await update($, selectionAtom, () => offered)
}

export type QuoteOutcome = 'quoted' | 'nothing' | 'blocked'

// `fallback` is the text the button was drawn with, for a press after the selection has gone.
export async function quoteSelection($: EngineInterface, fallback?: string): Promise<QuoteOutcome> {
  const text = cleaned((await $.ui.selection())?.text) ?? cleaned(fallback)
  if (text === null) return 'nothing'

  const { text: draft, cursor } = await $.prompt.read()
  const { isFilled } = await $.prompt.fill({ text: quoteOf(text, draft.slice(0, cursor)), mode: 'insert' })
  if (!isFilled) return 'blocked'

  await update($, quotedAtom, () => text)
  await update($, selectionAtom, () => null)
  return 'quoted'
}

// Hides the Reply bar for this selection. Mods can't clear the transcript highlight itself, so the
// bar stays away until a different selection is made, the same way it does after a quote.
export async function dismissSelection($: EngineInterface, shown: string) {
  const text = cleaned((await $.ui.selection())?.text) ?? shown
  await update($, quotedAtom, () => text)
  await update($, selectionAtom, () => null)
}
