import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSystemPrompt, buildUserPrompt, normalizeAdjustIntent, parseBlockedRange, type AdjustIntentInput,
} from './adjustIntent'

const input: AdjustIntentInput = {
  message: '明天有事',
  today: '2026-09-29',
  windowTo: '2026-10-06',
  subjects: ['数学', '英语'],
  brief: null,
}

test('unavailable:窗口外日期被丢弃、去重,正常字段保留', () => {
  const intent = normalizeAdjustIntent({
    kind: 'unavailable',
    days: ['2026-09-30', '2026-10-10', 'bad', '2026-09-30'],
    note: '家里有事',
    summary: '9月30日没空',
  }, input)
  assert.equal(intent.kind, 'unavailable')
  assert.deepEqual(intent.days, ['2026-09-30'])
  assert.equal(intent.note, '家里有事')
  assert.equal(intent.summary, '9月30日没空')
  assert.equal(intent.needClarify, false)
})

test('数据撑不起 kind → 降级为 chat', () => {
  assert.equal(normalizeAdjustIntent({ kind: 'unavailable', days: [] }, input).kind, 'chat')
  assert.equal(normalizeAdjustIntent({ kind: 'reduce_capacity', windows: [] }, input).kind, 'chat')
  assert.equal(normalizeAdjustIntent({ kind: 'change_commitment', commitments: [] }, input).kind, 'chat')
  assert.equal(normalizeAdjustIntent({ kind: 'whatever' }, input).kind, 'chat')
})

test('needClarify 优先于降级,追问原样透传', () => {
  const intent = normalizeAdjustIntent(
    { kind: 'unavailable', days: [], needClarify: true, clarifyQuestion: '哪天没空?' }, input)
  assert.equal(intent.needClarify, true)
  assert.equal(intent.clarifyQuestion, '哪天没空?')
  assert.equal(intent.kind, 'unavailable')
})

test('windows:越界/负数/重复日被过滤,分钟取整', () => {
  const intent = normalizeAdjustIntent({
    kind: 'reduce_capacity',
    windows: [
      { day: '2026-09-30', minutes: 90.6 },
      { day: '2026-10-10', minutes: 60 },
      { day: '2026-09-30', minutes: 30 },
      { day: '2026-10-01', minutes: -5 },
    ],
  }, input)
  assert.deepEqual(intent.windows, [{ day: '2026-09-30', minutes: 91 }])
})

test('reduce_capacity:消息点明时段时,窗口带上没空区间(确认后按这个时段重排)', () => {
  const intent = normalizeAdjustIntent({
    kind: 'reduce_capacity',
    windows: [{ day: '2026-09-30', minutes: 300 }],
  }, { ...input, message: '明天下午没空,只有上午和晚上能学' })
  assert.deepEqual(intent.windows, [
    { day: '2026-09-30', minutes: 300, blocked: { start: 12 * 60, end: 18 * 60 } },
  ])
})

test('reduce_capacity:模型漏了 windows 时,兜底算分钟并保留没空区间', () => {
  const brief = {
    summary: '', goals: [], constraints: [], focus: [], materials: [], notes: [],
    examSubjects: [], fixedCommitments: [], periods: [],
    availability: [{ weekday: 3, windows: [{ start: '08:00', end: '12:00' }, { start: '14:00', end: '18:00' }] }],
    availabilityConfirmed: true, commitmentsConfirmed: true,
  }
  const intent = normalizeAdjustIntent({ kind: 'chat' }, {
    ...input, message: '明天下午没空', brief,
  })
  assert.equal(intent.kind, 'reduce_capacity')
  assert.deepEqual(intent.windows, [
    { day: '2026-09-30', minutes: 240, blocked: { start: 12 * 60, end: 18 * 60 } },
  ])
})

