import { chapterCatalog } from './chapterCatalog.js'
import { courseCatalog, isCourseRowId } from './courses.js'
import { homeworkCatalog } from './homeworkCatalog.js'
import { result } from './host.js'

export function* catalogFlow(args) {
  if (args.kind === 'chapters') return yield* chapterCatalog(args)
  if (!args.kind || args.kind === 'courses') {
    const course = yield* courseCatalog(args)
    if (!args.include_chapters || course.status !== 'opened') return course
    // Only list the directory. Never forward a course id or title as a chapter selection.
    const directory = yield* chapterCatalog({})
    return { ...directory, title: course.items[0].title }
  }
  if (isCourseRowId(args.open_id)) {
    if (args.next_page || args.offset || args.folder_id || args.include_chapters) {
      return result('invalid_scope', '选课查作业时仅传 kind=homework 和课程 id，续读请在课内用 list_homework。', { noProgress: true })
    }
    const landing = {}
    const course = yield* courseCatalog({ open_id: args.open_id, read_only: args.read_only }, landing)
    if (course.status !== 'opened') return course
    // A course selection can only list assignments. Never pass its ID or
    // title to the paper selector, even when the titles happen to match.
    const list = yield* homeworkCatalog({}, landing.courseKey)
    return { ...list, title: course.items[0].title }
  }
  return yield* homeworkCatalog(args)
}
