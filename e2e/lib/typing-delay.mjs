export const TYPING_DELAY_LIMIT_MS = 100

// Playwright evaluates this function in Electron main. Match both the IPC
// invocation and the synchronous stack before attributing a flush to the journal.
export function startTypingDelayProbe({ ipcMain }) {
  const fs = process.getBuiltinModule('node:fs')
  const { AsyncLocalStorage } = process.getBuiltinModule('node:async_hooks')
  const scope = new AsyncLocalStorage()
  const invoke = ipcMain._invokeHandlers
  const handleJournal = invoke.get('talk:journal')
  const fsync = fs.fsyncSync
  const samples = []
  const journalFlushes = []
  if (handleJournal) {
    invoke.set('talk:journal', (...args) => scope.run(true, () => handleJournal(...args)))
    fs.fsyncSync = function (...args) {
      if (!scope.getStore()) return fsync(...args)
      const frames = new Error().stack?.split('\n') ?? []
      const atomic = frames.findIndex(frame => /\bat stageTextAtomic \(/.test(frame))
      if (atomic < 0 || !/\bat (?:Object\.)?save \(/.test(frames[atomic + 1] ?? '')) return fsync(...args)
      const start = performance.now()
      try { return fsync(...args) }
      finally { journalFlushes.push({ start, end: performance.now() }) }
    }
  }
  const startedAt = performance.now()
  let last = startedAt
  const sample = () => {
    const end = performance.now()
    samples.push({ start: last, end })
    last = end
  }
  const timer = setInterval(sample, 10)
  globalThis.finishTypingDelayProbe = () => {
    clearInterval(timer)
    sample()
    if (handleJournal) {
      fs.fsyncSync = fsync
      invoke.set('talk:journal', handleJournal)
    }
    delete globalThis.finishTypingDelayProbe
    return { startedAt, samples, journalFlushes }
  }
}

export function summariseTypingDelay({ startedAt, samples, journalFlushes }) {
  const delays = []
  const journalStalls = []
  let unaccountedMax = 0
  for (const { start, end } of samples) {
    const delay = end - start
    // A gap may also contain other work. Subtract only the timed fsync calls
    // that actually overlap it, including when some of the gap remains over budget.
    const journalMs = journalFlushes.reduce((total, flush) =>
      total + Math.max(0, Math.min(end, flush.end) - Math.max(start, flush.start)), 0)
    const remaining = delay - journalMs
    delays.push(delay)
    unaccountedMax = Math.max(unaccountedMax, remaining)
    if (delay >= TYPING_DELAY_LIMIT_MS && journalMs > 0) {
      journalStalls.push({ after: start - startedAt, delay, journalMs, remaining })
    }
  }
  delays.sort((a, b) => a - b)
  return {
    max: delays.at(-1) ?? 0,
    p95: delays[Math.ceil(delays.length * 0.95) - 1] ?? 0,
    unaccountedMax,
    journalStalls
  }
}
