import test from 'node:test'
import assert from 'node:assert/strict'
import { assertSafeBaseUrl, isPublicAddress } from './ssrfGuard'

test('公网地址放行,内网/回环/链路本地/CGNAT/保留地址拒绝', () => {
  assert.equal(isPublicAddress('93.184.216.34'), true)
  assert.equal(isPublicAddress('8.8.8.8'), true)
  assert.equal(isPublicAddress('127.0.0.1'), false)
  assert.equal(isPublicAddress('10.1.2.3'), false)
  assert.equal(isPublicAddress('172.16.0.1'), false)
  assert.equal(isPublicAddress('172.32.0.1'), true)
  assert.equal(isPublicAddress('192.168.1.1'), false)
  assert.equal(isPublicAddress('169.254.169.254'), false)
  assert.equal(isPublicAddress('100.64.0.1'), false)
  assert.equal(isPublicAddress('0.0.0.0'), false)
  assert.equal(isPublicAddress('224.0.0.1'), false)
  assert.equal(isPublicAddress('::1'), false)
  assert.equal(isPublicAddress('fe80::1'), false)
  assert.equal(isPublicAddress('fd00::1'), false)
  assert.equal(isPublicAddress('::ffff:127.0.0.1'), false)
  assert.equal(isPublicAddress('not-an-ip'), false)
})

test('只允许 https,拒绝带用户名密码的地址', async () => {
  await assert.rejects(() => assertSafeBaseUrl('http://93.184.216.34'), /https/)
  await assert.rejects(() => assertSafeBaseUrl('https://user:pass@93.184.216.34'), /用户名或密码/)
  await assert.rejects(() => assertSafeBaseUrl('不是URL'), /合法/)
})

test('IP 字面量指向内网时拒绝', async () => {
  await assert.rejects(() => assertSafeBaseUrl('https://127.0.0.1'), /内网/)
  await assert.rejects(() => assertSafeBaseUrl('https://[::1]'), /内网/)
})

test('域名解析到内网地址时拒绝', async () => {
  const lookup = async () => [{ address: '10.0.0.5' }]
  await assert.rejects(() => assertSafeBaseUrl('https://evil.example.com', lookup), /内网/)
})

test('通过时返回去掉末尾斜杠的地址', async () => {
  const lookup = async () => [{ address: '93.184.216.34' }]
  assert.equal(await assertSafeBaseUrl('https://api.example.com/v1/', lookup), 'https://api.example.com/v1')
  assert.equal(await assertSafeBaseUrl('https://93.184.216.34', lookup), 'https://93.184.216.34')
})

test('十六进制形式的 IPv4 映射与其它保留段同样拒绝', async () => {
  // WHATWG URL 会把 [::ffff:127.0.0.1] 规整成 [::ffff:7f00:1],只认点分写法会漏掉这条回环路径
  assert.equal(isPublicAddress('::ffff:7f00:1'), false)
  assert.equal(isPublicAddress('::ffff:a00:5'), false)
  assert.equal(isPublicAddress('::ffff:808:808'), true)
  assert.equal(isPublicAddress('febf::1'), false) // fe80::/10 的完整范围,不止 fe80 前缀
  assert.equal(isPublicAddress('ff02::1'), false) // IPv6 组播不属于公网单播
  await assert.rejects(() => assertSafeBaseUrl('https://[::ffff:127.0.0.1]'), /内网/)
  const lookup = async () => [{ address: '::ffff:7f00:1' }]
  await assert.rejects(() => assertSafeBaseUrl('https://evil.example.com', lookup), /内网/)
})