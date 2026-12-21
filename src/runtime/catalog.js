import { chapterCatalog } from './chapterCatalog.js'
import { courseCatalog } from './courses.js'
import { homeworkCatalog } from './homeworkCatalog.js'

export function* catalogFlow(args) {
  if (args.kind === 'chapters') return yield* chapterCatalog(args)
  if (!args.kind || args.kind === 'courses') {
    const course = yield* courseCatalog(args)
    if (!args.include_chapters || course.status !== 'opened') return course
    // Only list the directory. Never forward a course id or title as a chapter selection.
    const directory = yield* chapterCatalog({})
    return { ...directory, title: course.items[0].title }
  }
  return yield* homeworkCatalog(args)
}
