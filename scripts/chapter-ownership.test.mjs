import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execute, framedHost } from './runtime-test-host.mjs'

const base = 'https://mooc1.chaoxing.com'
const course = '?courseid=42&clazzid=7'
const studyURL = base + '/mycourse/studentstudy' + course + '&chapterId=101'
const cardURL = base + '/knowledge/cards' + course + '&knowledgeid=101&num=0'
const quiz = '<div class="ans-attach-ct"><span class="ans-job-icon"></span><iframe id="quiz" src="/ananas/modules/work/index.html"></iframe></div>'
const counter = value => `<input type="hidden" class="jobUnfinishCount" value="${value}">`
const sidebar = (id, contents = '') => `<div class="posCatalog_select${id === 101 ? ' posCatalog_active' : ''}" id="cur${id}">
  <span class="posCatalog_name">小节 ${id}</span><span class="posCatalog_sbar">${id}</span>${contents}</div>`
function chapter(html, metadata = counter(0)) {
  return framedHost('<div id="coursetree">' + sidebar(101, metadata) + '</div><iframe id="iframe" info="card"></iframe>', studyURL, [
    { id: 'cards', selector: '#iframe', url: cardURL, html },
    { id: 'quiz', parent: 'cards', selector: '#quiz', url: base + '/work/', html: '<h3>测验</h3>' },
  ])
}
const entry = (id, contents, nested = '') => `<div id="cur${id}" class="chapter_item">
  <div class="catalog_title" ${nested ? '' : 'role="link"'}><span class="catalog_name">目录 ${id}</span>${contents}</div>${nested}</div>`
const directory = html => framedHost(html, base + '/mycourse/studentcourse' + course, [])
const catalog = io => execute('catalog', { kind:'chapters', read_only:true }, io)

const paper = '<div class="questionLi"><h3 class="mark_name">单选题 学生测验</h3>' +
  '<button class="answerBg">A. 甲</button><button class="answerBg">B. 乙</button></div>'
function delayedQuiz() {
  return framedHost('<div id="coursetree">' + sidebar(101, counter(1)) + '</div><iframe id="iframe"></iframe>', studyURL, [
    { id:'cards', selector:'#iframe', url:cardURL, html:quiz },
    { id:'module', parent:'cards', selector:'#quiz', url:base + '/ananas/modules/work/index.html', html:'' },
    { id:'paper', parent:'module', selector:'#frame_content', url:base + '/mooc-ans/work/doHomeWorkNew' + course + '&knowledgeid=101', html:'' },
  ])
}

test('one read waits for the owned module, its paper and the late question without opening the iframe URL', async () => {
  const io = delayedQuiz()
  let waits = 0
  io.onWait = () => {
    if (++waits === 2) io.child('module').window.document.body.innerHTML = '<iframe id="frame_content"></iframe>'
    if (waits === 5) io.child('paper').window.document.body.innerHTML = paper
  }
  try {
    await execute('sync_page', {}, io)
    assert.equal(waits, 0)
    const batch = await execute('read_questions', {}, io)
    assert.equal(batch.questions.length, 1)
    assert.match(batch.questions[0].stem, /学生测验/)
    assert.equal(waits, 5)
    assert(!io.events.some(e => /document\.(click|navigate|fill)|model.generate/.test(e.op)))
  } finally { io.close() }
})

test('never wait across a changed chapter or repeat a write while the quiz is unavailable', async () => {
  for (const changed of [true, false]) {
    const io = delayedQuiz()
    if (changed) io.onWait = () => { io.navigate(studyURL.replace('101','102')) }
    try {
      const result = await execute('auto_answer', {}, io)
      assert.equal(result.status, changed ? 'stale' : 'quiz_loading')
      if (!changed) assert(result.pageLoadTimedOut && result.noProgress && result.complete === false)
      assert(!io.events.some(e => /document\.(click|navigate|fill)|model.generate/.test(e.op)))
    } finally { io.close() }
  }
})

test('a pending owned quiz beats a zero sidebar count in study, inspection and automatic page sync', async () => {
  for (const marker of [counter(0), '<i class="icon_Completed"></i>', '<span class="orangeNew">0</span>']) {
    const io = chapter(quiz, marker)
    try {
      const read = await execute('chapter_state', {}, io)
      assert.equal(read.complete, false)
      assert.equal(read.chapter.remaining, -1)
      assert.equal(read.chapter.jobs[0].status, 'pending')
      await execute('sync_page', {}, io)
      assert.equal(io.context.event, 'quiz_left')
      const study = await execute('study', {}, io)
      assert.equal(study.status, 'needs_quiz')
      assert.equal(study.complete, false)
      assert(!io.events.some(event => event.op === 'document.click' || event.op.startsWith('media.')))
    } finally { io.close() }
  }
})

