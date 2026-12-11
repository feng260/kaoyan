import test from 'node:test'
import assert from 'node:assert/strict'
import { distributeMinutes, planRoundUnits } from './rounds'
import type { SubjectPack } from './types'

const pack: SubjectPack = {
  name: '测试数学',
  aliases: [],
  chapters: [
    { id: 'm.a.learn', chapter: 'm.a', title: '章节A', estHours: 10, kind: 'learn' },
    { id: 'm.a.practice', chapter: 'm.a', title: 'A专题', estHours: 5, kind: 'practice' },
    { id: 'm.b.learn', chapter: 'm.b', title: '章节B', estHours: 10, kind: 'learn', prereq: 'm.a' },
    { id: 'm.b.practice', chapter: 'm.b', title: 'B专题', estHours: 5, kind: 'practice' },
    { id: 'm.papers.review', chapter: 'm.papers', title: '真题套卷', estHours: 5, kind: 'review' },
  ],
  resources: [],
}

const sum = (values: number[]) => values.reduce((acc, value) => acc + value, 0)
const kindMinutes = (units: ReturnType<typeof planRoundUnits>['units'], kind: string) =>
  sum(units.filter(unit => unit.kind === kind).map(unit => unit.minutes))

test('distributeMinutes: 守恒、每项至少 15 分钟或为 0、余数落在权重最大的节点', () => {
  assert.deepEqual(distributeMinutes(100, [1, 0, 3]), [25, 0, 75])
  assert.deepEqual(distributeMinutes(100, [1, 1000]), [15, 85])
  assert.deepEqual(distributeMinutes(20, [1, 1, 1]), [20, 0, 0])
  assert.deepEqual(distributeMinutes(100, [0, 0]), [0, 0])
  assert.deepEqual(distributeMinutes(10, [1, 1]), [0, 0])
})

test('planRoundUnits: 三轮份额守恒；review 按 estHours 占比，learn/practice 按配比', () => {
  const { units } = planRoundUnits(pack, 6000, '一般', false, [])
  assert.equal(sum(units.map(unit => unit.minutes)), 6000)
  assert.equal(kindMinutes(units, 'learn'), 2572)
  assert.equal(kindMinutes(units, 'practice'), 2571)
  assert.equal(kindMinutes(units, 'review'), 857)
  const zero = planRoundUnits(pack, 6000, '零基础', false, []).units
  assert.ok(kindMinutes(zero, 'learn') > kindMinutes(zero, 'practice'))
  const good = planRoundUnits(pack, 6000, '较好', false, []).units
  assert.ok(kindMinutes(good, 'learn') < kindMinutes(good, 'practice'))
  const weak = planRoundUnits(pack, 6000, '一般', true, []).units
  assert.ok(kindMinutes(weak, 'practice') > kindMinutes(weak, 'learn'))
})

test('planRoundUnits: 已掌握章节的 learn 节点降为 30% 权重并标记 mastered', () => {
  const { units } = planRoundUnits(pack, 6000, '一般', false, ['m.b'])
  const learn = units.filter(unit => unit.kind === 'learn')
  const minutesOf = (chapter: string) => sum(learn.filter(unit => unit.chapterIds.includes(chapter)).map(unit => unit.minutes))
  // m.a 因拉伸比 > 2 会被拆成多个子单元，先按章节汇总再比较权重
  assert.equal(learn.filter(unit => unit.chapterIds.includes('m.a')).every(unit => !unit.mastered), true)
  assert.equal(learn.filter(unit => unit.chapterIds.includes('m.b')).every(unit => unit.mastered), true)
  assert.ok(minutesOf('m.b') < minutesOf('m.a') * 0.4, `b=${minutesOf('m.b')} a=${minutesOf('m.a')}`)
  assert.equal(sum(learn.map(unit => unit.minutes)), 2572)
})

test('planRoundUnits: 拉伸比 > 2 拆成带动作后缀的子单元，总量仍守恒', () => {
  const { units, metrics } = planRoundUnits(pack, 30000, '一般', false, [])
  const learn = units.filter(unit => unit.kind === 'learn')
  assert.ok(metrics.stretchSplitUnits >= 2)
  assert.ok(learn.every(unit => unit.title.includes('：')))
  assert.equal(sum(units.map(unit => unit.minutes)), 30000)
})

test('planRoundUnits: 拉伸比 < 0.5 时相邻同轮章节合并成一个多章节单元', () => {
  const { units, metrics } = planRoundUnits(pack, 600, '一般', false, [])
  const learn = units.filter(unit => unit.kind === 'learn')
  assert.equal(learn.length, 1)
  assert.deepEqual(learn[0].chapterIds, ['m.a', 'm.b'])
  assert.equal(learn[0].title, '章节A + 章节B')
  assert.ok(metrics.mergedUnits >= 1)
  assert.equal(sum(units.map(unit => unit.minutes)), 600)
})

test('planRoundUnits: 合并上限 3 章,不再拼出跨越整轮的巨型单元', () => {
  const wide: SubjectPack = {
    name: '宽单元',
    aliases: [],
    chapters: Array.from({ length: 6 }, (_, index) => ({
      id: `w.${index}.learn`, chapter: `w.${index}`, title: `章节${index}`, estHours: 10, kind: 'learn' as const,
    })),
    resources: [],
  }
  const { units } = planRoundUnits(wide, 600, '一般', false, [])
  assert.ok(units.length >= 2, `只产出 ${units.length} 个单元`)
  for (const unit of units) {
    assert.ok(unit.chapterIds.length <= 3, `单元挂了 ${unit.chapterIds.length} 章`)
    assert.ok(unit.chapterIds.length >= 1)
  }
  assert.equal(sum(units.map(unit => unit.minutes)), 600)
})

test('planRoundUnits: 有阶段容量时按容量分配,practice 不再挤占冲刺期', () => {
  const { units } = planRoundUnits(pack, 6000, '一般', false, [], { learn: 4500, practice: 1500, review: 3000 })
  assert.equal(sum(units.map(unit => unit.minutes)), 6000)
  assert.ok(kindMinutes(units, 'practice') <= 1500, `practice=${kindMinutes(units, 'practice')}`)
  assert.ok(kindMinutes(units, 'learn') > 2572, `learn=${kindMinutes(units, 'learn')}`)
  assert.ok(kindMinutes(units, 'review') >= 857)
})