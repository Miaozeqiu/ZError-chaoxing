import { call, documents, query, nodes, one, child, clean, result, urlParts, DocumentChanged, loadDelays, waitForNavigation } from './host.js'
import { courseIdentity, parameters } from './courses.js'
import { chapterRules, jobKinds } from './chapters.ts'
const digits = value => /^\d+$/.test(value || '')
export function chapterIdentity(value) {
  const course = courseIdentity(value), params = parameters(value), path = urlParts(value).path
  const chapterId = params?.chapterid || params?.knowledgeid || ''
  return course?.clazz && /\/mycourse\/studentstudy\/?$/i.test(path) && digits(chapterId) ? { ...course, chapterId, key: course.key + ':' + chapterId } : null
}
function cardIdentity(value) {
  const params = parameters(value), path = urlParts(value).path
  const courseId = params?.courseid, clazz = params?.clazzid || params?.classid, chapterId = params?.knowledgeid
  return /\/knowledge\/cards\/?$/i.test(path) && [courseId,clazz,chapterId,params?.num].every(digits)
    ? { key: [courseId,clazz,chapterId].join(':'), tab: Number(params.num) + 1 } : null
}
export function* readAll(document, selector, cap = 1000, attributes) {
  const rows = []; let offset = 0, total = 0
  while (rows.length < cap) {
    const page = yield* query(document, selector, Math.min(40, cap - rows.length), offset, attributes)
    total = page.total; rows.push(...page.nodes)
    if (!page.truncated || !page.nodes.length) break
    offset += page.nodes.length
  }
  return { nodes: rows, total, truncated: rows.length < total }
}
// Group by the closest row in the host's structural locator. A parent heading
// must never acquire the badge, counter or title of a nested child.
function rowMetadata(rows, metadata) {
  const groups = new Map(rows.map(row => [row.selector, []]))
  for (const node of metadata) {
    if (/(?:^|\s)(?:chapter_item|posCatalog_select)(?:\s|$)/.test(node.attributes.class)) {
      groups.set(node.selector, [])
      continue
    }
    const path = node.selector
    for (let end = path.lastIndexOf(' > '); end > 0; end = path.lastIndexOf(' > ', end - 1)) {
      const group = groups.get(path.slice(0, end))
      if (group) { group.push(node); break }
    }
  }
  return groups
}
const matching = (children, rule) => children.filter(node => node.attributes.class.split(/\s+/).includes(rule.slice(1)))
function* progressOf(document, children, rules) {
  const badges = matching(children, rules.badge).filter(node => node.visible)
  const hidden = matching(children, rules.hiddenCount)
  let remaining = badges.length === 1 && digits(clean(badges[0].text)) ? Number(clean(badges[0].text)) : -1
  let pending = remaining > 0
  if (!pending && hidden.length === 1 && hidden[0].hasValue && hidden[0].selector) {
    const zero = yield* call('document.compare', { document, selector: hidden[0].selector, text: '0' })
    remaining = zero.matches === true ? 0 : -1
    pending = zero.matches === false
  } else if (!pending && matching(children, rules.completed).some(node => node.visible)) remaining = 0
  return { remaining, pending, complete: remaining === 0 }
}
// Student study pages replace the directory iframe with a course tree.
// Only use its unique, active, course-bound tree. Never infer completion
// from a missing badge, or click a matching title in the page body.
function* sidebarDirectory(document, identity) {
  const rules = chapterRules.sidebar
  const found = yield* readAll(document, rules.target, 160)
  const active = found.nodes.filter(row => row.attributes.class.split(/\s+/).includes('posCatalog_active'))
  if (active.length !== 1 || active[0].attributes.id !== 'cur' + identity.chapterId) return { error: 'directory_unavailable' }
  const selector = [rules.row, rules.name, rules.number, rules.badge, rules.completed, rules.hiddenCount].join(',')
  const metadata = yield* readAll(document, rules.target + ' :is(' + selector + ')', 1200)
  const groups = rowMetadata(found.nodes, metadata.nodes)
  const seen = new Set(), chapters = []
  for (const row of found.nodes) {
    const id = row.attributes.id.slice(3)
    if (!digits(id) || !row.selector) continue
    if (seen.has(id)) return { error: 'ambiguous_directory' }
    seen.add(id)
    const children = groups.get(row.selector)
    const names = matching(children, rules.name), numbers = matching(children, rules.number)
    if (names.length !== 1 || numbers.length !== 1) continue
    const title = clean(names[0].attributes.title || names[0].text), number = clean(numbers[0].text)
    if (!title || !number) continue
    const progress = yield* progressOf(document, children, rules)
    const key = identity.courseId + ':' + identity.clazz + ':' + id
    // In the classic student tree the click handler lives on the title
    // span. A click on the middle of the surrounding div can miss it.
    const target = row.tag === 'div' ? names[0] : row
    chapters.push({ key, id, title, number, ...progress, document,
      node: row.visible && !row.disabled && row.attributes['aria-disabled'] !== 'true' &&
        target.visible && !target.disabled && target.attributes['aria-disabled'] !== 'true' ? target : undefined })
  }
  if (!chapters.some(row => row.key === identity.key)) return { error: 'directory_unavailable' }
  return { courseKey: identity.courseId + ':' + identity.clazz, document, chapters, total: found.total, sidebar: true,
    truncated: found.truncated || metadata.truncated || chapters.length !== found.total,
    completed: chapters.filter(row => row.complete).length, pending: chapters.filter(row => row.pending).length,
    unknown: chapters.filter(row => !row.complete && !row.pending).length }
}