test('commitments:非法星期/时间段被过滤,label 缺省兜底', () => {
  const intent = normalizeAdjustIntent({
    kind: 'change_commitment',
    commitments: [
      { weekday: 1, start: '19:00', end: '21:00', label: '晚自习' },
      { weekday: 9, start: '19:00', end: '21:00', label: 'x' },
      { weekday: 2, start: '21:00', end: '19:00', label: 'x' },
      { weekday: 3, start: '08:00', end: '10:00' },
    ],
  }, input)
  assert.deepEqual(intent.commitments, [
    { weekday: 1, start: '19:00', end: '21:00', label: '晚自习' },
    { weekday: 3, start: '08:00', end: '10:00', label: '固定占用' },
  ])
})

test('summary 缺省时按 kind 生成兜底文案', () => {
  const intent = normalizeAdjustIntent({ kind: 'unavailable', days: ['2026-09-30'] }, input)
  assert.equal(intent.summary, '09月30日没空,把任务顺延')
})

test('buildUserPrompt:历史对话拼入 prompt,只取最近 6 条且逐条截断', () => {
  const history = Array.from({ length: 10 }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `第${i}轮消息${'长'.repeat(300)}`,
  }))
  const prompt = buildUserPrompt({ ...input, history })
  assert.ok(prompt.includes('最近对话(旧到新):'))
  // slice(-6) 只保留第 4-9 条,更早的丢掉;单条截到 200 字
  assert.ok(!prompt.includes('第3轮'))
  assert.ok(prompt.includes('第4轮'))
  assert.ok(prompt.includes('用户说(本次消息):明天有事'))
})

test('buildUserPrompt:无历史时不出现对话段,兼容旧客户端', () => {
  const prompt = buildUserPrompt(input)
  assert.ok(!prompt.includes('最近对话'))
  assert.ok(prompt.includes('用户说(本次消息):明天有事'))
})

test('buildUserPrompt:窗口任务带回炉/模考/自测标记与章节,定位格式不变', () => {
  const prompt = buildUserPrompt({
    message: '明天没空', today: '2026-12-11', windowTo: '2026-12-25',
    subjects: ['数学一'], brief: null,
    windowItems: [
      { planDate: '2026-12-12', subject: '数学一', title: '本周错题回炉', minutes: 30, cadence: 'weekly' },
      { planDate: '2026-12-12', subject: '数学一', title: '函数极限', minutes: 45, chapterTitle: '极限与连续 · 学习' },
      { planDate: '2026-12-13', subject: '数学一', title: '阶段自测', minutes: 60, cadence: 'selftest' },
      { planDate: '2026-12-13', subject: '数学一', title: '套卷模考', minutes: 180, cadence: 'mock', locked: true },
      { planDate: '2026-12-14', subject: '数学一', title: '旧计划任务', minutes: 20, cadence: null, chapterTitle: null },
    ],
  })
  assert.ok(prompt.includes('[回炉]'))
  assert.ok(prompt.includes('[模考]'))
  assert.ok(prompt.includes('[自测]'))
  assert.ok(prompt.includes('{极限与连续 · 学习}'))
  // 原有定位字段(日期 | 科目 | 标题 | 分钟 | 已锁定)保持不变,标记只追加在后面
  assert.ok(prompt.includes('- 2026-12-12 | 数学一 | 本周错题回炉 | 30 分钟'))
  assert.ok(prompt.includes('- 2026-12-13 | 数学一 | 套卷模考 | 180 分钟 | 已锁定'))
  // 无 cadence/章节的旧计划任务行不带任何标记(末尾无空段)
  const legacyLine = prompt.split('\n').find(line => line.includes('旧计划任务'))
  assert.equal(legacyLine, '- 2026-12-14 | 数学一 | 旧计划任务 | 20 分钟')
})

test('系统提示:复习节奏任务默认固定,要动必须用户点名并二次确认', () => {
  const prompt = buildSystemPrompt()
  assert.ok(prompt.includes('复习节奏任务'))
  assert.ok(prompt.includes('回炉') && prompt.includes('模考') && prompt.includes('自测'))
  // 用户笼统说「挪一下/删几条」时不能把复习节奏任务算进去,要追问
  assert.ok(/点名/.test(prompt))
  assert.ok(/追问/.test(prompt))
})

