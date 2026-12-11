import { playbookForSubject, type PlaybookPhase } from './playbooks'

/**
 * GoalProfile —— 目标类型的「阶段配比曲线」。
 *
 * 公开备考经验里有一个跨考试类型的共同点：冲刺期应当向真题套卷/背诵/薄弱科倾斜，
 * 基础期向理解与计算类科目倾斜；但预算总额不变。此前三阶段共用同一份预算份额，
 * 评审会把「冲刺期套卷/政治不足」当成硬伤，排课器也无法表达这种倾斜。
 *
 * 这一层只负责「同一科目在不同阶段的相对权重」：`subjectMixFor` 把基础权重
 * 乘以阶段因子后再按阶段归一化。科目总量仍以考生确认的剩余分钟为上限，
 * 阶段倾斜不能突破总预算。
 */

export type GoalFamily =
  | 'exam-knowledge'
  | 'exam-aptitude'
  | 'exam-memory'
  | 'language'
  | 'certificate'
  | 'output-project'

export type PhaseMixCurve = Record<PlaybookPhase, number>

export type PhaseFactorRule = {
  /** 按 playbook 匹配（数学/英语/政治/408…），优先于按科目名匹配 */
  playbookId?: string
  /** 按科目名/别名匹配（考公的行测、申论等没有专属 playbook 的科目） */
  aliases?: string[]
  curve: PhaseMixCurve
}

export type GoalProfile = {
  id: string
  /** 匹配 ProfileInput.targetType（含常见写法） */
  targetTypes: string[]
  family: GoalFamily
  rules: PhaseFactorRule[]
}

const canon = (value: string) => value.replace(/\s+/g, '').toLowerCase()

const PROFILES: GoalProfile[] = [
  {
    id: 'kaoyan',
    targetTypes: ['考研'],
    family: 'exam-knowledge',
    rules: [
      // 数学：基础/强化偏重，冲刺让位给套卷与背诵
      { playbookId: 'math', curve: { foundation: 1.08, strengthen: 1.12, sprint: 0.82 } },
      // 英语：全阶段稳定（词汇贯穿，冲刺略做套卷）
      { playbookId: 'english', curve: { foundation: 1, strengthen: 1, sprint: 1 } },
      // 政治：基础期跟课即可，冲刺期背诵与选择题上浮
      { playbookId: 'politics', curve: { foundation: 0.72, strengthen: 1.02, sprint: 1.35 } },
      // 408/专业课：基础与强化为主，冲刺回归真题与错题
      { playbookId: 'cs408', curve: { foundation: 1.06, strengthen: 1.1, sprint: 0.88 } },
      // 自命题专业课走通用 playbook：同样前重后轻
      { playbookId: 'generic', curve: { foundation: 1.05, strengthen: 1.08, sprint: 0.9 } },
    ],
  },
  {
    id: 'kaogong',
    targetTypes: ['考公', '公务员', '国考', '省考', '事业单位'],
    family: 'exam-aptitude',
    rules: [
      // 行测：基础打模块方法，强化专项刷题，冲刺全真模考
      { aliases: ['行测', '行政职业能力测验', '行政职业能力测试', '职业能力倾向测验', '职测'], curve: { foundation: 0.9, strengthen: 1.15, sprint: 1.05 } },
      // 申论：冲刺期必须把时间让给成篇写作与真题
      { aliases: ['申论'], curve: { foundation: 0.7, strengthen: 1, sprint: 1.5 } },
      // 事业编公基：记忆与刷题并重，冲刺略上浮
      { aliases: ['公基', '公共基础知识', '综合知识'], curve: { foundation: 0.9, strengthen: 1, sprint: 1.2 } },
    ],
  },
]

export function goalProfileFor(targetType: string): GoalProfile | null {
  const key = canon(targetType)
  if (!key) return null
  return PROFILES.find(profile => profile.targetTypes.some(name => {
    const alias = canon(name)
    return alias === key || key.includes(alias)
  })) ?? null
}

/** 某科在某个阶段的权重因子；没有匹配的规则时为 1（保持旧行为） */
export function phaseFactorFor(profile: GoalProfile | null, subjectName: string, phase: PlaybookPhase): number {
  if (!profile) return 1
  const playbookId = playbookForSubject(subjectName).id
  const key = canon(subjectName)
  for (const rule of profile.rules) {
    if (rule.playbookId) {
      if (rule.playbookId === playbookId) return rule.curve[phase]
      continue
    }
    if (rule.aliases?.some(alias => {
      const value = canon(alias)
      return value === key || key.includes(value)
    })) return rule.curve[phase]
  }
  return 1
}