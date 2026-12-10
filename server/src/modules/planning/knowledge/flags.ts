/**
 * 知识库总开关：默认关闭。关闭时生成链路行为与旧版本完全一致（P1b 接线时读取）。
 * 不放进 config/env.ts 的静态快照，是为了测试可以按用例切换。
 */
export function planKbEnabled(): boolean {
  return (process.env.PLAN_KB_ENABLED ?? 'false') === 'true'
}