export function* directoryState(expectedCourse, existing) {
  const all = existing || (yield* documents())
  let selected
  for (const document of all) {
    const course = courseIdentity(document.url)
    if (!course?.clazz || expectedCourse && course.key !== expectedCourse || !/\/mycourse\/studentcourse\/?$/i.test(urlParts(document.url).path)) continue
    if (selected) return { error: 'ambiguous_directory' }
    selected = { document, course }
  }
  if (!selected) {
    const identity = chapterIdentity(all[0].url)
    if (!identity || (expectedCourse && identity.courseId + ':' + identity.clazz !== expectedCourse)) return { error: 'directory_unavailable' }
    return yield* sidebarDirectory(all[0], identity)
  }
  const { document, course } = selected
  if ((yield* nodes(document, '[aria-busy="true"],.catalog_loading,.chapter_loading,.catalog_list .loading,.chapter_list .loading')).some(node => node.visible)) return { error: 'directory_loading' }
  const rows = yield* readAll(document, '.chapter_item[id^="cur"]', 160)
  if (!rows.total) {
    // The student directory shows 0/0 even before rendering. Only its own
    // visible empty notice is evidence that no chapters have been published.
    const empty = yield* one(document, '.nodata > p', true)
    if (clean(empty?.text) === '暂无章节内容') return { courseKey: course.key, document, chapters: [], total: 0, empty: true }
    return { error: 'directory_loading' }
  }
  // Collect heading/badge metadata in pages rather than evaluating a page script or issuing one read per field.
  const metadata = yield* readAll(document, '.chapter_item[id^="cur"] :is(.chapter_item[id^="cur"],.catalog_name,.catalog_sbar,.catalog_points_yi,.knowledgeJobCount,.icon_yiwanc)', 1600)
  const links = yield* readAll(document, chapterRules.directory.row, 160)
  const groups = rowMetadata(rows.nodes, metadata.nodes), rules = chapterRules.directory
  const chapters = []
  for (const row of rows.nodes) {
    const id = row.attributes.id?.slice(3), children = groups.get(row.selector)
    if (!digits(id)) continue
    const named = matching(children, rules.name)[0], number = matching(children, rules.number)[0]
    const title = clean(row.attributes.title || named?.text).slice(0, 160)
    if (!title) continue
    const progress = yield* progressOf(document, children, rules)
    const direct = links.nodes.filter(node => node.selector.startsWith(row.selector + ' > ') && !node.selector.slice(row.selector.length + 3).includes(' > '))
    const target = !links.truncated && direct.length === 1 ? direct[0] : undefined
    chapters.push({ id, key: course.key + ':' + id, title, number: clean(number?.text), ...progress, node: target, document })
  }
  // A zero on every row means nothing remains. The enrolled course's own
  // summary distinguishes 0/0 from an actually credited course.
  let noTasks = false, inconsistent = false
  if (chapters.length && chapters.every(row => row.complete)) {
    const header = yield* one(document, '.chapter_head > .xs_head_name', true)
    const total = /^已完成任务点[:：](\d+)\/(\d+)$/.exec(clean(header?.text).replace(/\s/g, ''))
    if (total) {
      noTasks = Number(total[1]) === 0 && Number(total[2]) === 0
      inconsistent = Number(total[1]) !== Number(total[2])
    }
  }
  return { courseKey: course.key, document, chapters, noTasks, inconsistent, total: rows.total, truncated: rows.truncated || links.truncated || metadata.truncated || chapters.length !== rows.total,
    completed: chapters.filter(row => row.complete).length, pending: chapters.filter(row => row.pending).length, unknown: chapters.filter(row => !row.complete && !row.pending).length }
}
export function* waitForChapter(key, resuming = false) {
  const course = key.split(':').slice(0, 2).join(':')
  for (const delay of loadDelays) {
    if (delay) yield* waitForNavigation(delay)
    try {
      const all = yield* documents(), root = courseIdentity(all[0].url)
      // Resuming requires a real DOM observation, even if the old page never redirects.
      if (resuming) { yield* one(all[0], 'body'); resuming = false }
      if (root?.clazz && root.key !== course) return { error: 'workflow_mismatch' }
      if (!all.some(doc => chapterIdentity(doc.url)?.key === key)) continue
      const state = yield* readChapterState(all)
      if (!state.error && state.key === key) return state
      if (state.error && state.error !== 'chapter_unconfirmed') return state
    } catch (error) {
      if (!(error instanceof DocumentChanged)) throw error
    }
  }
  return { error: 'chapter_unconfirmed' }
}
// A zero in the course tree can precede the actual card and its task icons.
// Keep the aggregate unknown until the current card no longer contradicts it.
function unconfirmed(state) {
  return state.complete ? { ...state, complete: false, remaining: -1, pending: state.jobs.some(job => !job.done) } : state
}
function statusText(text) {
  const value = clean(text)
  return /^(?:验证|错误|失败|异常|出错)[\s.…。!！]*$/.test(value)
    || /^(?:正在加载(?:内容|数据|页面|课件)?|加载中|请稍候|请稍等|稍后重试|loading|安全验证|人机验证|验证码|验证失败|(?:网络|系统|页面|请求|数据|资源|课件|内容|加载)(?:加载)?(?:出错|错误|异常|失败))(?:[\s.…。!！,，:：]|$)/i.test(value)
    || /(?:请(?:先)?(?:完成|进行|通过)(?:以下|下方|安全|人机|滑块)?验证|请(?:点击|拖动)滑块|请稍后重试|请刷新页面重试)/.test(value)
}
export function* readChapterState(existing) {
  const all = existing || (yield* documents()), rootCourse = courseIdentity(all[0].url)
  const chapters = all.filter(document => { const identity = chapterIdentity(document.url); return identity && (!rootCourse || identity.courseId === rootCourse.courseId && (!rootCourse.clazz || identity.clazz === rootCourse.clazz)) })
  if (chapters.length !== 1) return { error: chapters.length ? 'ambiguous_chapter' : 'chapter_unavailable', all }
  const document = chapters[0], identity = chapterIdentity(document.url)
  const active = yield* nodes(document, chapterRules.sidebar.target + chapterRules.sidebar.active, 2)
  if (active.length !== 1 || active[0].attributes.id !== 'cur' + identity.chapterId) return { error: 'chapter_unconfirmed', all, targetKey: identity.key }
  const row = active[0], rules = chapterRules.sidebar
  const metadata = yield* query(document, child(row, [rules.row, rules.name, rules.number, rules.badge, rules.completed, rules.hiddenCount].join(',')), 12)
  if (metadata.truncated) return { error: 'ambiguous_chapter', all }
  const fields = rowMetadata([row], metadata.nodes).get(row.selector)
  const name = matching(fields, rules.name), number = matching(fields, rules.number)
  const progress = yield* progressOf(document, fields, rules)
  const tabPage = yield* query(document, chapterRules.tabs, 40, 0, ['cardid'])
  const tabs = tabPage.nodes, selected = tabs.filter(tab => /(?:^|\s)active(?:\s|$)/.test(tab.attributes.class))
  if (selected.length > 1 || (tabs.length > 1 && selected.length !== 1) || tabPage.truncated) return { error: 'ambiguous_tabs', all }
  const tab = selected.length ? tabs.indexOf(selected[0]) + 1 : 1
  const state = { ...identity, ...progress, root: all[0], document, row, all, title: clean(name[0]?.attributes.title || name[0]?.text), number: clean(number[0]?.text), tab, tabs,
    cards: null, jobs: [], loaded: false }
  const frame = yield* one(document, chapterRules.cards)
  if (!frame) return state
  const children = yield* call('document.frames', { document, selector: frame.selector })
  if (children.documents?.length !== 1) return frame.attributes.src ? unconfirmed(state) : state
  const cards = children.documents[0], actual = cardIdentity(cards.url)
  if (!actual || actual.key !== identity.key || actual.tab !== tab) return frame.attributes.src ? unconfirmed(state) : state
  state.cards = cards
  const containers = yield* query(cards, chapterRules.jobContainer, 40)
  if (containers.truncated) return { ...unconfirmed(state), error: 'too_many_jobs' }
  if (!containers.total) {
    // A rendered text/image card can have no tasks. Missing or interactive
    // content never proves that it is safe to move on.
    const body = yield* one(cards, chapterRules.body, true)
    if (!body || statusText(body.text)) return unconfirmed(state)
    const controls = yield* nodes(cards, chapterRules.taskMarkers + ',.ans-cc[aria-busy="true"],.ans-cc.loading,.geetest_panel,.nc-container', 1)
    if (controls.length) return unconfirmed(state)
    const content = yield* nodes(cards, child(body, 'p, img[src]'), 8)
    if (content.some(node => node.visible && statusText(node.text))) return unconfirmed(state)
    if (content.some(node => node.visible && (node.tag === 'img' || clean(node.text)))) {
      state.contentOnly = true
      state.loaded = true
      if (tabs.length <= 1) state.complete = false
    }
    return state.loaded || clean(body.text) ? state : unconfirmed(state)
  }
  for (const container of containers.nodes) {
    const icons = yield* nodes(cards, child(container, chapterRules.jobIcon), 2)
    if (icons.length !== 1) continue
    const frames = yield* query(cards, child(container, 'iframe'), 2, 0, ['data','mid','data-mid','jobid','data-jobid','objectid','_src','switchwindow'])
    if (!frames.nodes.length) continue
    if (frames.nodes.length !== 1) { state.jobs.push({ kind: 'unknown', done: false, title: '', id: String(state.jobs.length) }); continue }
    const iframe = frames.nodes[0], attributes = iframe.attributes
    let data = {}; try { data = JSON.parse(attributes.data || '{}') } catch { /* Invalid attachment metadata remains unknown. */ }
    const source = attributes._src || attributes.src || ''
    if (!source || source === 'about:blank') continue
    const kind = jobKinds.find(([, pattern]) => new RegExp(pattern).test(source))?.[0] || 'unknown'
    const done = /(?:^|\s)(?:ans-job-icon-finish|ans-job-icon-finished|ans-job-done)(?:\s|$)/.test(icons[0].attributes.class)
      || /(?:^|\s)ans-job-finished(?:\s|$)/.test(container.attributes.class) || icons[0].attributes.title === chapterRules.jobDoneLabel
    const mid = attributes.mid || attributes['data-mid'] || String(data.mid || '')
    state.jobs.push({ id: mid || attributes.jobid || attributes['data-jobid'] || String(state.jobs.length), kind, done,
      title: clean(data.name || data.title || attributes.title).slice(0, 160), selector: iframe.selector,
      document: cards, focusRequired: attributes.switchwindow === 'true' })
  }
  state.loaded = state.jobs.length === containers.total
  return !state.loaded || state.jobs.some(job => !job.done) ? unconfirmed(state) : state
}
export const directoryItem = (row, directory) => ({
  id: row.key, title: [row.number, row.title].filter(Boolean).join(' '), kind: 'chapters',
  status: directory.noTasks ? 'no_tasks' : directory.inconsistent ? 'unknown' : row.complete ? 'complete' : row.pending ? 'pending' : 'unknown', url: '',
})
export const publicChapter = state => ({ key: state.key, course_key: state.key?.split(':').slice(0, 2).join(':'), title: state.title || '', number: state.number || '',
  tab: state.tab || 1, total_tabs: state.tabs?.length || 0, remaining: state.remaining ?? -1, complete: Boolean(state.complete), loaded: Boolean(state.loaded), content_only: Boolean(state.contentOnly),
  jobs: (state.jobs || []).map(job => ({ id: job.id, title: job.title, kind: job.kind, status: job.done ? 'complete' : 'pending', url: '' })) })
