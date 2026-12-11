import test from 'node:test'
import assert from 'node:assert/strict'
import { buildInterviewSystemPrompt, goalContextLines, isGenericSubjectName, subjectContextLine } from './aiCoach'
import { buildGoalContext } from './goalContext'
import { normalizeBrief } from './document'

// 旧问卷把「英语/数学/专业课」这种泛称当成已确认科目,面谈又被禁止再问,
// 泛科目就这样锁死进了计划。这一版:只有考研把这几个当泛称;
// 专升本/考公等目标里「英语/数学」本身就是正式科目,不许再按考研追问英语一/数几。

test('泛称科目被识别出来', () => {
  assert.equal(isGenericSubjectName('英语'), true)
  assert.equal(isGenericSubjectName('数学'), true)
  assert.equal(isGenericSubjectName('专业课'), true)
  assert.equal(isGenericSubjectName(' 英语 '), true)
})

test('具体科目不算泛称', () => {
  assert.equal(isGenericSubjectName('英语一'), false)
  assert.equal(isGenericSubjectName('英语二'), false)
  assert.equal(isGenericSubjectName('数学三'), false)
  assert.equal(isGenericSubjectName('396经济类联考'), false)
  assert.equal(isGenericSubjectName('408计算机学科专业基础'), false)
  assert.equal(isGenericSubjectName('政治'), false)
})

test('考研: 全是具体科目时锁定不问', () => {
  const line = subjectContextLine(['政治', '英语二', '数学三', '金融综合'], '考研')
  assert.match(line, /已确认/)
  assert.match(line, /不要再问/)
  assert.doesNotMatch(line, /澄清/)
})

test('考研: 含泛称时要求面谈先澄清', () => {
  const line = subjectContextLine(['政治', '英语', '数学', '专业课'], '考研')
  assert.match(line, /澄清/)
  assert.doesNotMatch(line, /不要再问/)
})

test('考研: 具体与泛称混合时也要求澄清', () => {
  const line = subjectContextLine(['政治', '英语二', '专业课'], '考研')
  assert.match(line, /澄清/)
})

test('专升本/考公: 英语数学是正式科目,不再被当考研泛称', () => {
  assert.equal(subjectContextLine(['英语'], '专升本'), '- 正式考试科目(已确认,不要再问有哪些科):英语')
  const both = subjectContextLine(['英语', '数学'], '专升本')
  assert.equal(both, '- 正式考试科目(已确认,不要再问有哪些科):英语、数学')
  assert.doesNotMatch(both, /泛称|澄清/)
  assert.doesNotMatch(subjectContextLine(['英语'], '考公'), /泛称|澄清/)
  // 考研仍要澄清,别把 bug 修反了
  assert.ok(subjectContextLine(['英语'], '考研').includes('泛称'))
})

const briefOf = (subjects: string[]) => normalizeBrief({
  examSubjects: subjects.map(name => ({
    name, progress: '', scope: '', remainingMinutes: 0,
    milestone: '', milestoneDate: '', milestoneMinutes: 0, estimated: false,
  })),
  availability: [{ weekday: 1, windows: [{ start: '19:00', end: '22:00' }] }],
  availabilityConfirmed: true,
})

test('面谈提示: 法考带客观题/主观题双日期与八科锚点', () => {
  const ctx = buildGoalContext({
    targetType: '法考',
    brief: normalizeBrief({
      examSubjects: [
        { name: '民法', progress: '一轮', scope: '', remainingMinutes: 3000, milestone: '', milestoneDate: '', milestoneMinutes: 0, estimated: false },
        { name: '刑法', progress: '一轮', scope: '', remainingMinutes: 2500, milestone: '', milestoneDate: '', milestoneMinutes: 0, estimated: false },
      ],
      availability: [{ weekday: 1, windows: [{ start: '19:00', end: '22:00' }] }],
      availabilityConfirmed: true,
    }),
    examDate: new Date('2027-10-20T00:00:00.000Z'),
    checkpoint: { date: '2027-09-20', label: '客观题' },
    today: new Date('2026-12-11T00:00:00.000Z'),
  })
  const prompt = buildInterviewSystemPrompt(ctx)
  assert.ok(prompt.includes('客观题'))
  assert.ok(prompt.includes('主观题'))
  assert.ok(prompt.includes('八科'))
  // 双日期都要出现在提示里,模型才能按两个阶段提问
  assert.ok(prompt.includes('2027-09-20'))
  assert.ok(prompt.includes('2027-10-20'))
})

test('面谈提示: 专升本问省份与公共课,不追问英语一/数几', () => {
  const ctx = buildGoalContext({
    targetType: '专升本',
    brief: briefOf(['英语', '高等数学']),
    examDate: new Date('2027-04-10T00:00:00.000Z'),
    today: new Date('2026-12-11T00:00:00.000Z'),
  })
  const prompt = buildInterviewSystemPrompt(ctx)
  assert.ok(prompt.includes('省份'))
  assert.ok(prompt.includes('不要按考研追问英语一/数几'))
  // 考研话术不能串到其他目标上
  assert.ok(!prompt.includes('提问重点:目标院校与专业方向'))
})

