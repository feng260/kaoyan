import { playbookForSubject, type PlaybookPhase } from './playbooks'

/**
 * GoalProfile —— 目标类型的「阶段配比曲线 + 复习节奏」。
 *
 * 公开备考经验里有一个跨考试类型的共同点：冲刺期应当向真题套卷/背诵/薄弱科倾斜，
 * 基础期向理解与计算类科目倾斜；但预算总额不变。此前三阶段共用同一份预算份额，
 * 评审会把「冲刺期套卷/政治不足」当成硬伤，排课器也无法表达这种倾斜。
 *
 * 这一层只负责「同一科目在不同阶段的相对权重」：`subjectMixFor` 把基础权重
 * 乘以阶段因子后再按阶段归一化。科目总量仍以考生确认的剩余分钟为上限，
 * 阶段倾斜不能突破总预算。
 *
 * `resolveGoalProfile` 还支持「其他」类型的目标：产品只提供 考研/专升本/考公/法考/其他
 * 五个入口，教资、CPA、雅思、四六级等目标会落在「其他」，这里按科目签名识别。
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

/** 确定性复习节奏：每周错题回炉、每四周一次模考、阶段末闭卷自测 */
export type ReviewCadence = {
  weeklyReview: boolean
  monthlyMock: boolean
  stageSelfTest: boolean
}

export type GoalProfile = {
  id: string
  /** 匹配 ProfileInput.targetType（含常见写法） */
  targetTypes: string[]
  family: GoalFamily
  rules: PhaseFactorRule[]
  cadence: ReviewCadence
}

const canon = (value: string) => value.replace(/\s+/g, '').toLowerCase()

const FOUNDATION_HEAVY: PhaseMixCurve = { foundation: 1.08, strengthen: 1.1, sprint: 0.86 }
const STEADY: PhaseMixCurve = { foundation: 1, strengthen: 1, sprint: 1 }
const MEMORY_SPRINT: PhaseMixCurve = { foundation: 0.85, strengthen: 1, sprint: 1.25 }
const PRACTICE_SPRINT: PhaseMixCurve = { foundation: 0.95, strengthen: 1.1, sprint: 1.05 }
const OUTPUT_SPRINT: PhaseMixCurve = { foundation: 0.9, strengthen: 1, sprint: 1.2 }

const ALL_CADENCE: ReviewCadence = { weeklyReview: true, monthlyMock: true, stageSelfTest: true }

