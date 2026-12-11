import test from 'node:test'
import assert from 'node:assert/strict'
import { buildUserPrompt, normalizeWeekVariants, type StageRefineInput } from './refineStage'
import { normalizeBrief } from './document'

const SUBJECTS = ['申论', '行测']

test('keeps valid tasks and clamps minutes into the sane range', () => {
  const variants = normalizeWeekVariants({
    weeks: [[
      { weekday: 1, subject: '申论', title: '归纳概括:审题与要点定位方法笔记', minutes: 45 },
      { weekday: 2, subject: '行测', title: '资料分析限时训练:20 题对 15 题', minutes: 200 },
      { weekday: 3, subject: '申论', title: '大作文成篇写作练习', minutes: 5 },
      { weekday: 4, subject: '申论', title: '错题回顾', minutes: Number.NaN },
    ]],
  }, SUBJECTS)
  assert.equal(variants.length, 1)
  const week = variants[0]
  assert.deepEqual(week.map(task => task.minutes), [45, 120, 15, 45])
  assert.equal(week[1].title, '资料分析限时训练:20 题对 15 题')
})

test('drops tasks with bad weekday, unconfirmed subject or empty title', () => {
  const variants = normalizeWeekVariants({
    weeks: [[
      { weekday: 0, subject: '申论', title: '周日不存在' },
      { weekday: 8, subject: '申论', title: '周九也不存在' },
      { weekday: 1, subject: '面试培训', title: '未确认科目' },
      { weekday: 1, subject: '申论', title: '   ' },
      { weekday: 1, subject: '申论', title: '合法任务' },
      { weekday: 1, subject: '行测', title: '另一个合法任务' },
    ]],
  }, SUBJECTS)
  assert.equal(variants.length, 1)
  assert.deepEqual(variants[0].map(task => task.title), ['合法任务', '另一个合法任务'])
})

test('truncates long titles to 64 chars and keeps at most 8 non-empty variants', () => {
  const longTitle = '标'.repeat(70)
  const weeks = Array.from({ length: 11 }, (_, index) => [
    { weekday: 1, subject: '申论', title: `#${index}-${longTitle}`, minutes: 45 },
  ])
  const variants = normalizeWeekVariants({ weeks }, SUBJECTS)
  assert.equal(variants.length, 8)
  assert.equal(variants[0][0].title.length, 64)
  assert.ok(variants[0][0].title.startsWith('#0-'))
  assert.ok(variants[7][0].title.startsWith('#7-'))
})

test('returns an empty array when nothing survives so the caller degrades to templates', () => {
  assert.deepEqual(normalizeWeekVariants({ weeks: [[{ weekday: 1, subject: '申论', title: '' }]] }, SUBJECTS), [])
  assert.deepEqual(normalizeWeekVariants(null, SUBJECTS), [])
  assert.deepEqual(normalizeWeekVariants({ weeks: '不是数组' }, SUBJECTS), [])
})

function blockInput(): StageRefineInput {
  return {
    stage: { name: '筑基期', startDate: new Date('2026-01-05T00:00:00.000Z'), endDate: new Date('2026-01-18T00:00:00.000Z'), sortOrder: 0 },
    brief: normalizeBrief(null),
    confirmedSubjects: ['数学'],
    weakSubjects: [],
    targetType: '考研',
    phase: 'foundation',
    blockWeeks: [
      {
        startDate: '2026-01-05', endDate: '2026-01-11', targetMinutes: 1500,
        units: [
          { subject: '数学', chapterIds: ['math.limit'], chapterTitles: ['极限与连续'], title: '极限与连续', kind: 'learn', mastered: false, minutes: 800 },
          { subject: '数学', chapterIds: ['math.diff'], chapterTitles: ['一元函数微分学'], title: '一元函数微分学', kind: 'learn', mastered: true, minutes: 400 },
        ],
      },
      { startDate: '2026-01-12', endDate: '2026-01-18', targetMinutes: 1500, units: [] },
    ],
  }
}

test('block 模式 prompt: 逐周清单、chapter 约束、不再注入 playbook 知识点序列', () => {
  const prompt = buildUserPrompt(blockInput())
  assert.ok(prompt.includes('第 1 周'))
  assert.ok(prompt.includes('第 2 周'))
  assert.ok(prompt.includes('[math.limit] 极限与连续（学，约 800 分钟）'))
  assert.ok(prompt.includes('[math.diff] 一元函数微分学（学，已掌握，只排回顾，约 400 分钟）'))
  assert.ok(prompt.includes('"chapter"'))
  assert.ok(prompt.includes('2 个周变体'))
  assert.ok(!prompt.includes('知识点推进顺序'))
  // 块模式下区间描述的是本块(不是整个阶段),不能再出现"按周循环使用"的整阶段措辞
  assert.ok(!prompt.includes('按周循环使用'))
  assert.ok(prompt.includes('2026-01-05 ~ 2026-01-18'))
})