export function* inspectChapter() {
  const state = yield* readChapterState()
  return result(state.error || 'chapter', state.error ? '当前章节身份或子文档尚未确认。' : state.contentOnly ? '当前页签只有图文，没有任务点。不能将其记为完成一个任务，整节进度以平台计数为准。' : state.loaded ? '已读取当前章节与真实任务点。' : '已确认章节，尚未确认页签任务。需推进时直接调用 study，由工具负责等待。', { complete: Boolean(state.complete), chapter: publicChapter(state) })
}

/** Descendants are reached through exact owner elements, never URL substring matches. */
export function* taskDocuments(kind, current) {
  const all = current?.all || (yield* documents())
  if (!chapterIdentity(all[0].url)) return all
  const state = current || (yield* readChapterState(all))
  if (state.error || !state.loaded) return []
  const queue = [], found = [], seen = new Set()
  for (const job of state.jobs.filter(job => job.kind === kind && job.selector)) {
    const receipt = yield* call('document.frames', { document: job.document, selector: job.selector })
    queue.push(...receipt.documents || [])
  }
  for (let index = 0; index < queue.length && index < 12; index++) {
    const document = queue[index], key = document.frameId + ':' + document.loaderId
    if (seen.has(key)) continue
    seen.add(key); found.push(document)
    const frames = yield* query(document, 'iframe,frame', 8)
    if (frames.truncated) return []
    for (const frame of frames.nodes.filter(node => node.visible)) {
      const receipt = yield* call('document.frames', { document, selector: frame.selector })
      queue.push(...receipt.documents || [])
    }
  }
  return queue.length > 12 ? [] : found
}
