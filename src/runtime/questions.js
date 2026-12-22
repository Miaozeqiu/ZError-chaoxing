import { chapterIdentity, publicChapter, readChapterState, taskDocuments } from './chapterState.js'
import { parameters } from './courses.js'
import { decodeText } from './font.js'
import { DocumentChanged, documents, loadDelays, loadTimeout, sameDocument, call, child, nodes, query, one, click, pause, stableId, result } from './host.js'
import { questions as rules, paperForURL } from './rules.js'
import { paperMetadata, publishBatch } from './paper.js'
const selected = node => node.checked || node.attributes['aria-checked'] === 'true' || new RegExp(rules.selectedClass).test(node.attributes.class)
const normalize = text => text.replace(/\s+/g, ' ').trim()
export function* readQuestion(document, row, paper) {
  const heading = yield* nodes(document, child(row, rules.heading), 2)
  const stemNodes = rules.stem ? yield* nodes(document, child(row, rules.stem), 2) : []
  const stemSource = (stemNodes[0]?.text || heading[0]?.text || '').trim()
  const headingNode = stemNodes[0] || heading[0]
  // Classic quizzes put only the visible question inside a styled child.
  // The parent also contains an ordinary question number, in a different font.
  const styled = headingNode && !/font-cxsecret/.test(headingNode.fontFamily || headingNode.attributes?.class || '')
    ? yield* nodes(document, child(headingNode, '.font-cxsecret'), 2) : []
  const nested = styled.length === 1 && styled[0].visible && normalize(styled[0].text)
  const stemDecoded = nested && normalize(stemSource).endsWith(nested) &&
    /^\s*(?:\d+\s*[.、．]?)?\s*$/.test(normalize(stemSource).slice(0, -nested.length))
    ? yield* decodeText(document, styled[0], styled[0].text)
    : styled.length ? { text: stemSource, unavailable: true } : yield* decodeText(document, headingNode, stemSource)
  let fontUncertain = Boolean(stemDecoded.unavailable), stem = stemDecoded.text
  if (!stemNodes.length) stem = stem.replace(/^\d+\s*[.、．]\s*/, '').replace(/^[（(](?:单选题|多选题|判断题|填空题)[）)]\s*/, '')
  let stemTooLong = stem.length > 2000
  stem = normalize(stem).slice(0, 2000)
  let type = 'unknown'
  for (const [name, pattern] of Object.entries(rules.types)) if (new RegExp(pattern).test(heading[0]?.text.slice(0, 150) || '')) { type = name; break }
  if (rules.typeInput) {
    const field = yield* one(document, child(row, rules.typeInput))
    if (field) for (const [code, name] of Object.entries(rules.codes)) {
      const check = yield* call('document.compare', { document, selector: field.selector, text: code })
      if (check.matches) { type = name; break }
    }
  }
  const workListening = paper.kind === 'homework' && paper.stage === 'do'
    && /^https:\/\/(?:[\w-]+\.)*chaoxing\.com\/mooc-ans\/mooc2\/work\/dowork(?:[?#]|$)/i.test(document.url)
    && /^(?:[（(]听力题[）)]|【听力题】)/.test(stem)
  const listening = workListening || /【听力题】/.test(stem) && paper.kind === 'quiz' && paper.stage === 'do'
  const optionSelector = workListening ? '.readComprehensionQues .reading_answer .stem_answer > .hoverDiv' : rules.options
  const optionPage = yield* query(document, child(row, optionSelector), listening ? 32 : 16)
  const rawOptions = optionPage.nodes
  const groups = listening ? yield* nodes(document, child(row, workListening ? '.readComprehensionQues .reading_answer' : 'ul.Zy_ulTop.choice'), 9) : []
  let promptsVerified = true
  if (workListening) {
    const prompts = yield* nodes(document, child(row, '.reading_answer .reader_answer_tit'), 9)
    promptsVerified = groups.length === prompts.length
    for (const [i, prompt] of prompts.entries()) {
      const decoded = yield* decodeText(document, prompt, prompt.text)
      fontUncertain ||= Boolean(decoded.unavailable)
      const text = normalize(decoded.text)
      const marker = /^[（(](\d+)[）)]\s*[（(]单选题[）)]/.exec(text)
      if (!prompt.visible || prompt.textTruncated || !marker || Number(marker[1]) !== i+1 || !text.slice(marker[0].length).trim()
        || !groups[i]?.selector || !prompt.selector.startsWith(groups[i].selector + ' > ')) promptsVerified = false
      stem += '\n' + text
    }
    stemTooLong ||= stem.length > 2000
    stem = stem.slice(0, 2000)
  }
  const controls = yield* nodes(document, child(row, listening ? '.num_option' : 'input, [aria-checked], .num_option, .before'), 40)
  const choiceBodies = listening ? yield* nodes(document, child(row, rules.choiceText), 40) : []
  const options = []; let optionTooLong = false, explicitKeys = true
  for (const node of rawOptions) {
    const own = controls.filter(control => control.selector.startsWith(node.selector + ' > '))
    const labels = new Set(own.filter(control => control.visible && !control.disabled)
      .map(control => control.text.trim()).filter(text => /^[A-Z]$/.test(text)))
    const label = own.find(control => /^[A-Z]$/.test(control.choice || ''))?.choice
      || own.find(control => /^[A-Z]$/.test(control.text.trim()))?.text.trim()
      || /^([A-Z])(?:[\s.、．)）]|$)/.exec(node.text.trim())?.[1] || String.fromCharCode(65 + options.length)
    explicitKeys &&= labels.size === 1 && labels.has(label) && label === String.fromCharCode(65 + options.length)
    const body = listening ? choiceBodies.filter(el => el.selector.startsWith(node.selector + ' > '))
      : rules.choiceText ? yield* nodes(document, child(node, rules.choiceText), 1) : []
    const decoded = yield* decodeText(document, body[0] || node, body[0]?.text || node.text)
    fontUncertain ||= Boolean(decoded.unavailable)
    if (decoded.text.length > 400) optionTooLong = true
    const group = groups.findIndex(ul => ul.visible && ul.selector && node.selector.startsWith(ul.selector + (workListening ? ' > ' : ' > li:')))
    const key = group < 0 ? label : (group + 1) + label
    const content = normalize(decoded.text)
    options.push({ key, text: (body[0]?.text ? content : content.replace(new RegExp('^' + label + '[.、．]\\s*'), '')).slice(0, 400),
      selected: selected(node) || own.some(selected), unreadable: Boolean(decoded.unavailable), node })
  }
  const fieldPage = yield* query(document, child(row, rules.fields), 16)
  const fields = fieldPage.nodes.filter(node => node.visible)
  if (type === 'unknown') {
    const inputs = controls.filter(node => ['radio', 'checkbox'].includes(node.attributes.type))
    if (fields.length && !options.length) type = 'completion'
    else if (inputs.length === options.length && options.length >= 2) type = inputs.some(node => node.attributes.type === 'checkbox') ? 'multiple'
      : options.length === 2 && options.every(option => /^(正确|错误|对|错)$/.test(option.text)) ? 'judgement' : 'single'
  }
  const actualBlanks = []; let readable = true
  for (const field of fields) {
    const receipt = yield { op: 'document.value', args: { document, selector: field.selector } }
    if (!receipt?.ok || receipt.truncated || typeof receipt.value !== 'string') { readable = false; actualBlanks.push('') }
    else actualBlanks.push(receipt.value)
  }
  const visual = (yield* nodes(document, child(row, rules.visual), 1)).length > 0
  const grouped = promptsVerified && groups.length > 0 && groups.length <= 8 && options.length === groups.length * 4
    && options.every((o,i) => o.key === (1 + Math.floor(i / 4)) + 'ABCD'[i % 4] && o.text && o.node.visible && !o.node.disabled)
    && !fontUncertain && !visual && !stemTooLong && !optionTooLong && !optionPage.truncated && !fieldPage.total
  const unsupportedShape = listening || stemTooLong || optionTooLong || optionPage.truncated || fieldPage.truncated || !readable || new Set(options.map(option => option.key)).size !== options.length || !stem || visual || type === 'unknown'
    || /材料题|完形|完型|听力|简答|论述/.test(heading[0]?.text.slice(0, 100) || '')
    || (type === 'completion' ? !fields.length || options.length > 0 : options.length < 2 || options.length > 16 || fields.length > 0)
  // Only uncertain option fonts may be resolved from a screenshot. A missing
  // stem, image, inferred key, hidden row or incomplete layout stays blocked.
  const reviewable = !unsupportedShape && fontUncertain && !stemDecoded.unavailable && !headingNode?.textTruncated
    && paper.kind === 'quiz' && paper.stage === 'do' && type === 'single' && explicitKeys && !row.textTruncated
    && options.every(o => o.text && o.node.selector && o.node.visible && !o.node.disabled && !o.node.textTruncated)
  let review = rules.review ? yield* nodes(document, child(row, rules.review), 1) : []
  if (rules.reviewMarker) {
    const markers = (yield* nodes(document, child(row, rules.reviewMarker), 3)).filter(node => node.visible)
    if (markers.length !== 1 || !markers[0].text.includes(rules.reviewLabel)) review = []
  }
  const numberNodes = rules.number ? yield* nodes(document, child(row, rules.number), 1) : []
  const singleNumber = paper.single && rules.singleNumber ? yield* nodes(document, rules.singleNumber, 1) : []
  const number = Number((singleNumber[0]?.text || numberNodes[0]?.text || heading[0]?.text || '').match(/^\s*(\d+)/)?.[1]) || row.index
  const publicOptions = options.map(({ node, unreadable, ...option }) => unreadable
    ? { ...option, text: '〔请核对原图〕' } : option)
  const id = JSON.stringify([document.frameId, document.loaderId, stableId(document.url), row.index,
    stableId([number, stem, type, options.map(({ key, text, unreadable }) => ({ key, text, unreadable })), fields.length])])
  if (stemDecoded.unavailable) stem = '〔题干文字需核对原图〕'
  return { id, number, ...(grouped ? { listening_groups: groups.length } : {}), order: paper.single ? number : row.index, stem, type, supported: !unsupportedShape && !fontUncertain, visual: visual || fontUncertain,
    ...(reviewable ? { visual_reviewable: true } : {}),
    subject_type: type === 'multiple' && rules.alternateType && /不定项/.test(heading[0]?.text || '') ? rules.alternateType : rules.subjectTypes?.[type] || 0, options: publicOptions,
    blanks: fields.map((field, index) => ({ index: index + 1, filled: field.hasValue })),
    actual: type === 'completion' ? { blanks: actualBlanks } : { choices: options.filter(option => option.selected).map(option => option.key) },
    reviewAnswer: review[0]?.visible ? review[0].text.trim().slice(0, 4000) : '',
    _options: options, _fields: fields, _document: document, _row: row, _paper: paper }
}
export const publicQuestion = ({ _options, _fields, _document, _row, _paper, ...question }) => question
// The chapter, its task card, the quiz container and the actual paper can
// finish loading at different times. Retry observation only, before any model
// call or write. Never follow an iframe URL as a top-level navigation.
export function* studentBatch(args) {
  const first = yield* documents(), root = first[0]
  if (!chapterIdentity(root.url)) return yield* readBatch(args, first)
  let tab, job
  for (const delay of loadDelays) {
    if (delay) yield* pause(delay)
    try {
      const all = delay ? yield* documents() : first
      if (!sameDocument(root, all[0])) return { error: 'stale' }
      const state = yield* readChapterState(all)
      if (state.error === 'chapter_unconfirmed') continue
      if (state.error) return { error: state.error }
      if (tab && tab !== state.tab) return { error: 'stale' }
      tab = state.tab
      if (!state.loaded) continue
      const quizzes = state.jobs.filter(n => n.kind === 'quiz')
      if (!quizzes.length) return { error: 'no_quiz' }
      if (quizzes.length !== 1) return { error: 'ambiguous' }
      const identity = stableId([quizzes[0].id, quizzes[0].title, quizzes[0].selector])
      if (job && job !== identity) return { error: 'stale' }
      job = identity
      const batch = yield* readBatch(args, yield* taskDocuments('quiz', state))
      if (batch.error !== 'not_found' || args.offset || args.assignment_id) return batch
    } catch (error) {
      if (!(error instanceof DocumentChanged)) throw error
    }
  }
  return { error: 'quiz_loading' }
}
export function batchProblem(error) {
  if (error === 'quiz_loading') return loadTimeout(error, '当前章节的测验内容尚未加载，未填写。')
  if (error === 'no_quiz') return result(error, '当前页签未发现测验任务，请核对目标小节。', { noProgress: true })
  if (error === 'stale') return result(error, '当前小节或测验已经变化，请重新核对目标。', { noProgress: true })
  return result(error, '未确认唯一的当前作业或章节测验。请核对目标，不要直接打开内嵌页地址。')
}
export function* readBatch(args, existing) {
  const candidates = [], docs = existing || (yield* taskDocuments('quiz'))
  const range = args.question_range
  if (range && (!Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 1 || range.end < range.start || range.end > 10000)) return { error: 'invalid_range' }
  for (const document of docs) {
    const base = paperForURL(document.url)
    if (!base) continue
    const encrypted = (yield* nodes(document, '.font-cxsecret', 1)).length > 0
    const batchLimit = encrypted ? 1 : args.limit || 4
    let found = yield* query(document, rules.rows, range ? 40 : batchLimit, range ? 0 : args.offset || 0)
    if (!found.nodes.some(row => row.visible)) continue
    const paper = yield* paperMetadata(document, base, found.total)
    if (args.assignment_id && args.assignment_id !== paper.assignmentId) continue
    let rangeNext
    if (range) {
      if (found.total > 1000) return { error: 'invalid_range' }
      const all = [...found.nodes]
      while (found.truncated) {
        found = yield* query(document, rules.rows, 40, all.length)
        if (!found.nodes.length) return { error: 'stale' }
        all.push(...found.nodes)
      }
      const singleNumber = paper.single && rules.singleNumber ? yield* nodes(document, rules.singleNumber, 1) : []
      const inRange = all.filter(row => {
        const number = Number((singleNumber[0]?.text || row.text).match(/^\s*(\d+)/)?.[1])
        return row.visible && number >= range.start && number <= range.end
      })
      const numbers = inRange.map(row => Number((singleNumber[0]?.text || row.text).match(/^\s*(\d+)/)?.[1]))
      if (new Set(numbers).size !== numbers.length || (!paper.single && numbers.length !== range.end - range.start + 1) || !numbers.length) return { error: 'ambiguous_range' }
      const offset = args.offset || 0, limit = batchLimit
      found = { total: paper.total, nodes: inRange.slice(offset, offset + limit), truncated: offset + limit < inRange.length }
      rangeNext = found.truncated ? offset + found.nodes.length : -1
    }
    candidates.push({ document, found, paper, rangeNext })
  }
  if (candidates.length !== 1) return { error: candidates.length ? 'ambiguous' : 'not_found' }
  const { document, found, paper, rangeNext } = candidates[0], questions = []
  for (const row of found.nodes) if (row.selector && row.visible) questions.push(yield* readQuestion(document, row, paper))
  return { paper, questions, next_offset: rangeNext ?? (found.truncated ? (args.offset || 0) + found.nodes.length : -1) }
}
// Only transcribe a single audio source bound to the selected question.
// The host rechecks the document, media element and site before and after ASR.
function* listeningMaterial(question, verifyOnly = false) {
  const document = question._document, row = question._row
  const owner = yield* query(document, child(row, 'iframe[src*="/audioplay/"], audio'), 2)
  if (owner.total !== 1) return { listening_status: owner.total ? 'ambiguous_audio' : 'audio_unavailable' }
  const element = owner.nodes[0]
  let player = document, audio = element
  if (element.tag === 'iframe') {
    const frame = yield* call('document.frames', { document, selector: element.selector })
    if (frame.documents?.length !== 1) return { listening_status: 'player_unavailable' }
    player = frame.documents[0]
    if (!/^https:\/\/(?:[\w-]+\.)*chaoxing\.com\/ananas\/common-modules\/audioplay\/audioplay\.html(?:[?#]|$)/i.test(player.url)) return { listening_status: 'player_unavailable' }
    const tracks = yield* query(player, 'audio', 2)
    if (tracks.total !== 1) return { listening_status: tracks.total ? 'ambiguous_audio' : 'audio_unavailable' }
    audio = tracks.nodes[0]
  }
  let raw = audio.attributes.src
  if (!raw) {
    // Keep the audio element as the host's verification target for currentSrc.
    const children = yield* query(player, audio.selector + ' > source[src]', 2)
    if (children.total > 1) return { listening_status: 'ambiguous_audio' }
    raw = children.nodes[0]?.attributes.src || audio.attributes.title || ''
  }
  if (!raw) return { listening_status:'audio_unavailable' }
  const source = raw.replace(/^http:/i,'https:').split('#')[0]
  const playerCdn = element.tag === 'iframe' && player.url.startsWith('https://mooc1.chaoxing.com/ananas/common-modules/audioplay/audioplay.html')
    && /^https:\/\/s2\.cldisk\.com\/[^?#]+\.mp3(?:\?|$)/.test(raw)
  if (!playerCdn && !/^https:\/\/(?:[\w-]+\.)*chaoxing\.com\//i.test(source)) return { listening_status: 'source_unavailable' }
  const listening_id = stableId([question.id, player.frameId, player.loaderId, player.url, audio.selector, source])
  if (verifyOnly) return { listening_id }
  const receipt = yield { op: 'media.transcribe', args: { document:player, selector:audio.selector, sources:[source], language:'en', dialogue:true } }
  if (!receipt?.ok || !receipt.transcripts?.[0]) return { listening_status: receipt?.reason === 'media_changed' ? 'audio_changed' : 'transcription_unavailable' }
  if (element.tag === 'iframe') {
    const fresh = yield* call('document.frames', { document, selector:element.selector })
    if (fresh.documents?.length !== 1 || !sameDocument(fresh.documents[0], player)) return { listening_status: 'audio_changed' }
  }
  const transcript = receipt.transcripts[0]
  return transcript.length <= 6000 ? { listening_status:'transcribed', transcript, ...(question.listening_groups ? { listening_id } : {}) } : { listening_status:'transcript_too_long' }
}

export function* transcribeQuestion(question) {
  const material = yield* listeningMaterial(question)
  if (!['audio_unavailable','player_unavailable'].includes(material.listening_status)) return material
  // A newly opened paper may render its options before mounting the player.
  yield* pause(650)
  const current = yield* currentQuestion(question.id)
  return current ? yield* listeningMaterial(current) : { listening_status: 'stale' }
}

export function* readQuestions(args) {
  const batch = yield* studentBatch(args)
  if (batch.error) return batchProblem(batch.error)
  yield* publishBatch(batch.paper, batch.questions)
  if (args.transcribe) {
    for (const question of batch.questions) {
      if (!/听力/.test(question.stem)) continue
      const material = yield* transcribeQuestion(question)
      if (material.listening_status === 'stale') return result('stale', '播放器加载时题目已变化，请重新读取。')
      Object.assign(question, material)
    }
  }
  const needsVisual = batch.questions.some(q => q.visual && !q.supported)
  return result('questions', needsVisual ? '用 browser_screenshot 核对原图，不重复读网页。仅在要求作答且 visual_reviewable=true 时，核实全部选项后用 answer_questions，附 reviewed_options（按字母顺序列出全部选项原文，不含字母）。看不清或不支持则停止，不手动点击。' : '仅返回本批题目及实填值；没有保存或交卷。', {
    assignment_id: batch.paper.assignmentId, title: batch.paper.title,
    questions: batch.questions.map(publicQuestion), total: Math.max(batch.paper.total, batch.paper.declared), next_offset: batch.next_offset,
  })
}
export function* currentQuestion(id) {
  let parts
  try { parts = JSON.parse(id) } catch { return null }
  if (!Array.isArray(parts) || parts.length !== 5 || !Number.isSafeInteger(parts[3]) || parts[3] < 1 || parts[3] > 10000) return null
  const document = (yield* taskDocuments('quiz')).find(doc => doc.frameId === parts[0] && doc.loaderId === parts[1] && stableId(doc.url) === parts[2])
  const base = document && paperForURL(document.url)
  if (!base) return null
  const [row] = yield* nodes(document, rules.rows, 1, parts[3] - 1)
  if (!row?.selector || !row.visible) return null
  const rows = yield* query(document, rules.rows, 1)
  const paper = yield* paperMetadata(document, base, rows.total), question = yield* readQuestion(document, row, paper)
  return question.id === id ? question : null
}

function reviewedChoice(question, texts) {
  if (texts === undefined) return question.supported
  if (!question.visual_reviewable || !Array.isArray(texts) || texts.length !== question.options.length) return false
  const labels = texts.map(normalize)
  return new Set(labels).size === labels.length && question._options.every((o, i) =>
    labels[i] && labels[i].length <= 400 && !/核对原图|未识别|无法识别|^[?？…]+$/.test(labels[i])
    && (o.unreadable || labels[i] === o.text))
}

export function* submitQuiz(args) {
  if (!args.confirm) return result('authorization_required', '未声明已获得本次交卷授权，未点击。只有用户已明确授权时才可传 confirm=true。不得改用网页点击。', { noProgress: true })
  const state = yield* readChapterState()
  if (state.error || !state.loaded || !state.pending || state.complete
    || state.jobs.filter(j => j.kind === 'quiz').length !== 1 || !state.jobs.some(j => j.kind === 'quiz' && !j.done))
    return result('not_pending', '未确认唯一待办的章节测验。停止提交，不得改用网页点击。', { noProgress: true, chapter: publicChapter(state) })
  const docs = yield* taskDocuments('quiz', state)
  const papers = docs.filter(doc => paperForURL(doc.url)?.kind === 'quiz')
  if (papers.length !== 1) return result('review_required', '未确认当前章节所属的唯一测验，不提交。', { noProgress: true })
  const doc = papers[0], base = paperForURL(doc.url), params = parameters(doc.url)
  const [courseId, clazz, chapterId] = state.key.split(':')
  if (!/^https:\/\/(?:[\w-]+\.)*chaoxing\.com\/(?:mooc-ans\/)?work\/doHomeWork(?:New)?\/?(?:[?#]|$)/i.test(doc.url)
    || !params || params.courseid !== courseId || (params.classid || params.clazzid) !== clazz
    || (params.knowledgeid || params.chapterid) !== chapterId) {
    return result('review_required', '未核实试卷属于当前课程、班级和小节，不提交。', { noProgress: true })
  }
  const rows = yield* query(doc, rules.rows, 8)
  const paper = yield* paperMetadata(doc, base, rows.total)
  const changed = () => result('review_required', '题目、选项、实填或题数与核对记录不一致，不提交。', { noProgress: true })
  if (base.stage !== 'do' || base.single || rows.truncated || rows.total !== args.reviewed.length
    || rows.nodes.length !== rows.total || (paper.declared && paper.declared !== rows.total)) return changed()
  for (const [i, row] of rows.nodes.entries()) {
    if (!row.visible || !row.selector) return changed()
    const q = yield* readQuestion(doc, row, paper), expected = args.reviewed[i]
    if (q.id !== expected.question_id || !['single','multiple','judgement'].includes(q.type)
      || !reviewedChoice(q, expected.reviewed_options) || !expected.choices.length
      || (q.type !== 'multiple' && expected.choices.length !== 1)
      || q.actual.choices.length !== expected.choices.length || q.actual.choices.some((key,j) => key !== expected.choices[j])) return changed()
  }
  const current = yield* readChapterState()
  if (current.error || !current.loaded || !current.pending || current.complete || current.key !== state.key
    || current.tab !== state.tab || !sameDocument(current.document, state.document)
    || current.jobs.filter(j => j.kind === 'quiz').length !== 1 || !current.jobs.some(j => j.kind === 'quiz' && !j.done)
    || !(yield* taskDocuments('quiz', current)).some(d => sameDocument(d, doc))) return changed()
  const receipt = yield* submitCheckedPaper(current.document, paper, args.phase, true)
  if (receipt.status !== 'confirmation_requested') return receipt
  const job = current.jobs.find(j => j.kind === 'quiz')
  let recorded
  // A submitted paper can be replaced before its task credit arrives. Only
  // observe the same chapter and job. Never replay the confirmation click.
  for (const ms of [300,700,1500,3000,5000]) {
    yield* pause(ms)
    try {
      const after = yield* readChapterState()
      if (after.error || !after.loaded) continue
      if (current.key !== after.key || current.tab !== after.tab || !sameDocument(current.document, after.document)) break
      const quizzes = after.jobs.filter(j => j.kind === 'quiz')
      if (quizzes.length !== 1 || quizzes[0].id !== job.id || quizzes[0].title !== job.title) break
      if (!quizzes[0].done) { recorded = undefined; continue }
      recorded = result('quiz_recorded', after.complete
        ? '同一测验任务点已完成，章节剩余数为零。无需再次截图或读状态，不重复提交。'
        : '测验任务点已完成，章节剩余数尚未归零。不能据此认定整节完成，不重复提交。',
        { complete: !!after.complete, chapter: publicChapter(after) })
      // The last task icon can update before the chapter counter.
      if (after.complete || after.jobs.some(j => !j.done) || current.remaining > 1) break
    } catch (error) {
      if (!(error instanceof DocumentChanged)) throw error
    }
  }
  return recorded || receipt
}

// Only request the visible chapter-quiz submission after checking every group
// against the caller's reviewed selections. The host owns the confirmation.
export function* submitListening(args) {
  const state = yield* readChapterState()
  if (!args.confirm || state.error || !state.loaded || !state.pending || state.complete
    || state.jobs.filter(job => job.kind === 'quiz' && !job.done).length !== 1) return result('not_pending','未确认唯一待办的章节测验。')
  let paper
  for (const [i,expected] of args.reviewed.entries()) {
    const current = yield* currentQuestion(expected.question_id)
    if (!current?.listening_groups || current._row.index !== i+1 || current._paper.kind !== 'quiz'
      || current._paper.stage !== 'do' || current._paper.total !== args.reviewed.length
      || (current._paper.declared && current._paper.declared !== args.reviewed.length)
      || (paper && !sameDocument(current._document, paper.document))
      || current.actual.choices.length !== current.listening_groups
      || expected.choices.length !== current.listening_groups
      || current.actual.choices.some((key,j) => key[0] !== String(j+1) || key !== expected.choices[j])) {
      return result('review_required','试卷、题数或实填答案与核对记录不一致，未提交。')
    }
    const track = yield* listeningMaterial(current, true)
    if (!track.listening_id || track.listening_id !== expected.listening_id) return result('review_required','听力材料已变化，未提交。')
    paper = current._paper
  }
  return yield* submitCheckedPaper(state.document, paper, args.phase)
}

const plainConfirmation = dialogs => dialogs.length === 1 && !dialogs[0].textTruncated
  && /^提示确认提交[?？]提交取消$/.test(dialogs[0].text.replace(/\s+/g,''))

function* submitCheckedPaper(root, paper, phase, checkDialog = false) {
  const dialogs = (yield* nodes(root, '.popDiv.Marking')).filter(n => n.visible)
  if (phase === 'confirm') {
    if (!plainConfirmation(dialogs)) {
      return result('review_required','未发现单纯的提交确认框。请核对网站提示，不重试。')
    }
    const button = yield* one(root, child(dialogs[0],'.popBottom > a#popok'),true)
    if (!button || button.disabled || button.text.trim() !== '提交') return result('unavailable','未找到明确的提交确认按钮。')
    yield* click(root, button)
    return result('confirmation_requested','已点击网站确认按钮，需重新读取章节完成标记，不得再次提交。')
  }
  if (dialogs.length) return result('review_required','已有弹窗，未再次点击提交。')
  const submit = yield* one(paper.document, 'a.btnSubmit.workBtnIndex', true)
  if (!submit || submit.disabled || submit.text.trim() !== '提交') return result('unavailable','未确认唯一可用的提交按钮。')
  yield* click(paper.document, submit)
  if (checkDialog) {
    for (const ms of [150,350,750,1500,2500,4000]) {
      yield* pause(ms)
      let next
      try { next = (yield* nodes(root, '.popDiv.Marking')).filter(n => n.visible) }
      catch (error) {
        if (!(error instanceof DocumentChanged)) throw error
        break
      }
      if (plainConfirmation(next))
        return result('confirmation_required','当前测验已出现单纯确认框，仅用相同核对记录和 phase=confirm 确认一次。')
      if (next.length > 1) break
    }
    return result('submission_requested', '已请求提交，未确认单纯确认框。只读核对章节记录，不再点击提交。')
  }
  return result('submission_requested','已点击提交，请检查确认对话框或平台完成标记。结果未明时不要重复提交。')
}

export function* answerQuestions(args) {
  const items = []
  for (const answer of args.answers) {
    const question = yield* currentQuestion(answer.question_id)
    const finish = status => items.push({ id: answer.question_id, title: question?.stem.slice(0, 200) || '', kind: 'question', status, url: '' })
    if (!question) { finish('stale'); continue }
    if (question.listening_groups && answer.listening_id) {
      const choices = answer.choices || []
      if (answer.blanks?.length || choices.length !== question.listening_groups
        || choices.some((key,i) => !question.options.some(o => o.key === key) || key[0] !== String(i + 1))) {
        finish('invalid_answer'); continue
      }
      if (args.skip_existing && question.options.some(o => o.selected)) { finish('existing_answer'); continue }
      if (question.options.some(o => o.selected && !choices.includes(o.key))) { finish('existing_answer_conflict'); continue }
      const audio = yield* listeningMaterial(question, true)
      if (audio.listening_id !== answer.listening_id) { finish('stale'); continue }
      const edits = question._options.filter(o => choices.includes(o.key) && !o.selected)
        .map(o => ({ action: 'click', selector: o.node.selector }))
      if (edits.length) {
        const receipt = yield { op: 'document.edit', args: { document: question._document, edits } }
        if (!receipt?.ok || receipt.applied !== edits.length) {
          finish('unconfirmed')
          break
        }
      }
      const after = yield* currentQuestion(answer.question_id)
      const verified = after?.listening_groups === choices.length && after.options.every(o => o.selected === choices.includes(o.key))
        && (yield* listeningMaterial(after, true)).listening_id === answer.listening_id
      finish(verified ? 'verified' : 'unconfirmed')
      if (after) yield* publishBatch(after._paper, [{ ...after, status: verified ? 'filled' : 'unverified', source: answer.source }], 'result')
      if (!verified) break
      continue
    }
    if (!reviewedChoice(question, answer.reviewed_options) || question._paper.stage !== 'do' || answer.listening_id) {
      finish(question.visual_reviewable ? 'visual_review_required' : 'unsupported'); continue
    }
    const document = question._document
    let after
    if (question.type === 'completion') {
      if (answer.choices?.length || !answer.blanks?.length || answer.blanks.length !== question._fields.length || answer.blanks.some(text => !text.trim() || text.length > 4000)) { finish('invalid_answer'); continue }
      if (question.actual.blanks.some((text, index) => text && text !== answer.blanks[index])) { finish('existing_answer_conflict'); continue }
      for (let index = 0; index < question._fields.length; index++) {
        if (!question._fields[index].hasValue) yield* call('document.fill', { document, selector: question._fields[index].selector, text: answer.blanks[index] })
      }
      let verified = true
      for (let index = 0; index < question._fields.length; index++) {
        if (!(yield* call('document.compare', { document, selector: question._fields[index].selector, text: answer.blanks[index] })).matches) verified = false
      }
      finish(verified ? 'verified' : 'unconfirmed')
    } else {
      const choices = answer.choices || [], unique = [...new Set(choices)]
      if (answer.blanks?.length || !choices.length || choices.length !== unique.length || question.type !== 'multiple' && choices.length !== 1
        || choices.some(key => !question.options.some(option => option.key === key))) { finish('invalid_answer'); continue }
      if (question.options.some(option => option.selected && !choices.includes(option.key))) { finish('existing_answer_conflict'); continue }
      for (const option of question._options) if (choices.includes(option.key) && !option.selected) yield* click(document, option.node)
      after = yield* currentQuestion(answer.question_id)
      finish(after && after.options.every(option => option.selected === choices.includes(option.key)) ? 'verified' : 'unconfirmed')
    }
    if (question.type === 'completion') after = yield* currentQuestion(answer.question_id)
    if (after) yield* publishBatch({ ...after._paper, total: Math.max(args.total || 0, after._paper.total, after._paper.declared, after.number) }, [{ ...after, status: items.at(-1).status === 'verified' ? 'filled' : 'unverified', source: answer.source || 'agent' }], 'result')
  }
  if (args.save_draft && items.length && items.every(item => item.status === 'verified') && args.answers.every(a => a.listening_id)) {
    const current = yield* currentQuestion(args.answers[0].question_id)
    const scope = current && JSON.parse(current.id).slice(0,3)
    if (current?.listening_groups && current._paper.kind === 'quiz' && args.answers.every(a => JSON.parse(a.question_id).slice(0,3).every((v,i) => v === scope[i]))) {
      const save = yield* one(current._document, 'a.btnSave.workBtnIndex', true)
      if (save?.text.trim() === '暂时保存' && !save.disabled) {
        yield* click(current._document, save)
        return result('draft_requested', '已点击暂时保存，需核对网站保存结果。未交卷。', { items })
      }
    }
  }
  const needsReview = items.some(item => item.status === 'visual_review_required')
  return result('answers_reviewed', needsReview ? '需要先用截图逐项核对，再传完整 reviewed_options。不猜测、不改用网页控件。' : '仅 verified 表示实填一致。未保存或交卷。其他状态请停下核对，不重复点击。', { items })
}