test('block 模式解析 chapter: 本周有效 → 解析；跨周/未知/漏写 → 认领本周章节', () => {
  const sets = [
    new Map([['数学', new Map([['math.limit', { title: '极限与连续', kind: 'learn' as const, mastered: false }]])]]),
    new Map([['数学', new Map([['math.diff', { title: '一元函数微分学', kind: 'learn' as const, mastered: false }]])]]),
  ]
  const variants = normalizeWeekVariants({
    weeks: [
      [{ weekday: 1, subject: '数学', title: '极限:教材精读', minutes: 45, chapter: 'math.limit' }],
      [
        { weekday: 1, subject: '数学', title: '微分:教材精读', minutes: 45, chapter: 'math.diff' },
        { weekday: 2, subject: '数学', title: '跨周漂移', minutes: 45, chapter: 'math.limit' },
        { weekday: 3, subject: '数学', title: '忘了写章节', minutes: 45 },
      ],
    ],
  }, ['数学'], sets)
  assert.equal(variants[0][0].chapterId, 'math.limit')
  assert.equal(variants[0][0].chapterTitle, '极限与连续')
  assert.equal(variants[0][0].chapterKind, 'learn')
  assert.equal(variants[1][0].chapterId, 'math.diff')
  // 跨周章节被认领回本周章节，rawChapter 保留下来供漂移审计
  assert.equal(variants[1][1].chapterId, 'math.diff')
  assert.equal(variants[1][1].rawChapter, 'math.limit')
  // 漏写章节的任务也要有归属，不能以「无章节」进入编译产物
  assert.equal(variants[1][2].chapterId, 'math.diff')
  assert.equal(variants[1][2].rawChapter, undefined)
})

test('block 模式章节认领: 标题点名的章节优先，其余任务按顺序覆盖未引用章节', () => {
  const sets = [
    new Map([['数学', new Map([
      ['math.limit', { title: '极限与连续', kind: 'learn' as const, mastered: false }],
      ['math.diff', { title: '一元函数微分学', kind: 'learn' as const, mastered: false }],
      ['math.integral', { title: '一元函数积分学', kind: 'learn' as const, mastered: false }],
    ])]]),
  ]
  const variants = normalizeWeekVariants({
    weeks: [[
      { weekday: 1, subject: '数学', title: '极限与连续:教材精读', minutes: 45 },
      { weekday: 2, subject: '数学', title: '一元函数积分学:例题 6 道', minutes: 45 },
      { weekday: 3, subject: '数学', title: '本周错题订正', minutes: 45 },
    ]],
  }, ['数学'], sets)
  assert.equal(variants[0][0].chapterId, 'math.limit')
  assert.equal(variants[0][1].chapterId, 'math.integral')
  // 剩下未覆盖的一元函数微分学认领给没点名的任务
  assert.equal(variants[0][2].chapterId, 'math.diff')
})

test('block 模式：中间周清洗为空时仍占位，变体与周保持 1:1', () => {
  const sets = [
    new Map([['数学', new Map([['math.limit', { title: '极限与连续', kind: 'learn' as const, mastered: false }]])]]),
    new Map([['数学', new Map([['math.diff', { title: '一元函数微分学', kind: 'learn' as const, mastered: false }]])]]),
    new Map([['数学', new Map([['math.integral', { title: '一元函数积分学', kind: 'learn' as const, mastered: false }]])]]),
  ]
  const variants = normalizeWeekVariants({
    weeks: [
      [{ weekday: 1, subject: '数学', title: '第 1 周任务', minutes: 45, chapter: 'math.limit' }],
      [{ weekday: 0, subject: '数学', title: '非法星期会被清洗', minutes: 45, chapter: 'math.diff' }],
      [{ weekday: 1, subject: '数学', title: '第 3 周任务', minutes: 45, chapter: 'math.integral' }],
    ],
  }, ['数学'], sets)
  assert.equal(variants.length, 3)
  assert.deepEqual(variants[1], [])
  assert.equal(variants[2][0].chapterId, 'math.integral')
})
