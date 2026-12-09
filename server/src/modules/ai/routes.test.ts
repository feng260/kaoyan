import test from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL ??= 'mysql://test:test@127.0.0.1:3306/test'
process.env.JWT_SECRET ??= 'test-secret'

async function loadRoutes() {
  const mod = await import('./routes')
  return mod.default
}

function findLayer(router: any, method: string, path: string) {
  return router.stack.find((l: any) => l.methods.includes(method) && l.path === path)
}

test('config 路由已注册', async () => {
  const router = await loadRoutes()
  assert.ok(findLayer(router, 'GET', '/api/v1/ai/config'))
  assert.ok(findLayer(router, 'POST', '/api/v1/ai/checkin'))
})

test('key 路由已注册', async () => {
  const router = await loadRoutes()
  assert.ok(findLayer(router, 'PUT', '/api/v1/ai/key'))
  assert.ok(findLayer(router, 'PATCH', '/api/v1/ai/key'))
  assert.ok(findLayer(router, 'DELETE', '/api/v1/ai/key'))
})