test('parseBlockedRange:两种常见写法与非法输入', () => {
  assert.deepEqual(parseBlockedRange('今天14:00-18:00有事'), [840, 1080])
  assert.deepEqual(parseBlockedRange('14点到18点'), [840, 1080])
  assert.deepEqual(parseBlockedRange('明天9点到11点30分'), [540, 690])
  assert.equal(parseBlockedRange('没有时段'), null)
  assert.equal(parseBlockedRange('18点到14点'), null)
})

test('确定性兜底:模型降级为 chat 但 note 带日期+时段时,按课表算剩余分钟', () => {
  // 2026-09-29 是周二:课表 08:00-11:30(210m) + 14:00-17:00(180m) = 390m
  const briefWithTimetable = {
    ...input,
    brief: {
      summary: '', goals: [], constraints: [], focus: [], materials: [], notes: [],
      examSubjects: [], fixedCommitments: [], availabilityConfirmed: true, commitmentsConfirmed: true,
      availability: [{ weekday: 2, windows: [{ start: '08:00', end: '11:30' }, { start: '14:00', end: '17:00' }] }],
    },
  }
  // 模型只输出了 chat + note(实测常见行为),原话是「14点到18点」
  const intent = normalizeAdjustIntent(
    { kind: 'chat', note: '今天14:00-18:00有事,该时段不能学习' },
    { ...briefWithTimetable, message: '14点到18点' },
  )
  assert.equal(intent.kind, 'reduce_capacity')
  assert.deepEqual(intent.windows, [{ day: '2026-09-29', minutes: 210, blocked: { start: 14 * 60, end: 18 * 60 } }])
  // 14:00-18:00 与课表重叠 180m,390-180=210;不该出现被占用时长 240
  assert.notEqual(intent.windows[0].minutes, 240)
})

test('确定性兜底:当天无课表/无时段时不误产意图', () => {
  const noWindows = normalizeAdjustIntent({ kind: 'chat', note: '随便聊聊' }, input)
  assert.equal(noWindows.kind, 'chat')
  const noTimetable = normalizeAdjustIntent(
    { kind: 'chat', note: '今天14:00-18:00有事' },
    { ...input, message: '14点到18点', brief: null },
  )
  assert.equal(noTimetable.kind, 'chat')
})

test('确定性兜底:「一整个下午」时段词按课表算剩余(用户截图场景)', () => {
  // 明天=2026-10-08 周四:课表 08:30-11:30(180m) + 14:00-17:00(180m) + 19:00-22:00(180m) = 540m
  // 下午(12:00-18:00)与课表重叠 180m → 剩余 360
  const briefThu = {
    ...input,
    message: '一整个下午没时间了，你看着把明天的调整一下吧。',
    windowTo: '2026-10-20',
    brief: {
      summary: '', goals: [], constraints: [], focus: [], materials: [], notes: [],
      examSubjects: [], fixedCommitments: [], availabilityConfirmed: true, commitmentsConfirmed: true,
      availability: [{ weekday: 4, windows: [{ start: '08:30', end: '11:30' }, { start: '14:00', end: '17:00' }, { start: '19:00', end: '22:00' }] }],
    },
  }
  const intent = normalizeAdjustIntent(
    { kind: 'chat', note: '明天(2026-10-08)整个下午没空,学习时间相应减少' },
    briefThu,
  )
  assert.equal(intent.kind, 'reduce_capacity')
  assert.deepEqual(intent.windows, [{ day: '2026-10-08', minutes: 360, blocked: { start: 12 * 60, end: 18 * 60 } }])
  assert.equal(intent.needClarify, false)
})

test('确定性兜底:「一整天没空」归 unavailable', () => {
  const briefThu = {
    ...input,
    message: '明天一整天都没空',
    windowTo: '2026-10-20',
    brief: {
      summary: '', goals: [], constraints: [], focus: [], materials: [], notes: [],
      examSubjects: [], fixedCommitments: [], availabilityConfirmed: true, commitmentsConfirmed: true,
      availability: [{ weekday: 4, windows: [{ start: '08:30', end: '11:30' }] }],
    },
  }
  const intent = normalizeAdjustIntent(
    { kind: 'chat', note: '明天(2026-10-08)整天没空' },
    briefThu,
  )
  assert.equal(intent.kind, 'unavailable')
  assert.deepEqual(intent.days, ['2026-10-08'])
})

