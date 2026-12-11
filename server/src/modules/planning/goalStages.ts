import { stageArchetypes, type StageArchetype } from './playbooks'
import { resolveGoalProfile } from './goalProfiles'

/**
 * 目标类型 → 阶段原型库。
 *
 * 公开计划经验里，阶段比例随目标家族变化：知识密集型基础期更长，题感型刷题期更长，
 * 语言/输出型冲刺期更重。这里给 考公/法考/专升本/教资/CPA/雅思/四六级 提供
 * 确定性原型；考研沿用 playbooks 里现有的五段/压缩三段。没有 profile 的目标
 * 回退到旧的通用三段。
 */

const s = (
  name: string,
  ratio: number,
  strategy: string,
  milestones: string[],
  intensity: StageArchetype['intensity'],
): StageArchetype => ({ name, ratio, strategy, milestones, intensity })

const KAOGONG_LONG = [
  s('基础夯实期', 0.42, '按模块过一遍方法与知识点，行测配套刷题、申论开始动笔', ['行测五大模块方法过完', '申论各题型各写 1 篇'], 'low'),
  s('专项强化期', 0.3, '分模块专项刷题，资料/判断优先，申论小题与素材同步积累', ['行测模块正确率稳定', '申论小题要点提取成型'], 'medium'),
  s('套卷冲刺期', 0.2, '整套限时模考，按考试时段作答，压缩单题用时', ['近 5 年真题套卷完成', '行测单题用时稳定'], 'high'),
  s('临场调适期', 0.08, '回归错题与高频考点，固定作息与答题顺序', ['错题本最后一轮回炉', '考场顺序与时间分配固定'], 'medium'),
]

const KAOGONG_SHORT = [
  s('基础夯实期', 0.45, '先做一套真题定位，再按模块补方法与薄弱项', ['真题诊断完成', '行测/申论方法过完'], 'low'),
  s('专项强化期', 0.35, '模块专项 + 申论成篇，错题归因', ['薄弱模块专项完成', '申论大作文 3 篇成稿'], 'medium'),
  s('套卷冲刺期', 0.2, '整套限时模考，固定答题顺序与节奏', ['近 5 年真题二刷', '模考达到目标分'], 'high'),
]

const FAKAO_LONG = [
  s('精讲夯实期', 0.38, '八科精讲过一遍，每章配套分科真题，先理解底层逻辑', ['八科精讲过完一轮', '分科真题正确率过半'], 'low'),
  s('真题强化期', 0.3, '分科真题二刷 + 按年份成套，主攻错题与小法', ['近 10 年真题完成', '错题归因表成型'], 'medium'),
  s('背诵冲刺期', 0.2, '背诵卷/讲义循环背诵，客观题高频点聚焦', ['高频考点背诵完成', '客观题模考稳定'], 'high'),
  s('考前聚焦期', 0.12, '考前聚焦与错题回看，只复盘不刷新题', ['错题本回炉完成', '考场节奏固定'], 'medium'),
]

const FAKAO_SHORT = [
  s('精讲夯实期', 0.45, '精讲课 + 章节真题，优先学理解型大法', ['核心科目精讲过完', '章节真题跟做'], 'low'),
  s('真题强化期', 0.3, '真题按年份成套，错题回看对应考点', ['近 5 年真题完成', '错题归因成型'], 'medium'),
  s('冲刺背诵期', 0.25, '高频背诵 + 套卷模考，固定答题节奏', ['高频点背诵完成', '模考达到目标分'], 'high'),
]

const KNOWLEDGE_THREE = [
  s('基础期', 0.45, '按大纲过一轮基础，章节配套练习，建立知识框架', ['基础内容过完一轮', '章节练习完成'], 'low'),
  s('强化期', 0.35, '按题型/专题刷真题，错题归因，补薄弱模块', ['真题至少两遍', '错题本成型'], 'medium'),
  s('冲刺期', 0.2, '真题套卷限时 + 高频背诵 + 错题回炉', ['近 5 年真题限时完成', '高频考点默写通过'], 'high'),
]

const LANGUAGE_THREE = [
  s('输入期', 0.3, '词汇/语法/精听精读打底，按模块建立基本功', ['核心词汇过完一轮', '精听精读形成习惯'], 'low'),
  s('刷题期', 0.45, '真题分模块限时训练，错题按题型归因', ['近 5 年真题完成', '各模块正确率稳定'], 'medium'),
  s('冲刺期', 0.25, '整套限时模考，写作/口语成稿与输出练习', ['套卷模考完成', '作文/口语成稿'], 'high'),
]

const GOAL_ARCHETYPES: Record<string, { long: StageArchetype[]; short?: StageArchetype[] }> = {
  kaogong: { long: KAOGONG_LONG, short: KAOGONG_SHORT },
  fakao: { long: FAKAO_LONG, short: FAKAO_SHORT },
  zhuanshengben: { long: KNOWLEDGE_THREE },
  jiaozi: { long: KNOWLEDGE_THREE },
  cpa: { long: KNOWLEDGE_THREE },
  ielts: { long: LANGUAGE_THREE },
  cet: { long: LANGUAGE_THREE },
}

export function stageArchetypesForGoal(targetType: string, totalDays: number, subjects: string[] = []): StageArchetype[] {
  const profile = resolveGoalProfile(targetType, subjects)
  if (!profile) return stageArchetypes(targetType, totalDays)
  // 考研沿用现有五段/压缩三段
  if (profile.id === 'kaoyan') return stageArchetypes('考研', totalDays)
  const entry = GOAL_ARCHETYPES[profile.id]
  if (!entry) return stageArchetypes(targetType, totalDays)
  return totalDays < 120 && entry.short ? entry.short : entry.long
}

/** 骨架提示词建议的阶段数：至少 3 段，最多按原型库；不再给 180 天计划 2 段的错误暗示 */
export function suggestedStageCount(targetType: string, totalDays: number, subjects: string[] = []): number {
  const archetypes = stageArchetypesForGoal(targetType, totalDays, subjects)
  return Math.min(archetypes.length, Math.max(3, Math.ceil(totalDays / 120)))
}