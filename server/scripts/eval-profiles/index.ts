// server/scripts/eval-profiles/index.ts
import { fixtureSchema, type EvalFixture } from './types'
import { kaoyanFixtures } from './kaoyan'
import { kaogongFixtures } from './kaogong'
import { subjectPackFor } from '../../src/modules/planning/knowledge/index.ts'

/** 启动即校验：fixture 写错时在 --list 阶段就报错，不要等 40 分钟后模型跑完才炸 */
export const allFixtures: EvalFixture[] = [...kaoyanFixtures, ...kaogongFixtures].map((fixture, index) => {
  const parsed = fixtureSchema.safeParse(fixture)
  if (!parsed.success) {
    throw new Error(`fixture #${index}（${(fixture as { name?: string }).name ?? '未命名'}）不合法: ${parsed.error.issues.map(issue => `${issue.path.join('.')} ${issue.message}`).join('; ')}`)
  }
  // 已掌握章节 id 必须能对上内容包：写错 id 或科目名时，P1 会静默把它当「没勾」，
  // 评测结果就会好看得莫名其妙——宁可启动即炸
  for (const [subjectName, ids] of Object.entries(parsed.data.masteredChapters)) {
    const label = `fixture #${index}（${parsed.data.name}）`
    if (!parsed.data.subjects.some(subject => subject.name === subjectName)) {
      throw new Error(`${label} 的 masteredChapters 引用了不存在的科目「${subjectName}」，subjects 里只有: ${parsed.data.subjects.map(subject => subject.name).join('、')}`)
    }
    const pack = subjectPackFor(parsed.data.targetType, subjectName)
    if (!pack) {
      throw new Error(`${label} 的科目「${subjectName}」在 ${parsed.data.targetType} 内容包里没有匹配项，无法核对已掌握章节`)
    }
    const known = new Set(pack.chapters.map(node => node.chapter))
    for (const id of ids) {
      if (!known.has(id)) {
        throw new Error(`${label} 的科目「${subjectName}」已掌握章节「${id}」不在内容包 ${pack.name} 里`)
      }
    }
  }
  return parsed.data
})