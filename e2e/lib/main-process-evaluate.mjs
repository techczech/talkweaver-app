// Only use this for observations that can safely run again if the reply is lost.
export async function evaluateMain(app, fn, arg, { target = app, page, retry = true } = {}) {
  const child = app.process()
  const pid = child.pid
  const state = () => `pid=${pid}, currentPid=${child.pid}, exitCode=${child.exitCode}, signalCode=${child.signalCode}, pageClosed=${page?.isClosed() ?? 'n/a'}`
  try {
    return await target.evaluate(fn, arg)
  } catch (error) {
    // Playwright's Chromium execution context can mask the Node inspector's collected promise.
    if (!(error instanceof Error) || !/Execution context was destroyed|Promise was collected/.test(error.message)) throw error
    if (!retry || !pid || child.pid !== pid || child.exitCode !== null || child.signalCode !== null || page?.isClosed()) {
      throw new Error(`Main-process evaluation lost its inspector context (${state()})`, { cause: error })
    }
    console.warn(`Main-process evaluation lost its inspector context (${state()}); retrying once`)
    try {
      return await target.evaluate(fn, arg)
    } catch (retryError) {
      throw new AggregateError([error, retryError], `Main-process evaluation failed twice (${state()})`)
    }
  }
}

// A command may have taken effect before the inspector reported the failure.
export function runInMain(app, fn, arg, target = app) {
  return evaluateMain(app, fn, arg, { target, retry: false })
}