test('矫正:模型把「整段下午没空」误归 unavailable → 按课表改成 reduce_capacity', () => {
  // 明天=周四课表净空闲 540m,下午(12:00-18:00)重叠 180m → 剩余 360
  const briefThu = {
    ...input,
    message: '一整个下午没时间了，你看着把明天的调整一下吧。',
    windowTo: '2026-10-20',
    brief: {
      summary: '', goals: [], constraints: [], focus: [], materials: [], notes: [],
      examSubjects: [], fixedCommitments: [], availabilityConfirmed: true, commitmentsConfirmed: true,
      availability: [{ weekday: 4, windows: [{ start: '08:30', end: '11:30' }, { start: '14:00', end: '17:00' }, { start: '19:00', end: '22:00' }] }],
    },
  }
  const intent = normalizeAdjustIntent(
    { kind: 'unavailable', days: ['2026-10-08'], note: '明天(2026-10-08)整个下午没空,完全不能学' },
    briefThu,
  )
  assert.equal(intent.kind, 'reduce_capacity')
  assert.deepEqual(intent.days, [])
  assert.deepEqual(intent.windows, [{ day: '2026-10-08', minutes: 360, blocked: { start: 12 * 60, end: 18 * 60 } }])
  // 整天表述则保留 unavailable,不矫正
  const wholeDay = normalizeAdjustIntent(
    { kind: 'unavailable', days: ['2026-10-08'], note: '明天(2026-10-08)整天没空' },
    { ...briefThu, message: '明天一整天都没空' },
  )
  assert.equal(wholeDay.kind, 'unavailable')
  assert.deepEqual(wholeDay.days, ['2026-10-08'])
})

test('move_task:任务引用归一化,缺 targetDate 先追问', () => {
  const moved = normalizeAdjustIntent({
    kind: 'move_task',
    tasks: [{ subject: '数学', title: '线性代数', date: '2026-09-30', targetDate: '2026-10-02' }],
  }, input)
  assert.equal(moved.kind, 'move_task')
  assert.equal(moved.needClarify, false)
  assert.deepEqual(moved.tasks, [{ subject: '数学', title: '线性代数', date: '2026-09-30', targetDate: '2026-10-02' }])

  const missingTarget = normalizeAdjustIntent({
    kind: 'move_task',
    tasks: [{ subject: '数学', title: '线性代数' }],
  }, input)
  assert.equal(missingTarget.kind, 'move_task')
  assert.equal(missingTarget.needClarify, true)
  assert.match(missingTarget.clarifyQuestion, /挪到哪天/)
})

test('add_task:缺日期或时长先追问;字段齐全则归一化', () => {
  const ok = normalizeAdjustIntent({
    kind: 'add_task',
    newTasks: [{ subject: '英语', title: '阅读两篇', date: '2026-10-01', minutes: 45 }],
  }, input)
  assert.equal(ok.kind, 'add_task')
  assert.equal(ok.needClarify, false)
  assert.deepEqual(ok.newTasks, [{ subject: '英语', title: '阅读两篇', date: '2026-10-01', minutes: 45 }])

  const missing = normalizeAdjustIntent({
    kind: 'add_task',
    newTasks: [{ subject: '英语', title: '阅读两篇', date: '2026-10-01', minutes: 0 }],
  }, input)
  assert.equal(missing.kind, 'add_task')
  assert.equal(missing.needClarify, true)
  assert.match(missing.clarifyQuestion, /哪一天|多久/)
})

test('drop_task/lock_task:没有任务引用先追问', () => {
  const dropEmpty = normalizeAdjustIntent({ kind: 'drop_task' }, input)
  assert.equal(dropEmpty.needClarify, true)
  assert.match(dropEmpty.clarifyQuestion, /删掉哪一条/)
  const lockEmpty = normalizeAdjustIntent({ kind: 'lock_task' }, input)
  assert.equal(lockEmpty.needClarify, true)
  assert.match(lockEmpty.clarifyQuestion, /锁定哪一条/)

  const lock = normalizeAdjustIntent({
    kind: 'lock_task',
    tasks: [{ subject: '数学', title: '线性代数', date: '2026-09-30' }],
  }, input)
  assert.equal(lock.needClarify, false)
  assert.equal(lock.tasks[0].title, '线性代数')
})