const PROFILES: GoalProfile[] = [
  {
    id: 'kaoyan',
    targetTypes: ['考研'],
    family: 'exam-knowledge',
    cadence: ALL_CADENCE,
    rules: [
      // 数学：基础/强化偏重，冲刺让位给套卷与背诵
      { playbookId: 'math', curve: { foundation: 1.08, strengthen: 1.12, sprint: 0.82 } },
      // 英语：全阶段稳定（词汇贯穿，冲刺略做套卷）
      { playbookId: 'english', curve: STEADY },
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
    cadence: ALL_CADENCE,
    rules: [
      // 行测：基础打模块方法，强化专项刷题，冲刺全真模考
      { aliases: ['行测', '行政职业能力测验', '行政职业能力测试', '职业能力倾向测验', '职测'], curve: PRACTICE_SPRINT },
      // 申论：冲刺期必须把时间让给成篇写作与真题
      { aliases: ['申论'], curve: { foundation: 0.7, strengthen: 1, sprint: 1.5 } },
      // 事业编公基：记忆与刷题并重，冲刺略上浮
      { aliases: ['公基', '公共基础知识', '综合知识'], curve: MEMORY_SPRINT },
    ],
  },
  {
    id: 'fakao',
    targetTypes: ['法考', '法律职业资格', '司法考试'],
    family: 'exam-knowledge',
    cadence: ALL_CADENCE,
    rules: [
      // 理解型大法：民法/刑法基础更重
      { aliases: ['民法', '刑法'], curve: FOUNDATION_HEAVY },
      // 程序法与商经：理解与刷题并重
      { aliases: ['行政法', '刑诉', '民诉', '商经法', '商经知'], curve: { foundation: 1, strengthen: 1.1, sprint: 0.95 } },
      // 理论法/三国法：记忆为主，冲刺上浮
      { aliases: ['理论法', '三国法'], curve: MEMORY_SPRINT },
      { playbookId: 'generic', curve: { foundation: 1, strengthen: 1.05, sprint: 1 } },
    ],
  },
  {
    id: 'zhuanshengben',
    targetTypes: ['专升本', '专插本', '专转本'],
    family: 'exam-knowledge',
    cadence: ALL_CADENCE,
    rules: [
      { aliases: ['英语'], curve: STEADY },
      { aliases: ['政治'], curve: MEMORY_SPRINT },
      { aliases: ['大学语文', '语文'], curve: STEADY },
      { aliases: ['高等数学', '数学', '高数'], curve: FOUNDATION_HEAVY },
      { playbookId: 'generic', curve: { foundation: 1.05, strengthen: 1.05, sprint: 0.92 } },
    ],
  },
  {
    id: 'jiaozi',
    targetTypes: ['教资', '教师资格', '教师资格证', '教资笔试'],
    family: 'exam-memory',
    cadence: ALL_CADENCE,
    rules: [
      { aliases: ['综合素质'], curve: STEADY },
      // 教育知识与能力：理解+记忆，冲刺背诵上浮
      { aliases: ['教育知识与能力', '教育教学知识与能力', '教育知识'], curve: MEMORY_SPRINT },
      { aliases: ['学科知识', '学科知识与教学能力'], curve: OUTPUT_SPRINT },
      { playbookId: 'generic', curve: STEADY },
    ],
  },
  {
    id: 'cpa',
    targetTypes: ['CPA', '注册会计师', '注会', '中级会计', '中级职称', '税务师'],
    family: 'certificate',
    cadence: ALL_CADENCE,
    rules: [
      // 会计是地基，基础与强化最重
      { aliases: ['会计'], curve: { foundation: 1.15, strengthen: 1.1, sprint: 0.8 } },
      { aliases: ['审计'], curve: { foundation: 1.1, strengthen: 1.1, sprint: 0.85 } },
      { aliases: ['财务成本管理', '财管'], curve: { foundation: 1.1, strengthen: 1.1, sprint: 0.85 } },
      { aliases: ['税法'], curve: MEMORY_SPRINT },
      { aliases: ['经济法'], curve: { foundation: 0.85, strengthen: 1, sprint: 1.25 } },
      { aliases: ['公司战略', '战略'], curve: { foundation: 0.8, strengthen: 1, sprint: 1.3 } },
      { playbookId: 'generic', curve: { foundation: 1, strengthen: 1.05, sprint: 0.95 } },
    ],
  },
  {
    id: 'ielts',
    targetTypes: ['雅思', 'IELTS', '托福', 'TOEFL'],
    family: 'language',
    cadence: ALL_CADENCE,
    rules: [
      // 输入项：基础与刷题期更重，冲刺保持手感
      { aliases: ['听力', '阅读'], curve: { foundation: 1.1, strengthen: 1.05, sprint: 0.9 } },
      // 输出项：冲刺期成稿与口语模拟上浮
      { aliases: ['写作', '口语'], curve: OUTPUT_SPRINT },
      { aliases: ['词汇', '单词'], curve: { foundation: 1.2, strengthen: 0.95, sprint: 0.8 } },
      { playbookId: 'generic', curve: STEADY },
    ],
  },
  {
    id: 'cet',
    targetTypes: ['四六级', '四级', '六级', 'CET4', 'CET6', '英语四六级'],
    family: 'language',
    cadence: ALL_CADENCE,
    rules: [
      { aliases: ['听力'], curve: { foundation: 1.05, strengthen: 1.05, sprint: 0.95 } },
      { aliases: ['阅读'], curve: { foundation: 1.1, strengthen: 1.05, sprint: 0.9 } },
      { aliases: ['写作', '翻译'], curve: { foundation: 0.85, strengthen: 1, sprint: 1.25 } },
      { aliases: ['四级', '六级', 'CET4', 'CET6'], curve: STEADY },
      { playbookId: 'generic', curve: STEADY },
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

/**
 * 解析目标 profile：先按 targetType 精确/包含匹配；「其他」等没有直接类型时，
 * 按科目签名识别（教资/CPA/雅思/四六级/法考）。
 */
export function resolveGoalProfile(targetType: string, subjects: string[] = []): GoalProfile | null {
  const direct = goalProfileFor(targetType)
  if (direct) return direct
  const keys = subjects.map(canon)
  const count = (aliases: string[]) => aliases.filter(alias => {
    const value = canon(alias)
    return keys.some(key => key === value || key.includes(value))
  }).length
  const has = (...aliases: string[]) => count(aliases) > 0
  const byId = (id: string) => PROFILES.find(profile => profile.id === id) ?? null
  if (count(['综合素质', '教育知识与能力', '教育教学知识与能力', '教育知识']) >= 1) return byId('jiaozi')
  if (count(['会计', '审计', '财务成本管理', '财管', '税法', '经济法', '公司战略', '战略']) >= 2) return byId('cpa')
  if (has('雅思', 'IELTS') || has('托福', 'TOEFL')) return byId('ielts')
  if (count(['四级', '六级', 'CET4', 'CET6', '英语四级', '英语六级']) >= 1) return byId('cet')
  // 纯模块名：有「翻译」按四六级，没有按雅思（听力/阅读/写作/口语）
  if (!has('翻译') && count(['听力', '阅读', '写作', '口语']) >= 3) return byId('ielts')
  if (has('翻译') && count(['听力', '阅读', '写作', '翻译']) >= 3) return byId('cet')
  if (count(['民法', '刑法', '行政法', '理论法', '商经法', '三国法', '刑诉', '民诉']) >= 3) return byId('fakao')
  return null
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