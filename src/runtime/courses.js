import { DocumentChanged, call, documents, query, one, pause, clean, stableId, result, urlParts, loadDelays, loadTimeout, sameDocument, waitForNavigation } from './host.js'
const courseArea = ':is(#courseList,#courselistArea,.courselistArea,#stuNormalCourseListDiv,.course-list)'
const outsideTeaching = ':not(.teachCourse,.teachCourse *,#teaNormalCourseListDiv *,#teachCourseListDiv *)'
const outsideActions = ':not(.course-cover ul *,[role="menu"] *)'
export const courseRules = {
  active: '.tab-item:is(.current,.active,.selected,[aria-selected="true"])', type: '#courseType', student: '.tab-item[coursetype="1"],#myLearn',
  // The li elements inside a modern card are its action menu, not courses.
  rows: ':is(' + courseArea + ' :is(.learnCourse,.course-item,.course-card,.course),' + courseArea +
    '>li,:is(#courselistArea,.courselistArea,#stuNormalCourseListDiv)>ul:not(#fileList,#courseNav)>li)' + outsideTeaching + outsideActions + ':not(.folder,.course-folder)',
  details: '.course-info p.line2.color3,.course-info>p.line2:last-of-type',
  heading: '[class*="course-name"],[class*="courseName"],.course-title,.courseTitle,h3,h4',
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
  const selected = role ? role === '1' : tab.attributes.id === 'myLearn' || ['我学的课','已学的课'].includes(label)
  if ((selected && (label.includes('我教的课') || tab.attributes.id === 'myTeach')) || (type && student !== selected)) return null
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
function courseFrame(doc) {
  const { host, path } = urlParts(doc.url)
  return /(^|\.)chaoxing\.com$/.test(host) && /\/(?:visit\/(?:interaction|courses)|courselist)(?:\/|$)/i.test(path)
}
// A stale frame can stay mounted while the space switches tabs. Only accept
// a course document bound to a visible owner, never a URL in a redirect query.
function* visibleCourses(all) {
  const [root] = all
  if (courseFrame(root)) return root
  const candidates = all.slice(1).filter(courseFrame)
  if (!candidates.length) return
  const owners = yield* query(root, 'iframe,frame', 40)
  if (owners.truncated) return
  const visible = owners.nodes.filter(n => n.visible && n.selector)
  const main = visible.filter(n => n.attributes.id === 'frame_content' || n.attributes.name === 'frame_content')
  const connected = []
  for (const owner of (main.length ? main : visible).slice(0, 8)) {
    const reply = yield { op: 'document.frames', args: { document: root, selector: owner.selector } }
    if (!reply?.ok) throw new DocumentChanged()
    connected.push(...candidates.filter(doc => reply.documents?.some(frame => sameDocument(doc, frame))))
  }
  if (connected.length === 1 && (main.length || visible.length <= 8)) return connected[0]
}
function* studentPage(args) {
  let navigated = false, entered = false, switched, checkAfter = 0
  // A late menu or tab starts a new load. Probe it promptly instead of
  // inheriting the previous page's multi-second backoff. Bound the extra probes.
  const delays = [...loadDelays]
  for (const [attempt, delay] of delays.entries()) {
    if (delay) yield* pause(delay)
    try {
      const all = yield* documents(), root = all[0]
      if (/^https:\/\/passport2\.chaoxing\.com\//.test(root.url)) return { error: result('login_required', '请先用本站登录工具确认登录。') }
      const page = yield* visibleCourses(all)
      if (args.open_id && !page && courseIdentity(root.url)?.clazz) return { error: problem('course_open',
        '已在课程内，未重开课表。若已核实这是目标课程，执行章节任务用 study，仅看目录用 catalog(kind=chapters)。换课需重新列课。') }
      const document = page || root
      // In the personal space, the course tabs live inside the course frame.
      const shellOnly = !page && /^https:\/\/i(?:\.mooc)?\.chaoxing\.com\//.test(root.url)
      const role = !shellOnly && (yield* studentRole(document))
      if (role) return { root, document }
      if (args.read_only) return { error: problem('student_unconfirmed', '当前视图未显示学生课表。如允许打开课表，请调用 catalog({"kind":"courses"})，工具会自动定位，无需自行点击。') }
      if (role === null || attempt < checkAfter) continue

      const tab = shellOnly ? undefined : yield* one(document, courseRules.student, true)
      if (tab && !tab.disabled && !clean(tab.text).includes('我教的课') && !sameDocument(document, switched)) {
        if (!(yield* selectTab(document, tab))) return { error: studentUnavailable() }
        if (!switched && attempt >= 3) delays.splice(attempt + 1, 0, 200, 400, 800)
        switched = document
        checkAfter = attempt + 4
        continue
      }
      // Recover a stuck course frame through the space menu once, then locate
      // the student tab afresh. Never reload the source of an already chosen id.
      if (args.open_id || entered || (page && attempt < 6)) continue
      const entry = yield* one(root, '#zne_kc_icon', true)
      if (entry && !entry.disabled) {
        if (!(yield* selectTab(root, entry))) return { error: studentUnavailable() }
        if (attempt >= 3) delays.splice(attempt + 1, 0, 200, 400, 800)
        entered = true
      } else if (!navigated && !page && !/^https:\/\/i(?:\.mooc)?\.chaoxing\.com\//.test(root.url)) {
        yield* call('document.navigate', { document: root, url: 'https://i.chaoxing.com/' })
        navigated = true
      }
    } catch (error) {
      if (!(error instanceof DocumentChanged)) throw error
    }
  }
  return { error: loadTimeout('student_unconfirmed', '未等到可确认的学生课表，没有读取教师课程。') }
}

// Course IDs have an ordinal and a two-part fingerprint. Homework IDs have
// only the fingerprint. The shape routes the request, never authorizes it.
export const isCourseRowId = id => /^(?:0|[1-9]\d*)-[\da-f]{1,8}-[\da-f]{1,8}$/.test(id)

export function* courseCatalog(args, transition = {}) {
  if ((args.folder_id || args.next_page) && (args.read_only || args.open_id || args.offset || (args.folder_id && args.next_page))) {
    return problem('invalid_scope', '查文件夹或翻页需单独调用，不与只读、选课或偏移量合用。')
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const view = yield* studentPage(args)
    if (view.error) return view.error
    try { return yield* readCourses(args, view, transition) }
    catch (error) {
      if (!(error instanceof DocumentChanged)) throw error
    }
  }
  return loadTimeout('student_unconfirmed', '课表文档持续变化，未确认学生课程。')
}

// Only the heading of a student folder is an entry. The neighbouring menu
// contains rename, move and delete actions and must never be clicked.
const controls = [
  '.loading', '[aria-busy="true"]', '#courselistArea > .null-data', '#searchInput',
  '#fileList > li[id^="folder_"]', '#fileList > li[id^="folder_"] .name-box > h3.file-name',
  '#courseNav > li', '#courseNav > li:first-child > a', '.pagination .active', '.pagination [aria-current="page"]',
  courseRules.more,
].join(',')
function* courseScope(document) {
  const data = yield* query(document, controls, 40, 0, ['aria-busy', 'aria-current', 'folderid', 'data-folder-id'])
  const visible = data.nodes.filter(n => n.visible)
  const has = (node, name) => node.attributes.class.split(/\s+/).includes(name)
  const busy = visible.some(n => has(n, 'loading') || n.attributes['aria-busy'] === 'true')
  const entries = visible.filter(n => /^folder_\d+$/.test(n.attributes.id))
  const folders = []
  for (const row of entries) {
    const names = visible.filter(n => has(n, 'file-name') && n.selector.startsWith(row.selector + ' > '))
    const node = names[0], title = clean(node?.text)
    if (names.length !== 1 || node.disabled || !title || title.length > 180 || node.textTruncated) continue
    folders.push({ id: stableId([document, row.attributes.id, node.selector, title]), title, node })
  }
  const all = visible.filter(n => n.tag === 'a' && clean(n.text) === '全部课程' && !n.disabled)
  const pages = visible.filter(n => (has(n,'active') || n.attributes['aria-current'] === 'page') && /^\d+$/.test(clean(n.text)))
  const next = visible.filter(n => has(n, 'next') && !n.disabled && n.attributes['aria-disabled'] !== 'true')
  const page = pages.length === 1 ? Number(clean(pages[0].text)) : 0
  const restricted = visible.some(n => n.attributes.id === 'searchInput' && n.hasValue)
  return {
    busy, folders, restricted, page, next: page && next.length === 1 ? next[0] : null,
    home: all.length === 1 ? all[0] : null,
    path: visible.filter(n => n.tag === 'li' && !n.attributes.id && !n.attributes.class && clean(n.text)).map(n => clean(n.text)),
    empty: visible.some(n => has(n, 'null-data') && emptyText.test(clean(n.text))),
    more: data.truncated || entries.length !== folders.length || next.length > 0 ||
      visible.some(n => !n.disabled && (has(n,'folder') || has(n,'course-folder') || has(n,'load-more') ||
        n.attributes.folderid || n.attributes['data-folder-id'])),
  }
}
// Fetch card details in pages rather than issuing several native calls per
// course on every probe. Bind each descendant to the exact host DOM path.
const linkAttrs = ['data-href','data-url','onclick']
const maxCardRows = 320, maxCardFields = 6 * maxCardRows
const maxCardQueriesPerProbe = (maxCardRows + maxCardFields) / 40
function cardOwner(index, selector) {
  for (let at = selector.lastIndexOf(' > '); at >= 0; at = selector.lastIndexOf(' > ', at - 1)) {
    const row = index.get(selector.slice(0, at))
    if (row) return row
  }
}
function* cardDetails(document, rows, budget) {
  if (!rows.length) return true
  const index = new Map(rows.map(row => [row.selector, row]))
  for (const row of rows) {
    const parent = cardOwner(index, row.selector)
    if (parent) parent.wrapper = true
  }
  // Modern and classic cards can coexist. Read their fields in one DOM-order
  // stream and keep only the nearest card's title, teacher and student links.
  const fields = [courseRules.heading, courseRules.teacher, courseRules.details, courseRules.links]
  const selector = courseArea + ' :is(' + fields.join(',') + ')' + outsideTeaching + outsideActions
  let last
  for (let offset = 0; offset < maxCardFields && budget.remaining; offset += 40) {
    budget.remaining--
    const page = yield* query(document, selector, 40, offset, linkAttrs)
    for (const node of page.nodes) {
      if (!node.visible || !node.selector || index.has(node.selector)) continue
      const row = cardOwner(index, node.selector)
      if (!row || row.wrapper) continue
      last = row
      const classes = node.attributes.class
      const named = /course-name|courseName|\bcourse-title\b|\bcourseTitle\b/.test(classes)
      if (named || node.tag === 'h3' || node.tag === 'h4') {
        row[named ? 'name' : 'heading'] ||= { title: node.attributes.title || node.text, truncated: node.textTruncated }
      }
      if (/\bteacher(?:-name)?\b|\bteacherName\b|courseTeacher/.test(classes) ||
          node.tag === 'p' && /\bline2\b/.test(classes)) row.teacher ||= node.text
      const target = addressFrom(node, document)
      if (target) row.targets.set(target.key, target)
    }
    if (!page.truncated) return true
    if (!page.nodes.length) break
  }
  // The last card may still have a conflicting link on the next detail page.
  rows.length = last ? rows.indexOf(last) : 0
  return false
}
function* readCourses(args, view, transition) {
  const { root } = view
  let { document } = view
  // Leave room for role verification, retries and navigation in the 512-command budget.
  const cardBudget = { remaining: 280 }
  for (const [attempt, delay] of loadDelays.entries()) {
    if (delay) {
      yield* pause(delay)
      const all = yield* documents()
      if (!sameDocument(root, all[0])) return studentUnavailable()
      const frame = root.frameId === document.frameId ? all[0] : yield* visibleCourses(all)
      // The personal space may replace the iframe itself, including its id
      // or URL. Re-discover the student view instead of polling a dead frame.
      if (!frame || frame.frameId !== document.frameId || frame.url !== document.url) throw new DocumentChanged()
      if (!(yield* studentRole(frame))) {
        if (!sameDocument(document, frame)) throw new DocumentChanged()
        continue
      }
      document = frame
    }
    const scope = yield* courseScope(document)
    if (scope.busy) continue
    if (transition.kind) {
      if (transition.kind === 'root' && (scope.home || scope.restricted)) continue
      if (transition.kind === 'folder' && (!scope.home || scope.path.at(-1) !== transition.title)) continue
      if (transition.kind === 'page' && scope.page !== transition.page) continue
    }
    const found = [], seen = new Set(), rows = []
    let truncated = false, unread = false, incomplete = false
    // Apply the public offset to deduplicated courses, never to raw DOM rows.
    // Re-read the same window for open_id, including the final partial batch.
    for (let offset = 0; offset < maxCardRows; offset += 40) {
      if (!cardBudget.remaining) return studentUnavailable()
      cardBudget.remaining--
      const page = yield* query(document, courseRules.rows, 40, offset, linkAttrs)
      for (const row of page.nodes) {
        if (!row.visible || !row.selector || /\bteachCourse\b/.test(row.attributes.class)) continue
        const target = addressFrom(row, document)
        rows.push({ selector: row.selector, title: row.attributes.title, empty: emptyText.test(clean(row.text)),
          targets: new Map(target ? [[target.key, target]] : []) })
      }
      truncated = page.truncated
      if (!truncated) break
    }
    if (!(yield* cardDetails(document, rows, cardBudget))) truncated = true
    for (const row of rows) {
      if (row.wrapper || !row.targets.size && row.empty) continue
      const identities = [...row.targets.values()]
      if (identities.length !== 1) { unread = true; incomplete ||= !identities.length; continue }
      const heading = row.name || row.heading
      const target = identities[0], title = clean(heading?.title || row.title || '')
      if (!title || title.length > 180 || heading?.truncated) { unread = true; incomplete ||= !title; continue }
      if (seen.has(target.key)) continue
      seen.add(target.key)
      found.push({ selector: row.selector, title, teacher: clean(row.teacher).slice(0, 100), target })
    }
    const signature = found.map(row => row.target.key).join(',')
    if (transition.kind && signature && signature === transition.before) continue
    const empty = !found.length && !unread && !truncated && !scope.more &&
      (scope.empty || (yield* confirmedEmpty(document)))
    // On the current personal-space layout the root temporarily shows
    // "暂无课程" alongside its folders while student cards load independently.
    // Only this ambiguous root placeholder needs a grace period.
    if (empty && scope.empty && scope.folders.length && !scope.home && attempt < 6) continue
    // Recheck after async page updates, before returning names or navigating.
    if (!(yield* studentRole(document))) continue
    if (!transition.kind && !args.open_id && !args.offset && !args.read_only) {
      let target
      if (args.folder_id) {
        const folder = scope.folders.find(f => f.id === args.folder_id)
        if (!folder) return problem('stale_folder', '文件夹标识已失效，请用当前学生课表核对，不手动点击。')
        target = folder.node
        Object.assign(transition, { kind: 'folder', title: folder.title })
      } else if (args.next_page) {
        if (!scope.next) return problem('no_next_page', '没有可核对的下一页，未翻页。')
        target = scope.next
        Object.assign(transition, { kind: 'page', page: scope.page + 1 })
      } else if (scope.home) {
        target = scope.home
        transition.kind = 'root'
      }
      if (target) {
        transition.before = signature
        if (!(yield* selectTab(document, target))) return studentUnavailable()
        continue
      }
    }
    if (empty && args.open_id) return problem('stale_course', '学生课表为空，未打开课程。')
    // A rendered card may still be missing its link or title. Wait up to
    // 20 seconds for partial results without slowing down a complete list.
    if (incomplete && attempt < 8 && cardBudget.remaining >= maxCardQueriesPerProbe) continue
    // The folder tree can arrive well before the separate student-card
    // request. A folder alone says nothing about the current course count.
    if (!found.length && !empty) continue
    truncated ||= unread || (args.offset || 0) + 40 < found.length || scope.more || scope.restricted || !!scope.folders.length
    // Only fingerprint the requested batch. The ordinal is a lookup hint,
    // never authority: recheck the full document, row and URL before opening.
    const itemAt = index => {
      const row = found[index]
      if (!row) return
      const { title, teacher } = row
      return { id: index + '-' + stableId([document, row.selector, title, teacher, row.target]),
        title, teacher, kind: 'courses', status: '', url: '' }
    }
    const batch = start => found.slice(start, start + 40).map((_, i) => itemAt(start + i))
    // A name is only a search hint for the agent. A navigation requires the
    // exact fingerprint of a row in this document, re-read on every call.
    if (!args.open_id) {
      const start = args.offset || 0
      const message = (scope.home ? '当前学生课表子目录' : '「我学的课」') +
        (truncated ? '存在未读内容。' : empty ? '明确显示暂无课程。' : '已读取。') +
        (start + 40 < found.length ? '按 next_offset 继续。' : scope.next ? '可传 next_page=true 续读。' :
          scope.folders.length ? '当前列表未匹配再传 folder_id 查文件夹。' :
            '本范围无匹配就说明所见课程，请用户核对账号或课名，不换库、不手动搜索。') +
        (found.length ? '按课名和教师选择，歧义先问。查作业用 catalog({"kind":"homework","open_id":"所选课程id"})，只列作业。执行章节用 start_course(open_id)，只看目录用 catalog({"open_id":"所选id","include_chapters":true})。' : '')
      return result('listed', message, { items: batch(start), total: found.length,
        all_read: !truncated, has_next_page: !!scope.next,
        ...(scope.folders.length ? { folders: scope.folders.map(({ id, title }) => ({ id, title })) } : {}),
        next_offset: start + 40 < found.length ? start + 40 : -1 })
    }
    const index = Number(args.open_id.split('-')[0])
    const item = itemAt(index)
    if (item?.id !== args.open_id) return problem('stale_course', '所选课程标识已失效，没有打开。请从本次学生课表重新选择。', { items: batch(0), total: found.length })
    const selected = found[index]
    if (args.read_only) return result('course', '只读核对课程，没有打开。', { items: [item] })
    yield* call('document.navigate', { document: root, url: selected.target.url })
    for (const wait of loadDelays) {
      if (wait) yield* waitForNavigation(wait)
      const current = (yield* documents())[0], identity = courseIdentity(current.url)
      if (identity?.courseId === selected.target.courseId && (!selected.target.clazz || identity.clazz === selected.target.clazz) && !/\/visit\/stucoursemiddle/i.test(current.url)) {
        transition.courseKey = identity.key
        return result('opened', '已核对进入目标学生课程。查作业用 list_homework({})，查看目录用 catalog({"kind":"chapters"})，无需传课程 id。', { items: [item] })
      }
      if (/passport2\.chaoxing\.com/.test(current.url)) return result('login_required', '打开课程后需要重新登录；未声称已进入。')
    }
    return loadTimeout('landing_unconfirmed', '已发出打开请求，但未等到目标课程。')
  }
  return loadTimeout('courses_unavailable', '学生课表暂未显示可用课程，不能据此认定没有课程。')
}
