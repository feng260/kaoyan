import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildInterviewContextStats, buildInterviewPromptParts, buildInterviewSystemPrompt, compressInterviewMemory,
  estimateTokens, foldInterviewMemory, goalContextLines, INTERVIEW_CONTEXT_BUDGET_TOKENS,
  InterviewCompressError, isGenericSubjectName, runPlanInterviewWith, subjectContextLine,
} from './aiCoach'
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

// 面谈记忆核心:长对话不再靠截断静默丢历史,而是把窗口外的消息折叠进摘要。
// 下面这组用例锁的正是「窗口/条数/失败保留旧摘要/统计明细」这些不变量。

const msg = (i: number) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `第${i}条对话` })

test('estimateTokens: CJK 按字、非 CJK 按 4 字符', () => {
  assert.equal(estimateTokens('你好'), 2)
  assert.equal(estimateTokens('abcd'), 1)
  assert.equal(estimateTokens('你好abcd'), 3)
})

test('foldInterviewMemory: 超过窗口折叠溢出并返回条数', async () => {
  const calls: any[] = []
  const fake = async (req: any) => { calls.push(req); return '这是摘要' }
  const result = await foldInterviewMemory(
    { memory: '', messages: Array.from({ length: 30 }, (_, i) => msg(i)), keepRecent: 24 }, fake as any)
  assert.equal(result.foldedCount, 6)
  assert.equal(result.memory, '这是摘要')
  assert.equal(calls.length, 1)
  assert.ok(String(calls[0].messages[1].content).includes('第0条对话'))
})

test('foldInterviewMemory: 不足窗口不调模型;失败保留旧摘要', async () => {
  let called = 0
  const short = await foldInterviewMemory({ memory: '旧', messages: [msg(0)] }, (async () => { called++; return 'x' }) as any)
  assert.equal(short.foldedCount, 0)
  assert.equal(short.memory, '旧')
  assert.equal(called, 0)

  const failed = await foldInterviewMemory(
    { memory: '旧', messages: Array.from({ length: 30 }, (_, i) => msg(i)), keepRecent: 24 },
    (async () => { throw new Error('boom') }) as any)
  assert.equal(failed.foldedCount, 0)
  assert.equal(failed.memory, '旧')
})

// 自动折叠连续失败时溢出会一轮轮变大(最多 ~176 条 × 1000 字):必须分块折叠,
// 单次 prompt 有界,同时保证最早到最新的消息都被摘要覆盖,而不是丢掉老的一段。
test('foldInterviewMemory: 超大溢出分块折叠,每次 prompt 有界且覆盖全部', async () => {
  const calls: any[] = []
  const fake = async (req: any) => { calls.push(req); return '长对话摘要' }
  const messages = Array.from({ length: 200 }, (_, i) => ({
    role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
    content: `第${i}条` + '详'.repeat(1000),
  }))
  const result = await foldInterviewMemory({ memory: '', messages, keepRecent: 24 }, fake as any)
  assert.ok(calls.length >= 3, `应分块折叠,实际 ${calls.length} 次`)
  assert.equal(result.foldedCount, 176)
  assert.equal(result.memory, '长对话摘要')
  for (const call of calls) {
    const prompt = String(call.messages[1].content)
    assert.ok(prompt.length <= 60_000 + 1000, `prompt 长度 ${prompt.length} 超限`)
  }
  // 分块按时间顺序:第一块含最老消息,最后一块含最新折叠消息
  assert.ok(String(calls[0].messages[1].content).includes('第0条详'))
  assert.ok(String(calls[calls.length - 1].messages[1].content).includes('第175条'))
})

test('foldInterviewMemory: 分块中途失败保留已完成块与覆盖条数', async () => {
  let calls = 0
  const fake = async () => {
    calls += 1
    if (calls === 2) throw new Error('boom')
    return `摘要${calls}`
  }
  const messages = Array.from({ length: 130 }, (_, i) => ({
    role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant',
    content: `第${i}条` + '详'.repeat(1000),
  }))
  const result = await foldInterviewMemory({ memory: '', messages, keepRecent: 24 }, fake as any)
  assert.ok(result.foldedCount > 0 && result.foldedCount < 106, `foldedCount=${result.foldedCount}`)
  assert.equal(result.memory, '摘要1')
})

test('buildInterviewContextStats: 明细求和、百分比封顶、memoryChars', () => {
  const stats = buildInterviewContextStats({
    systemPrompt: '系统', profileContext: '档案', memory: '摘要', messages: [msg(0)], budgetTokens: 10,
  })
  assert.equal(stats.usedTokens,
    stats.breakdown.systemPrompt + stats.breakdown.profile + stats.breakdown.memory + stats.breakdown.messages)
  assert.equal(stats.percent, 100)
  assert.equal(stats.memoryChars, 2)
})

