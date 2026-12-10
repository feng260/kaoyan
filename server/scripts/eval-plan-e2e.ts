// server/scripts/eval-plan-e2e.ts
/**
 * 端到端评测:真实 LLM 跑 golden fixtures,输出可比较的指标快照。
 * 不进 CI(有模型成本与随机性),发版前手动执行。
 *
 *   npx tsx scripts/eval-plan-e2e.ts --list
 *   npx tsx scripts/eval-plan-e2e.ts --runs 2 --out ../docs/superpowers/evals/2026-12-10-baseline.json
 *
 * 与生产同一条链路:buildPlanBudget → generateAiPlan(骨架/细化/修复/评审/文档) → evaluatePlan。
 * 不落库、不走 HTTP、不走 job;生成失败会记录并让脚本以非零码退出。
 */
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { dayStart } from '../src/modules/planning/schemas'
import { generateAiPlan } from '../src/modules/planning/aiGenerator'
import { buildPlanBudget } from '../src/modules/planning/planBudget'
import { evaluatePlan, type PlanMetrics } from '../src/modules/planning/eval'
import type { PlanBrief } from '../src/modules/planning/document'
import { allFixtures } from './eval-profiles'
import { materializeFixture, type EvalFixture } from './eval-profiles/types'

type Args = { list: boolean; runs: number; fixtures: string[]; out: string | null }

/** 取 flag 后面的值;缺值或下一个 token 又是 flag 时报一行用法错误,避免静默回退到默认值(付费跑批代价高) */
function nextValue(argv: string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value === '' || value.startsWith('--')) throw new Error(`${flag} 需要一个值`)
  return value
}

function parseArgs(argv: string[]): Args {
  const args: Args = { list: false, runs: 2, fixtures: [], out: null }
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index]
    if (flag === '--list') args.list = true
    else if (flag === '--runs') {
      const raw = nextValue(argv, index, flag)
      const runs = Number(raw)
      if (!Number.isInteger(runs) || runs < 1) throw new Error(`${flag} 需要 >= 1 的整数，收到 ${raw}`)
      args.runs = runs
      index++
    } else if (flag === '--fixtures') {
      const names = nextValue(argv, index, flag).split(',').map(item => item.trim()).filter(Boolean)
      if (!names.length) throw new Error(`${flag} 需要一个值`)
      args.fixtures = names
      index++
    } else if (flag === '--out') {
      args.out = nextValue(argv, index, flag)
      index++
    } else throw new Error(`未知参数 ${flag}`)
  }
  return args
}

type FixtureResult = {
  name: string
  runs: Array<{ metrics: PlanMetrics; wallClockMs: number }>
  failedAttempts: Array<{ attempt: number; error: string }>
}

function summarize(values: number[]): { mean: number; min: number; max: number } {
  const mean = Math.round(values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length) * 1000) / 1000
  return { mean, min: Math.min(...values), max: Math.max(...values) }
}

async function runFixture(fixture: EvalFixture, runs: number): Promise<FixtureResult> {
  const today = dayStart(new Date())
  const materialized = materializeFixture(fixture, today)
  const brief = materialized.brief as PlanBrief
  const budget = buildPlanBudget(brief, today, materialized.examDate)
  if (budget.shortfallMinutes > 0) {
    throw new Error(`${fixture.name}: fixture 本身排不下（缺口 ${budget.shortfallMinutes} 分钟），先下调 remainingMinutes 或提高 availability`)
  }
  const results: FixtureResult['runs'] = []
  const failedAttempts: FixtureResult['failedAttempts'] = []
  for (let attempt = 1; attempt <= runs; attempt++) {
    const startedAt = Date.now()
    try {
      const result = await generateAiPlan({
        ...materialized.profile,
        startDate: today,
        brief,
        budget,
        onProgress: progress => {
          process.stderr.write(`[${fixture.name} ${attempt}/${runs}] ${progress.percent}% ${progress.message}\n`)
        },
      })
      results.push({ metrics: evaluatePlan(result.spec, result.plan), wallClockMs: Date.now() - startedAt })
    } catch (error) {
      // 单次尝试失败不丢已付费成功的 runs;错误记录到 fixture 结果里,由上层决定退出码
      failedAttempts.push({ attempt, error: (error as Error)?.message ?? String(error) })
    }
  }
  return { name: fixture.name, runs: results, failedAttempts }
}

