// The mod's own record of what it did, one file per session, on this computer only.
// Numbers and names of events, never the text of a message: that is in the session's own file, which has the same name.
import type { EngineInterface } from 'claude-code'

const MAX_CHARS = 3_000_000
const KEEP_MS = 180 * 86_400_000

const rt = {
  isOn: false,
  session: '',
  path: undefined as string | undefined,
  text: '',
  /** What has not been written yet; the next write takes all of it. */
  isDirty: false,
  work: undefined as Promise<void> | undefined,
}

/** Where the journals are; undefined when the engine gives the mod no folder. */
export const journalPath = () => rt.path

async function open($: EngineInterface) {
  const dir = `${(await $.process.hookEnv()).CLAUDE_PLUGIN_DATA}/journal`
  rt.path = `${dir}/${rt.session}.jsonl`
  // Resumed or reloaded: the same file goes on.
  const old = await $.fs.read(rt.path).catch(() => '')
  rt.text = old + rt.text
  const at = await $.clock.now()
  for (const f of await $.fs.list(dir).catch(() => [])) {
    if (f.kind === 'file' && f.name.endsWith('.jsonl') && at - f.mtimeMs > KEEP_MS) await $.fs.remove(`${dir}/${f.name}`).catch(() => undefined)
  }
}

/** One write at a time; what comes in meanwhile goes with the next. Never fails its caller. */
function flush($: EngineInterface) {
  rt.isDirty = true
  rt.work ??= (async () => {
    try {
      if (!rt.path) await open($)
      while (rt.isDirty) {
        rt.isDirty = false
        await $.fs.write(rt.path!, rt.text)
      }
    } catch {
      // No folder or no room: the mod works without a journal.
    } finally {
      rt.work = undefined
    }
  })()
}

export async function startJournal($: EngineInterface, isOn: boolean, facts: () => Promise<object>) {
  rt.isOn = isOn
  if (!isOn) return
  try {
    const id = await $.session.id()
    if (id !== rt.session) {
      await rt.work
      Object.assign(rt, { session: id, path: undefined, text: '' })
    }
    const { version } = JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`).catch(() => '{}')) as { version?: string }
    log($, 'start', { version, session: id, ...(await facts()) })
  } catch {
    // As above.
  }
}

/** Records one event. Not awaited: the session never waits for it. */
export function log($: EngineInterface, event: string, facts: object = {}) {
  if (!rt.isOn) return
  void (async () => {
    const at = await $.clock.now()
    if (rt.text.length > MAX_CHARS) return
    rt.text += `${JSON.stringify({ t: new Date(at).toISOString(), e: event, ...facts })}\n`
    flush($)
  })().catch(() => undefined)
}

/** A failure that was caught and hidden from the user. */
export function logError($: EngineInterface, where: string, err: unknown) {
  log($, 'error', { where, message: (err instanceof Error ? err.message : String(err)).slice(0, 300) })
}
