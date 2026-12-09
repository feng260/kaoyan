import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'

const KEY = crypto.randomBytes(32).toString('base64')
process.env.AI_KEY_SECRET = KEY
process.env.DATABASE_URL ??= 'mysql://test:test@127.0.0.1:3306/test'
process.env.JWT_SECRET ??= 'test-secret'

async function loadCipher() {
  return import('./cipher')
}

test('加解密往返:明文能还原,密文里不出现明文', async () => {
  const { encryptSecret, decryptSecret } = await loadCipher()
  const plain = 'sk-abcdefghijklmnop1234'
  const blob = encryptSecret(plain)
  assert.notEqual(blob, plain)
  assert.ok(!blob.includes('sk-abcdef'))
  assert.equal(decryptSecret(blob), plain)
})

test('同一明文两次加密结果不同(随机 IV)', async () => {
  const { encryptSecret } = await loadCipher()
  assert.notEqual(encryptSecret('same'), encryptSecret('same'))
})

test('篡改密文或用错密钥:解密返回空串,不抛错', async () => {
  const { encryptSecret, decryptSecret } = await loadCipher()
  const blob = encryptSecret('sk-secret-value')
  const bytes = Buffer.from(blob, 'base64')
  bytes[bytes.length - 1] ^= 0xff
  assert.equal(decryptSecret(bytes.toString('base64')), '')
  assert.equal(decryptSecret('not-base64-@@@'), '')
})

test('keyHint 只留末 4 位', async () => {
  const { keyHint } = await loadCipher()
  assert.equal(keyHint('sk-abcdefghijklmnop1234'), '1234')
  assert.equal(keyHint('abc'), '')
})

test('密钥不是 32 字节时加密抛错', async () => {
  // env 在模块首次加载时一次性求值,之后再改 process.env 不会生效;
  // 因此直接改动已加载的 env 对象,结束后还原,避免污染同进程其它用例
  const { env } = await import('../../config/env')
  const original = env.ai.keySecret
  env.ai.keySecret = Buffer.alloc(16).toString('base64')
  try {
    const { encryptSecret } = await loadCipher()
    assert.throws(() => encryptSecret('x'), /32/)
  } finally {
    env.ai.keySecret = original
  }
})