test('adjust_scope:缺少任何数值/日期目标时追问', () => {
  const empty = normalizeAdjustIntent({
    kind: 'adjust_scope',
    scope: [{ subject: '数学' }],
  }, input)
  assert.equal(empty.needClarify, true)
  assert.match(empty.clarifyQuestion, /目标调成多少/)

  const ok = normalizeAdjustIntent({
    kind: 'adjust_scope',
    scope: [{ subject: '数学', remainingMinutes: 1200, milestoneDate: '2026-10-03' }],
  }, input)
  assert.equal(ok.needClarify, false)
  assert.equal(ok.scope[0].remainingMinutes, 1200)
  assert.equal(ok.scope[0].milestoneDate, '2026-10-03')
})

test('日期超出窗口的任务引用 → 先追问', () => {
  const intent = normalizeAdjustIntent({
    kind: 'move_task',
    tasks: [{ subject: '数学', title: '线性代数', date: '2026-09-30', targetDate: '2026-10-20' }],
  }, input)
  assert.equal(intent.needClarify, true)
})

test('clarifyOptions 原样保留并最多 4 个', () => {
  const intent = normalizeAdjustIntent({
    kind: 'chat', needClarify: true,
    clarifyOptions: [
      { label: 'A', value: 'a' }, { label: 'B', value: 'b' },
      { label: 'C', value: 'c' }, { label: 'D', value: 'd' }, { label: 'E', value: 'e' },
    ],
  }, input)
  assert.deepEqual(intent.clarifyOptions.map(option => option.label), ['A', 'B', 'C', 'D'])
})

test('commitments:单双周标注被保留,非法值只丢属性,同键不同 parity 不去重', () => {
  // withCommitments 的去重键含 parity。若这里在归一阶段就把 parity 丢掉,
  // 「单周实习 + 双周实习」会在这里被合成一条,下游再也分不开
  const intent = normalizeAdjustIntent({
    kind: 'change_commitment',
    commitments: [
      { weekday: 4, start: '19:00', end: '21:00', label: '实习', weekParity: 'odd' },
      { weekday: 4, start: '19:00', end: '21:00', label: '实习', weekParity: 'even' },
      { weekday: 4, start: '19:00', end: '21:00', label: '重复的 odd', weekParity: 'odd' },
      { weekday: 4, start: '19:00', end: '21:00', label: '重复的 odd', weekParity: 'odd' },
      { weekday: 5, start: '08:00', end: '10:00', label: '早课', weekParity: '单周' },
      { weekday: 6, start: '09:00', end: '10:00', label: '大写脏值', weekParity: 'EVEN' },
      { weekday: 6, start: '10:00', end: '11:00', label: 'null 脏值', weekParity: null },
    ],
  }, input)
  assert.deepEqual(intent.commitments, [
    { weekday: 4, start: '19:00', end: '21:00', label: '实习', weekParity: 'odd' },
    { weekday: 4, start: '19:00', end: '21:00', label: '实习', weekParity: 'even' },
    { weekday: 4, start: '19:00', end: '21:00', label: '重复的 odd', weekParity: 'odd' },
    { weekday: 5, start: '08:00', end: '10:00', label: '早课' },
    { weekday: 6, start: '09:00', end: '10:00', label: '大写脏值' },
    { weekday: 6, start: '10:00', end: '11:00', label: 'null 脏值' },
  ])
})

