import { setTimeout as delay } from 'node:timers/promises'

/** Return the same RSS sample that completes a continuous interval of helper idleness. */
export async function waitForAuthoringIdle(sample, {
  now = () => performance.now(), pause = delay, intervalMs = 100, quietMs = 1000, timeoutMs = 90_000
} = {}) {
  const deadline = now() + timeoutMs
  let quietSince
  for (;;) {
    const result = await sample()
    const at = now()
    const { now: current, before } = result
    if (current.windows === 0 && current.renderers <= before.renderers && current.compilers <= before.compilers) {
      quietSince ??= at
      if (at - quietSince >= quietMs) return result
    } else {
      quietSince = undefined
    }
    if (at >= deadline) throw new Error(`Authoring helpers did not stay idle: ${JSON.stringify(result)}`)
    await pause(Math.min(intervalMs, deadline - at))
  }
}
