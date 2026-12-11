import test from 'node:test'
import assert from 'node:assert/strict'
import { stageArchetypesForGoal, suggestedStageCount } from './goalStages'

test('stageArchetypesForGoal: 各目标类型给出对应阶段比例', () => {
  const kaogong = stageArchetypesForGoal('考公', 180, ['行测', '申论'])
  assert.equal(kaogong.length, 4)
  assert.ok(kaogong[0].name.includes('基础'))
  const fakao = stageArchetypesForGoal('法考', 180, ['民法', '刑法'])
  assert.equal(fakao[0].name, '精讲夯实期')
  const ielts = stageArchetypesForGoal('其他', 120, ['听力', '阅读', '写作', '口语'])
  assert.equal(ielts.length, 3)
  assert.ok(ielts[0].name.includes('输入'))
  const zsb = stageArchetypesForGoal('专升本', 150, ['英语', '高等数学'])
  assert.equal(zsb.length, 3)
})

test('stageArchetypesForGoal: 短周期使用压缩阶段，未知目标回退通用三段', () => {
  assert.equal(stageArchetypesForGoal('考公', 90, ['行测', '申论']).length, 3)
  assert.equal(stageArchetypesForGoal('法考', 90, ['民法', '刑法']).length, 3)
  assert.ok(stageArchetypesForGoal('其他', 120, ['面试']).length >= 2)
})

test('suggestedStageCount: 长周期至少建议三段', () => {
  assert.equal(suggestedStageCount('考研', 180, ['数学一', '英语一']), 3)
  assert.ok(suggestedStageCount('考公', 180, ['行测', '申论']) >= 3)
  assert.ok(suggestedStageCount('法考', 300, ['民法', '刑法']) <= 4)
})