test('zero before a late task, icon, iframe or source waits for that same task instead of skipping it', async () => {
  for (const html of ['', '<div class="ans-cc"></div>', '<div class="ans-cc"><p>加载中...</p></div>', '<div class="ans-attach-ct"></div>',
    '<div class="ans-attach-ct"><span class="ans-job-icon"></span></div>', quiz.replace('/ananas/modules/work/index.html', 'about:blank')]) {
    const io = chapter(html)
    let elapsed = 0
    io.onWait = delay => {
      elapsed += delay
      if (elapsed >= 3500) io.child('cards').window.document.body.innerHTML = quiz
    }
    try {
      const result = await execute('study', { current_only:true }, io)
      assert.equal(result.status, 'needs_quiz')
      assert.equal(result.complete, false)
      assert(elapsed >= 3500)
      assert(!io.events.some(event => event.op === 'document.click'))
    } finally { io.close() }
  }
})

test('a loading card frame with a real source holds the zero count until the child binds', async () => {
  const io = chapter(quiz)
  io.window.document.querySelector('#iframe').src = cardURL
  const executeHost = io.execute.bind(io)
  let attached = false
  io.execute = (op, args) => !attached && op === 'document.frames' ? { ok:true, documents:[] } : executeHost(op, args)
  io.onWait = () => { attached = true }
  try {
    assert.equal((await execute('study', { current_only:true }, io)).status, 'needs_quiz')
    assert(attached)
  } finally { io.close() }
})

test('nested directory counts and completion icons belong only to their closest row', async () => {
  for (const [badge, status] of [['<input type="hidden" class="knowledgeJobCount" value="1">', 'pending'],
    ['<span class="catalog_points_yi">2</span>', 'pending'], ['<i class="icon_yiwanc"></i>', 'complete']]) {
    const io = directory(entry(100, '', '<section>' + entry(101, badge) + '</section>'))
    try {
      const result = await catalog(io)
      assert.deepEqual(result.items.map(item => item.status), ['unknown', status])
      if (status === 'pending') {
        io.onClick = node => {
          assert.equal(node.parentElement.id, 'cur101')
          io.navigate(studyURL, '<div id="coursetree">' + sidebar(101, counter(0)) + '</div>')
        }
        await execute('study', {}, io)
        assert.equal(io.checkpoint.chapter, '42:7:101')
        assert.equal(io.events.filter(event => event.op === 'document.click').length, 1)
      }
    } finally { io.close() }
  }
})

test('current chapter and sidebar never borrow the nested chapter counter', async () => {
  const io = chapter('<div class="ans-cc"><p>内容</p></div>', counter('') + sidebar(102, counter(0)))
  try {
    const result = await catalog(io)
    assert.deepEqual(result.items.map(item => item.status), ['unknown','complete'])
    const read = await execute('chapter_state', {}, io)
    assert.equal(read.chapter.remaining, -1)
    assert.equal(read.chapter.title, '小节 101')
    assert.equal(read.complete, false)
  } finally { io.close() }
})

test('an empty hidden counter does not block a confirmed pending sibling or trigger a comparison', async () => {
  const io = directory(entry(100, '<input class="knowledgeJobCount" type="hidden" value="">') +
    entry(101, '<span class="catalog_points_yi">1</span>'))
  io.onClick = node => {
    assert.equal(node.parentElement.id, 'cur101')
    io.navigate(studyURL, '<div id="coursetree">' + sidebar(101, '<i class="icon_Completed"></i>') + '</div>')
  }
  try {
    assert.deepEqual((await catalog(io)).items.map(item => item.status), ['unknown', 'pending'])
    await execute('study', {}, io)
    assert.equal(io.checkpoint.chapter, '42:7:101')
    assert(!io.events.some(event => event.op === 'document.compare'))
  } finally { io.close() }
})

test('ordinary course vocabulary is distinct from a loading indicator, verification or an error notice', async () => {
  for (const [text, content] of [['验证下列结论，并解释实验失败的原因。', true], ['错误分析与数据验证', true],
    ['验证：请证明这个命题。', true], ['推理中出现逻辑错误时，先验证前提。', true], ['加载中…', false], ['请完成安全验证后继续学习', false],
    ['资源加载失败，请稍后重试', false], ['网络错误，请刷新页面', false], ['正在加载，请稍候', false]]) {
    const io = chapter('<div class="ans-cc"><p>' + text + '</p></div>', counter(1))
    try {
      const read = await execute('chapter_state', {}, io)
      assert.equal(read.chapter.content_only, content, text)
      assert.equal(read.chapter.loaded, content, text)
      assert.equal(read.complete, false)
    } finally { io.close() }
  }
})
