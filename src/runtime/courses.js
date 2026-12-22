import { DocumentChanged, call, documents, nodes, query, one, pause, clean, stableId, result, urlParts, loadDelays, loadTimeout, sameDocument, waitForNavigation } from './host.js'
export const courseRules = {
  active: '.tab-item.current, .tab-item.active, .tab-item.selected', type: '#courseType', student: '.tab-item[coursetype="1"]',
  // The li elements inside a modern card are its action menu, not courses.
  rows: '.course-list .learnCourse, #courseList.course-list > li.course, :is(#courselistArea, .courselistArea) > li, #courselistArea > ul > li, .course-list .course-item, #courselistArea .course-card',
  details: '.course-cover > a[href], .course-info h3 a[href], .course-info .course-name, .course-info p.line2.color3, .course-info > p.line2:last-of-type',
  heading: '[class*="course-name"], [class*="courseName"], .course-title, .courseTitle, h3, h4',
  teacher: '.teacher, .teacher-name, .teacherName, [class*="courseTeacher"], .course-info > p.line2:last-child',
  links: 'a[href], [data-href], [data-url], [onclick]', more: '.folder, .course-folder, [folderid], [data-folder-id], .pagination .next:not(.disabled), .load-more',
}
export function parameters(value) {
  const query = urlParts(value).query, pairs = {}
  try { for (const pair of query.split('&')) { const at = pair.indexOf('='); if (at >= 0) pairs[decodeURIComponent(pair.slice(0, at)).toLowerCase()] = decodeURIComponent(pair.slice(at + 1)) } }
  catch { return null }
  return pairs
}
export function courseIdentity(value) {
  const address = urlParts(value), params = parameters(value)
  if (!params || !/(^|\.)chaoxing\.com$/.test(address.host) || !/^\/(?:(?:mooc2?-ans)\/)?(?:visit\/stucoursemiddle|mycourse\/(?:stu|studentcourse|studentstudy))\/?$/i.test(address.path) || !/^\d+$/.test(params.courseid || '')) return null
  const clazz = params.clazzid || params.classid || ''
  if (clazz && !/^\d+$/.test(clazz)) return null
  return { courseId: params.courseid, clazz, key: params.courseid + ':' + clazz }
}
function addressFrom(node, document) {
  for (const name of ['href','data-href','data-url','onclick']) {
    const value = node.attributes[name] || ''
    for (const candidate of value.match(/(?:https:\/\/[^\s'"<>]+|\/(?:[^\s'"<>/?]+\/)*(?:stucoursemiddle|stu)\?[^\s'"<>);]+)/g) || []) {
      const url = candidate.startsWith('https://') ? candidate : urlParts(document.url).origin + candidate
      const identity = courseIdentity(url)
      if (identity) return { url, ...identity }
    }
  }
  return null
}
// The tab highlight can change before the underlying course list. Read both
// role markers together. A conflict means wait, never click the active tab.
function* studentRole(document) {
  const page = yield* query(document, courseRules.active + ',' + courseRules.type, 8, 0, ['coursetype'])
  const types = page.nodes.filter(node => node.attributes.id === 'courseType')
  const active = page.nodes.filter(node => node.visible && node.attributes.id !== 'courseType')
  if (page.truncated || types.length > 1 || active.length > 1) return null
  const type = types[0], tab = active[0]
  const student = type && (type.attributes.type === 'hidden' ? type.valueIsTrue :
    (yield* call('document.compare', { document, selector: type.selector, text: '1' })).matches === true)
  if (!tab) return student === true
  const label = clean(tab.text), role = tab.attributes.coursetype
  const selected = role ? role === '1' : ['我学的课','已学的课'].includes(label)
  if ((selected && label === '我教的课') || (type && student !== selected)) return null
  return selected
}
const problem = (status, message, extra = {}) => result(status, message, { noProgress: true, ...extra })
const studentUnavailable = () => problem('student_unconfirmed', '无法确认学生课表，未返回任何课程。请报告课表暂不可用，不要自行切换页面。')
const emptyText = /^(?:暂无(?:学习|已学)?课程|(?:您|你)?(?:暂时|还)?没有(?:加入|学习)?(?:任何)?课程)[！!。]?$/
function* confirmedEmpty(document) {
  // Empty containers and hidden templates are common while the list loads.
  // Require an explicit empty message in the course area and no other visible
  // content, busy marker, folder or pagination control.
  const area = ':is(#courselistArea,.courselistArea,#stuNormalCourseListDiv,.course-list)'
  const markers = yield* query(document, area + ':not(:has(*)), ' + area + ' :not(:has(*)), ' +
    '.loading, [aria-busy="true"], .teachCourse, ' + courseRules.more, 40, 0, ['aria-busy'])
  const visible = markers.nodes.filter(node => node.visible)
  return !markers.truncated && visible.length === 1 && visible[0].attributes['aria-busy'] !== 'true' &&
    !/loading|teachCourse|folder/i.test(visible[0].attributes.class) && emptyText.test(clean(visible[0].text))
}

