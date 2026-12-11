import type { ChapterNode, ExamPack, SubjectPack } from './types'

const learn = (chapter: string, title: string, estHours: number, prereq?: string): ChapterNode =>
  ({ id: `${chapter}.learn`, chapter, title, estHours, kind: 'learn', ...(prereq ? { prereq } : {}) })
const practice = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.practice`, chapter, title, estHours, kind: 'practice' })
const review = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.review`, chapter, title, estHours, kind: 'review' })

const RESOURCES: SubjectPack['resources'] = [
  { category: '教材', use: '按本省大纲章节精读，标注不熟章节' },
  { category: '真题', use: '近 5 年真题按题型、按年份各刷一遍' },
  { category: '习题', use: '章节配套练习，错题每周回炉' },
  { category: '工具', use: '错题本与公式/模板手册' },
]

const english: SubjectPack = {
  name: '英语',
  aliases: ['英语', '专升本英语'],
  chapters: [
    learn('zsb.eng.words', '核心词汇与短语', 20),
    learn('zsb.eng.grammar', '语法与长难句', 12),
    learn('zsb.eng.read', '阅读理解', 14, 'zsb.eng.grammar'),
    learn('zsb.eng.write', '写作与翻译', 8),
    practice('zsb.eng.read', '英语真题题型专项', 10),
    review('zsb.eng.words', '高频词与作文模板', 6),
  ],
  resources: RESOURCES,
}

const politics: SubjectPack = {
  name: '政治',
  aliases: ['政治', '专升本政治'],
  chapters: [
    learn('zsb.pol.mayuan', '马克思主义基本原理', 10),
    learn('zsb.pol.mao', '毛泽东思想和中国特色社会主义', 10),
    learn('zsb.pol.history', '中国近现代史纲要', 8),
    learn('zsb.pol.ethics', '思想道德与法治', 6),
    practice('zsb.pol.mayuan', '政治选择题专项', 8),
    review('zsb.pol.mayuan', '高频考点背诵', 8),
  ],
  resources: RESOURCES,
}

const chinese: SubjectPack = {
  name: '大学语文',
  aliases: ['大学语文', '语文', '专升本语文'],
  chapters: [
    learn('zsb.chn.wenyan', '文言文阅读', 10),
    learn('zsb.chn.read', '现代文阅读', 10),
    learn('zsb.chn.gongwen', '应用文写作', 6),
    learn('zsb.chn.write', '议论文写作', 10),
    practice('zsb.chn.read', '语文真题专项', 8),
    review('zsb.chn.wenyan', '名句默写与答题模板', 6),
  ],
  resources: RESOURCES,
}

const math: SubjectPack = {
  name: '高等数学',
  aliases: ['高等数学', '高数', '数学', '专升本数学'],
  chapters: [
    learn('zsb.math.limit', '函数与极限', 8),
    learn('zsb.math.diff', '导数与微分', 10, 'zsb.math.limit'),
    learn('zsb.math.integral', '积分及其应用', 12, 'zsb.math.diff'),
    learn('zsb.math.ode', '微分方程', 6, 'zsb.math.integral'),
    practice('zsb.math.diff', '高数计算题专项', 8),
    review('zsb.math.limit', '公式默写与错题回炉', 6),
  ],
  resources: RESOURCES,
}

export const zhuanshengbenPack: ExamPack = {
  targetType: '专升本',
  version: 1,
  subjects: [english, politics, chinese, math],
}