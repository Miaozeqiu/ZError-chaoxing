import { courseIdentity, parameters } from './courses.js'
import { child, clean, click, DocumentChanged, documents, loadDelays, loadTimeout, one, pause, query, result, sameDocument, stableId, urlParts } from './host.js'
import { catalog } from './rules.js'

const rule = catalog.homework
const blocked = (status, message) => result(status, message, { noProgress: true })
const isList = doc => /^\/(?:mooc2|mooc-ans)\/work\/list\/?$/i.test(urlParts(doc.url).path)

function* readHeader(doc) {
  const header = yield* query(doc, '.filter input, .filter .operate-list-group, .work-progress-box, .pageDiv .xl-nextPage, .pageDiv .xl-active, .task-list .no-data, .task-list .empty, .loading, [aria-busy="true"]', 40, 0, ['aria-busy'])
  const controls = header.nodes.filter(n => n.visible)
  const hasClass = (node, name) => node.attributes.class.split(/\s+/).includes(name)
  if (header.truncated || controls.some(n => hasClass(n, 'loading') || n.attributes['aria-busy'] === 'true')) return { busy: true }
  const inputs = controls.filter(n => n.tag === 'input' && n.attributes.type !== 'hidden')
  const labels = controls.filter(n => hasClass(n, 'operate-list-group'))
  const index = labels.findIndex(n => clean(n.text) === '全部')
  const filter = index >= 0 && inputs.length === labels.length ? inputs[index] : null
  const count = clean(controls.find(n => hasClass(n, 'work-progress-box'))?.text).match(/^(\d{1,6})\s*\/\s*(\d{1,6})$/)
  const progress = count && +count[1] <= +count[2] ? { completed: +count[1], total: +count[2] } : undefined
  const next = controls.find(n => hasClass(n, 'xl-nextPage') && !hasClass(n, 'xl-disabled') && !n.disabled && n.attributes['aria-disabled'] !== 'true')
  const page = clean(controls.find(n => hasClass(n, 'xl-active'))?.text)
  const paginated = !!page || controls.some(n => hasClass(n, 'xl-nextPage'))
  const empty = controls.some(n => /^(?:暂无作业|没有作业|暂无数据)$/.test(clean(n.text)))
  return { filter, filtered: Boolean(inputs.length || labels.length) && !filter?.checked, progress, next, page, paginated, empty }
}

