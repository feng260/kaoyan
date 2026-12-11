import test from 'node:test'
import assert from 'node:assert/strict'
import { goalProfileFor, phaseFactorFor } from './goalProfiles'

test('goalProfileFor: 目标类型按别名匹配，未知类型返回 null', () => {
  assert.equal(goalProfileFor('考研')?.id, 'kaoyan')
  assert.equal(goalProfileFor('省考')?.id, 'kaogong')
  assert.equal(goalProfileFor('公务员')?.id, 'kaogong')
  assert.equal(goalProfileFor('法考'), null)
  assert.equal(goalProfileFor(''), null)
})

test('phaseFactorFor: 政治冲刺上浮、数学冲刺回落，阶段内可归一', () => {
  const kaoyan = goalProfileFor('考研')
  assert.ok(phaseFactorFor(kaoyan, '数学一', 'sprint') < 1)
  assert.ok(phaseFactorFor(kaoyan, '政治', 'sprint') > 1)
  assert.equal(phaseFactorFor(kaoyan, '英语一', 'sprint'), 1)
  // 自命题专业课走 generic 曲线
  assert.ok(phaseFactorFor(kaoyan, '信号与系统', 'foundation') > 1)
})

test('phaseFactorFor: 考公行测/申论分开配置，申论冲刺上浮最大', () => {
  const kaogong = goalProfileFor('考公')
  const shenlun = phaseFactorFor(kaogong, '申论', 'sprint')
  const xingce = phaseFactorFor(kaogong, '行政职业能力测验', 'sprint')
  assert.ok(shenlun > xingce)
  assert.ok(phaseFactorFor(kaogong, '申论', 'foundation') < 1)
  assert.equal(phaseFactorFor(kaogong, '面试', 'sprint'), 1)
})