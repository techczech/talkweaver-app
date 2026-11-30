import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateMain, runInMain } from '../e2e/lib/main-process-evaluate.mjs'

const destroyed = () => new Error('electronApplication.evaluate: Execution context was destroyed, most likely because of a navigation.')

function fixture(...results) {
  const child = { pid: 42, exitCode: null, signalCode: null }
  const calls = []
  const app = {
    process: () => child,
    evaluate(fn, arg) {
      calls.push([fn, arg])
      const result = results.shift()
      if (result instanceof Error) throw result
      return result
    },
  }
  return { app, child, calls }
}

test('returns the first result and forwards the function and argument', async () => {
  const { app, calls } = fixture(false)
  const fn = () => false
  assert.equal(await evaluateMain(app, fn, 'arg'), false)
  assert.deepEqual(calls, [[fn, 'arg']])
})

test('retries a destroyed inspector context on the same live process and handle', async () => {
  const { app, calls } = fixture()
  const fn = () => true
  const handle = {
    async evaluate(...args) {
      calls.push(args)
      if (calls.length === 1) throw new Error('Protocol error: -32000 Promise was collected')
      return true
    },
  }
  assert.equal(await evaluateMain(app, fn, 123, { target: handle }), true)
  assert.deepEqual(calls, [[fn, 123], [fn, 123]])
})

test('preserves unrelated failures with one attempt', async () => {
  const error = new Error('ordinary assertion failure')
  const { app, calls } = fixture(error)
  await assert.rejects(evaluateMain(app, () => {}), value => value === error)
  assert.equal(calls.length, 1)
})

for (const [name, state, closed] of [
  ['clean exit', { exitCode: 0 }, false],
  ['signal exit', { signalCode: 'SIGTERM' }, false],
  ['closed renderer', {}, true],
  ['changed pid', { pid: 43 }, false],
]) {
  test(`does not retry after ${name}`, async () => {
    const error = destroyed()
    const { app, child, calls } = fixture()
    const evaluate = app.evaluate
    app.evaluate = async (...args) => {
      evaluate(...args)
      Object.assign(child, state)
      throw error
    }
    await assert.rejects(evaluateMain(app, () => {}, undefined, { page: { isClosed: () => closed } }), err => {
      assert.match(err.message, /pid=42, currentPid=\d+, exitCode=\w+, signalCode=\w+, pageClosed=(true|false)/)
      assert.equal(err.cause, error)
      return true
    })
    assert.equal(calls.length, 1)
  })
}

test('reports both failures and post-retry process state', async () => {
  const first = destroyed()
  const second = new Error('disconnected')
  const { app, child, calls } = fixture(first, second)
  const evaluate = app.evaluate
  app.evaluate = async (...args) => {
    if (calls.length === 1) child.exitCode = 1
    return evaluate(...args)
  }
  await assert.rejects(evaluateMain(app, () => {}), err => {
    assert.ok(err instanceof AggregateError)
    assert.match(err.message, /pid=42, currentPid=42, exitCode=1, signalCode=null/)
    assert.deepEqual(err.errors, [first, second])
    return true
  })
  assert.equal(calls.length, 2)
})

test('evaluates a command only once even when its result is lost', async () => {
  const error = destroyed()
  const { app, calls } = fixture(error)
  await assert.rejects(runInMain(app, () => {}), err => err.cause === error && /pid=42/.test(err.message))
  assert.equal(calls.length, 1)
})
