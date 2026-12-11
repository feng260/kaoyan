import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeBrief } from './document'
import { buildGoalContext } from './goalContext'

test('GoalContext: 法考带 checkpoint、pack 估时与容量', () => {
  const brief = normalizeBrief({
    examSubjects: [{ name: '民法', remainingMinutes: 3000 }, { name: '刑法', remainingMinutes: 2500 }],
    availability: [1, 2, 3, 4, 5].map(weekday => ({ weekday, windows: [{ start: '19:00', end: '22:00' }] }))
      .concat([6, 7].map(weekday => ({ weekday, windows: [{ start: '08:00', end: '12:00' }] }))),
    availabilityConfirmed: true,
  })
  const ctx = buildGoalContext({
    targetType: '法考',
    brief,
    examDate: new Date('2027-06-09T00:00:00.000Z'),
    checkpoint: { date: '2027-05-10', label: '客观题' },
    today: new Date('2026-12-11T00:00:00.000Z'),
  })
  assert.equal(ctx.profile?.id, 'fakao')
  assert.equal(ctx.archetypes.length >= 3, true)
  assert.equal(ctx.subjectBriefs.find(item => item.name === '民法')?.pack?.chapterCount, 5)
  assert.ok((ctx.capacity.weeklyMinutes ?? 0) > 0)
  assert.equal(ctx.exam.checkpointLabel, '客观题')
  assert.equal(ctx.exam.finalDate, '2027-06-09')
  assert.equal(ctx.targetType, '法考')
  assert.ok(ctx.capacity.totalMinutes > 0)
  assert.ok(ctx.budget !== null && ctx.budget.targetMinutes > 0)
  assert.equal(ctx.subjectBriefs.find(item => item.name === '民法')?.estimated, false)
  assert.deepEqual(ctx.subjectBriefs.find(item => item.name === '民法')?.masteredChapters, [])
})

test('GoalContext: checkpoint 当天不计入容量与预算(与生成器 blockedDates 同口径)', () => {
  const brief = normalizeBrief({
    examSubjects: [
      { name: '民法', remainingMinutes: 3000 },
      { name: '刑法', remainingMinutes: 10000, estimated: true },
    ],
    // 每天容量相同,任意 checkpoint 日都应恰好扣掉一天
    availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, windows: [{ start: '19:00', end: '22:00' }] })),
    availabilityConfirmed: true,
  })
  const base = {
    targetType: '法考',
    brief,
    examDate: new Date('2027-01-10T00:00:00.000Z'),
    today: new Date('2026-12-11T00:00:00.000Z'),
  }
  const blocked = buildGoalContext({ ...base, checkpoint: { date: '2026-12-20', label: '客观题' } })
  const plain = buildGoalContext(base)
  // 30 天 × 180 分钟净空闲:封锁 1 天后容量少 180、有效容量少 150
  assert.equal(plain.capacity.totalMinutes - blocked.capacity.totalMinutes, 180)
  // 估算科目按剩余有效容量缩放:预算目标也要跟着扣掉封锁日
  assert.equal(plain.budget!.targetMinutes - blocked.budget!.targetMinutes, 150)
  assert.equal(blocked.exam.checkpointDate, '2026-12-20')
  assert.equal(blocked.exam.checkpointLabel, '客观题')
})

test('GoalContext: 无 pack 目标（其他/面试）返回空 pack 且不抛错', () => {
  const brief = normalizeBrief({
    examSubjects: [{ name: '面试', remainingMinutes: 1200, progress: '刚开始' }],
    availability: [1, 2, 3, 4, 5].map(weekday => ({ weekday, windows: [{ start: '20:00', end: '21:30' }] })),
    availabilityConfirmed: true,
  })
  const ctx = buildGoalContext({
    targetType: '其他',
    brief,
    examDate: new Date('2027-03-01T00:00:00.000Z'),
    today: new Date('2026-12-11T00:00:00.000Z'),
  })
  assert.equal(ctx.targetType, '其他')
  assert.equal(ctx.profile, null)
  assert.equal(ctx.subjectBriefs.length, 1)
  assert.equal(ctx.subjectBriefs[0].pack, null)
  assert.equal(ctx.subjectBriefs[0].name, '面试')
  assert.equal(ctx.subjectBriefs[0].progress, '刚开始')
  assert.equal(ctx.exam.checkpointDate, null)
  assert.equal(ctx.exam.checkpointLabel, null)
  assert.equal(ctx.exam.finalDate, '2027-03-01')
  assert.ok(ctx.archetypes.length >= 3)
  assert.ok(ctx.capacity.totalMinutes > 0)
  assert.ok(ctx.budget !== null)
})