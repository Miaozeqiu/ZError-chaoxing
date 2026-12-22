import { documents, result, click, loadTimeout, clean } from './host.js'
import { courseIdentity } from './courses.js'
import { directoryState, waitForChapter } from './chapterState.js'
import { openDirectory } from './study.js'
export function* chapterCatalog(args) {
  const all = yield* documents(), course = courseIdentity(all[0].url)
  if (!course?.clazz) return result('course_unconfirmed', '从学生课表选课后，用 catalog({"kind":"courses","open_id":"所选id","include_chapters":true}) 打开并查看目录。', { noProgress: true })
  const directory = args.read_only ? yield* directoryState(course.key, all) : yield* openDirectory(course.key)
  if (directory.timedOut) return loadTimeout(directory.error, '未等到目标课程的章节目录。')
  if (directory.empty) return result(args.open_id || args.title ? 'chapter_unavailable' : 'listed',
    '目标课程明确显示「暂无章节内容」。', { items: [], total: 0, next_offset: -1, complete: false, ...(args.open_id || args.title ? { noProgress: true } : {}) })
  if (directory.error || !directory.chapters.length) return result(directory.error || 'directory_unavailable', args.read_only && directory.error === 'directory_unavailable'
    ? '目录尚未展开。查看目录用 catalog({"kind":"chapters"})，工具只展开目录，不进入小节。'
    : '尚未确认学生章节目录。', { noProgress: true })
  const items = directory.chapters.map(row => ({ id: row.key, title: [row.number,row.title].filter(Boolean).join(' '), kind: 'chapters', status: directory.noTasks ? 'no_tasks' : directory.inconsistent ? 'unknown' : row.complete ? 'complete' : row.pending ? 'pending' : 'unknown', url: '' }))
  if (args.open_id || args.title) {
    const key = value => clean(value).normalize('NFKC').replace(/\s/g,'')
    const matches = directory.chapters.filter(row => args.open_id ? row.key === args.open_id : key(row.title) === key(args.title) || key(row.number) === key(args.title))
    if (matches.length !== 1 || directory.truncated && !args.open_id) return result('ambiguous', '未确认唯一章节，请使用刚读取的 id。', { items: items.slice(0,40), total: directory.total })
    if (args.read_only) return result('chapter', '只读核对章节，没有打开。', { items: items.filter(row => row.id === matches[0].key) })
    const row = matches[0]
    if (!row.node?.visible || row.node.disabled) return result('chapter_unavailable', '无法确认唯一章节入口。', { noProgress: true })
    yield* click(row.document,row.node)
    const state = yield* waitForChapter(row.key)
    if (state.error === 'chapter_unconfirmed') return loadTimeout(state.error, '已请求打开章节，尚未确认目标页。')
    if (state.error) return result(state.error, '无法唯一确认目标章节，已停止。', { noProgress: true })
    return result('opened','已核对目标章节落地页。',{ items: items.filter(item => item.id === row.key) })
  }
  const offset=args.offset||0
  const message = directory.noTasks ? '目录显示 0/0 个任务点，章节可阅读，未确认学习完成。'
    : directory.inconsistent ? '课程总进度与章节计数不一致，尚不能确认完成。' : '已读取章节计数；未知任务和未读目录不视为完成。'
  return result('listed', message, { items:items.slice(offset,offset+40), total:directory.total, next_offset:offset+40<items.length?offset+40:-1 })
}
