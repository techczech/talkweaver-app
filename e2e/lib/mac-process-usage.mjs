import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Sample outside the app. Native Electron CPU metrics can invalidate the
// Playwright inspector on historical builds.
export function makeMacProcessSampler(scratch) {
  assert.equal(process.platform, 'darwin', 'The presenting benchmark samples macOS process counters')
  const executable = join(scratch, 'mac-process-usage')
  execFileSync('xcrun', ['clang', '-O2', fileURLToPath(new URL('mac-process-usage.c', import.meta.url)), '-o', executable])
  return root => {
    const before = performance.now()
    const tree = new Map()
    for (const line of execFileSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n')) {
      const [pid, parent] = line.trim().split(/\s+/).map(Number)
      const children = tree.get(parent) ?? []
      children.push(pid)
      tree.set(parent, children)
    }
    const pids = new Set([root])
    for (const parent of pids) {
      for (const child of tree.get(parent) ?? []) pids.add(child)
    }
    const text = execFileSync(executable, [...pids].map(String), { encoding: 'utf8' })
    const rows = text.trim().split('\n').filter(Boolean).map(line => {
      const [pid, started, cpuNs, wakeups, rss] = line.split(',')
      return { pid: Number(pid), identity: pid + ':' + started,
        type: Number(pid) === root ? 'main' : 'helper', cpuNs: Number(cpuNs), wakeups: Number(wakeups), rss: Number(rss) }
    })
    assert.ok(rows.some(row => row.pid === root), 'The app must be alive at each measurement')
    return { at: (before + performance.now()) / 2, rows }
  }
}

export function usageBetween(before, after) {
  const old = new Map(before.rows.map(row => [row.identity, row]))
  const seconds = (after.at - before.at) / 1000
  return after.rows.map(row => {
    const previous = old.get(row.identity)
    return {
      type: row.type,
      cpuPercent: (row.cpuNs - (previous?.cpuNs ?? 0)) / 1e7 / seconds,
      wakeups: (row.wakeups - (previous?.wakeups ?? 0)) / seconds,
    }
  })
}