// 手动压缩是「摘要折叠 + 可选上下文统计」的共用出口:带提示块才回报面板数据,不带就只回摘要。
test('compressInterviewMemory: 带提示块返回上下文统计,不带则省略', async () => {
  const fake = async () => '压缩后摘要'
  const without = await compressInterviewMemory({ memory: '旧', messages: Array.from({ length: 10 }, (_, i) => msg(i)) }, fake as any)
  assert.equal(without.foldedCount, 6)
  assert.equal(without.memory, '压缩后摘要')
  assert.equal(without.context, undefined)

  const withParts = await compressInterviewMemory({
    memory: '旧', messages: Array.from({ length: 10 }, (_, i) => msg(i)),
    promptParts: { systemPrompt: '系统', profileContext: '档案' },
  }, fake as any)
  assert.ok(withParts.context)
  assert.equal(withParts.context!.budgetTokens, INTERVIEW_CONTEXT_BUDGET_TOKENS)
  assert.equal(withParts.context!.breakdown.memory, estimateTokens('压缩后摘要'))
})

// 手动压缩是用户主动点的按钮:有可折叠内容却摘要失败时必须抛错(service 映射 502),
// 不能像自动折叠那样吞掉错误伪装成「没有可折叠内容」,否则客户端不会提示重试。
test('compressInterviewMemory: 有可折叠内容时摘要失败抛 InterviewCompressError', async () => {
  const messages = Array.from({ length: 10 }, (_, i) => msg(i))
  await assert.rejects(
    () => compressInterviewMemory({ memory: '旧', messages }, (async () => { throw new Error('boom') }) as any),
    (error: any) => error instanceof InterviewCompressError,
  )
  // 模型返回空摘要同样算失败:旧记忆不能被空结果顶掉
  await assert.rejects(
    () => compressInterviewMemory({ memory: '旧', messages }, (async () => '   ') as any),
    (error: any) => error instanceof InterviewCompressError,
  )
})

test('compressInterviewMemory: 不足 5 条不调模型,不抛错且 foldedCount=0', async () => {
  let called = 0
  const result = await compressInterviewMemory(
    { memory: '旧', messages: Array.from({ length: 4 }, (_, i) => msg(i)) },
    (async () => { called++; throw new Error('不该被调用') }) as any)
  assert.equal(called, 0)
  assert.equal(result.foldedCount, 0)
  assert.equal(result.memory, '旧')
})

// 面谈与手动压缩共用同一份提示块,缺档案时也必须给「尚未填写」的兜底话术。
test('buildInterviewPromptParts: 系统提示与档案上下文成对返回', () => {
  const parts = buildInterviewPromptParts(null, null, null)
  assert.ok(parts.systemPrompt.includes('资深中国备考规划师'))
  assert.ok(parts.profileContext.includes('尚未填写'))
})

// 收尾门槛:取消轮数上限后,done 由「模型说 done + 事实齐 + 偏好齐」共同决定。
// 模型漏问偏好时服务端补问并给快捷选项,绝不能让面谈在偏好为空时放行。

const dayIso = (n: number) => { const d = new Date(Date.now() + n * 86400000); return d.toISOString().slice(0, 10) }

const readyBrief = normalizeBrief({
  summary: '在职二战', goals: ['浙大 408'], constraints: ['在职'],
  focus: ['数学'], materials: [], notes: [],
  examSubjects: [{
    name: '数学一', progress: '一轮', scope: '高数线代概率', remainingMinutes: 600,
    milestone: '真题一轮', milestoneDate: dayIso(60), milestoneMinutes: 300, estimated: false,
  }],
  availability: [1, 2, 3, 4, 5, 6, 7].map(weekday => ({ weekday, windows: [{ start: '08:00', end: '12:00' }] })),
  fixedCommitments: [], availabilityConfirmed: true, commitmentsConfirmed: true,
})

function interviewJson(patch: Record<string, unknown> = {}) {
  return JSON.stringify({ reply: '接着聊', options: ['稳妥保底', '均衡安排', '冲一把'], done: false, brief: readyBrief, ...patch })
}

const profileStub = {
  targetType: '考研', examDate: new Date(`${dayIso(180)}T00:00:00.000Z`),
  studyWindows: ['上午'], foundation: '一般', weakSubjects: ['数学'],
} as any

