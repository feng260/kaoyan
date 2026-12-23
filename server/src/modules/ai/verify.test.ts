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

test('402/429/404 与模型相关 400 返回可照做的中文提示,且保留脱敏摘要', async () => {
  const insufficient = await verifyByokKey(input, stubFetch(402, { error: { message: 'Insufficient Balance' } }))
  assert.equal(insufficient.ok, false)
  if (insufficient.ok === false) {
    assert.match(insufficient.message, /余额不足|免费额度/)
    assert.match(insufficient.message, /Insufficient Balance/)
  }

  const limited = await verifyByokKey(input, stubFetch(429, {}))
  assert.equal(limited.ok, false)
  if (limited.ok === false) assert.match(limited.message, /稍等|频繁/)

  const notFound = await verifyByokKey(input, stubFetch(404, {}))
  assert.equal(notFound.ok, false)
  if (notFound.ok === false) assert.match(notFound.message, /模型名可能不对|接口地址/)

  const badModel = await verifyByokKey(
    input,
    stubFetch(400, { error: { message: 'Model Not Exist: sk-very-secret-key m' } }),
  )
  assert.equal(badModel.ok, false)
  if (badModel.ok === false) {
    assert.match(badModel.message, /模型名可能不对/)
    assert.ok(!badModel.message.includes('sk-very-secret-key'))
    assert.ok(badModel.message.length <= 260)
  }
})

test('网络异常不抛错,返回连接失败', async () => {
  const failing = (async () => { throw new Error('boom') }) as unknown as typeof fetch
  const result = await verifyByokKey(input, failing)
  assert.equal(result.ok, false)
  assert.match(result.ok === false ? result.message : '', /连接失败/)
})