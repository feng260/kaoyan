export type VerifyInput = { baseUrl: string; model: string; apiKey: string }
/** 机器可读的失败原因:客户端按 code 给不同引导,反馈里也带这个码 */
export type VerifyCode =
  | 'KEY_INVALID'
  | 'BALANCE'
  | 'RATE_LIMIT'
  | 'MODEL_NOT_FOUND'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'HTTP_ERROR'
export type VerifyResult = { ok: true } | { ok: false; code: VerifyCode; message: string }

const VERIFY_TIMEOUT_MS = 15_000
const MAX_DETAIL = 200
const MAX_MESSAGE = 260

/** 把可能混进厂商报错的密钥本身抹掉,再截断 */
function redact(text: string, apiKey: string): string {
  return text.split(apiKey).join('***').slice(0, MAX_DETAIL)
}

/** 统一封顶,厂商原文再长也不把整段报错塞进 App */
function bounded(text: string): string {
  return text.slice(0, MAX_MESSAGE)
}

/**
 * 保存前试调一次:确认地址可达、模型存在、密钥有效。
 * 报错尽量写成人话(能照着改),原始脱敏摘要放括号里留作排查依据。
 */
export async function verifyByokKey(input: VerifyInput, fetchImpl: typeof fetch = fetch): Promise<VerifyResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS)
  try {
    const res = await fetchImpl(`${input.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${input.apiKey}` },
      body: JSON.stringify({
        model: input.model,
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 1,
      }),
      signal: controller.signal,
      redirect: 'error',
    })
    if (res.ok) return { ok: true }
    if (res.status === 401 || res.status === 403) {
      return { ok: false, code: 'KEY_INVALID', message: '密钥无效或已过期：检查 Key 是否复制完整、前后有没有空格；还不行就去官网重新创建一个' }
    }
    const detail = await res.text().then(t => redact(t, input.apiKey)).catch(() => '')
    const suffix = detail ? `（接口返回 ${res.status}：${detail}）` : `（接口返回 ${res.status}）`
    if (res.status === 402) {
      return { ok: false, code: 'BALANCE', message: bounded(`账户余额不足或免费额度已用完，去厂商官网充值后再试${suffix}`) }
    }
    if (res.status === 429) {
      return { ok: false, code: 'RATE_LIMIT', message: bounded(`请求太频繁或额度已用完，稍等一会儿再试${suffix}`) }
    }
    if (res.status === 404 || (res.status === 400 && /model/i.test(detail))) {
      return { ok: false, code: 'MODEL_NOT_FOUND', message: bounded(`模型名可能不对：在「厂商」下拉重新选择一次，别自己改模型名${suffix}`) }
    }
    return { ok: false, code: 'HTTP_ERROR', message: `接口返回 ${res.status}：${detail}` }
  } catch (error) {
    const name = (error as Error)?.name
    return name === 'AbortError'
      ? { ok: false, code: 'TIMEOUT', message: '连接超时,请检查接口地址' }
      : { ok: false, code: 'NETWORK', message: '连接失败,请检查接口地址是否正确' }
  } finally {
    clearTimeout(timer)
  }
}