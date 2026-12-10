import test from 'node:test'
import assert from 'node:assert/strict'
import { planKbEnabled } from './flags'

test('planKbEnabled: 默认关闭，只有显式 true 才开启', () => {
  const original = process.env.PLAN_KB_ENABLED
  try {
    delete process.env.PLAN_KB_ENABLED
    assert.equal(planKbEnabled(), false)
    process.env.PLAN_KB_ENABLED = 'false'
    assert.equal(planKbEnabled(), false)
    process.env.PLAN_KB_ENABLED = '1'
    assert.equal(planKbEnabled(), false)
    process.env.PLAN_KB_ENABLED = 'true'
    assert.equal(planKbEnabled(), true)
  } finally {
    if (original === undefined) delete process.env.PLAN_KB_ENABLED
    else process.env.PLAN_KB_ENABLED = original
  }
})