test('importance:科目白名单、窗口内日期、级别清洗,最多 8 条', () => {
  const intent = normalizeAdjustIntent({
    kind: 'unavailable',
    days: ['2026-09-30'],
    importance: [
      { subject: '数学', level: 'protect' },
      { subject: '数学', title: '真题', date: '2026-09-30', level: 'elastic' },
      { subject: '物理', level: 'protect' },        // 不在白名单
      { subject: '英语', level: 'bad' },            // 非法级别
      { subject: '英语', date: '2026-10-20', level: 'elastic' }, // 窗口外
      ...Array.from({ length: 10 }, () => ({ subject: '数学', level: 'protect' })),
    ],
  }, input)
  assert.equal(intent.importance?.length, 8)
  assert.deepEqual(intent.importance?.slice(0, 2), [
    { subject: '数学', level: 'protect' },
    { subject: '数学', title: '真题', date: '2026-09-30', level: 'elastic' },
  ])
})

test('horizonDays:只有给出合法值才保留,并夹到 5..14;点名远期日期时自动放宽', () => {
  assert.equal(normalizeAdjustIntent({ kind: 'reschedule' }, input).horizonDays, undefined)
  assert.equal(normalizeAdjustIntent({ kind: 'reschedule', horizonDays: 8 }, input).horizonDays, 8)
  assert.equal(normalizeAdjustIntent({ kind: 'reschedule', horizonDays: 1 }, input).horizonDays, 5)
  assert.equal(normalizeAdjustIntent({ kind: 'reschedule', horizonDays: 99 }, input).horizonDays, 14)
  // input.windowTo=2026-10-06:用户点名最后一天,窗口必须覆盖到那天(8 天)
  const moved = normalizeAdjustIntent({
    kind: 'move_task',
    tasks: [{ subject: '数学', targetDate: '2026-10-06' }],
  }, input)
  assert.equal(moved.horizonDays, 8)
})

test('reschedule:整体重排意图原样保留,无需任务/日期,缺省摘要兜底', () => {
  const intent = normalizeAdjustIntent({ kind: 'reschedule' }, input)
  assert.equal(intent.kind, 'reschedule')
  assert.equal(intent.needClarify, false)
  assert.match(intent.summary, /重排|重新排/)
})

// ---------- 结构性变化:考试日期/长期作息/科目/章节掌握 ----------

test('change_exam_date:考试延期识别为新意图并带新日期(新日期可以超出调整窗口)', () => {
  const intent = normalizeAdjustIntent(
    { kind: 'change_exam_date', examDateChange: { finalDate: '2027-10-27' }, summary: '主观题延期' },
    { message: '主观题延期到 10 月 27 日', today: '2026-12-11', windowTo: '2027-06-08', subjects: ['民法'], brief: null },
  )
  assert.equal(intent.kind, 'change_exam_date')
  assert.equal(intent.examDateChange?.finalDate, '2027-10-27')
  assert.equal(intent.needClarify, false)
})

test('change_exam_date:只改客观题日期时只带 checkpointDate;客观题晚于主观题则清空并追问', () => {
  // 2026-10-10 超出调整窗口(2026-10-06)也算合法:新考试日期本来就在窗口外
  const checkpointOnly = normalizeAdjustIntent(
    { kind: 'change_exam_date', examDateChange: { checkpointDate: '2026-10-10' } }, input)
  assert.equal(checkpointOnly.kind, 'change_exam_date')
  assert.equal(checkpointOnly.examDateChange?.checkpointDate, '2026-10-10')
  assert.equal(checkpointOnly.examDateChange?.finalDate, undefined)
  assert.equal(checkpointOnly.needClarify, false)

  const normal = normalizeAdjustIntent({
    kind: 'change_exam_date',
    examDateChange: { checkpointDate: '2027-09-19', finalDate: '2027-10-27' },
  }, input)
  assert.equal(normal.needClarify, false)
  assert.deepEqual(normal.examDateChange, { checkpointDate: '2027-09-19', finalDate: '2027-10-27' })

  // 顺序反了不猜:清掉两个日期,降级为追问(问清楚再路由)
  const reversed = normalizeAdjustIntent({
    kind: 'change_exam_date',
    examDateChange: { finalDate: '2027-09-19', checkpointDate: '2027-10-27' },
  }, input)
  assert.equal(reversed.kind, 'change_exam_date')
  assert.equal(reversed.needClarify, true)
  assert.equal(reversed.examDateChange, undefined)
  assert.match(reversed.clarifyQuestion, /考试日期/)
})

