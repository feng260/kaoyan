import test from 'node:test'
import assert from 'node:assert/strict'
import { addDays } from './schemas'
import { ensureStageCoverage } from './aiGenerator'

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