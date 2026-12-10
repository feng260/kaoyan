import type { SpecWeek } from './planSpec'
import type { SyllabusPlan } from './knowledge/syllabus'
import type { RefineBlockWeek, WeekChapterSets } from './refineStage'

/** 细化块上限：超过 8 周的阶段必须分块，块内变体与周 1:1，杜绝变体循环复用 */
export const MAX_BLOCK_WEEKS = 8

export function chunkWeeks(weeks: SpecWeek[], size = MAX_BLOCK_WEEKS): SpecWeek[][] {
  const chunks: SpecWeek[][] = []
  for (let index = 0; index < weeks.length; index += size) chunks.push(weeks.slice(index, index + size))
  return chunks
}

function unitsForWeek(syllabus: SyllabusPlan | null, subject: string, weekStart: string) {
  if (!syllabus) return []
  return (syllabus.subjects.find(item => item.subject === subject)?.units ?? [])
    .filter(unit => unit.weekStart === weekStart)
}

/** 一个块的逐周单元清单（prompt 用）：按科分组，周内列出该科本周所有单元 */
export function blockWeekUnits(weeks: SpecWeek[], syllabus: SyllabusPlan, subjectNames: string[]): RefineBlockWeek[] {
  return weeks.map(week => ({
    startDate: week.startDate,
    endDate: week.endDate,
    targetMinutes: week.targetMinutes,
    units: subjectNames.flatMap(subject => unitsForWeek(syllabus, subject, week.startDate).map(unit => ({
      subject,
      chapterIds: unit.chapterIds,
      chapterTitles: unit.chapterTitles,
      title: unit.title,
      kind: unit.kind,
      mastered: unit.mastered,
      minutes: unit.minutes,
    }))),
  }))
}

/** 一个块的逐周、逐科章节允许集（normalize 校验用），周序与 blockWeekUnits 严格对齐 */
export function blockChapterSets(weeks: SpecWeek[], syllabus: SyllabusPlan, subjectNames: string[]): WeekChapterSets {
  return weeks.map(week => {
    const perSubject = new Map<string, Map<string, { title: string; kind: 'learn' | 'practice' | 'review'; mastered: boolean }>>()
    for (const subject of subjectNames) {
      const units = unitsForWeek(syllabus, subject, week.startDate)
      if (!units.length) continue
      const map = new Map<string, { title: string; kind: 'learn' | 'practice' | 'review'; mastered: boolean }>()
      for (const unit of units) {
        unit.chapterIds.forEach((chapterId, index) => {
          map.set(chapterId, { title: unit.chapterTitles[index] ?? chapterId, kind: unit.kind, mastered: unit.mastered })
        })
      }
      perSubject.set(subject, map)
    }
    return perSubject
  })
}

export function hasUnits(weeks: RefineBlockWeek[]): boolean {
  return weeks.some(week => week.units.length > 0)
}