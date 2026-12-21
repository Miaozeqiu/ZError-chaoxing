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
function owned(row, nodes, selector) {
  return nodes.filter(node => node.selector.startsWith(row.selector + ' > ') && selector(node))
}
// Student study pages replace the directory iframe with a course tree.
// Only use its unique, active, course-bound tree. Never infer completion
// from a missing badge, or click a matching title in the page body.
function* sidebarDirectory(document, identity) {
  const rules = chapterRules.sidebar
  const found = yield* readAll(document, rules.target, 160)
  const active = found.nodes.filter(row => row.attributes.class.split(/\s+/).includes('posCatalog_active'))
  if (active.length !== 1 || active[0].attributes.id !== 'cur' + identity.chapterId) return { error: 'directory_unavailable' }
  const selector = [rules.name, rules.number, rules.badge, rules.completed, rules.hiddenCount].join(',')
  const metadata = yield* readAll(document, rules.target + ' :is(' + selector + ')', 1200)
  const seen = new Set(), chapters = []
  for (const row of found.nodes) {
    const id = row.attributes.id.slice(3)
    if (!digits(id) || !row.selector) continue
    if (seen.has(id)) return { error: 'ambiguous_directory' }
    seen.add(id)
    const children = owned(row, metadata.nodes, () => true)
    const matches = rule => children.filter(node => node.attributes.class.split(/\s+/).includes(rule.slice(1)))
    const names = matches(rules.name), numbers = matches(rules.number)
    if (names.length !== 1 || numbers.length !== 1) continue
    const title = clean(names[0].attributes.title || names[0].text), number = clean(numbers[0].text)
    if (!title || !number) continue
    const badges = matches(rules.badge).filter(node => node.visible)
    let remaining = badges.length === 1 && digits(clean(badges[0].text)) ? Number(clean(badges[0].text)) : -1
    const hidden = matches(rules.hiddenCount)
    let pending = remaining > 0
    if (!pending && hidden.length === 1) {
      const zero = yield* call('document.compare', { document, selector: hidden[0].selector, text: '0' })
      pending = zero.matches !== true
      remaining = pending ? -1 : 0
    } else if (!pending && matches(rules.completed).some(node => node.visible)) remaining = 0
    const key = identity.courseId + ':' + identity.clazz + ':' + id
    chapters.push({ key, id, title, number, pending, remaining, complete: remaining === 0, document,
      node: row.visible && !row.disabled && row.attributes['aria-disabled'] !== 'true' ? row : undefined })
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
  const { document, course } = selected, rows = yield* readAll(document, '.chapter_item[id^="cur"]', 160)
  // Collect heading/badge metadata in pages rather than evaluating a page script or issuing one read per field.
  const metadata = yield* readAll(document, '.chapter_item[id^="cur"] :is(.catalog_name,.catalog_sbar,.catalog_points_yi,.knowledgeJobCount,.icon_yiwanc)', 1600)
  const links = yield* readAll(document, chapterRules.directory.row, 160)
  const chapters = []
  for (const row of rows.nodes) {
    const id = row.attributes.id?.slice(3), children = owned(row, metadata.nodes, () => true)
    if (!digits(id)) continue
    const named = children.find(node => /(?:^|\s)catalog_name(?:\s|$)/.test(node.attributes.class)), number = children.find(node => /(?:^|\s)catalog_sbar(?:\s|$)/.test(node.attributes.class))
    const title = clean(row.attributes.title || named?.text).slice(0, 160)
    if (!title) continue
    const badge = children.find(node => /(?:^|\s)catalog_points_yi(?:\s|$)/.test(node.attributes.class) && node.visible)
    const hidden = children.find(node => /(?:^|\s)knowledgeJobCount(?:\s|$)/.test(node.attributes.class))
    let count = digits(clean(badge?.text)) ? Number(clean(badge.text)) : -1
    let pending = count > 0
    if (!pending && hidden) {
      const zero = (yield* call('document.compare', { document, selector: hidden.selector, text: '0' })).matches === true
      count = zero ? 0 : -1; pending = !zero
    } else if (!pending && children.some(node => /(?:^|\s)icon_yiwanc(?:\s|$)/.test(node.attributes.class) && node.visible)) count = 0
    const direct = owned(row, links.nodes, node => !node.selector.slice(row.selector.length + 3).includes(' > '))
    const target = !links.truncated && direct.length === 1 ? direct[0] : undefined
    chapters.push({ id, key: course.key + ':' + id, title, number: clean(number?.text), remaining: count, pending, complete: count === 0, node: target, document })
  }
  return { courseKey: course.key, document, chapters, total: rows.total, truncated: rows.truncated || links.truncated || metadata.truncated || chapters.length !== rows.total,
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
export function* readChapterState(existing) {
  const all = existing || (yield* documents()), rootCourse = courseIdentity(all[0].url)
  const chapters = all.filter(document => { const identity = chapterIdentity(document.url); return identity && (!rootCourse || identity.courseId === rootCourse.courseId && (!rootCourse.clazz || identity.clazz === rootCourse.clazz)) })
  if (chapters.length !== 1) return { error: chapters.length ? 'ambiguous_chapter' : 'chapter_unavailable', all }
  const document = chapters[0], identity = chapterIdentity(document.url)
  const active = yield* nodes(document, chapterRules.sidebar.target + chapterRules.sidebar.active, 2)
  if (active.length !== 1 || active[0].attributes.id !== 'cur' + identity.chapterId) return { error: 'chapter_unconfirmed', all, targetKey: identity.key }
  const row = active[0], rules = chapterRules.sidebar
  const metadata = yield* query(document, child(row, [rules.name, rules.number, rules.badge, rules.completed, rules.hiddenCount].join(',')), 12)
  if (metadata.truncated) return { error: 'ambiguous_chapter', all }
  const matching = selector => metadata.nodes.filter(node => (node.attributes.class || '').split(/\s+/).includes(selector.slice(1)))
  const name = matching(rules.name), number = matching(rules.number)
  const badges = matching(rules.badge).filter(node => node.visible)
  const badge = badges.length === 1 && digits(clean(badges[0].text)) ? Number(clean(badges[0].text)) : -1
  const hidden = matching(rules.hiddenCount)
  let count = badge
  if (badge <= 0 && hidden.length === 1) {
    const zero = (yield* call('document.compare', { document, selector: hidden[0].selector, text: '0' })).matches === true
    count = zero ? 0 : -1
  } else if (badge < 0 && matching(rules.completed).some(node => node.visible)) count = 0
  const progress = { remaining: count, complete: count === 0, pending: count > 0 || count < 0 && hidden.length === 1 }
  const tabPage = yield* query(document, chapterRules.tabs, 40, 0, ['cardid'])
  const tabs = tabPage.nodes, selected = tabs.filter(tab => /(?:^|\s)active(?:\s|$)/.test(tab.attributes.class))
  if (selected.length > 1 || (tabs.length > 1 && selected.length !== 1) || tabPage.truncated) return { error: 'ambiguous_tabs', all }
  const tab = selected.length ? tabs.indexOf(selected[0]) + 1 : 1
  const state = { ...identity, ...progress, root: all[0], document, row, all, title: clean(name[0]?.attributes.title || name[0]?.text), number: clean(number[0]?.text), tab, tabs,
    cards: null, jobs: [], loaded: false }
  const frame = yield* one(document, chapterRules.cards)
  if (!frame) return state
  const children = yield* call('document.frames', { document, selector: frame.selector })
  if (children.documents?.length !== 1) return state
  const cards = children.documents[0], actual = cardIdentity(cards.url)
  if (!actual || actual.key !== identity.key || actual.tab !== tab) return state
  state.cards = cards
  const containers = yield* query(cards, chapterRules.jobContainer, 40)
  if (containers.truncated) return { ...state, error: 'too_many_jobs' }
  if (!containers.total) {
    // A rendered text/image card can have no tasks. Missing or interactive
    // content never proves that it is safe to move on.
    const body = yield* one(cards, chapterRules.body, true)
    if (!body || /加载中|正在加载|请稍候|稍后重试|loading|验证|错误|失败/i.test(body.text)) return state
    const controls = yield* nodes(cards, chapterRules.taskMarkers, 1)
    if (controls.length) return state
    const content = yield* nodes(cards, child(body, 'p, img[src]'), 8)
    if (content.some(node => node.visible && (node.tag === 'img' || clean(node.text)))) {
      state.contentOnly = true
      state.loaded = true
    }
    return state
  }
  for (const container of containers.nodes) {
    const icons = yield* nodes(cards, child(container, chapterRules.jobIcon), 2)
    if (icons.length !== 1) continue
    const frames = yield* query(cards, child(container, 'iframe'), 2, 0, ['data','mid','data-mid','jobid','data-jobid','objectid','_src','switchwindow'])
    if (frames.nodes.length !== 1) { state.jobs.push({ kind: 'unknown', done: false, title: '', id: String(state.jobs.length) }); continue }
    const iframe = frames.nodes[0], attributes = iframe.attributes
    let data = {}; try { data = JSON.parse(attributes.data || '{}') } catch { /* Invalid attachment metadata remains unknown. */ }
    const source = attributes._src || attributes.src || '', kind = jobKinds.find(([, pattern]) => new RegExp(pattern).test(source))?.[0] || 'unknown'
    const done = /(?:^|\s)(?:ans-job-icon-finish|ans-job-icon-finished|ans-job-done)(?:\s|$)/.test(icons[0].attributes.class)
      || /(?:^|\s)ans-job-finished(?:\s|$)/.test(container.attributes.class) || icons[0].attributes.title === chapterRules.jobDoneLabel
    const mid = attributes.mid || attributes['data-mid'] || String(data.mid || '')
    state.jobs.push({ id: mid || attributes.jobid || attributes['data-jobid'] || String(state.jobs.length), kind, done,
      title: clean(data.name || data.title || attributes.title).slice(0, 160), selector: iframe.selector,
      document: cards, focusRequired: attributes.switchwindow === 'true' })
  }
  state.loaded = state.jobs.length === containers.total
  return state
}
export const publicChapter = state => ({ key: state.key, course_key: state.key?.split(':').slice(0, 2).join(':'), title: state.title || '', number: state.number || '',
  tab: state.tab || 1, total_tabs: state.tabs?.length || 0, remaining: state.remaining ?? -1, complete: Boolean(state.complete), loaded: Boolean(state.loaded), content_only: Boolean(state.contentOnly),
  jobs: (state.jobs || []).map(job => ({ id: job.id, title: job.title, kind: job.kind, status: job.done ? 'complete' : 'pending', url: '' })) })
export function* inspectChapter() {
  const state = yield* readChapterState()
  return result(state.error || 'chapter', state.error ? '当前章节身份或子文档尚未确认。' : state.contentOnly ? '当前页签只有图文，没有任务点。不能将其记为完成一个任务，整节进度以平台计数为准。' : state.loaded ? '已读取当前章节与真实任务点。' : '已确认章节，尚未确认页签任务。需推进时直接调用 study，由工具负责等待。', { complete: Boolean(state.complete), chapter: publicChapter(state) })
}

/** Descendants are reached through exact owner elements, never URL substring matches. */
export function* taskDocuments(kind) {
  const all = yield* documents()
  if (!chapterIdentity(all[0].url)) return all
  const state = yield* readChapterState()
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
