/**
 * 自带 Key 的厂商预设:选中后自动填接口地址与推荐模型名。
 * 模型名以各厂商官方文档为准,新增或改名时先核对文档再改这里。
 * 2026-12-19 按各家官方文档/公告核对过一轮模型名(DeepSeek deepseek-flash、智谱 glm-5.3-flash、
 * 通义 qwen3.8-flash、方舟 doubao-seed-2-2-turbo-261215、Kimi kimi-k3.1-pro、硅基 DeepSeek-V4-Flash 等),
 * 改完必须用真实 Key 在 App 里点一次「测试并保存」实测,不要只看文档就上线。
 * 新增/改名厂商时同步更新客户端 YanZhong 的 ui/ai/ApiKeyGuide.kt(获取 Key 指引页静态清单)。
 */
export type ByokProvider = {
  id: string
  name: string
  /** 空串表示「自定义」,由用户自己填 */
  baseUrl: string
  models: string[]
  /** 注册后通常有免费额度/免费小模型(以厂商官网为准);客户端据此置顶与打标 */
  freeQuota: boolean
}

/** 排序约定:有免费额度的厂商排最前(学生不用绑卡就能先用起来),"自定义"永远最后 */
export const BYOK_PROVIDERS: ReadonlyArray<ByokProvider> = [
  { id: 'zhipu', name: '智谱', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-5.3-flash', 'glm-5.4'], freeQuota: true },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', models: ['deepseek-ai/DeepSeek-V4-Flash', 'Qwen/Qwen3-8B'], freeQuota: true },
  { id: 'dashscope', name: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen3.8-flash', 'qwen3.7-plus'], freeQuota: true },
  { id: 'volcengine', name: '豆包方舟', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: ['doubao-seed-2-2-turbo-261215'], freeQuota: true },
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', models: ['deepseek-flash', 'deepseek-v4-pro'], freeQuota: false },
  { id: 'moonshot', name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', models: ['kimi-k3.1-pro'], freeQuota: false },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini'], freeQuota: false },
  { id: 'custom', name: '自定义', baseUrl: '', models: [], freeQuota: false },
]

/** 余额折算成「约 N 次计划生成」的基准;线上实测一次完整生成(面谈+生成+文档)约 19.3 万 tokens,取整 20 万 */
export const PLAN_GENERATE_ESTIMATE_TOKENS = 200_000