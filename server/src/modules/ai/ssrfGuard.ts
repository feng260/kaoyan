import dns from 'node:dns/promises'
import net from 'node:net'
import { ApiError } from '../../middlewares/error'

function isPrivateIpv4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number)
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 169 && b === 254) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 100 && b >= 64 && b <= 127) return true
  if (a >= 224) return true
  return false
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase()
  if (lower === '::1' || lower === '::') return true
  const firstGroup = parseInt(lower.split(':')[0] || '0', 16)
  if ((firstGroup & 0xffc0) === 0xfe80) return true // fe80::/10 链路本地,是 fe80–febf 整段
  if ((firstGroup & 0xfe00) === 0xfc00) return true // fc00::/7 唯一本地
  if ((firstGroup & 0xff00) === 0xff00) return true // ff00::/8 组播,不属于公网单播
  const mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPrivateIpv4(mapped[1])
  // URL 规整会把 ::ffff:127.0.0.1 写成 ::ffff:7f00:1,十六进制形式要按同样的内嵌 IPv4 规则判定
  const mappedHex = lower.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16)
    const lo = parseInt(mappedHex[2], 16)
    return isPrivateIpv4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`)
  }
  return false
}

/** 只有明确的公网地址才返回 true;无法识别的写法一律当作不安全 */
export function isPublicAddress(ip: string): boolean {
  const version = net.isIP(ip)
  if (version === 4) return !isPrivateIpv4(ip)
  if (version === 6) return !isPrivateIpv6(ip)
  return false
}

export type HostLookup = (host: string) => Promise<Array<{ address: string }>>

const defaultLookup: HostLookup = host => dns.lookup(host, { all: true })

/**
 * 用户能填任意接口地址,服务端会替他发请求,必须挡住内网探测。
 * 通过时返回去掉末尾斜杠的 baseUrl;否则抛 400。
 */
export async function assertSafeBaseUrl(raw: string, lookup: HostLookup = defaultLookup): Promise<string> {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址不是合法的 URL')
  }
  if (url.protocol !== 'https:') {
    throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址必须使用 https')
  }
  if (url.username || url.password) {
    throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址不能包含用户名或密码')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) {
      throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址不能指向内网或本机')
    }
  } else {
    let addresses: Array<{ address: string }>
    try {
      addresses = await lookup(host)
    } catch {
      throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址的域名无法解析')
    }
    if (addresses.length === 0 || addresses.some(item => !isPublicAddress(item.address))) {
      throw new ApiError(400, 'BYOK_INVALID_BASE_URL', '接口地址不能指向内网或本机')
    }
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}