// Re-select only when the host can prove the old click was never dispatched.
function* selectTab(document, node) {
  const reply = yield { op: 'document.click', args: { document, selector: node.selector } }
  if (reply?.dispatched === false && ['stale','not_found'].includes(reply.reason)) throw new DocumentChanged()
  return reply?.ok === true && !reply.error && !reply.denied
}
function* studentPage(args) {
  let navigated = false, entered = false, switched, checkAfter = 0
  for (const [attempt, delay] of loadDelays.entries()) {
    if (delay) yield* pause(delay)
    try {
      const all = yield* documents(), root = all[0]
      if (/^https:\/\/passport2\.chaoxing\.com\//.test(root.url)) return { error: result('login_required', '请先用本站登录工具确认登录。') }
      const pages = all.filter(document => /\/(?:visit\/(?:interaction|courses)|courselist)(?:[/?#]|$)/i.test(document.url))
      if (args.open_id && !pages.length && courseIdentity(root.url)?.clazz) return { error: problem('course_open',
        '已在课程内，未重开课表。若已核实这是目标课程，执行章节任务用 study，仅看目录用 catalog(kind=chapters)。换课需重新列课。') }
      if (pages.length > 1) continue
      const document = pages[0] || root
      // In the personal space, the course tabs live inside the course frame.
      const shellOnly = !pages.length && /^https:\/\/i(?:\.mooc)?\.chaoxing\.com\//.test(root.url)
      const role = !shellOnly && (yield* studentRole(document))
      if (role) return { root, document }
      if (args.read_only) return { error: problem('student_unconfirmed', '当前视图未显示学生课表。如允许打开课表，请调用 catalog({"kind":"courses"})，工具会自动定位，无需自行点击。') }
      if (role === null || attempt < checkAfter) continue

      const tab = shellOnly ? undefined : yield* one(document, courseRules.student, true)
      if (tab && !tab.disabled && !sameDocument(document, switched)) {
        if (!(yield* selectTab(document, tab))) return { error: studentUnavailable() }
        switched = document
        checkAfter = attempt + 2
        continue
      }
      // Recover a stuck course frame through the space menu once, then locate
      // the student tab afresh. Never reload the source of an already chosen id.
      if (args.open_id || entered || (pages.length && attempt < 6)) continue
      const entry = yield* one(root, '#zne_kc_icon', true)
      if (entry && !entry.disabled) {
        if (!(yield* selectTab(root, entry))) return { error: studentUnavailable() }
        entered = true
      } else if (!navigated && !pages.length && !/^https:\/\/i(?:\.mooc)?\.chaoxing\.com\//.test(root.url)) {
        yield* call('document.navigate', { document: root, url: 'https://i.chaoxing.com/' })
        navigated = true
      }
    } catch (error) {
      if (!(error instanceof DocumentChanged)) throw error
    }
  }
  return { error: loadTimeout('student_unconfirmed', '未等到可确认的学生课表，没有读取教师课程。') }
}

export function* courseCatalog(args) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const view = yield* studentPage(args)
    if (view.error) return view.error
    try { return yield* readCourses(args, view) }
    catch (error) {
      if (!(error instanceof DocumentChanged)) throw error
    }
  }
  return loadTimeout('student_unconfirmed', '课表文档持续变化，未确认学生课程。')
}
// Fetch card details in pages rather than issuing several native calls per
// course on every probe. Bind each descendant to the exact host DOM path.
const linkAttrs = ['data-href','data-url','onclick']
// /visit/interaction still serves the classic card to some accounts. Both
// roles share li.course, so the active role and student URL are mandatory.
const structuredCard = row => /(?:^|\s)(?:learnCourse|course)(?:\s|$)/.test(row.attributes.class)
function* cardDetails(document, rows) {
  const modern = rows.filter(structuredCard)
  const legacy = rows.filter(row => !structuredCard(row))
  const prefix = ':is(' + courseRules.rows + ')'
  const selectors = {}
  if (modern.length) selectors.details = prefix + ':is(.learnCourse,.course) :is(' + courseRules.details + ')'
  if (legacy.length) for (const key of ['heading','teacher','links']) selectors[key] = prefix + ':not(.teachCourse,.learnCourse,.course) :is(' + courseRules[key] + ')'
  const groups = {}
  for (const [key, selector] of Object.entries(selectors)) {
    const descendants = []
    const last = (key === 'details' ? modern : legacy).at(-1).selector + ' > '
    for (;;) {
      const page = yield* query(document, selector, 40, descendants.length, key === 'links' ? linkAttrs : undefined)
      descendants.push(...page.nodes)
      if (!page.truncated) break
      // A long list can extend past our 80-row window. Finish the last
      // visible row before stopping, even when its links span two pages.
      if (!descendants.at(-1)?.selector.startsWith(last) && descendants.some(node => node.selector.startsWith(last))) break
      if (!page.nodes.length || descendants.length >= 400) return null
    }
    groups[key] = row => descendants.filter(node => node.selector.startsWith(row.selector + ' > '))
  }
  return groups
}
function* readCourses(args, view) {
  const { root } = view
  let { document } = view
  for (const [attempt, delay] of loadDelays.entries()) {
    if (delay) {
      yield* pause(delay)
      const all = yield* documents()
      if (!sameDocument(root, all[0])) return studentUnavailable()
      const frame = all.find(row => row.frameId === document.frameId && row.url === document.url)
      // The personal space may replace the iframe itself, including its id
      // or URL. Re-discover the student view instead of polling a dead frame.
      if (!frame) throw new DocumentChanged()
      if (!(yield* studentRole(frame))) {
        if (!sameDocument(document, frame)) throw new DocumentChanged()
        continue
      }
      document = frame
    }
    const found = [], seen = new Set(), rows = []
    let truncated = false, unread = false, incomplete = false
    for (let offset = 0; offset < 80; offset += 40) {
      const page = yield* query(document, courseRules.rows, 40, offset, linkAttrs)
      rows.push(...page.nodes.filter(row => row.visible && row.selector && !/\bteachCourse\b/.test(row.attributes.class)))
      truncated = page.truncated
      if (!truncated) break
    }
    const groups = yield* cardDetails(document, rows)
    if (!groups) return studentUnavailable()
    for (const row of rows) {
      let heading, teacher, links
      if (structuredCard(row)) {
        const details = groups.details(row)
        heading = details.filter(n => /\bcourse-name\b/.test(n.attributes.class))
        teacher = details.filter(n => n.tag === 'p')
        links = details.filter(n => n.tag === 'a')
      } else {
        heading = groups.heading(row)
        teacher = groups.teacher(row)
        links = groups.links(row)
      }
      const targets = [addressFrom(row, document), ...links.map(link => addressFrom(link, document))].filter(Boolean)
      const identities = [...new Map(targets.map(target => [target.key, target])).values()]
      if (!identities.length && !links.length && emptyText.test(clean(row.text))) continue
      if (identities.length !== 1) { unread = true; incomplete ||= !identities.length; continue }
      const target = identities[0], title = clean(heading[0]?.attributes.title || heading[0]?.text || row.attributes.title || '')
      if (!title || title.length > 180 || heading[0]?.textTruncated) { unread = true; incomplete ||= !title; continue }
      if (seen.has(target.key)) continue
      seen.add(target.key)
      found.push({ id: stableId([document, row.selector, title, teacher[0]?.text, target]), title,
        teacher: clean(teacher[0]?.text).slice(0, 100), kind: 'courses', status: '', url: '', target })
    }
    const empty = !found.length && !unread && !truncated && (yield* confirmedEmpty(document))
    // Recheck after async page updates, before returning names or navigating.
    if (!(yield* studentRole(document))) continue
    if (empty) return args.open_id ? problem('stale_course', '学生课表为空，未打开课程。') :
      result('listed', '「我学的课」明确显示暂无课程。', { items: [], total: 0, next_offset: -1 })
    // A rendered card may still be missing its link or title. Wait up to
    // 20 seconds for partial results without slowing down a complete list.
    if (incomplete && attempt < 8) continue
    if (!found.length) continue
    truncated ||= unread
    if (!args.open_id) truncated ||= (yield* nodes(document, courseRules.more)).some(node => node.visible && !node.disabled)
    const publicItems = found.map(({ target, ...item }) => item)
    // A name is only a search hint for the agent. A navigation requires the
    // exact fingerprint of a row in this document, re-read on every call.
    if (!args.open_id) {
      const start = args.offset || 0
      const message = (truncated ? '「我学的课」存在未读内容。' : '已读取「我学的课」。') +
        '按课名和教师选择，有歧义先询问。执行章节任务直接用 start_course(open_id=所选id)，不预先打开。仅查看用 catalog({"kind":"courses","open_id":"所选id"})，要查看目录同时加 include_chapters=true。'
      return result('listed', message, { items: publicItems.slice(start, start + 40), total: found.length,
        next_offset: start + 40 < found.length ? start + 40 : -1 })
    }
    const matches = found.filter(row => row.id === args.open_id)
    if (matches.length !== 1) return problem('stale_course', '所选课程标识已失效，没有打开。请从本次学生课表重新选择。', { items: publicItems.slice(0, 40), total: found.length })
    const selected = matches[0]
    if (args.read_only) return result('course', '只读核对课程，没有打开。', { items: publicItems.filter(row => row.id === selected.id) })
    yield* call('document.navigate', { document: root, url: selected.target.url })
    for (const wait of loadDelays) {
      if (wait) yield* waitForNavigation(wait)
      const current = (yield* documents())[0], identity = courseIdentity(current.url)
      if (identity?.courseId === selected.target.courseId && (!selected.target.clazz || identity.clazz === selected.target.clazz) && !/\/visit\/stucoursemiddle/i.test(current.url)) return result('opened', '已核对进入目标学生课程。查看目录用 catalog({"kind":"chapters"})，无需传课程 id，工具仅展开目录。', { items: publicItems.filter(row => row.id === selected.id) })
      if (/passport2\.chaoxing\.com/.test(current.url)) return result('login_required', '打开课程后需要重新登录；未声称已进入。')
    }
    return loadTimeout('landing_unconfirmed', '已发出打开请求，但未等到目标课程。')
  }
  return loadTimeout('courses_unavailable', '学生课表暂未显示可用课程，不能据此认定没有课程。')
}
