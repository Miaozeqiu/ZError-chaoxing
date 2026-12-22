import { DocumentChanged, sameDocument, call, documents, query, nodes, one, click, pause, checkpoint, stableId, result, urlParts, loadDelays, loadTimeout } from './host.js'
import { chapter, viewer, discussion } from './rules.js'
import { chapterRules } from './chapters.ts'
import { readChapterState, directoryItem, directoryState, publicChapter, taskDocuments, waitForChapter } from './chapterState.js'
import { courseIdentity, courseCatalog } from './courses.js'

export function* readViewer(document, args) {
  const indicators = yield* nodes(document, viewer.marker, 8)
  const viewports = (yield* nodes(document, viewer.viewport, 4)).filter(node => node.visible && node.scroll?.max > 0)
  const buttons = (yield* nodes(document, viewer.next, 4)).filter(node => node.visible && !node.disabled && node.attributes['aria-disabled'] !== 'true')
  const selector = viewer.pageSelect ? yield* one(document, viewer.pageSelect, true) : undefined
  if (!indicators.length && !viewports.length && !buttons.length && !selector) return null
  if (args.read_only) return result('document', '已识别课件阅读器。', { items: indicators.map(node => ({ id: node.selector, title: node.text.slice(0, 300), kind: 'page', status: '', url: '' })) })
  // Respect the visible viewer and any site-provided dwell time. No completion-report endpoint is fabricated.
  const match = /(?:^|&)timing=(\d+)(?:&|$)/.exec(urlParts(document.url).query)
  const seconds = match ? Number(match[1]) : 0
  if (seconds > 60) return result('reading_wait', '此课件要求较长停留时间，请保持阅读器打开后继续。', { complete: false })
  for (let waited = 0; waited < seconds; waited += 10) yield* pause(Math.min(10, seconds - waited) * 1000)
  if (buttons.length === 1) {
    yield* click(document, buttons[0]); yield* pause(250)
    return result('document_advanced', '已点击阅读器下一页，完成状态仍需平台标记确认。', { complete: false })
  }
  if (selector) {
    const options = yield* nodes(document, selector.selector + ' option', 40)
    const index = options.findIndex(option => option.selected)
    if (index >= 0 && index + 1 < options.length) {
      yield* call('document.select', { document, selector: selector.selector, index: index + 2 })
      return result('document_advanced', '已切换阅读页。', { complete: false })
    }
  }
  const viewport = viewports.find(node => node.scroll.top + 4 < node.scroll.max)
  if (viewport) {
    yield* call('document.scroll', { document, selector: viewport.selector, amount: Math.min(2000, Math.max(100, Math.floor(viewport.scroll.viewport * 0.8))) })
    return result('document_advanced', '已滚动阅读器，完成状态仍需平台确认。', { complete: false })
  }
  return result('awaiting_credit', '阅读器已无可确认的下一页，尚未将其视为章节完成。', { complete: false })
}
function* readOwnedViewer(document, args) {
  for (let depth = 0; depth < 4; depth++) {
    const read = yield* readViewer(document, args)
    if (read) return { receipt: read, document }
    const frames = (yield* nodes(document, 'iframe,frame', 2)).filter(node => node.visible)
    if (frames.length !== 1) return null
    const child = yield* call('document.frames', { document, selector: frames[0].selector })
    if (child.documents?.length !== 1) return null
    document = child.documents[0]
  }
  return null
}
export function* readDocument(args) {
  const state = yield* readChapterState()
  if (!state.error) {
    const job = state.jobs.find(job => job.kind === 'document' && !job.done)
    if (!job?.selector) return result('not_found', '当前页签没有未完成的课件任务。')
    const frame = yield* call('document.frames', { document: job.document, selector: job.selector })
    if (frame.documents?.length !== 1) return result('task_loading', '课件所属文档尚未加载。')
    return (yield* readOwnedViewer(frame.documents[0], args))?.receipt || result('not_found','当前课件没有已确认的阅读器。')
  }
  const root = (state.all || (yield* documents()))[0]
  return (yield* readOwnedViewer(root,args))?.receipt || result('not_found','当前页面没有识别到支持的课件阅读器。')
}
function report(state, status, message, extra = {}) {
  return result(status, message, { complete: Boolean(state.complete), chapter: publicChapter(state), ...extra })
}
function inRange(rows, scope) {
  return scope ? rows.filter(row => { const number = Number(row.number); return Number.isInteger(number) && number >= scope.start && number <= scope.end }) : rows
}
export function* openDirectory(expected, study) {
  let requested = false, previous
  for (const delay of loadDelays.slice(0, 10)) {
    const prior = previous
    previous = undefined
    if (delay) yield* pause(prior ? 200 : delay)
    try {
      const all = yield* documents(), root = courseIdentity(all[0].url)
      if (root?.clazz && root.key !== expected) return { error: 'workflow_mismatch' }
      const directory = yield* directoryState(expected, all)
      if (directory.error === 'directory_loading') continue
      if (directory.empty) {
        previous = stableId([directory.document, 'empty'])
        if (previous === prior) return directory
        continue
      }
      if (!directory.error && directory.chapters.length) {
        // Act on pending work immediately. Only a completion claim needs a second, stable snapshot.
        if (directory.sidebar || directory.truncated || (!directory.noTasks && !directory.inconsistent &&
          (!study || !inRange(directory.chapters, study.chapter_range).every(row => row.complete)))) return directory
        previous = stableId([directory.document, directory.noTasks, directory.inconsistent, directory.chapters.map(row => [row.key, row.number, row.remaining])])
        if (previous === prior) return directory
        continue
      }
      if (directory.error && directory.error !== 'directory_unavailable') return directory
      if (!requested && directory.error) {
        const entries = []
        for (const document of all) {
          if (courseIdentity(document.url)?.key !== expected) continue
          const node = yield* one(document, 'a[title="章节"][data-url*="/mycourse/studentcourse"]', true)
          if (node) entries.push({ document, node })
        }
        if (entries.length > 1) return { error: 'ambiguous_directory' }
        if (entries.length === 1) {
          yield* click(entries[0].document, entries[0].node)
          requested = true
        }
      }
    } catch (error) {
      if (!(error instanceof DocumentChanged)) throw error
    }
  }
  return { error: 'directory_unavailable', timedOut: true }
}
function* advanceCourse(state, args) {
  const directory = yield* openDirectory(state.key?.split(':').slice(0, 2).join(':') || state.courseKey, args)
  if (directory.timedOut) return loadTimeout(directory.error, '未等到目标课程的章节目录。', { workflowPending: Boolean(args.open_id) })
  if (directory.empty) return result('directory_empty', '目标课程明确显示「暂无章节内容」，没有可进入的章节。', { complete: false, noProgress: true, total: 0 })
  if (directory.error) return report(state, directory.error, '未确认完整学生章节目录，停止自动跳转。', { complete: false, noProgress: true })
  const scope = args.chapter_range, eligible = inRange(directory.chapters, scope)
  if (scope && (!eligible.length || !eligible.some(row => Number(row.number) === scope.start) || !eligible.some(row => Number(row.number) === scope.end))) return report(state, 'range_unconfirmed', '尚未确认请求范围中的全部章节。', { complete: false })
  const currentIndex = eligible.findIndex(row => row.key === state.key)
  const next = eligible.slice(currentIndex + 1).find(row => row.pending)
    || eligible.slice(0, Math.max(0, currentIndex)).find(row => row.pending)
  if (!next && directory.sidebar) return report(state, 'directory_unconfirmed',
    '当前侧栏没有更多可确认的待办。请从课程总目录复核，不能据此判定全课完成。', { complete: false, noProgress: true })
  if (!next) {
    if (directory.inconsistent) return report(state, 'directory_unconfirmed',
      '课程总进度与章节计数不一致，尚不能确认全部完成。', { complete: false, noProgress: true })
    if (directory.noTasks && !directory.truncated) return result('no_tasks',
      '课程目录显示 0/0 个任务点。章节可阅读，没有可执行的计分任务，未确认学习完成。', { complete: false, noProgress: true, total: eligible.length })
    const complete = !directory.truncated && eligible.length > 0 && eligible.every(row => row.complete)
    if (complete) {
      // A course directory has no active chapter. A synthetic empty chapter
      // would contradict the verified directory and invite another read.
      const label = scope ? '指定范围' : '课程总目录'
      return result('course_complete', label + '已核实，共 ' + eligible.length + ' 个小节，全部完成，待办为 0。直接汇总，无需再读目录或进入小节。', {
        complete: true, total: eligible.length,
        ...(eligible.length <= 8 ? { items: eligible.map(row => directoryItem(row, directory)) } : {}),
      })
    }
    return report(state, 'directory_unconfirmed', '目录仍有未知条目或未读内容，不能确认完成。', { complete: false })
  }
  if (!next.node?.visible || next.node.disabled) return report(state, 'chapter_unavailable', '待完成章节没有唯一可用的打开控件。', { complete: false })
  yield* checkpoint({ phase: 'opening_chapter', course: directory.courseKey, chapter: next.key })
  yield* click(next.document, next.node)
  return { targetKey: next.key }
}
function* jobDocument(job) {
  // A visible quiz/discussion needs only an ownership check. Avoid scrolling
  // an already loaded task, which would leave an unobserved page mutation.
  const target = { document: job.document, selector: job.selector }
  if (job.kind === 'quiz' || job.kind === 'discussion') {
    const frame = yield* call('document.frames', target)
    if (frame.documents?.length === 1) return frame.documents[0]
    if (frame.documents?.length > 1) return null
  }
  yield* call('document.reveal', target)
  for (const delay of loadDelays.slice(0, 9)) {
    if (delay) yield* pause(delay)
    const frame = yield* call('document.frames', { document: job.document, selector: job.selector })
    if (frame.documents?.length === 1 && (yield* one(job.document, job.selector))) return frame.documents[0]
    if (frame.documents?.length > 1) return null
  }
  return null
}
function* playbackTarget(document) {
  // Video.js renders visible controls around a hidden HTMLAudioElement.
  // Its separate preload/silence elements must never be played.
  if (/^\/ananas\/modules\/audio\/index(?:_new)?\.html$/i.test(urlParts(document.url).path)) {
    const player = chapterRules.player
    const box = yield* one(document, player.audioBox, true)
    if (!box) return null
    const control = yield* one(document, box.selector + ' ' + player.audioControl, true)
    if (!control || control.disabled || control.attributes['aria-disabled'] === 'true') return null
    const track = yield* one(document, box.selector + ' ' + player.audioTrack)
    return track?.attributes.src ? { document, selector: track.selector } : null
  }
  const media = yield* one(document, chapter.media, true)
  return media ? { document, selector: media.selector } : null
}

