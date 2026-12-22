// The mod's own record of what it did, on this computer only: a new file each time a session starts,
// is resumed or cleared, named after the session. Numbers and names of events, never the text of a
// message: that is in the session's own file, which has the same name.
import type { EngineInterface } from 'claude-code'

const MAX_CHARS = 3_000_000
const KEEP_MS = 180 * 86_400_000

type Book = { session: string; path?: string; text: string; isDirty: boolean; work?: Promise<void> }

const rt = { isOn: false, book: undefined as Book | undefined }

/** Where the journal is; undefined until something was written. */
export const journalPath = () => rt.book?.path

async function open($: EngineInterface, book: Book) {
  const data = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
  if (!data) throw new Error('no folder')
  const dir = `${data}/journal`
  const at = await $.clock.now()
  // Never an existing file: another window may have the same session open.
  book.path = `${dir}/${book.session}.${new Date(at).toISOString().replace(/\D/g, '').slice(0, 17)}.jsonl`
  for (const f of await $.fs.list(dir).catch(() => [])) {
    if (f.kind === 'file' && f.name.endsWith('.jsonl') && at - f.mtimeMs > KEEP_MS) await $.fs.remove(`${dir}/${f.name}`).catch(() => undefined)
  }
}

/** One write at a time; what comes in meanwhile goes with the next. Never fails its caller. */
function flush($: EngineInterface, book: Book) {
  book.isDirty = true
  book.work ??= (async () => {
    try {
      if (!book.path) await open($, book)
      while (book.isDirty) {
        book.isDirty = false
        await $.fs.write(book.path!, book.text)
      }
    } catch {
      // No folder or no room: the mod works without a journal.
    } finally {
      book.work = undefined
    }
  })()
}

/** Turns the page: what is logged from here on belongs to this session. */
export function startJournal($: EngineInterface, session: string, facts: object) {
  rt.isOn = true
  rt.book = { session, text: '', isDirty: false }
  void (async () => {
    const { version } = JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version?: string }
    log($, 'version', { version })
  })().catch(() => undefined)
  log($, 'start', { session, ...facts })
}

/** /clear and /resume change the session without starting the mod again. */
export function followJournal($: EngineInterface, session: string, source: string) {
  if (rt.isOn && rt.book && rt.book.session !== session) startJournal($, session, { source })
}

/** Records one event. Not awaited: the session never waits for it. */
export function log($: EngineInterface, event: string, facts: object = {}) {
  const { book } = rt
  if (!rt.isOn || !book) return
  void (async () => {
    const at = await $.clock.now()
    if (book.text.length > MAX_CHARS) return
    book.text += `${JSON.stringify({ t: new Date(at).toISOString(), e: event, ...facts })}\n`
    flush($, book)
  })().catch(() => undefined)
}

/** A failure that was caught and hidden from the user. */
export function logError($: EngineInterface, where: string, err: unknown) {
  log($, 'error', { where, message: (err instanceof Error ? err.message : String(err)).slice(0, 200) })
}