test('done: 模型说 done 但偏好为空 → 不放行,补问倾向', async () => {
  const complete = async () => JSON.stringify({
    reply: '信息够了,可以生成', options: [], done: true, brief: { ...readyBrief, preference: '' },
  })
  const result = await runPlanInterviewWith(complete as any, { messages: [], profile: profileStub })
  assert.equal(result.done, false)
  assert.deepEqual(result.options, ['稳妥保底', '均衡安排', '冲一把'])
  assert.match(result.reply, /稳妥|均衡|冲/)
})

// 兜底补问也必须先给追加行留位置:模型回复贴着 300 字上限时,
// 整段拼完再裁剪会把补问剪掉,客户端就只剩三个没有问题的孤儿选项。
test('done: 回复已满 300 字时,偏好补问完整保留、选项有对应提问', async () => {
  const complete = async () => JSON.stringify({
    reply: '话'.repeat(300), options: [], done: true, brief: { ...readyBrief, preference: '' },
  })
  const result = await runPlanInterviewWith(complete as any, { messages: [], profile: profileStub })
  assert.equal(result.done, false)
  assert.ok(result.reply.endsWith('你希望计划偏稳妥保底、均衡，还是冲一把？'))
  assert.ok(result.reply.length <= 300)
  assert.deepEqual(result.options, ['稳妥保底', '均衡安排', '冲一把'])
})

test('done: 事实齐 + 偏好齐 + 模型 done → 放行;轮数不设上限', async () => {
  const complete = async () => JSON.stringify({
    reply: '可以生成了', options: [], done: true, brief: { ...readyBrief, preference: '均衡,先保数学真题' },
  })
  const messages = Array.from({ length: 40 }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `第${i}轮` }))
  const result = await runPlanInterviewWith(complete as any, { messages, profile: profileStub })
  assert.equal(result.done, true)
  assert.equal(result.brief?.preference, '均衡,先保数学真题')
})

test('回复超长时按 300 字截断', async () => {
  const complete = async () => JSON.stringify({
    reply: '话'.repeat(500), options: [], done: false, brief: readyBrief,
  })
  const result = await runPlanInterviewWith(complete as any, { messages: [], profile: profileStub })
  assert.ok(result.reply.length <= 300)
})

test('提示词: 偏好规则与真人口吻规则存在', () => {
  const prompt = buildInterviewSystemPrompt(null)
  assert.ok(prompt.includes('稳妥保底'))
  assert.ok(prompt.includes('brief.preference'))
  assert.ok(prompt.includes('不要用模板'))
})

// 主链路接入摘要记忆:新客户端(memory 为字符串)超过窗口时先折叠再面谈,
// 摘要进入 prompt 并回报 context;旧客户端(memory 为 undefined)不折叠、不多调一次模型。

test('memory: 新客户端超过窗口时先折叠,摘要进入 prompt 并返回 context', async () => {
  const calls: any[] = []
  const complete = async (req: any) => {
    calls.push(req)
    if (calls.length === 1) return '早期摘要:考生在职,数学薄弱'
    return JSON.stringify({ reply: '继续', options: [], done: false, brief: readyBrief })
  }
  const messages = Array.from({ length: 30 }, (_, i) => ({
    role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `第${i}条`,
  }))
  const result = await runPlanInterviewWith(complete as any, {
    messages, profile: profileStub, memory: '',
  })
  assert.equal(result.foldedCount, 6)
  assert.equal(result.memory, '早期摘要:考生在职,数学薄弱')
  assert.ok(result.context && result.context.breakdown.memory > 0)
  const interviewPrompt = calls[1].messages[1].content as string
  assert.ok(interviewPrompt.includes('早期摘要:考生在职,数学薄弱'))
})

test('memory: 旧客户端不带 memory 时不折叠、行为不变', async () => {
  let calls = 0
  const requests: any[] = []
  const complete = async (req: any) => {
    calls += 1
    requests.push(req)
    return JSON.stringify({ reply: '继续', options: [], done: false, brief: readyBrief })
  }
  const messages = Array.from({ length: 30 }, (_, i) => ({
    role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `第${i}条`,
  }))
  const result = await runPlanInterviewWith(complete as any, { messages, profile: profileStub })
  assert.equal(calls, 1)
  assert.equal(result.foldedCount, undefined)
  // 旧客户端仍按最近 24 条截断:最后一条在,最老的 6 条不在
  const prompt = String(requests[0].messages[1].content)
  assert.ok(prompt.includes('第29条'))
  assert.ok(!prompt.includes('第0条'))
})