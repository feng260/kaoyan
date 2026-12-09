export type VerifyInput = { baseUrl: string; model: string; apiKey: string }
export type VerifyResult = { ok: true } | { ok: false; message: string }

const VERIFY_TIMEOUT_MS = 15_000
const MAX_DETAIL = 200

/** 把可能混进厂商报错的密钥本身抹掉,再截断 */
function redact(text: string, apiKey: string): string {
  return text.split(apiKey).join('***').slice(0, MAX_DETAIL)
}

/** 保存前试调一次:确认地址可达、模型存在、密钥有效 */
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
      return { ok: false, message: '密钥无效或已过期,请检查后重试' }
    }
    const detail = await res.text().catch(() => '')
    return { ok: false, message: `接口返回 ${res.status}:${redact(detail, input.apiKey)}` }
  } catch (error) {
    const name = (error as Error)?.name
    return { ok: false, message: name === 'AbortError' ? '连接超时,请检查接口地址' : '连接失败,请检查接口地址是否正确' }
  } finally {
    clearTimeout(timer)
  }
}