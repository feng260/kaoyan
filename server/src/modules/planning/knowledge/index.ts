import type { ChapterKind, ChapterNode, ExamPack, SubjectPack } from './types'
import { kaoyanPack } from './kaoyan'
import { kaogongPack } from './kaogong'
import { fakaoPack } from './fakao'
import { zhuanshengbenPack } from './zhuanshengben'

export const CHAPTER_KINDS: ChapterKind[] = ['learn', 'practice', 'review']
export const MAX_CHAPTER_TITLE = 32

function findCycle(byChapter: Map<string, ChapterNode>): string | null {
  const state = new Map<string, 1 | 2>()
  const visit = (chapter: string, trail: string[]): string | null => {
    const status = state.get(chapter)
    if (status === 1) return [...trail, chapter].join(' → ')
    if (status === 2) return null
    state.set(chapter, 1)
    const prereq = byChapter.get(chapter)?.prereq
    if (prereq) {
      const hit = visit(prereq, [...trail, chapter])
      if (hit) return hit
    }
    state.set(chapter, 2)
    return null
  }
  for (const chapter of byChapter.keys()) {
    const hit = visit(chapter, [])
    if (hit) return hit
  }
  return null
}

/** 单个内容包的结构校验；返回空数组表示通过 */
export function validatePack(pack: ExamPack): string[] {
  const errors: string[] = []
  if (!pack.subjects.length) errors.push(`${pack.targetType}: 没有科目包`)
  for (const subject of pack.subjects) {
    if (!subject.chapters.length) {
      errors.push(`${pack.targetType}/${subject.name}: 没有节点`)
      continue
    }
    const ids = new Set<string>()
    const chapterKinds = new Set<string>()
    for (const node of subject.chapters) {
      if (ids.has(node.id)) errors.push(`重复节点 id ${node.id}`)
      ids.add(node.id)
      if (!Number.isFinite(node.estHours) || node.estHours <= 0) errors.push(`${node.id}: estHours 必须 > 0`)
      if (!node.title || node.title.length > MAX_CHAPTER_TITLE) errors.push(`${node.id}: title 需在 1..32 字`)
      if (!node.chapter) errors.push(`${node.id}: 缺 chapter`)
      if (!CHAPTER_KINDS.includes(node.kind)) errors.push(`${node.id}: 非法 kind ${node.kind}`)
      const key = `${node.chapter}|${node.kind}`
      if (chapterKinds.has(key)) errors.push(`${node.id}: 同一章节同一轮次只能有一个节点`)
      chapterKinds.add(key)
    }
    const byChapter = new Map<string, ChapterNode>()
    for (const node of subject.chapters) {
      if (node.kind === 'learn' && !byChapter.has(node.chapter)) byChapter.set(node.chapter, node)
    }
    for (const node of subject.chapters) {
      if (node.prereq && !subject.chapters.some(item => item.chapter === node.prereq)) {
        errors.push(`${node.id}: prereq ${node.prereq} 不存在`)
      }
    }
    const cycle = findCycle(byChapter)
    if (cycle) errors.push(`章节先修成环: ${cycle}`)
  }
  return errors
}

function loadPacks(packs: ExamPack[]): ExamPack[] {
  const valid: ExamPack[] = []
  for (const pack of packs) {
    const errors = validatePack(pack)
    if (errors.length) {
      console.warn(`[planning] 内容包 ${pack.targetType} v${pack.version} 校验失败，已跳过: ${errors.slice(0, 8).join('; ')}`)
      continue
    }
    valid.push(pack)
  }
  return valid
}

const PACKS = loadPacks([kaoyanPack, kaogongPack, fakaoPack, zhuanshengbenPack])

export function registeredPacks(): ExamPack[] {
  return [...PACKS]
}

export function packForTarget(targetType: string): ExamPack | null {
  return PACKS.find(pack => pack.targetType === targetType) ?? null
}

const canon = (value: string) => value.replace(/\s+/g, '').toLowerCase()

/** 科目名 → 科目包：精确别名优先，其次互相包含取最长命中（与 playbookForSubject 同规则） */
export function subjectPackFor(targetType: string, subjectName: string): SubjectPack | null {
  const pack = packForTarget(targetType)
  if (!pack) return null
  const key = canon(subjectName)
  if (!key) return null
  const exact = pack.subjects.find(subject => canon(subject.name) === key
    || subject.aliases.some(alias => canon(alias) === key))
  if (exact) return exact
  const hits = pack.subjects.filter(subject => [subject.name, ...subject.aliases].some(name => {
    const alias = canon(name)
    return alias.length > 0 && (key.includes(alias) || alias.includes(key))
  }))
  if (hits.length === 0) return null
  return hits.sort((a, b) => b.name.length - a.name.length)[0]
}

/** 章节先后：learn 节点的 prereq 拓扑序；同层按声明顺序，结果唯一 */
export function orderedChapterIds(pack: SubjectPack): string[] {
  const declared: string[] = []
  for (const node of pack.chapters) if (!declared.includes(node.chapter)) declared.push(node.chapter)
  const prereqOf = new Map<string, string>()
  for (const node of pack.chapters) {
    if (node.kind === 'learn' && node.prereq && !prereqOf.has(node.chapter)) prereqOf.set(node.chapter, node.prereq)
  }
  const emitted = new Set<string>()
  const order: string[] = []
  let progressed = true
  while (order.length < declared.length && progressed) {
    progressed = false
    for (const chapter of declared) {
      if (emitted.has(chapter)) continue
      const prereq = prereqOf.get(chapter)
      if (prereq && !emitted.has(prereq)) continue
      order.push(chapter)
      emitted.add(chapter)
      progressed = true
      // 稳定拓扑序：每轮只发出一个节点并从声明头重新扫描，
      // 保证除 prereq 强制的后移外尽量保持声明顺序（brief 测试期望 m.a, m.b, m.papers）
      break
    }
  }
  for (const chapter of declared) if (!emitted.has(chapter)) order.push(chapter)
  return order
}

/** 章节标题：learn 节点名优先，其次该章节任一节点名 */
export function chapterTitleOf(pack: SubjectPack, chapterId: string): string {
  const learn = pack.chapters.find(node => node.chapter === chapterId && node.kind === 'learn')
  return learn?.title ?? pack.chapters.find(node => node.chapter === chapterId)?.title ?? chapterId
}

/** 口径确认页的章节选项：只有带 learn 节点的章节才能被勾成「已掌握」，其余章节勾了也不影响排期 */
export function packChapterOptions(pack: SubjectPack): Array<{ id: string; title: string }> {
  return orderedChapterIds(pack)
    .filter(id => pack.chapters.some(node => node.chapter === id && node.kind === 'learn'))
    .map(id => ({ id, title: chapterTitleOf(pack, id) }))
}

export function nodeOf(pack: SubjectPack, chapterId: string, kind: ChapterKind): ChapterNode | null {
  return pack.chapters.find(node => node.chapter === chapterId && node.kind === kind) ?? null
}