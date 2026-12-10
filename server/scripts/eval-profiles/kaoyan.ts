// server/scripts/eval-profiles/kaoyan.ts
import type { EvalFixture } from './types'

/** 在校生:工作日晚上 3 小时 + 周末上午/下午两个整块 */
const availability = [
  ...[1, 2, 3, 4, 5].map(weekday => ({ weekday, windows: [{ start: '19:00', end: '22:00' }] })),
  ...[6, 7].map(weekday => ({ weekday, windows: [{ start: '08:00', end: '12:00' }, { start: '14:00', end: '17:00' }] })),
]

export const kaoyanFixtures: EvalFixture[] = [
  {
    name: '考研-180-四科',
    horizonDays: 180,
    targetType: '考研',
    foundation: '一般',
    weakSubjects: ['数学一'],
    studyWindows: ['晚上', '上午', '下午'],
    subjects: [
      { name: '数学一', progress: '高数过完一轮', scope: '高数+线代+概率', remainingMinutes: 8000, milestone: '完成一轮强化', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
      { name: '英语一', progress: '单词二刷', scope: '阅读+作文', remainingMinutes: 5000, milestone: '真题阅读一刷完成', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
      { name: '政治', progress: '未开始', scope: '马原+史纲+时政', remainingMinutes: 3500, milestone: '马原与史纲选择题过完', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
      { name: '408', progress: '数据结构过完一半', scope: '四科统考范围', remainingMinutes: 6000, milestone: '四科基础过完一轮', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [],
    // 大一先修过：极限/微分/级数视为已掌握，计划里应呈现为「回顾」且 learn 分钟明显收缩
    masteredChapters: { 数学一: ['math.limit', 'math.diff', 'math.series'] },
  },
  {
    name: '考研-300-四科',
    horizonDays: 300,
    targetType: '考研',
    foundation: '零基础',
    weakSubjects: ['数学一', '408'],
    studyWindows: ['晚上', '上午', '下午'],
    subjects: [
      { name: '数学一', progress: '刚起步', scope: '高数+线代+概率', remainingMinutes: 14000, milestone: '一轮基础完成', milestoneBeforeDays: 120, milestoneRatio: 0.5, estimated: false },
      { name: '英语一', progress: '未开始', scope: '词汇+阅读+作文', remainingMinutes: 8000, milestone: '词汇一轮+真题阅读 10 年', milestoneBeforeDays: 120, milestoneRatio: 0.5, estimated: false },
      { name: '政治', progress: '未开始', scope: '大纲全范围', remainingMinutes: 5000, milestone: '强化课过完一轮', milestoneBeforeDays: 120, milestoneRatio: 0.5, estimated: false },
      { name: '408', progress: '未开始', scope: '四科统考范围', remainingMinutes: 10000, milestone: '四科基础过完一轮', milestoneBeforeDays: 120, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [],
  },
  {
    name: '考研-450-四科',
    horizonDays: 450,
    targetType: '考研',
    foundation: '一般',
    weakSubjects: ['英语一'],
    studyWindows: ['晚上', '上午', '下午'],
    subjects: [
      { name: '数学一', progress: '高数上册过完', scope: '高数+线代+概率', remainingMinutes: 18000, milestone: '一轮基础完成', milestoneBeforeDays: 180, milestoneRatio: 0.45, estimated: false },
      { name: '英语一', progress: '词汇过了一轮', scope: '词汇+阅读+作文', remainingMinutes: 10000, milestone: '真题阅读一刷完成', milestoneBeforeDays: 180, milestoneRatio: 0.45, estimated: false },
      { name: '政治', progress: '未开始', scope: '大纲全范围', remainingMinutes: 6000, milestone: '强化课过完一轮', milestoneBeforeDays: 180, milestoneRatio: 0.45, estimated: false },
      { name: '408', progress: '数据结构过完', scope: '四科统考范围', remainingMinutes: 13000, milestone: '四科基础过完一轮', milestoneBeforeDays: 180, milestoneRatio: 0.45, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [],
  },
]