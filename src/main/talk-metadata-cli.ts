import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { editFrontmatterText, parseFrontmatterPairs, type FrontmatterEdit } from '../shared/frontmatter-editor.ts'
import { outlineInVault } from './vault-paths.ts'
import { writeTalkOutline } from './talk-writer.ts'

export const TALK_METADATA_CLI_VERB = {
  verb: 'talk metadata',
  args: '<outline path> [--title <title>] [--subtitle <subtitle>] [--json]',
  summary: 'Reads or sets the saved title and subtitle of a talk in an open vault.'
}

const usage = `Usage: talkweaver ${TALK_METADATA_CLI_VERB.verb} ${TALK_METADATA_CLI_VERB.args}
Pass --subtitle to put the subtitle in the subtitle field. Keep it out of --title.
Use an empty --subtitle to clear it.
Without title or subtitle options, prints the saved values.
Close TalkWeaver before writing so any pending edits are settled.
Use talkweaver talk status <outline> to see whether a talk is open.
`

export function parseTalkMetadataArgs(args: readonly string[]) {
  if (args.length === 0 || args[0] === 'help' || args[0] === '--help') return { kind: 'help' } as const
  if (args[0] !== 'metadata') return { kind: 'invalid' } as const
  try {
    const { values, positionals } = parseArgs({
      args: args.slice(1),
      options: { title: { type: 'string' }, subtitle: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' } },
      allowPositionals: true
    })
    if (values.help) return { kind: 'help' } as const
    if (positionals.length !== 1 || !positionals[0] || /\0/.test(positionals[0]) ||
        values.title?.trim() === '' || [values.title, values.subtitle].some(value => /[\r\n\0]/.test(value ?? ''))) {
      return { kind: 'invalid' } as const
    }
    const edits: FrontmatterEdit[] = []
    if (values.title !== undefined) edits.push({ key: 'title', value: values.title })
    if (values.subtitle !== undefined) edits.push({ key: 'subtitle', value: values.subtitle || null })
    return {
      kind: 'metadata', outline: positionals[0], edits, json: values.json === true,
      hint: values.subtitle === undefined && values.title?.includes(':') === true
    } as const
  } catch {
    return { kind: 'invalid' } as const
  }
}

export async function runTalkMetadataCli(args: readonly string[], { cwd, mayWrite, vaultFor, io }: {
  cwd: string
  mayWrite: boolean
  vaultFor(path: string, writing: boolean): string | null
  io: { stdout(text: string): void; stderr(text: string): void }
}): Promise<number> {
  try {
    const command = parseTalkMetadataArgs(args)
    if (command.kind === 'help') { io.stdout(usage); return 0 }
    if (command.kind === 'invalid') { io.stderr(usage); return 2 }
    const writing = command.edits.length > 0
    if (writing && !mayWrite) {
      io.stderr('Save any pending edits and close TalkWeaver before setting the title or subtitle.\n')
      return 1
    }
    const requested = resolve(cwd, command.outline)
    const initial = lstatSync(requested)
    if (!initial.isFile()) throw new Error('Choose a regular outline file. Outline symlinks are refused.')
    const path = realpathSync(requested)
    const root = vaultFor(path, writing)
    const authorize = () => {
      if (!root || vaultFor(path, writing) !== root || !outlineInVault(root, path).ok) {
        throw new Error('Choose an existing outline in an open, registered vault.')
      }
      const current = lstatSync(path)
      if (!current.isFile() || realpathSync(path) !== path || current.dev !== initial.dev || current.ino !== initial.ino) {
        throw new Error('The outline moved or was replaced. Try again.')
      }
    }
    authorize()
    let text: string
    if (writing) {
      const written = await writeTalkOutline(path, current => {
        const pairs = parseFrontmatterPairs(current)
        for (const key of ['title', 'subtitle']) {
          if (pairs.filter(pair => pair.key === key).length > 1) {
            throw new Error(`The outline has duplicate ${key}: fields. Keep one before editing its metadata.`)
          }
        }
        return editFrontmatterText(current, command.edits)
      }, 'frontmatter', { authorize })
      if (!written.ok) { io.stderr(written.error + '\n'); return 1 }
      text = written.text
    } else text = readFileSync(path, 'utf8')
    const pairs = parseFrontmatterPairs(text).reverse()
    const title = pairs.find(pair => pair.key === 'title')?.value ?? ''
    const subtitle = pairs.find(pair => pair.key === 'subtitle')?.value ?? ''
    io.stdout(command.json ? JSON.stringify({ title, subtitle }) + '\n' : `Title: ${title}\nSubtitle: ${subtitle}\n`)
    if (command.hint) io.stderr('Use --subtitle to put a subtitle in its own field.\n')
    return 0
  } catch (error) {
    try { io.stderr((error instanceof Error ? error.message : 'The metadata command could not run.') + '\n') } catch { /* reader closed */ }
    return 1
  }
}
