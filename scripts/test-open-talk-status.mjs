import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createOpenTalkRegistry, runTalkStatusCli } from '../src/main/open-talks.ts'
import { buildAgentSkill } from './build-agent-skill.mjs'
import { buildHandoffPrompt } from '../src/shared/handoff-prompt.ts'

const scratch = mkdtempSync(join(tmpdir(), 'tw-open-talks-'))
try {
  const cwd = realpathSync(scratch)
  const registryPath = join(cwd, 'data', 'open-talks.json')
  const outline = join(cwd, 'one', 'one-outline.md')
  const other = join(cwd, 'two', 'two-outline.md')
  for (const path of [outline, other]) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, '# A fixture\n')
  }
  const marker = join(dirname(outline), '.talkweaver-open')
  const machine = 'Fixture Mac'
  let now = Date.parse('2026-11-28T15:00:00Z')
  const registry = createOpenTalkRegistry(registryPath, { machine, pid: process.pid, now: () => now })
  const status = (path, args = []) => {
    let stdout = '', stderr = ''
    const exit = runTalkStatusCli(['status', path, ...args], {
      cwd, registryPath, io: { stdout: value => { stdout += value }, stderr: value => { stderr += value } }
    })
    return { exit, stdout, stderr }
  }
  assert.deepEqual(status(outline), { exit: 0, stdout: 'closed\n', stderr: '' })
  registry.set(1, outline)
  assert.deepEqual(status('one/one-outline.md'), {
    exit: 3, stdout: 'open on Fixture Mac since 2026-11-28T15:00:00.000Z\n', stderr: ''
  })
  const readRegistry = () => JSON.parse(readFileSync(registryPath, 'utf8'))
  assert.deepEqual(readRegistry(), [{ outlinePath: outline, machine, pid: process.pid, openedAt: new Date(now).toISOString() }])
  assert.equal(existsSync(marker), false, 'opening a talk must not write into the vault')
  if (process.platform !== 'win32') {
    const alias = join(cwd, 'alias')
    symlinkSync(dirname(outline), alias)
    assert.equal(status('alias/one-outline.md').exit, 3)
  }
  now += 1_000
  registry.set(1, outline)
  registry.set(2, other)
  assert.equal(readRegistry()[0].openedAt, '2026-11-28T15:00:00.000Z', 'reclaiming the same talk keeps the opening time')
  registry.set(1, null)
  assert.equal(existsSync(marker), false)
  assert.equal(status(outline).exit, 0)
  assert.equal(status(other).exit, 3)
  registry.set(2, null)
  assert.equal(existsSync(registryPath), false)
  registry.set(1, outline)
  registry.reset()
  assert.equal(status(outline).exit, 0, 'an app start rebuilds the registry')
  assert.equal(existsSync(marker), false)
  assert.equal(status(outline, ['--unsupported']).exit, 2)
  writeFileSync(registryPath, 'broken')
  assert.equal(status(outline).exit, 1, 'a damaged registry cannot report closed')
  const handoff = buildHandoffPrompt('talkdesign', { path: outline }, '')
  assert.match(handoff, /talkweaver talk status/)
  assert.match(handoff, /scratchpad\/agent-proposal-<time>\.md/)
  assert.doesNotMatch(handoff, /edit the talk’s Markdown file directly/)
  const dist = await buildAgentSkill({ outDir: join(scratch, 'skill') })
  for (const file of ['resources/agent-skill/talkweaver/SKILL.md', join(dist, 'SKILL.md')]) {
    const skill = readFileSync(file, 'utf8')
    assert.match(skill, /talkweaver talk status/)
    assert.match(skill, /git log.*2 hours ago/)
    assert.match(skill, /scratchpad\/agent-proposal-<time>\.md/)
    assert.doesNotMatch(skill, /\.talkweaver-open/)
  }
  console.log('PASS local open-talk registry, CLI exit codes, path aliases, reset and bundled skills')
} finally { rmSync(scratch, { recursive: true, force: true }) }
