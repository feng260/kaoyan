import type { ChapterNode, ExamPack, SubjectPack } from './types'

const learn = (chapter: string, title: string, estHours: number, prereq?: string): ChapterNode =>
  ({ id: `${chapter}.learn`, chapter, title, estHours, kind: 'learn', ...(prereq ? { prereq } : {}) })
const practice = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.practice`, chapter, title, estHours, kind: 'practice' })
const review = (chapter: string, title: string, estHours: number): ChapterNode =>
  ({ id: `${chapter}.review`, chapter, title, estHours, kind: 'review' })

const RESOURCES: SubjectPack['resources'] = [
  { category: '教材', use: '精讲阶段按章过一遍，标注薄弱章节' },
  { category: '真题', use: '分科真题按章节、按年份各刷一遍' },
  { category: '工具', use: '背诵卷/讲义集中背诵，考前只回看标记内容' },
  { category: '习题', use: '错题本与法条定位索引，每周整理一次' },
]

const minfa: SubjectPack = {
  name: '民法',
  aliases: ['民法', '民法学'],
  chapters: [
    learn('fk.minfa.zongze', '民法总则', 12),
    learn('fk.minfa.wuquan', '物权法', 14, 'fk.minfa.zongze'),
    learn('fk.minfa.hetong', '合同法', 18, 'fk.minfa.zongze'),
    learn('fk.minfa.qinquan', '侵权责任法', 10, 'fk.minfa.zongze'),
    learn('fk.minfa.hunyin', '婚姻家庭与继承', 8),
    practice('fk.minfa.zongze', '民法案例题专项', 14),
    review('fk.minfa.zongze', '民法真题与错题回炉', 10),
  ],
  resources: RESOURCES,
}

const xingfa: SubjectPack = {
  name: '刑法',
  aliases: ['刑法', '刑法学'],
  chapters: [
    learn('fk.xingfa.zongze', '刑法总则', 14),
    learn('fk.xingfa.fenze', '刑法分则重点罪名', 16, 'fk.xingfa.zongze'),
    practice('fk.xingfa.zongze', '刑法案例与观点展示', 12),
    review('fk.xingfa.zongze', '刑法真题与错题回炉', 8),
  ],
  resources: RESOURCES,
}

const xingzhengfa: SubjectPack = {
  name: '行政法',
  aliases: ['行政法', '行政法学'],
  chapters: [
    learn('fk.xz.xingwei', '行政行为', 10),
    learn('fk.xz.fuyi', '行政复议', 8, 'fk.xz.xingwei'),
    learn('fk.xz.susong', '行政诉讼', 10, 'fk.xz.fuyi'),
    learn('fk.xz.peichang', '国家赔偿', 6),
    practice('fk.xz.xingwei', '行政法案例专项', 8),
    review('fk.xz.xingwei', '行政法真题与错题回炉', 6),
  ],
  resources: RESOURCES,
}

const lilunfa: SubjectPack = {
  name: '理论法',
  aliases: ['理论法', '法理学', '宪法', '法制史'],
  chapters: [
    learn('fk.ll.fali', '法理学', 10),
    learn('fk.ll.xianfa', '宪法', 10),
    learn('fk.ll.zhidu', '法制史与司法制度', 6, 'fk.ll.xianfa'),
    practice('fk.ll.fali', '理论法真题专项', 6),
    review('fk.ll.fali', '理论法高频背诵', 6),
  ],
  resources: RESOURCES,
}

const shangjing: SubjectPack = {
  name: '商经法',
  aliases: ['商经法', '商经知', '商法', '经济法'],
  chapters: [
    learn('fk.sj.gongsi', '公司法', 12),
    learn('fk.sj.pochang', '破产与合伙', 6, 'fk.sj.gongsi'),
    learn('fk.sj.zhishi', '知识产权法', 8),
    learn('fk.sj.jingji', '经济法重点', 8),
    practice('fk.sj.gongsi', '商经案例专项', 8),
    review('fk.sj.gongsi', '商经真题与错题回炉', 6),
  ],
  resources: RESOURCES,
}

const sanguo: SubjectPack = {
  name: '三国法',
  aliases: ['三国法', '国际法', '国际私法', '国际经济法'],
  chapters: [
    learn('fk.sg.gongfa', '国际公法', 6),
    learn('fk.sg.sifa', '国际私法', 6),
    learn('fk.sg.jingji', '国际经济法', 6),
    practice('fk.sg.gongfa', '三国法真题专项', 4),
    review('fk.sg.gongfa', '三国法高频背诵', 4),
  ],
  resources: RESOURCES,
}

const xingsu: SubjectPack = {
  name: '刑诉',
  aliases: ['刑诉', '刑事诉讼法'],
  chapters: [
    learn('fk.xs.zhencha', '侦查与审查起诉', 10),
    learn('fk.xs.shenpan', '审判程序', 10, 'fk.xs.zhencha'),
    learn('fk.xs.zhixing', '执行程序', 4, 'fk.xs.shenpan'),
    practice('fk.xs.zhencha', '刑诉案例与法条定位', 8),
    review('fk.xs.zhencha', '刑诉真题与错题回炉', 6),
  ],
  resources: RESOURCES,
}

const minsu: SubjectPack = {
  name: '民诉',
  aliases: ['民诉', '民事诉讼法'],
  chapters: [
    learn('fk.ms.guanxia', '管辖与当事人', 8),
    learn('fk.ms.zhengju', '证据与证明', 6, 'fk.ms.guanxia'),
    learn('fk.ms.chengxu', '诉讼程序', 10, 'fk.ms.guanxia'),
    learn('fk.ms.zhixing', '执行程序', 4, 'fk.ms.chengxu'),
    practice('fk.ms.guanxia', '民诉案例与程序梳理', 8),
    review('fk.ms.guanxia', '民诉真题与错题回炉', 6),
  ],
  resources: RESOURCES,
}

export const fakaoPack: ExamPack = {
  targetType: '法考',
  version: 1,
  subjects: [minfa, xingfa, xingzhengfa, lilunfa, shangjing, sanguo, xingsu, minsu],
}