import test from 'node:test'
import assert from 'node:assert/strict'
import { chapterTitleOf, nodeOf, orderedChapterIds, packChapterOptions, packForTarget, subjectPackFor, validatePack } from './index'
import { kaoyanPack } from './kaoyan'
import { kaogongPack } from './kaogong'
import { fakaoPack } from './fakao'
import { zhuanshengbenPack } from './zhuanshengben'
import type { ExamPack, SubjectPack } from './types'

function testPack(): ExamPack {
  return {
    targetType: '考研',
    version: 1,
    subjects: [{
      name: '测试数学',
      aliases: ['数学'],
      resources: [],
      chapters: [
        { id: 'm.b.learn', chapter: 'm.b', title: '章节B', estHours: 10, kind: 'learn', prereq: 'm.a' },
        { id: 'm.a.learn', chapter: 'm.a', title: '章节A', estHours: 10, kind: 'learn' },
        { id: 'm.a.practice', chapter: 'm.a', title: 'A专题', estHours: 5, kind: 'practice' },
        { id: 'm.papers.review', chapter: 'm.papers', title: '真题套卷', estHours: 5, kind: 'review' },
      ],
    }],
  }
}

function subject(pack: ExamPack): SubjectPack {
  return pack.subjects[0]
}

test('validatePack: 合法包零错误；重复 id、同章节同轮、坏 prereq、成环都会报错', () => {
  assert.deepEqual(validatePack(testPack()), [])

  const duplicate = testPack()
  duplicate.subjects[0].chapters.push({ id: 'm.a.learn', chapter: 'm.a', title: '重复', estHours: 1, kind: 'learn' })
  assert.ok(validatePack(duplicate).some(error => error.includes('重复节点 id')))

  const sameKind = testPack()
  sameKind.subjects[0].chapters.push({ id: 'm.a.learn2', chapter: 'm.a', title: '第二轮学', estHours: 1, kind: 'learn' })
  assert.ok(validatePack(sameKind).some(error => error.includes('同一章节同一轮次')))

  const badPrereq = testPack()
  badPrereq.subjects[0].chapters[0].prereq = '不存在'
  assert.ok(validatePack(badPrereq).some(error => error.includes('prereq')))

  const cycle = testPack()
  cycle.subjects[0].chapters[1].prereq = 'm.b'
  assert.ok(validatePack(cycle).some(error => error.includes('成环')))
})

test('orderedChapterIds: 按 prereq 拓扑序，而不是声明顺序', () => {
  assert.deepEqual(orderedChapterIds(subject(testPack())), ['m.a', 'm.b', 'm.papers'])
  // m.papers 只有 review 节点，不能勾「已掌握」，不出现在章节选项里
  assert.deepEqual(packChapterOptions(subject(testPack())), [
    { id: 'm.a', title: '章节A' },
    { id: 'm.b', title: '章节B' },
  ])
  assert.equal(chapterTitleOf(subject(testPack()), 'm.b'), '章节B')
  assert.equal(nodeOf(subject(testPack()), 'm.a', 'practice')?.title, 'A专题')
})

test('考研内容包：结构合法、科目别名命中、数学章节可枚举', () => {
  assert.deepEqual(validatePack(kaoyanPack), [])
  assert.equal(packForTarget('考研')?.targetType, '考研')
  assert.equal(subjectPackFor('考研', '数学二')?.name, '考研数学')
  assert.equal(subjectPackFor('考研', '英语(二)')?.name, '考研英语')
  assert.equal(subjectPackFor('考研', '思想政治')?.name, '考研政治')
  assert.equal(subjectPackFor('考研', '计算机统考')?.name, '计算机 408')
  assert.equal(subjectPackFor('考研', '教育学'), null)
  const math = subjectPackFor('考研', '数学一')
  assert.ok(math)
  // 13 个学轮章节（practice/review 独占章节不可勾「已掌握」）
  assert.equal(packChapterOptions(math).length, 13)
  const chapters = packChapterOptions(math).map(option => option.id)
  assert.ok(chapters.indexOf('math.limit') < chapters.indexOf('math.diff'), '极限应先于微分学')
})

test('考公内容包：结构合法、行测/申论别名命中', () => {
  assert.deepEqual(validatePack(kaogongPack), [])
  assert.equal(packForTarget('考公')?.targetType, '考公')
  assert.equal(subjectPackFor('考公', '行政职业能力测验')?.name, '行测')
  assert.equal(subjectPackFor('考公', '申论写作')?.name, '申论')
  assert.equal(subjectPackFor('考公', '数学一'), null)
})

test('法考内容包：八科结构合法、预设科目别名命中', () => {
  assert.deepEqual(validatePack(fakaoPack), [])
  assert.equal(packForTarget('法考')?.targetType, '法考')
  assert.equal(subjectPackFor('法考', '民法')?.name, '民法')
  assert.equal(subjectPackFor('法考', '商经知')?.name, '商经法')
  assert.equal(subjectPackFor('法考', '刑诉')?.name, '刑诉')
  assert.equal(subjectPackFor('法考', '高数'), null)
})

test('专升本内容包：公共课结构合法、预设科目别名命中', () => {
  assert.deepEqual(validatePack(zhuanshengbenPack), [])
  assert.equal(packForTarget('专升本')?.targetType, '专升本')
  assert.equal(subjectPackFor('专升本', '英语')?.name, '英语')
  assert.equal(subjectPackFor('专升本', '高数')?.name, '高等数学')
  assert.equal(subjectPackFor('专升本', '申论'), null)
})