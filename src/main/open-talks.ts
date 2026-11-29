import { lstatSync, readFileSync, unlinkSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { writeJsonAtomic } from './atomic-file.ts'
import { canonicalOutlinePath, outlineIdentity } from './outline-identity.ts'

interface OpenTalk {
  outlinePath: string
  machine: string
  pid: number
  openedAt: string
}

export const TALK_STATUS_CLI_VERB = {
  verb: 'talk status',
  args: '<outline> [--json]',
  summary: 'Reports whether this computer has the talk open in an editor. Exits 3 when open.'
}

function readJson(path: string): unknown {
  try {
    if (!lstatSync(path).isFile()) throw Error('Expected a regular open-talk record.')
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function isOpenTalk(input: unknown): input is OpenTalk {
  if (!input || typeof input !== 'object') return false
  const value = input as Partial<OpenTalk>
  return typeof value.outlinePath === 'string' && isAbsolute(value.outlinePath) &&
    typeof value.machine === 'string' && !!value.machine && !/[\r\n]/.test(value.machine) &&
    typeof value.pid === 'number' && Number.isSafeInteger(value.pid) && value.pid > 0 &&
    typeof value.openedAt === 'string' && Number.isFinite(Date.parse(value.openedAt))
}

function readRegistry(path: string): OpenTalk[] {
  const value = readJson(path)
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every(isOpenTalk)) throw Error('The open-talk registry is unreadable.')
  return value
}

function remove(path: string): void {
  try { unlinkSync(path) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** The registry reflects the editor window’s settled talk and lives entirely in userData. */
export function createOpenTalkRegistry(path: string, {
  machine, pid, now = Date.now, onError = () => {},
}: {
  machine: string
  pid: number
  now?: () => number
  onError?: (error: unknown) => void
}) {
  const open = new Map<number, OpenTalk>()
  return {
    set(sender: number, outline: string | null): void {
      if (outline !== null && (typeof outline !== 'string' || !isAbsolute(outline))) return
      const previous = open.get(sender)
      const outlinePath = outline && canonicalOutlinePath(outline)
      if ((previous?.outlinePath ?? null) === outlinePath) return
      const current = outlinePath ? { outlinePath, machine, pid, openedAt: new Date(now()).toISOString() } : null
      if (current) open.set(sender, current)
      else open.delete(sender)
      try {
        if (open.size) writeJsonAtomic(path, [...open.values()], { mode: 0o600 })
        else remove(path)
      } catch (error) { onError(error) }
    },
    reset(): void {
      open.clear()
      try { remove(path) } catch (error) { onError(error) }
    },
  }
}

export function runTalkStatusCli(args: readonly string[], { cwd, registryPath, io }: {
  cwd: string
  registryPath: string
  io: { stdout(text: string): void; stderr(text: string): void }
}): number {
  const usage = `Usage: talkweaver ${TALK_STATUS_CLI_VERB.verb} ${TALK_STATUS_CLI_VERB.args}\n`
  let parsed
  try {
    parsed = parseArgs({ args: args.slice(1), options: { json: { type: 'boolean' }, help: { type: 'boolean' } }, allowPositionals: true })
  } catch { io.stderr(usage); return 2 }
  if (parsed.values.help) { io.stdout(usage); return 0 }
  if (parsed.positionals.length !== 1 || !parsed.positionals[0] || parsed.positionals[0].includes('\0')) {
    io.stderr(usage)
    return 2
  }
  try {
    const requested = outlineIdentity(resolve(cwd, parsed.positionals[0]))
    const record = readRegistry(registryPath).find(talk => alive(talk.pid) && (
      talk.outlinePath === requested.realPath || outlineIdentity(talk.outlinePath).key === requested.key
    ))
    if (parsed.values.json) io.stdout(JSON.stringify(record ? { open: true, ...record } : { open: false }) + '\n')
    else io.stdout(record ? `open on ${record.machine} since ${record.openedAt}\n` : 'closed\n')
    return record ? 3 : 0
  } catch {
    io.stderr('Could not check whether this talk is open.\n')
    return 1
  }
}