// Join headings and status fields by their actual parent locator, never by parallel array index.
function* readItems(doc, rows) {
  const items = []
  for (let i = 0; i < rows.length; i += 10) {
    const batch = rows.slice(i, i + 10)
    const first = batch[0].index, last = batch.at(-1).index
    const selector = rule.rows + ':nth-child(n+' + first + '):nth-child(-n+' + last + ')'
    const fieldsSelector = '.overHidden2,.titTxt,.workName,.work-title,.status,.deadline,.endTime,.end-time'
    const details = yield* query(doc, selector + ' :is(' + fieldsSelector + ')', 40)
    for (const node of batch) {
      if (!node.selector || node.textTruncated) return null
      let fields = details.nodes.filter(n => n.visible && n.selector.startsWith(node.selector + ' > '))
      // The page may insert a non-assignment element between two rows.
      if (!fields.length || details.truncated) fields = (yield* query(doc, child(node, fieldsSelector), 12)).nodes.filter(n => n.visible)
      const field = pattern => clean(fields.find(n => pattern.test(n.attributes.class))?.text)
      const title = (field(/\b(?:overHidden2|titTxt|workName|work-title)\b/) || clean(node.attributes.title)).slice(0, 320)
      if (!title) return null
      const rest = clean(node.text).replace(title, '').trim()
      const status = field(/\bstatus\b/) || rest.match(/未提交|已提交|未交|已交|待批阅|已批阅|已退回|已完成|未完成|已截止/)?.[0] || '未知'
      const deadline = field(/\b(?:deadline|endTime|end-time)\b/) ||
        rest.match(/(?:截止(?:时间|日期)?|结束时间)\s*[:：]?\s*((?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/)?.[1] || ''
      items.push({ id: stableId([doc, node.selector, title]), title, kind: 'homework', status: status.slice(0, 120), deadline: deadline.slice(0, 100), url: '' })
    }
  }
  return items
}

// Selection arguments are intentionally unavailable to this list-only tool.
export function* listHomework({ offset, next_page }) {
  return yield* homeworkCatalog({ offset, next_page })
}

export function* homeworkCatalog(args, courseKey) {
  if (args.next_page && args.offset) return blocked('invalid_offset', '翻页时请从新页首条开始。')
  if (args.read_only && args.next_page) return blocked('read_only', '只读模式不会翻页。')
  if (args.open_id && !/^[\da-f]{1,8}-[\da-f]{1,8}$/.test(args.open_id)) return blocked('invalid_id', '请使用刚读取的学生课程或作业 id，不使用名称或网址。')
  let entered = false, switched = false, previousPage, zeroCandidate, checkedZero = false
  const offset = args.offset || 0
  // The menu, filter and pager each start a new load. Allow quick probes
  // after a late click without resetting the full backoff or replaying it.
  const delays = [...loadDelays]
  const afterClick = attempt => {
    if (attempt >= 3) delays.splice(attempt + 1, 0, 200, 400, 800)
  }
  for (const [attempt, delay] of delays.entries()) {
    if (delay) yield* pause(delay)
    const previousZero = zeroCandidate
    zeroCandidate = undefined
    const all = yield* documents(), course = courseIdentity(all[0].url)
    if (courseKey && course?.key !== courseKey) return blocked('course_changed', '课程已变化，请重新确认课程。')
    courseKey = course?.key
    const lists = all.filter(isList)
    if (lists.length > 1) return blocked('ambiguous', '有多个作业列表，无法确定当前课程。')
    const doc = lists[0]
    try {
      if (!doc) {
        if (entered || switched || previousPage) continue
        if (args.read_only || args.next_page || !course?.clazz) return blocked('not_found', '尚未打开作业列表。个人空间请用 catalog({"kind":"homework","open_id":"所选课程id"})，已在学生课程页用 list_homework({})。')
        const entry = yield* one(all[0], rule.entry, true)
        if (!entry || entry.disabled) continue
        yield* click(all[0], entry)
        entered = true
        afterClick(attempt)
        continue
      }
      const params = parameters(doc.url)
      if (doc !== all[0] && (!course?.clazz || params?.courseid !== course.courseId || (params.classid || params.clazzid) !== course.clazz)) {
        return blocked('course_unconfirmed', '作业页与当前课程或班级不符。')
      }
      const header = yield* readHeader(doc)
      if (header.busy) continue
      if (header.filtered) {
        if (switched) continue
        if (args.read_only || args.next_page) return blocked('filtered', '未确认“全部”筛选，不能据此汇总课程作业。')
        if (!header.filter || header.filter.disabled) continue
        yield* click(doc, header.filter)
        switched = true
        afterClick(attempt)
        continue
      }
      const found = yield* query(doc, rule.rows, 40, offset)
      const fingerprint = stableId(found.nodes.map(n => clean(n.text)))
      if (args.next_page && !previousPage) {
        if (!header.next) return blocked('no_next_page', '未观察到可用的下一页控件。')
        previousPage = { fingerprint, page: header.page }
        yield* click(doc, header.next)
        afterClick(attempt)
        continue
      }
      if (previousPage && (previousPage.fingerprint === fingerprint || previousPage.page && previousPage.page === header.page)) continue
      const progress = header.progress
      if (!found.total) {
        if (progress?.total || header.next || previousPage || offset) continue
        if (!header.empty && (progress?.total !== 0 || !header.filter?.checked)) continue
        // 0/0 may be a placeholder. Switching to "all" can also leave the
        // previous filter's empty message visible while new rows are requested.
        if ((!header.empty || switched || entered) && !sameDocument(previousZero, doc)) {
          zeroCandidate = doc
          if (!checkedZero) delays.splice(attempt + 1, 0, 1500)
          checkedZero = true
          continue
        }
      }
      if (progress && progress.total < found.total) continue
      if (progress && progress.total > found.total && !header.paginated && !previousPage) continue
      if (!found.nodes.length && found.total) return blocked('invalid_offset', '偏移量超出本页条目数。')
      if (found.nodes.some(n => !n.visible)) continue
      const items = yield* readItems(doc, found.nodes)
      if (!items) continue
      const next_offset = found.truncated ? offset + found.nodes.length : -1
      const has_next_page = Boolean(header.next)
      const all_read = !offset && !previousPage && !has_next_page && next_offset === -1 && (progress ? progress.total === items.length : header.empty && !items.length)
      const meta = { items, total: found.total, next_offset, has_next_page, all_read, progress }
      if (args.open_id) {
        const matches = items.filter(item => item.id === args.open_id)
        if (matches.length !== 1) return result('ambiguous', '请使用刚读取的唯一作业 id。', meta)
        if (args.read_only) return result('homework', '只读核对作业，没有打开。', { items: matches })
        yield* click(doc, found.nodes[items.indexOf(matches[0])])
        return result('opened', '已点击匹配作业，请核对落地页。', { items: matches })
      }
      return result('listed', (all_read ? '已读全部作业，查询可直接汇总。' : '仅确认本批作业。') + 'deadline 为空表示列表未显示截止时间，不搜索外层网页。作业与章节测验分别统计，同名不能证明是同一项。', meta)
    } catch (error) {
      if (!(error instanceof DocumentChanged)) throw error
    }
  }
  return loadTimeout('list_unconfirmed', '作业列表尚未加载完整或未确认翻页，不能推断没有作业，不搜索外层网页。')
}