test('change_exam_date:过去日期/今天/非法格式/缺日期都不路由,先追问', () => {
  for (const examDateChange of [
    { finalDate: '2026-09-28' }, // 过去
    { finalDate: '2026-09-29' }, // 就是今天,不是未来
    { finalDate: '2027/10/27' }, // 格式不对
    {},                          // 没给日期
  ]) {
    const intent = normalizeAdjustIntent({ kind: 'change_exam_date', examDateChange }, input)
    assert.equal(intent.kind, 'change_exam_date')
    assert.equal(intent.needClarify, true)
    assert.equal(intent.examDateChange, undefined)
    assert.match(intent.clarifyQuestion, /考试日期/)
  }
})

test('change_exam_date:夹带窗口外 tasks/newTasks 不影响路由(这些字段对这个 kind 无意义)', () => {
  const intent = normalizeAdjustIntent({
    kind: 'change_exam_date',
    examDateChange: { finalDate: '2027-10-27' },
    // 模型偶尔仍会带出日程字段(甚至窗口外):不能因此把有效的考试日期变更降级成追问
    tasks: [{ subject: '数学', date: '2026-09-30', targetDate: '2026-12-20' }],
    newTasks: [{ subject: '数学', title: '补课', date: '2026-12-20', minutes: 60 }],
  }, input)
  assert.equal(intent.kind, 'change_exam_date')
  assert.equal(intent.needClarify, false)
  assert.equal(intent.examDateChange?.finalDate, '2027-10-27')
})

test('其他 kind 的窗口外 tasks/newTasks 仍然先追问(豁免只限 change_exam_date)', () => {
  const mixed = normalizeAdjustIntent({
    kind: 'add_task',
    newTasks: [
      { subject: '数学', title: '补课', date: '2026-09-30', minutes: 60 },
      { subject: '数学', title: '补课', date: '2026-10-20', minutes: 60 }, // 窗口外 → 越界追问
    ],
  }, input)
  assert.equal(mixed.needClarify, true)
})

test('提示词:考试日期不受调整窗口限制(系统提示与本次消息提示都写明例外)', () => {
  const exemption = '考试日期不受调整窗口限制,可以晚于「最多可以调整到」的日期'
  assert.ok(buildSystemPrompt().includes(exemption), '系统提示缺少考试日期豁免')
  assert.ok(buildUserPrompt(input).includes(exemption), '用户提示缺少考试日期豁免')
  // 其余日期口径保持原样:窗口内之外的日期仍要追问
  assert.ok(buildSystemPrompt().includes('所有日期必须在给定窗口内,超出就追问'))
  assert.ok(buildUserPrompt(input).includes('只允许这个日期及之前,且不早于今天'))
})

test('结构性 kind:长期作息/科目/章节掌握无需额外数据,摘要走兜底文案', () => {
  const availability = normalizeAdjustIntent({ kind: 'change_availability' }, input)
  assert.equal(availability.kind, 'change_availability')
  assert.equal(availability.needClarify, false)
  assert.match(availability.summary, /作息/)

  const subjects = normalizeAdjustIntent({ kind: 'change_subjects' }, input)
  assert.equal(subjects.kind, 'change_subjects')
  assert.match(subjects.summary, /科目/)

  const mastered = normalizeAdjustIntent({ kind: 'change_mastered' }, input)
  assert.equal(mastered.kind, 'change_mastered')
  assert.match(mastered.summary, /掌握|学完/)
})

test('系统提示:结构性变化有独立的 change_* 规则与 examDateChange 字段说明', () => {
  const prompt = buildSystemPrompt()
  for (const kind of ['change_exam_date', 'change_availability', 'change_subjects', 'change_mastered']) {
    assert.ok(prompt.includes(kind), `系统提示缺少 ${kind}`)
  }
  assert.ok(prompt.includes('examDateChange'))
  assert.ok(prompt.includes('长期作息'))
  assert.ok(prompt.includes('某章已学完'))
  // 长期变化不能塞进日程调整
  assert.ok(/不要塞进日程调整|不要把这些长期变化/.test(prompt))
})
