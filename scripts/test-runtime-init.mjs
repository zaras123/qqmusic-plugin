import test from 'node:test'
import assert from 'node:assert/strict'
import { createInitializer } from '../dist/utils/runtime-init.js'

function deferred() {
  let resolve, reject
  const promise = new Promise((ok, fail) => { resolve=ok; reject=fail })
  return {promise, resolve, reject}
}

test('concurrent callers share initialization and wait for readiness', async () => {
  const gate = deferred()
  let calls = 0
  const start = createInitializer(async () => { calls++; await gate.promise })
  const first = start(), second = start()
  assert.equal(first, second)
  await Promise.resolve()
  assert.equal(calls, 1)
  let ready = false
  const observed = Promise.resolve(second).then(() => { ready=true })
  await Promise.resolve()
  assert.equal(ready, false)
  gate.resolve()
  await Promise.all([first, second, observed])
  await start()
  assert.equal(calls, 1)
})

test('failed asynchronous initialization allows a shared retry', async () => {
  let calls = 0
  const start = createInitializer(async () => { if (++calls === 1) throw new Error('failed') })
  const first=start(), second=start()
  const results=await Promise.allSettled([first,second])
  assert.ok(results.every(r=>r.status==='rejected'))
  await Promise.all([start(),start()])
  assert.equal(calls,2)
})

test('synchronous failure does not leave an incorrectly ready initializer', async () => {
  let calls=0
  const start=createInitializer(()=>{if (++calls===1) throw new Error('sync failure')})
  await assert.rejects(start(), /sync failure/)
  await start()
  assert.equal(calls,2)
})
