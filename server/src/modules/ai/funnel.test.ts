import test from 'node:test'
import assert from 'node:assert/strict'
import { recordAiFunnelEvent, summarizeFunnel } from './funnel'

test('无事件时比率返回 null 而不是 0,避免把没有样本误读成 0%', () => {
  assert.deepEqual(summarizeFunnel([]), {
    settingsViewUsers: 0,
    saveAttemptUsers: 0,
    saveOkUsers: 0,
    byokSuccessRate: null,
    keyStallRate: null,
  })
})

test('BYOK 成功率按人去重:成功人数 ÷ 尝试过保存的人数', () => {
  const summary = summarizeFunnel([
    { userGuid: 'u1', event: 'settings_view' },
    { userGuid: 'u1', event: 'key_save_fail' },
    { userGuid: 'u1', event: 'key_save_fail' },
    { userGuid: 'u1', event: 'key_save_ok' },
    { userGuid: 'u2', event: 'settings_view' },
    { userGuid: 'u2', event: 'key_save_fail' },
  ])
  assert.equal(summary.saveAttemptUsers, 2)
  assert.equal(summary.saveOkUsers, 1)
  assert.equal(summary.byokSuccessRate, 0.5)
})

test('Key 卡点率:进过 AI 设置但没保存成功的人数 ÷ 进过 AI 设置的人数', () => {
  const summary = summarizeFunnel(
    [
      { userGuid: 'u1', event: 'settings_view' }, // 最终保存成功
      { userGuid: 'u1', event: 'key_save_ok' },
      { userGuid: 'u2', event: 'settings_view' }, // 试过但没成功
      { userGuid: 'u2', event: 'key_save_fail' },
      { userGuid: 'u3', event: 'settings_view' }, // 看了没动手
      { userGuid: 'u3', event: 'settings_view' }, // 重复进入只算一人
      { userGuid: 'u4', event: 'key_save_fail' }, // 没记录进入过设置页,不进分母
    ],
    ['u5'], // 老版本已保存过 Key(user_llm_keys 有验证记录)
  )
  assert.equal(summary.settingsViewUsers, 3)
  assert.equal(summary.keyStallRate, 2 / 3)
})

test('老版本已保存过 Key 的用户再次进入设置页不算卡点', () => {
  const summary = summarizeFunnel([{ userGuid: 'u5', event: 'settings_view' }], ['u5'])
  assert.equal(summary.keyStallRate, 0)
  assert.equal(summary.byokSuccessRate, null)
})

test('recordAiFunnelEvent:写入 userGuid/event/detail(截断到 64 字符)', async () => {
  const rows: any[] = []
  await recordAiFunnelEvent('u1', 'key_save_fail', 'BYOK_VERIFY_FAILED:KEY_INVALID', {
    create: async ({ data }: any) => { rows.push(data) },
  })
  assert.deepEqual(rows, [{ userGuid: 'u1', event: 'key_save_fail', detail: 'BYOK_VERIFY_FAILED:KEY_INVALID' }])
  await recordAiFunnelEvent('u1', 'settings_view', undefined, { create: async ({ data }: any) => { rows.push(data) } })
  assert.equal(rows[1].detail, null)

  const long = 'x'.repeat(100)
  await recordAiFunnelEvent('u1', 'key_save_fail', long, { create: async ({ data }: any) => { rows.push(data) } })
  assert.equal(rows[2].detail.length, 64)
})

test('recordAiFunnelEvent:写库失败只告警不抛出,不影响业务请求', async () => {
  const originalWarn = console.warn
  const warnings: unknown[] = []
  console.warn = (...args: unknown[]) => { warnings.push(args) }
  try {
    await recordAiFunnelEvent('u1', 'settings_view', undefined, {
      create: async () => { throw new Error('db down') },
    })
    assert.equal(warnings.length, 1)
  } finally {
    console.warn = originalWarn
  }
})
