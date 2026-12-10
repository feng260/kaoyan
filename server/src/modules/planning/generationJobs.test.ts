import test from 'node:test'
import assert from 'node:assert/strict'
import { GenerationJobStore } from './generationJobs'

test('listRunning returns only running jobs as copies', () => {
  const store = new GenerationJobStore()
  const a = store.create('u1', 30)
  const b = store.create('u2', 10)
  store.update(b.id, { status: 'done' })

  const running = store.listRunning()
  assert.deepEqual(running.map(j => j.id), [a.id])

  running[0].status = 'failed'
  assert.equal(store.get('u1', a.id)?.status, 'running')
})

test('listRecent returns running and finished jobs, newest update first', () => {
  const store = new GenerationJobStore()
  const a = store.create('u1', 30)
  const b = store.create('u2', 10)
  store.update(a.id, { status: 'failed', error: { code: 'AI_UNAVAILABLE', message: 'down' } })

  const recent = store.listRecent(1)
  assert.equal(recent.length, 1)
  assert.equal(recent[0].id, a.id)
  assert.equal(recent[0].status, 'failed')
  assert.equal(recent[0].error?.code, 'AI_UNAVAILABLE')

  const all = store.listRecent(10)
  assert.deepEqual(all.map(j => j.id).sort(), [a.id, b.id].sort())
})