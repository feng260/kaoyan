import test from 'node:test'
import assert from 'node:assert/strict'
import { goalProfileFor, phaseFactorFor, resolveGoalProfile } from './goalProfiles'

test('goalProfileFor: 目标类型按别名匹配，未知类型返回 null', () => {
  assert.equal(goalProfileFor('考研')?.id, 'kaoyan')
  assert.equal(goalProfileFor('省考')?.id, 'kaogong')
  assert.equal(goalProfileFor('公务员')?.id, 'kaogong')
  assert.equal(goalProfileFor('法考')?.id, 'fakao')
  assert.equal(goalProfileFor('专升本')?.id, 'zhuanshengben')
  assert.equal(goalProfileFor(''), null)
})

test('resolveGoalProfile: 其他类型按科目签名识别教资/CPA/雅思/四六级/法考', () => {
  assert.equal(resolveGoalProfile('其他', ['综合素质', '教育知识与能力'])?.id, 'jiaozi')
  assert.equal(resolveGoalProfile('其他', ['会计', '审计', '税法'])?.id, 'cpa')
  assert.equal(resolveGoalProfile('其他', ['听力', '阅读', '写作', '口语'])?.id, 'ielts')
  assert.equal(resolveGoalProfile('其他', ['听力', '阅读', '写作', '翻译'])?.id, 'cet')
  assert.equal(resolveGoalProfile('其他', ['民法', '刑法', '行政法'])?.id, 'fakao')
  assert.equal(resolveGoalProfile('其他', ['面试']), null)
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

test('phaseFactorFor: 语言/证书类按模块倾斜', () => {
  const ielts = goalProfileFor('雅思')
  assert.ok(phaseFactorFor(ielts, '写作', 'sprint') > 1)
  assert.ok(phaseFactorFor(ielts, '听力', 'foundation') > 1)
  const cpa = goalProfileFor('CPA')
  assert.ok(phaseFactorFor(cpa, '会计', 'foundation') > 1)
  assert.ok(phaseFactorFor(cpa, '战略', 'sprint') > 1)
})