test('面谈提示: 各目标类型提问重点不串味', () => {
  const promptFor = (targetType: string, subjects: string[]) => buildInterviewSystemPrompt(buildGoalContext({
    targetType, brief: briefOf(subjects),
    examDate: new Date('2027-04-10T00:00:00.000Z'),
    today: new Date('2026-12-11T00:00:00.000Z'),
  }))
  assert.ok(promptFor('考研', ['政治', '英语一', '数学一']).includes('数英政专'))
  assert.ok(promptFor('考公', ['行测', '申论']).includes('行测五大模块'))
  // 「其他」按科目签名识别:教资走学段学科,认不出的走通用提问
  assert.ok(promptFor('其他', ['综合素质', '教育知识与能力']).includes('学段与学科'))
  assert.ok(promptFor('其他', ['面试']).includes('目标与截止日期'))
})

test('面谈提示: 通用规则与估时锚点保留', () => {
  const prompt = buildInterviewSystemPrompt(null)
  assert.ok(prompt.includes('资深中国备考规划师'))
  // 每轮一问 / JSON / brief 累积等既有规则不能被分型段挤掉
  assert.ok(prompt.includes('每轮只问 1 个最关键的问题'))
  assert.ok(prompt.includes('"reply"'))
  assert.ok(prompt.includes('brief'))
  // 估时公式:有 pack 的科目按总学时 × (1 − 进度) 折算,容量不足先谈取舍
  assert.ok(prompt.includes('totalEstHours×60×(1−进度)'))
  assert.ok(prompt.includes('estimated'))
  assert.ok(prompt.includes('取舍'))
  assert.ok(prompt.includes('不要编造'))
})

// profileContext 不导出,目标感知行的渲染必须能从这里直接观察到。
// 曾经的问题:课表未确认时 `- 真实容量:每周约 0 分钟` 被塞进「以下信息不用再问」横幅下,
// 与「必须问到真实空闲时段」的规则打架,模型会顺着 0 容量说「你没有时间」。

const goalCtxOf = (brief: ReturnType<typeof normalizeBrief>, checkpoint?: { date: string; label: string } | null) => buildGoalContext({
  targetType: '法考', brief,
  examDate: new Date('2027-10-20T00:00:00.000Z'),
  checkpoint: checkpoint ?? null,
  today: new Date('2026-12-11T00:00:00.000Z'),
})

test('目标上下文: 作息未确认时不给 0 容量,提示先问清空闲时段', () => {
  const brief = normalizeBrief({ examSubjects: [{ name: '民法', remainingMinutes: 3000 }] })
  const text = goalContextLines(goalCtxOf(brief), '法考', brief.availabilityConfirmed).join('\n')
  assert.ok(text.includes('作息未确认'))
  assert.ok(text.includes('先问清空闲时段'))
  // 不能出现任何「每周约 N 分钟」式的容量事实(尤其不能是 0)
  assert.doesNotMatch(text, /真实容量:每周约/)
  // 并且明确禁止模型把未知容量当 0 用
  assert.ok(text.includes('不要按 0 容量估时'))
})

test('目标上下文: 作息已确认且确为空时,容量如实给 0', () => {
  const brief = normalizeBrief({
    examSubjects: [{ name: '民法', remainingMinutes: 3000 }],
    availability: [],
    availabilityConfirmed: true,
  })
  const text = goalContextLines(goalCtxOf(brief), '法考', brief.availabilityConfirmed).join('\n')
  assert.ok(text.includes('- 真实容量:每周约 0 分钟,总 0 分钟'))
  assert.doesNotMatch(text, /作息未确认/)
})

test('目标上下文: 阶段原型/包估时/容量/已掌握章节/双考试日期逐行渲染', () => {
  const brief = normalizeBrief({
    examSubjects: [
      { name: '民法', remainingMinutes: 3000, masteredChapters: ['fk.minfa.zongze'] },
      { name: '刑法', remainingMinutes: 2500 },
    ],
    availability: [1, 2, 3, 4, 5].map(weekday => ({ weekday, windows: [{ start: '19:00', end: '22:00' }] })),
    availabilityConfirmed: true,
  })
  const lines = goalContextLines(goalCtxOf(brief, { date: '2027-09-20', label: '客观题' }), '法考', brief.availabilityConfirmed)
  const text = lines.join('\n')
  assert.match(text, /^- 阶段原型:.*精讲夯实期.*→.*真题强化期/m)
  assert.match(text, /^- 各科内容包估时:.*民法 约 \d+h\/5 章.*刑法 约 \d+h\/\d+ 章/m)
  assert.match(text, /^- 真实容量:每周约 \d+ 分钟,总 \d+ 分钟$/m)
  // 已掌握章节换成可读标题,不把内部 id 泄漏给模型
  assert.match(text, /^- 已掌握章节.*民法:民法总则/m)
  assert.doesNotMatch(text, /fk\.minfa\.zongze/)
  // 法考双日期:最终 + 客观题,两段都要给模型
  assert.ok(lines.includes('- 考试日期:最终 2027-10-20;客观题 2027-09-20'))
})