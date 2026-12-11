import test from 'node:test'
import assert from 'node:assert/strict'
import { addDays } from './schemas'
import { ensureStageCoverage, splitStagesAtCheckpoint } from './aiGenerator'

const isoOf = (d: Date) => d.toISOString().slice(0, 10)

const stage = (name: string, start: string, end: string) => ({
  name, startDate: start, endDate: end, strategy: '', milestones: [] as string[], weeklySlots: [],
})

const twoStages = () => [
  stage('基础强化合并期', '2026-12-11', '2027-04-10'),
  stage('真题冲刺收官期', '2027-04-11', '2027-06-08'),
]

test('ensureStageCoverage: 长周期只有两段时补成三段，保证三相位都有落点', () => {
  const today = new Date('2026-12-11T00:00:00.000Z')
  const out = ensureStageCoverage(twoStages(), '考研', today, addDays(today, 180))
  assert.equal(out.length, 3)
  assert.ok(out.every(item => item.weeklySlots.length === 0))
  assert.ok(out.every(item => item.name && item.strategy && (item.milestones ?? []).length > 0))
})

test('ensureStageCoverage: 短周期两段或已满三段时保持原样', () => {
  const today = new Date('2026-12-11T00:00:00.000Z')
  assert.equal(ensureStageCoverage(twoStages(), '考研', today, addDays(today, 60)).length, 2)
  const three = [...twoStages(), stage('补段', '2027-06-09', '2027-06-10')]
  assert.equal(ensureStageCoverage(three, '考研', today, addDays(today, 180)).length, 3)
})

test('splitStagesAtCheckpoint: 客观题日成为阶段边界,之后一段改为主观冲刺期', () => {
  const checkpoint = '2027-05-10'
  const ranges = splitStagesAtCheckpoint([
    { name: '客观冲刺', startDate: new Date('2027-04-01T00:00:00.000Z'), endDate: new Date('2027-05-31T00:00:00.000Z'), sortOrder: 0 },
    { name: '真题收官', startDate: new Date('2027-06-01T00:00:00.000Z'), endDate: new Date('2027-07-10T00:00:00.000Z'), sortOrder: 1 },
  ], checkpoint)

  assert.equal(ranges.length, 3)
  // 客观题日必须是第一段的结束日(当天不排任务的口径由编译器保证)
  assert.equal(isoOf(ranges[0].endDate), checkpoint)
  assert.equal(ranges[0].name, '客观冲刺')
  // 拆出来的后一段从客观题次日开始,名称与主线换成主观冲刺
  assert.equal(isoOf(ranges[1].startDate), '2027-05-11')
  assert.equal(isoOf(ranges[1].endDate), '2027-05-31')
  assert.equal(ranges[1].name, '主观冲刺期')
  assert.ok(ranges[1].strategy && ranges[1].strategy.includes('主观题'), ranges[1].strategy)
  // 不跨 checkpoint 的阶段原样保留,顺序重新编号
  assert.equal(ranges[2].name, '真题收官')
  assert.deepEqual(ranges.map(item => item.sortOrder), [0, 1, 2])
})

test('splitStagesAtCheckpoint: checkpoint 恰在阶段终点或不在任何阶段内时不拆分', () => {
  const ranges = [
    { name: '基础', startDate: new Date('2027-04-01T00:00:00.000Z'), endDate: new Date('2027-05-10T00:00:00.000Z'), sortOrder: 0 },
    { name: '冲刺', startDate: new Date('2027-05-11T00:00:00.000Z'), endDate: new Date('2027-07-01T00:00:00.000Z'), sortOrder: 1 },
  ]
  assert.deepEqual(splitStagesAtCheckpoint(ranges, '2027-05-10'), ranges)
  assert.deepEqual(splitStagesAtCheckpoint(ranges, '2027-07-15'), ranges)
})