// Keep transient frame loads inside one tool call. Re-observe only, never
// replay a click. A non-task card needs two consistent observations.
function* settleTab(initial, target) {
  let state = initial
  for (const delay of loadDelays.slice(1, 10)) {
    if (state.tab === target && state.loaded && !state.contentOnly) return state
    yield* pause(delay)
    let next
    try { next = yield* readChapterState() }
    catch (error) {
      if (error instanceof DocumentChanged) continue
      throw error
    }
    if (next.error) continue
    if (next.key !== initial.key || (next.tab !== initial.tab && next.tab !== target)) return null
    if (next.tab === target && (next.complete || next.loaded && (!next.contentOnly ||
      state.contentOnly && state.tab === target && sameDocument(state.cards, next.cards)))) return next
    state = next
  }
  return { timedOut: true }
}

const stalled = (state, status, message) => report(state, status,
  message + ' 已在工具内核对，请报告阻塞，不要重复调用或手动点击。', { complete: false, noProgress: true })

export function* studyFlow(args, resume) {
  const restored = resume?.state
  let opening = ['opening_chapter', 'opening_tab'].includes(restored?.phase) ? restored.chapter : ''
  let hasCheckpoint = Boolean(restored || args.open_id)
  let expected = args.current_only && typeof restored?.chapter === 'string' ? restored.chapter : '', previous = '', stagnant = 0
  let verified, passedContent = false
  if (restored?.phase === 'reading') previous = restored.position || ''
  for (let step = 0; step < 12; step++) {
    let state = verified || (opening ? {} : yield* readChapterState())
    if (opening || (!args.read_only && state.targetKey)) {
      hasCheckpoint ||= Boolean(opening)
      const target = opening || state.targetKey
      if (expected && target !== expected) return stalled(state, 'chapter_changed', '当前章节已变化。')
      state = yield* waitForChapter(target, step === 0 && Boolean(restored))
      if (state.error === 'chapter_unconfirmed') return loadTimeout(state.error, '尚未等到目标章节加载完成。', { workflowPending: hasCheckpoint })
      if (state.error) return report(state, state.error, '无法唯一确认目标章节，没有重放跳转。', { complete: false, noProgress: true, workflowPending: Boolean(opening) })
      opening = ''
    }
    const settled = Boolean(verified)
    verified = undefined
    if (restored?.course && courseIdentity(state.all?.[0]?.url || state.root?.url || '')?.key !== restored.course) return report(state, 'workflow_mismatch', '当前页面不再属于原课程；没有重放导航或播放。', { complete: false, workflowPending: true })
    if (state.error) {
      if (state.error !== 'chapter_unavailable' || args.read_only || args.current_only || expected) return report(state, state.error, '当前章节身份尚未确认，没有操作其他文档。', { complete: false })
      const all = state.all || (yield* documents()), course = courseIdentity(all[0].url)
      if (!course?.clazz) return report(state, state.error, '请先进入目标学生课程。', { complete: false })
      const advanced = yield* advanceCourse({ ...state, courseKey: course.key }, args)
      if (!advanced.targetKey) return advanced
      opening = advanced.targetKey
      continue
    }
    if (expected && state.key !== expected) return report(state, 'chapter_changed', '章节已变化，请重新核对请求范围。', { complete: false })
    expected = state.key
    if (args.read_only) return report(state, 'chapter', '已只读核对当前章节身份、平台计数与任务点。')
    if (args.chapter_range) {
      const number = Number(state.number), range = args.chapter_range
      if (!Number.isInteger(number) || number < range.start || number > range.end) {
        if (args.current_only) return report(state, 'range_unconfirmed', '当前章节不在已确认的请求范围内。', { complete: false })
        const advanced = yield* advanceCourse(state, args)
        if (!advanced.targetKey) return advanced
        opening = advanced.targetKey
        expected = ''; continue
      }
    }
    const pendingTab = step === 0 && restored?.phase === 'opening_tab' && restored.tab
    if (!settled && !state.complete && (pendingTab || !state.loaded || state.contentOnly)) {
      if (pendingTab && state.tab !== pendingTab && state.tab !== pendingTab - 1) return stalled(state, 'tab_changed', '当前页签已变化。')
      const ready = yield* settleTab(state, pendingTab || state.tab)
      if (ready?.timedOut) return loadTimeout('chapter_loading', '未等到当前章节的任务内容。', { chapter: publicChapter(state), workflowPending: hasCheckpoint })
      if (!ready) return stalled(state, 'chapter_loading', '未能确认当前页签的内容或任务归属。')
      state = ready
    }
    const article = state.contentOnly && state.tabs.length <= 1 && !state.pending
    if (article && args.current_only) return report(state, 'no_tasks',
      '本节只有图文，没有可执行的任务点，未确认学习完成。', { complete: false, noProgress: true })
    if (state.complete || article) {
      if (args.current_only) return report(state, 'chapter_complete', '已观察到当前章节任务计数为零或明确完成标记。')
      const advanced = yield* advanceCourse(state, args)
      if (!advanced.targetKey) return advanced
      opening = advanced.targetKey
      expected = ''; previous = ''; stagnant = 0; continue
    }
    const job = state.jobs.find(row => !row.done)
    if (!job) {
      const next = state.tabs[state.tab]
      if (!next?.visible || next.disabled || /(?:^|\s)disabled(?:\s|$)/.test(next.attributes.class) || next.attributes['aria-disabled'] === 'true') return stalled(state, 'awaiting_credit', '没有可继续的页签，章节计数尚未确认完成。')
      passedContent ||= Boolean(state.contentOnly)
      yield* checkpoint({ phase: 'opening_tab', course: state.key.split(':').slice(0,2).join(':'), chapter: state.key, tab: state.tab + 1 })
      hasCheckpoint = true
      yield* click(state.document, next)
      verified = yield* settleTab(state, state.tab + 1)
      if (verified?.timedOut) return loadTimeout('tab_unconfirmed', '未等到目标页签的任务内容。', { chapter: publicChapter(state), workflowPending: true })
      if (!verified) return stalled(state, 'tab_unconfirmed', '已请求切换，未确认目标页签和所属任务。')
      continue
    }
    if (!job.selector || job.kind === 'unknown') return report(state, 'unsupported_task', '存在未识别的真实任务点，请核对当前页面。', { noProgress: true })
    if (args.video_only && job.kind !== 'video') return report(state, 'needs_' + job.kind, '当前待完成任务不是视频。')
    const document = yield* jobDocument(job)
    if (!document) return loadTimeout('task_loading', '未能确认当前任务点的所属文档。', { chapter: publicChapter(state), workflowPending: hasCheckpoint })
    if (job.kind === 'quiz' || job.kind === 'discussion') {
      const kind = job.kind === 'quiz' ? '测验' : '讨论'
      const prefix = passedContent ? '已浏览无任务点的图文页，未据此增加完成数。' : ''
      return report(state, 'needs_' + job.kind, prefix + '当前是待处理的' + kind + '，未作答或提交。仅在用户授权范围内继续。')
    }
    if (job.kind === 'video') {
      let target
      for (const delay of loadDelays.slice(0, 9)) {
        if (delay) yield* pause(delay)
        target = yield* playbackTarget(document)
        if (target) break
      }
      if (!target) return loadTimeout('media_unconfirmed', '未等到当前任务的可用播放器。', { chapter: publicChapter(state), workflowPending: hasCheckpoint })
      let media = yield* call('media.read', target), pauses = 0
      if (!media.ended) {
        yield* checkpoint({ phase: 'media', course: state.key.split(':').slice(0,2).join(':'), chapter: state.key, job: job.id })
        yield* call('media.mute', { ...target, muted: args.muted !== false })
        if (media.paused) media = yield* call('media.play', target)
        for (let wait = 0; wait < 48 && !media.ended; wait++) {
          media = yield* call('media.wait', { ...target, until: 'ended', timeoutMs: 30000 })
          if (['error','emptied','cancelled'].includes(media.event)) return report(state, 'media_interrupted', '媒体已中断，等待重新观察。', { workflowPending: true })
          if (media.paused && !media.ended) {
            const blocking = (yield* nodes(document, chapter.question + ', [id*="captcha"], [class*="captcha"]', 4)).some(node => node.visible)
            if (blocking) return report(state, 'needs_review', '播放器出现测验或验证控件，停止自动恢复。', { workflowPending: true })
            if (++pauses > 1) return report(state, 'paused', '当前视频再次暂停，请核对网页或用户操作。', { workflowPending: true })
            media = yield* call('media.play', target)
          }
        }
        if (!media.ended) return report(state, 'watching', '视频仍在播放，可从检查点继续等待。', { workflowPending: true })
      }
      for (let credit = 0; credit < 6; credit++) {
        yield* pause(250)
        const after = yield* readChapterState()
        if (after.key !== state.key || after.tab !== state.tab) return report(state, 'chapter_changed', '播放后页面身份发生变化，请重新核对。', { complete: false })
        const actual = after.jobs.find(row => row.id === job.id)
        if (after.complete || actual?.done) { verified = after.loaded || after.complete ? after : undefined; break }
        if (credit === 5) return stalled(after, 'awaiting_credit', '视频已结束，平台任务点尚未确认完成。')
      }
      continue
    }
    const bound = yield* readOwnedViewer(document, {}), read = bound?.receipt
    if (!read) return report(state, 'viewer_unconfirmed', '当前课件任务中没有识别到阅读器。')
    if (read.status !== 'document_advanced') return stalled(state, read.status, read.message)
    const markers = yield* nodes(bound.document, viewer.marker + ', ' + viewer.viewport, 12)
    const fingerprint = stableId([state.key, state.tab, job.id, markers.map(node => [node.text, node.attributes.src, node.scroll?.top])])
    const advanced = Boolean(previous && previous !== fingerprint)
    stagnant = fingerprint === previous ? stagnant + 1 : 0; previous = fingerprint
    if (stagnant >= 2) return stalled(state, 'reading_unconfirmed', '阅读位置没有推进。')
    yield* checkpoint({ phase: 'reading', course: state.key.split(':').slice(0,2).join(':'), chapter: state.key, job: job.id, position: fingerprint })
    yield* pause(250)
    // Only ask the host for a new batch after an actual change in the reader.
    if (step >= 5 && advanced) return result('pending', '课件位置已推进，继续核对下一批。', {
      complete: false, workflowPending: true, workflowContinue: true,
    })
  }
  return result('pending', '已到单次推进上限，请重新观察后继续。', { complete: false, workflowPending: true })
}
export function* startCourse(args, resume) {
  if (resume?.state?.course) {
    const all = yield* documents()
    if (courseIdentity(all[0].url)?.key !== resume.state.course) {
      yield* one(all[0], 'body')
      return result('workflow_mismatch', '当前页面不属于原课程，请先核对原流程。', { complete: false, workflowPending: true })
    }
    return yield* studyFlow(args, resume)
  }
  if (!args.open_id?.trim()) return result('stale_course', '请先从学生课表选择有效的课程 id。', { noProgress: true })
  const opened = yield* courseCatalog({ open_id: args.open_id })
  if (opened.status !== 'opened') return opened
  const course = courseIdentity((yield* documents())[0].url)
  if (!course?.clazz) return result('course_unconfirmed', '学生课程身份尚未完整确认。')
  // Persist progress before the potentially large directory scan exhausts this invocation.
  yield* checkpoint({ phase: 'course_opened', course: course.key })
  return yield* studyFlow(args)
}
const topicText = rows => rows.filter(node => node.visible).map(node => node.text.trim()).filter(Boolean).join('\n').slice(0, 2600)

