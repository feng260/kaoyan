import crypto from 'node:crypto'
import { env } from '../../config/env'

const IV_BYTES = 12
const TAG_BYTES = 16

/** base64 → 32 字节密钥;长度不对直接抛错,绝不降级成弱加密或明文 */
function secretKey(): Buffer {
  const key = Buffer.from(env.ai.keySecret, 'base64')
  if (key.length !== 32) {
    throw new Error('AI_KEY_SECRET 必须是 base64 编码的 32 字节密钥')
  }
  return key
}

/** 明文 → base64(iv | tag | ciphertext) */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv('aes-256-gcm', secretKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')
}

/** base64(iv | tag | ciphertext) → 明文;任何失败都返回空串,不抛错 */
export function decryptSecret(blob: string): string {
  try {
    const data = Buffer.from(blob, 'base64')
    if (data.length <= IV_BYTES + TAG_BYTES) return ''
    const iv = data.subarray(0, IV_BYTES)
    const tag = data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
    const ciphertext = data.subarray(IV_BYTES + TAG_BYTES)
    const decipher = crypto.createDecipheriv('aes-256-gcm', secretKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    return ''
  }
}

/** 只留末 4 位用于界面展示;明文不足 4 位返回空串 */
export function keyHint(plain: string): string {
  return plain.length >= 4 ? plain.slice(-4) : ''
}