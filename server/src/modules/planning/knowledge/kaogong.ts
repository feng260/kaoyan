import type { ChapterNode, ExamPack, SubjectPack } from './types'

const learn = (chapter: string, title: string, estHours: number, prereq?: string): ChapterNode =>
  ({ id: `${chapter}.learn`, chapter, title, estHours, kind: 'learn', ...(prereq ? { prereq } : {}) })
const practice = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.practice`, chapter, title, estHours, kind: 'practice' })
const review = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.review`, chapter, title, estHours, kind: 'review' })

const xingce: SubjectPack = {
  name: '行测',
  aliases: ['行测', '行政职业能力测验', '行政职业能力测试', '职测'],
  chapters: [
    learn('xc.yanyu1', '言语:片段阅读', 14),
    learn('xc.yanyu2', '言语:逻辑填空', 14, 'xc.yanyu1'),
    learn('xc.shuliang1', '数量:数学运算', 18),
    learn('xc.shuliang2', '数量:数字推理', 6, 'xc.shuliang1'),
    learn('xc.panduan1', '判断:图形推理', 12),
    learn('xc.panduan2', '判断:定义判断', 8),
    learn('xc.panduan3', '判断:类比推理', 6),
    learn('xc.panduan4', '判断:逻辑判断', 16, 'xc.panduan3'),
    learn('xc.ziliao1', '资料:文字资料', 8),
    learn('xc.ziliao2', '资料:表格与综合', 12, 'xc.ziliao1'),
    learn('xc.changshi1', '常识:时政与法律', 10),
    learn('xc.changshi2', '常识:人文与科技', 8),
    learn('xc.changshi3', '常识:经济与管理', 6, 'xc.changshi2'),
    practice('xc.yanyu1', '逻辑填空与片段阅读专项', 12),
    practice('xc.shuliang1', '数学运算专项', 10),
    practice('xc.panduan1', '图形与逻辑专项', 12),
    practice('xc.ziliao1', '速算与综合专项', 10),
    practice('xc.changshi1', '常识真题专项', 6),
    review('xc.papers', '行测真题套卷', 30),
    review('xc.errors', '高频错题回炉', 8),
    review('xc.examtime', '考场时间分配', 3),
  ],
  resources: [
    { category: '课程', use: '按模块跟课，只补薄弱模块' },
    { category: '习题', use: '模块专项练，按正确率回看对应方法' },
    { category: '真题', use: '套卷严格限时，涂卡计入时间' },
    { category: '工具', use: '错题归因表：题型/用时/错因' },
  ],
}

const shenlun: SubjectPack = {
  name: '申论',
  aliases: ['申论'],
  chapters: [
    learn('sl.gainai', '归纳概括', 10),
    learn('sl.analysis', '综合分析', 10, 'sl.gainai'),
    learn('sl.fangan', '提出对策', 8, 'sl.analysis'),
    learn('sl.gongwen', '应用文写作', 10),
    learn('sl.big', '大作文', 14),
    learn('sl.materials', '素材与规范表达', 8),
    practice('sl.gainai', '归纳概括专项:一篇一练', 8),
    practice('sl.analysis', '综合分析专项', 8),
    practice('sl.fangan', '提出对策专项', 6),
    practice('sl.gongwen', '应用文专项', 8),
    practice('sl.big', '大作文成篇', 10),
    practice('sl.daily', '每日一练(概括+对策)', 6),
    review('sl.papers', '申论真题套卷', 20),
    review('sl.errors', '错题与范文回炉', 6),
    review('sl.expression', '规范用语速查', 4),
    review('sl.examtime', '考场时间分配', 2),
  ],
  resources: [
    { category: '课程', use: '按题型学方法，每种题型先方法后成篇' },
    { category: '真题', use: '套卷整卷限时，作文必须成篇' },
    { category: '工具', use: '素材本 + 规范表达清单' },
  ],
}

export const kaogongPack: ExamPack = { targetType: '考公', version: 1, subjects: [xingce, shenlun] }