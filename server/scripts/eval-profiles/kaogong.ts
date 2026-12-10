// server/scripts/eval-profiles/kaogong.ts
import type { EvalFixture } from './types'

/** 在职:工作日晚上 2 小时 + 周末白天 */
const availability = [
  ...[1, 2, 3, 4, 5].map(weekday => ({ weekday, windows: [{ start: '20:00', end: '22:00' }] })),
  ...[6, 7].map(weekday => ({ weekday, windows: [{ start: '09:00', end: '12:00' }, { start: '14:00', end: '17:00' }] })),
]

export const kaogongFixtures: EvalFixture[] = [
  {
    name: '考公-60-省考冲刺',
    horizonDays: 60,
    targetType: '考公',
    foundation: '一般',
    weakSubjects: ['申论'],
    studyWindows: ['晚上', '上午', '下午'],
    subjects: [
      { name: '行测', progress: '基础课过完', scope: '五大模块', remainingMinutes: 4500, milestone: '行测套卷 10 套', milestoneBeforeDays: 20, milestoneRatio: 0.5, estimated: false },
      { name: '申论', progress: '未开始', scope: '五种题型', remainingMinutes: 2500, milestone: '五种题型各写 2 篇', milestoneBeforeDays: 20, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [{ weekday: 6, start: '12:00', end: '14:00', label: '午休' }],
  },
  {
    name: '考公-90-联考',
    horizonDays: 90,
    targetType: '考公',
    foundation: '一般',
    weakSubjects: ['行测'],
    studyWindows: ['晚上', '上午', '下午'],
    subjects: [
      { name: '行测', progress: '言语与判断过完', scope: '五大模块', remainingMinutes: 6000, milestone: '模块专项全部过完', milestoneBeforeDays: 30, milestoneRatio: 0.5, estimated: false },
      { name: '申论', progress: '看过网课', scope: '五种题型', remainingMinutes: 3000, milestone: '大作文成稿 6 篇', milestoneBeforeDays: 30, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [],
  },
  {
    name: '考公-180-国考',
    horizonDays: 180,
    targetType: '考公',
    foundation: '零基础',
    weakSubjects: ['申论'],
    studyWindows: ['晚上', '上午', '下午'],
    subjects: [
      { name: '行测', progress: '未开始', scope: '五大模块', remainingMinutes: 9000, milestone: '五大模块基础过完', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
      { name: '申论', progress: '未开始', scope: '五种题型', remainingMinutes: 5000, milestone: '五种题型方法课过完', milestoneBeforeDays: 60, milestoneRatio: 0.5, estimated: false },
    ],
    availability: [...availability],
    fixedCommitments: [{ weekday: 3, start: '20:00', end: '22:00', label: '单位值班', weekParity: 'odd' }],
  },
]