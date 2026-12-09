import test from 'node:test'
import assert from 'node:assert/strict'
import { verifyByokKey } from './verify'

const input = { baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'sk-very-secret-key' }

function stubFetch(status: number, body: unknown) {
  return (async () => new Response(JSON.stringify(body), {
    status, headers: { 'Content-Type': 'application/json' },
  })) as unknown as typeof fetch
}

test('2xx 视为通过', async () => {
  const result = await verifyByokKey(input, stubFetch(200, { choices: [{ message: { content: '' } }] }))
  assert.deepEqual(result, { ok: true })
})

test('401/403 提示密钥无效', async () => {
  assert.equal((await verifyByokKey(input, stubFetch(401, {}))).ok, false)
  const result = await verifyByokKey(input, stubFetch(403, {}))
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.message : '', /密钥无效/)
})

test('其他错误返回脱敏摘要:不含明文 Key、长度受限', async () => {
  const detail = `bad request for sk-very-secret-key ${'x'.repeat(500)}`
  const result = await verifyByokKey(input, stubFetch(400, { error: { message: detail } }))
  assert.equal(result.ok, false)
  if (result.ok === false) {
    assert.ok(!result.message.includes('sk-very-secret-key'))
    assert.ok(result.message.length <= 260)
  }
})

test('网络异常不抛错,返回连接失败', async () => {
  const failing = (async () => { throw new Error('boom') }) as unknown as typeof fetch
  const result = await verifyByokKey(input, failing)
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.message : '', /连接失败/)
})