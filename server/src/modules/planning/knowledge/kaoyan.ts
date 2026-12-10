import type { ChapterNode, ExamPack, SubjectPack } from './types'

const learn = (chapter: string, title: string, estHours: number, prereq?: string): ChapterNode =>
  ({ id: `${chapter}.learn`, chapter, title, estHours, kind: 'learn', ...(prereq ? { prereq } : {}) })
const practice = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.practice`, chapter, title, estHours, kind: 'practice' })
const review = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.review`, chapter, title, estHours, kind: 'review' })

/** 类别级资源清单：不写品牌名，措辞由细化轮结合考生已确认资料落地 */
const RESOURCES: SubjectPack['resources'] = [
  { category: '教材', use: '基础期按章节精读，标注不熟章节' },
  { category: '习题', use: '基础期配套、强化期二刷错题' },
  { category: '真题', use: '强化后期按套限时，冲刺期二刷' },
  { category: '工具', use: '错题本/公式手册，每周整理一次' },
]

const math: SubjectPack = {
  name: '考研数学',
  aliases: ['数学一', '数学二', '数学三', '数学'],
  chapters: [
    learn('math.limit', '极限与连续', 16),
    learn('math.diff', '一元函数微分学', 20, 'math.limit'),
    learn('math.integral', '一元函数积分学', 18, 'math.diff'),
    learn('math.multivar', '多元函数微分学', 12, 'math.integral'),
    learn('math.multint', '重积分', 8, 'math.multivar'),
    learn('math.series', '无穷级数', 10, 'math.integral'),
    learn('math.ode', '微分方程', 8, 'math.integral'),
    learn('math.matrix', '行列式与矩阵', 12),
    learn('math.vector', '向量与线性方程组', 10, 'math.matrix'),
    learn('math.eigen', '特征值与二次型', 10, 'math.vector'),
    learn('math.prob', '随机事件与概率', 8),
    learn('math.rv', '随机变量及其分布', 10, 'math.prob'),
    learn('math.num', '数字特征', 6, 'math.rv'),
    practice('math.limit', '极限计算专题', 10),
    practice('math.diff', '中值定理证明', 12),
    practice('math.integral', '积分计算与几何应用', 12),
    practice('math.multivar', '多元最值与条件极值', 8),
    practice('math.series', '级数敛散性', 8),
    practice('math.vector', '线性方程组解的判定', 8),
    practice('math.eigen', '相似对角化', 8),
    practice('math.rv', '分布函数与密度', 6),
    practice('math.num', '数字特征计算', 6),
    practice('math.prob', '大数定律与中心极限定理', 6),
    practice('math.ode', '微分方程应用题', 6),
    review('math.papers', '历年真题套卷', 30),
    review('math.errors', '高频错题回炉', 10),
    review('math.formula', '公式与结论速查', 6),
    review('math.accuracy', '计算准确率训练', 6),
    review('math.examtime', '考场时间分配', 3),
  ],
  resources: RESOURCES,
}

const english: SubjectPack = {
  name: '考研英语',
  aliases: ['英语一', '英语二', '英语', '考研英语'],
  chapters: [
    learn('english.words1', '核心词汇 Unit 1-10', 40),
    learn('english.words2', '核心词汇 Unit 11-20', 40),
    learn('english.syntax1', '长难句:主干与修饰', 12),
    learn('english.syntax2', '长难句:从句拆分', 10, 'english.syntax1'),
    learn('english.read1', '阅读精读:细节题', 8),
    learn('english.read2', '阅读精读:主旨题', 8),
    learn('english.read3', '阅读精读:态度题', 8),
    learn('english.translate', '翻译:句子结构', 8),
    practice('english.read1', '阅读:例证题与推理题', 8),
    practice('english.read2', '阅读:词义句意题', 6),
    practice('english.read3', '阅读:真题二刷', 10),
    practice('english.newtype', '新题型:七选五/排序', 6),
    practice('english.small', '写作:小作文模板', 8),
    practice('english.big', '写作:大作文结构', 10),
    practice('english.cloze', '完形:逻辑与搭配', 6),
    practice('english.translate', '翻译:真题长句', 6),
    review('english.papers', '真题套卷(近 5 年)', 30),
    review('english.templates', '作文模板个性化', 8),
    review('english.words', '高频词与同义替换', 6),
    review('english.points', '翻译踩分点', 4),
    review('english.examtime', '考场时间分配', 3),
  ],
  resources: RESOURCES,
}