// The model sees six short samples. Duplicate checks and post receipts must
// inspect the same set of visible replies, including those beyond the preview.
function* discussionReplies(document, wanted) {
  const seen = { replies: [], total: 0, visible: 0, found: false, checked: false }
  for (let offset = 0; offset < 160;) {
    const page = yield* query(document, discussion.replies, 16, offset)
    if (offset && seen.total !== page.total) return seen
    seen.total = page.total
    for (let node of page.nodes) {
      if (!node.visible) continue
      seen.visible++
      if (node.text.trim() && seen.replies.length < 6) seen.replies.push(node.text.trim().slice(0, 500))
      if (!wanted) continue
      // The host normally caps text at 2048 characters. Only fetch a full
      // individual node when the clipped prefix could actually match.
      if (node.textTruncated && wanted.startsWith(node.text.trim())) {
        if (!node.selector) return seen
        const detail = yield* call('document.query', { document, selector: node.selector, limit: 1, textLimit: 12000 })
        const full = detail.nodes[0]
        if (detail.total !== 1 || !full?.visible || full.textTruncated || !full.text.startsWith(node.text)) return seen
        node = full
      }
      if (!node.textTruncated && node.text.trim() === wanted) seen.found = true
    }
    if (!page.truncated) { seen.checked = true; break }
    if (!wanted || !page.nodes.length) break
    offset += page.nodes.length
  }
  return seen
}
export function* discussionFlow(args, resume) {
  if (!discussion) return result('unsupported', '该站点尚无已核实的讨论规则。')
  const documentsNow = yield* taskDocuments('discussion'), candidates = []
  for (const document of documentsNow) {
    const topic = yield* nodes(document, discussion.topic, 4)
    if (topic.some(node => node.visible)) candidates.push({document,topic})
  }
  if (candidates.length > 1) return result('ambiguous','存在多个讨论正文，未选择发布目标。')
  for (const { document, topic } of candidates) {
    const text = topicText(topic)
    const id = stableId([document, text])
    const wanted = args.reply?.trim()
    const before = yield* discussionReplies(document, wanted)
    const base = { discussion_id: id, topic: text, replies: before.replies }
    if (!args.reply) return result('discussion', '仅取讨论题目和少量匿名回复；由模型独立组织回复。', base)
    if (args.discussion_id !== id || args.reply.length > 4000 || !wanted) return result('stale', '讨论目标已变化或回复格式无效。', base)
    const replyId = stableId([wanted])
    const added = (previous, current) => current.checked && current.found
      && current.visible > previous.visible && current.total > previous.total
    const observed = current => result('reply_observed', '已回读到新增的同文回复，章节学分仍以平台标记为准。', { ...base, replies: current.replies, complete: false })
    const pending = () => result('reply_unconfirmed', '尚未确认新增回复，请核对网页，不自动重复发送。', { ...base, workflowPending: true, complete: false })
    if (resume?.state?.phase === 'posting') {
      const saved = resume.state
      return saved.discussion === id && saved.replyId === replyId && added(saved, before) ? observed(before) : pending()
    }
    if (before.found) return result('reply_exists', '讨论中已有相同正文，本次未发送，无法确认原回复的作者。', { ...base, complete: false, noProgress: true })
    if (!before.checked) return result('replies_unconfirmed', '已有回复过多或列表发生变化，无法排除重复，本次未发送。', { ...base, complete: false, noProgress: true })
    const input = yield* one(document, discussion.input, true), submit = yield* one(document, discussion.submit, true)
    if (!input || !submit || input.disabled || submit.disabled) return result('unavailable', '未确认唯一的讨论输入框和发送按钮。', base)
    if (input.hasValue && !(yield* call('document.compare', { document, selector: input.selector, text: args.reply })).matches) return result('draft_conflict', '保留网页中已有的不同草稿。', base)
    yield* call('document.fill', { document, selector: input.selector, text: args.reply })
    if (!(yield* call('document.compare', { document, selector: input.selector, text: args.reply })).matches) return result('draft_unconfirmed', '回复正文未回读一致。', base)
    if (topicText(yield* nodes(document, discussion.topic, 4)) !== text) return result('stale', '讨论题目已变化，本次未发送。', base)
    yield* checkpoint({ phase: 'posting', url: document.url, discussion: id, replyId, visible: before.visible, total: before.total })
    yield* click(document, submit)
    for (const delay of loadDelays.slice(0, 6)) {
      if (delay) yield* pause(delay)
      const after = yield* discussionReplies(document, wanted)
      if (added(before, after)) {
        const current = yield* nodes(document, discussion.topic, 4)
        if (topicText(current) === text) return observed(after)
        break
      }
    }
    return pending()
  }
  return result('not_found', '当前页面没有识别到支持的章节讨论。')
}
