import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { runTalkMetadataCli } from '../src/main/talk-metadata-cli.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'tw-talk-meta-')))
try {
  const vault = join(root, 'vault')
  mkdirSync(vault)
  const outline = join(vault, 'example-outline.md')
  const outside = join(root, 'outside-outline.md')
  const original = '--- \r\ntitle: Old\r\n# keep\r\ndefaults:\r\n  title: top\r\n--- \r\n\r\n# Heading {icon=lucide:book}\r\n\r\n## Slide\r\n'
  writeFileSync(outline, original)
  writeFileSync(outside, original)
  let stdout = '', stderr = ''
  const run = (args, mayWrite = true, overrides = {}) => {
    stdout = stderr = ''
    return runTalkMetadataCli(args, {
      cwd: root, mayWrite, vaultFor: path => path.startsWith(vault + '/') ? vault : null,
      io: { stdout: value => { stdout += value }, stderr: value => { stderr += value } },
      ...overrides
    })
  }
  assert.equal(await run(['metadata', outline, '--json'], false), 0)
  assert.deepEqual(JSON.parse(stdout), { title: 'Old', subtitle: '' })
  assert.equal(await run(['metadata', outline, '--title', 'Frontier models', '--subtitle', 'Research: next steps']), 0)
  const written = original.replace('title: Old', 'title: Frontier models').replace('\r\n--- \r\n', '\r\nsubtitle: "Research: next steps"\r\n--- \r\n')
  assert.equal(readFileSync(outline, 'utf8'), written)
  assert.equal(stderr, '')
  assert.equal(await run(['metadata', outline, '--title', 'New: not split']), 0)
  assert.match(stderr, /--subtitle/)
  assert.equal(readFileSync(outline, 'utf8'), written.replace('title: Frontier models', 'title: "New: not split"'))
  assert.equal(await run(['metadata', outside, '--subtitle', 'Refused']), 1)
  assert.equal(readFileSync(outside, 'utf8'), original)
  assert.equal(await run(['metadata', outline, '--subtitle', 'Refused'], false), 1)
  assert.equal(await run(['metadata', outline, '--subtitle']), 2)
  assert.equal(await run(['metadata', '--help']), 0)
  assert.match(stdout, /subtitle field/)
  const alias = join(root, 'alias')
  symlinkSync(vault, alias, 'dir')
  assert.equal(await run(['metadata', join(alias, 'example-outline.md'), '--subtitle', 'Via alias']), 0)
  assert.ok(readFileSync(outline, 'utf8').includes('subtitle: Via alias'))
  const symlinkedFile = join(vault, 'link-outline.md')
  symlinkSync(outline, symlinkedFile, 'file')
  assert.equal(await run(['metadata', symlinkedFile, '--subtitle', 'Refused']), 1)
  assert.ok(readFileSync(outline, 'utf8').includes('subtitle: Via alias'))

  const duplicate = original.replace('title: Old', 'title: Old\r\ntitle: Used on the cover')
  writeFileSync(outline, duplicate)
  assert.equal(await run(['metadata', outline, '--title', 'Refused']), 1)
  assert.match(stderr, /duplicate.*title/i)
  assert.equal(readFileSync(outline, 'utf8'), duplicate)

  assert.equal(await run(['metadata', outline], true, { vaultFor: () => { throw Error('Vault lookup failed') } }), 1)
  assert.match(stderr, /Vault lookup failed/)
  const brokenPipe = () => { throw Error('Reader closed') }
  assert.equal(await run(['metadata', '--help'], true, { io: { stdout: brokenPipe, stderr: brokenPipe } }), 1)
  console.log('talk metadata CLI: separate subtitle, guarded writes, exact unrelated bytes, refusals and help')
} finally {
  rmSync(root, { recursive: true, force: true })
}