const politics: SubjectPack = {
  name: '考研政治',
  aliases: ['政治', '考研政治', '思想政治'],
  chapters: [
    learn('politics.mayuan1', '马原:唯物论与辩证法', 10),
    learn('politics.mayuan2', '马原:认识论与历史唯物主义', 8, 'politics.mayuan1'),
    learn('politics.mayuan3', '马原:政治经济学', 8, 'politics.mayuan2'),
    learn('politics.mao1', '毛中特:新民主主义革命', 10),
    learn('politics.mao2', '毛中特:社会主义改造与建设', 8, 'politics.mao1'),
    learn('politics.history', '史纲:近代史主线', 10),
    learn('politics.ethics1', '思修:人生观与价值观', 6),
    learn('politics.ethics2', '思修:法治观', 6, 'politics.ethics1'),
    practice('politics.mayuan1', '马原高频选择题', 10),
    practice('politics.mao1', '毛中特高频选择题', 10),
    practice('politics.history', '史纲时间线与会议', 8),
    practice('politics.ethics1', '思修易混概念', 6),
    practice('politics.current', '时政热点专题', 8),
    practice('politics.framework', '分析题答题框架', 8),
    review('politics.papers', '押题卷选择题', 8),
    review('politics.recite1', '分析题背诵(马原)', 10),
    review('politics.recite2', '分析题背诵(毛中特/史纲)', 10),
    review('politics.recite3', '分析题背诵(思修/时政)', 8),
    review('politics.current2', '时政专题', 6),
    review('politics.errors', '错题回炉', 4),
  ],
  resources: [
    { category: '课程', use: '基础期跟课，强化期只看薄弱模块' },
    { category: '习题', use: '选择题题库，基础配套、强化二刷错题' },
    { category: '真题', use: '强化期开始按年份做选择题' },
    { category: '工具', use: '时政与考点对应笔记' },
  ],
}

const cs408: SubjectPack = {
  name: '计算机 408',
  aliases: ['408', '计算机学科专业基础', '计算机统考'],
  chapters: [
    learn('cs408.dsList', '数据结构:线性表', 12),
    learn('cs408.dsStack', '数据结构:栈与队列', 8, 'cs408.dsList'),
    learn('cs408.dsTree', '数据结构:树与二叉树', 14, 'cs408.dsStack'),
    learn('cs408.dsGraph', '数据结构:图', 12, 'cs408.dsTree'),
    learn('cs408.dsSort', '数据结构:查找与排序', 10, 'cs408.dsGraph'),
    learn('cs408.coData', '组成原理:数据表示与运算', 10),
    learn('cs408.coStorage', '组成原理:存储系统', 12, 'cs408.coData'),
    learn('cs408.coCpu', '组成原理:指令系统与 CPU', 14, 'cs408.coStorage'),
    learn('cs408.osProcess', '操作系统:进程与线程', 12),
    learn('cs408.osMemory', '操作系统:内存管理', 10, 'cs408.osProcess'),
    learn('cs408.osFile', '操作系统:文件与 I/O', 6, 'cs408.osMemory'),
    learn('cs408.netLayer', '计算机网络:分层与物理层', 6),
    learn('cs408.netLink', '计算机网络:数据链路层', 6, 'cs408.netLayer'),
    learn('cs408.netNetwork', '计算机网络:网络层', 10, 'cs408.netLink'),
    learn('cs408.netTransport', '计算机网络:传输层与应用层', 10, 'cs408.netNetwork'),
    practice('cs408.dsTree', '数据结构:树与图算法题', 10),
    practice('cs408.dsSort', '数据结构:排序与查找综合题', 8),
    practice('cs408.coStorage', '组成原理:存储与 Cache 计算', 8),
    practice('cs408.coCpu', '组成原理:指令与流水线分析', 8),
    practice('cs408.osProcess', '操作系统:PV 操作与死锁', 10),
    practice('cs408.osMemory', '操作系统:页面置换计算', 8),
    practice('cs408.netNetwork', '计算机网络:子网划分与路由', 8),
    practice('cs408.netTransport', '计算机网络:TCP 拥塞控制', 6),
    practice('cs408.comprehensive', '四科综合大题', 10),
    review('cs408.papers', '历年真题套卷', 30),
    review('cs408.big', '四科高频大题', 10),
    review('cs408.concepts', '易混概念对比', 6),
    review('cs408.accuracy', '计算题准确率', 6),
    review('cs408.examtime', '考场时间分配', 3),
  ],
  resources: RESOURCES,
}

export const kaoyanPack: ExamPack = { targetType: '考研', version: 1, subjects: [math, english, politics, cs408] }