export type ChapterKind = 'learn' | 'practice' | 'review'

/**
 * 一个节点 = 一个章节在某一轮（学 / 练 / 复习）的安排。
 * 同一章节的第二轮不是把同一个节点再排一遍，而是另一个节点，两者共用 chapter。
 */
export type ChapterNode = {
  /** 稳定 id：章节 + 轮次，如 'math.limit.learn'；同一考试类型内唯一 */
  id: string
  /** 所属章节 id，如 'math.limit'；口径「已掌握章节」勾选的就是它 */
  chapter: string
  /** 本轮专题名，≤ 32 字，如 '极限计算专题' */
  title: string
  /** 本轮预估学时（权重，不是承诺值） */
  estHours: number
  kind: ChapterKind
  /** 先修章节 id；只在 learn 轮节点上声明 */
  prereq?: string
}

export type SubjectPack = {
  name: string
  /** 科目名对齐用别名，规则与 playbookForSubject 一致 */
  aliases: string[]
  chapters: ChapterNode[]
  resources: Array<{ category: '教材' | '课程' | '习题' | '真题' | '工具'; use: string }>
}

export type ExamPack = {
  targetType: '考研' | '专升本' | '考公' | '法考' | '其他'
  version: number
  subjects: SubjectPack[]
}