function buildSnapshot(startedAt: string, runs: number, fixtures: FixtureResult[], failures: string[]): object {
  return {
    generatedAt: startedAt,
    runsPerFixture: runs,
    model: process.env.LLM_MODEL || 'deepseek-flash', // 与 src/config/env.ts 里 llm.model 的默认值保持一致
    fixtures: fixtures.map(fixture => ({
      name: fixture.name,
      wallClockMs: summarize(fixture.runs.map(run => run.wallClockMs)),
      metrics: {
        utilization: summarize(fixture.runs.map(run => run.metrics.utilization)),
        repeatedWeeks: summarize(fixture.runs.map(run => run.metrics.repeatedWeeks)),
        titleSpecificity: summarize(fixture.runs.map(run => run.metrics.titleSpecificity)),
        distinctTitles: summarize(fixture.runs.map(run => run.metrics.distinctTitles)),
        slotCoverage: summarize(fixture.runs.map(run => run.metrics.slotCoverage)),
        errorCount: summarize(fixture.runs.map(run => run.metrics.errorCount)),
        warningCount: summarize(fixture.runs.map(run => run.metrics.warningCount)),
        items: summarize(fixture.runs.map(run => run.metrics.items)),
        chapterCoverage: summarize(fixture.runs.map(run => run.metrics.chapterCoverage)),
        chapterDrift: summarize(fixture.runs.map(run => run.metrics.chapterDrift)),
        chapterTitleRatio: summarize(fixture.runs.map(run => run.metrics.chapterTitleRatio)),
        stretchP50: summarize(fixture.runs.map(run => run.metrics.unitStretch.p50)),
        stretchP95: summarize(fixture.runs.map(run => run.metrics.unitStretch.p95)),
        stretchRate: summarize(fixture.runs.map(run => run.metrics.stretchRate)),
        roundOverflowUnits: summarize(fixture.runs.map(run => run.metrics.roundOverflowUnits)),
        stretchSplitUnits: summarize(fixture.runs.map(run => run.metrics.stretchSplitUnits)),
        personalityTilt: summarize(fixture.runs.map(run => run.metrics.personalityTilt)),
      },
      subjects: fixture.runs[0]?.metrics.subjects ?? [],
      issuesByCode: fixture.runs[0]?.metrics.issuesByCode ?? {},
      failedAttempts: fixture.failedAttempts,
    })),
    failures,
  }
}

/** 写快照到 --out 解析后的绝对路径;返回该路径。相对路径按 cwd 解析,目录不存在时自动创建;先写临时文件再原子替换,避免中途崩溃留下截断的 JSON */
function writeSnapshot(outPath: string, snapshot: object): string {
  const path = resolve(process.cwd(), outPath)
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp`
  writeFileSync(temp, JSON.stringify(snapshot, null, 2))
  renameSync(temp, path)
  return path
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const selected = args.fixtures.length
    ? allFixtures.filter(fixture => args.fixtures.includes(fixture.name))
    : allFixtures
  if (args.fixtures.length && selected.length !== args.fixtures.length) {
    throw new Error(`--fixtures 有未命中的名字: ${args.fixtures.filter(name => !selected.some(fixture => fixture.name === name)).join(', ')}`)
  }
  if (args.list) {
    for (const fixture of selected) {
      console.log(`${fixture.name}\t${fixture.horizonDays} 天\t${fixture.subjects.map(subject => subject.name).join(' / ')}`)
    }
    return
  }

  const startedAt = new Date().toISOString()
  const fixtures: FixtureResult[] = []
  const failures: string[] = []
  for (const fixture of selected) {
    try {
      const result = await runFixture(fixture, args.runs)
      if (result.runs.length) fixtures.push(result)
      else failures.push(`${fixture.name}: 全部 ${args.runs} 次尝试失败 — ${result.failedAttempts.map(item => `#${item.attempt} ${item.error}`).join('; ')}`)
    } catch (error) {
      failures.push(`${fixture.name}: ${(error as Error)?.message ?? error}`)
    }
    // 每跑完一个 fixture 就落盘一次,避免长跑批中途被杀时已付费的生成全部丢失;落盘失败只告警,不中止
    if (args.out) {
      try {
        const path = writeSnapshot(args.out, buildSnapshot(startedAt, args.runs, fixtures, failures))
        console.error(`[snapshot] 已落盘 ${fixtures.length + failures.length} 份 fixture: ${path}`)
      } catch (error) {
        console.error(`[snapshot] 增量落盘失败: ${(error as Error)?.message ?? error}`)
      }
    }
  }
  const failedAttemptCount = fixtures.reduce((sum, fixture) => sum + fixture.failedAttempts.length, 0)

  const snapshot = buildSnapshot(startedAt, args.runs, fixtures, failures)

  const output = JSON.stringify(snapshot, null, 2)
  if (args.out) {
    const path = writeSnapshot(args.out, snapshot)
    console.log(`\n快照已写入 ${path}`)
  }
  console.log(output)
  if (failures.length || failedAttemptCount) {
    console.error(`\n${failures.length} 个 fixture 运行失败，${failedAttemptCount} 次尝试失败`)
    process.exit(1)
  }
}

main().catch(error => {
  // 只打一行 message,避免参数用法错误刷一屏堆栈
  console.error((error as Error)?.message ?? error)
  process.exit(1)
})