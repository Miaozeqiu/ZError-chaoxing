import { test } from 'node:test'
import assert from 'node:assert/strict'
import { framedHost, execute } from './runtime-test-host.mjs'
const chapterURL = id => `https://mooc1.chaoxing.com/mycourse/studentstudy?courseid=42&clazzid=7&chapterId=${id}`
const cardsURL = (id = 101, num = 0) => `https://mooc1.chaoxing.com/knowledge/cards?courseid=42&clazzid=7&knowledgeid=${id}&num=${num}`
const markup = (count = 1) => `<div id="coursetree"><div id="cur101" class="posCatalog_select posCatalog_active"><span class="posCatalog_name">合成章节</span><span class="posCatalog_sbar">1</span>${count === null ? '' : `<input class="jobUnfinishCount" type="hidden" value="${count}">`}</div></div><div id="prev_tab"><ul class="prev_ul"><li cardid="0" id="dct0" class="active">视频</li><li cardid="1" id="dct1">测验</li></ul></div><iframe id="iframe" info="card"></iframe>`
const jobs = '<div class="ans-attach-ct" id="job"><span class="ans-job-icon"></span><iframe id="player" mid="video1" src="/ananas/modules/video/index.html"></iframe></div>'
function fixture(options = {}) {
  return framedHost(markup(options.count === undefined ? 1 : options.count), chapterURL(101), [
    { id: 'cards', selector: '#iframe', url: options.cardsURL || cardsURL(), html: options.jobs ?? jobs },
    { id: 'player', parent: 'cards', selector: '#player', url: 'https://mooc1.chaoxing.com/ananas/modules/video/index.html', html: '<video></video>' },
    // Same source URL does not imply the same owner. This player must never start.
    { id: 'preload', selector: '#preload', url: 'https://mooc1.chaoxing.com/ananas/modules/video/index.html', html: '<video></video>' },
  ])
}
const credit = io => { io.child('cards').window.document.querySelector('.ans-job-icon').classList.add('ans-job-icon-finish'); io.window.document.querySelector('.jobUnfinishCount').value = '0' }
test('chapter study binds the owner iframe, mutes before playing and rechecks real task credit', async () => {
  const io = fixture(); io.window.document.body.insertAdjacentHTML('beforeend', '<iframe id="preload" hidden></iframe>')
  io.child('player').onMediaEnd = () => credit(io)
  try {
    const result = await execute('study', { current_only: true }, io)
    assert.equal(result.status, 'chapter_complete')
    const operations = io.events.filter(row => /^media\./.test(row.op))
    assert(operations.length > 0)
    assert(operations.every(row => row.args.document.frameId === 'player'))
    assert(operations.findIndex(row => row.op === 'media.mute') < operations.findIndex(row => row.op === 'media.play'))
    assert.equal(io.child('preload').state.paused, true)
  } finally { io.close() }
})
test('audio binds the hidden Video.js track to its visible player and ignores preload audio', async () => {
  for (const variant of ['normal', 'duplicate', 'hidden', 'disabled']) {
    const io = fixture({jobs:jobs.replace('/modules/video/index.html','/modules/audio/index_new.html')})
    const player = io.child('player')
    const audio = '<audio class="vjs-tech" hidden src="/track.mp3"></audio>'
    player.navigate('https://mooc1.chaoxing.com/ananas/modules/audio/index_new.html',
      '<audio id="preload"></audio><div class="video-js" id="audio" ' + (variant === 'hidden' ? 'hidden' : '') + '>' + audio +
      (variant === 'duplicate' ? audio : '') + '<button class="vjs-play-control" ' + (variant === 'disabled' ? 'disabled' : '') + '>播放</button></div>')
    player.onMediaEnd = () => credit(io)
    try {
      const result = await execute('study', {current_only:true}, io)
      const actions = io.events.filter(row => row.op === 'media.play')
      if (variant === 'normal') {
        assert.equal(result.status, 'chapter_complete')
        assert.equal(actions.length, 1)
        assert.equal(player.window.document.querySelector(actions[0].args.selector).className, 'vjs-tech')
      } else {
        assert.equal(result.noProgress, true)
        assert.equal(actions.length, 0)
      }
    } finally { io.close() }
  }
})

test('media ended alone does not prove platform credit or advance a tab', async () => {
  const io = fixture()
  try { const result = await execute('study', { current_only: true }, io); assert.equal(result.status, 'awaiting_credit'); assert.equal(result.complete, false); assert(!io.events.some(row => row.op === 'document.click')) }
  finally { io.close() }
})
test('stale course, chapter or tab frames never start a media element', async () => {
  for (const url of [cardsURL(102), cardsURL(101, 1), cardsURL().replace('courseid=42','courseid=99')]) {
    const io = fixture({ cardsURL: url })
    try { const result = await execute('study', {}, io); assert.equal(result.status, 'chapter_loading'); assert(!io.events.some(row => row.op === 'media.play')) }
    finally { io.close() }
  }
})
test('missing counters and empty task lists are never treated as completion', async () => {
  const io = fixture({ count: null, jobs: '' })
  try { const result = await execute('study', {}, io); assert.equal(result.complete, false); assert.equal(result.status, 'chapter_loading') }
  finally { io.close() }
})
const article = '<div id="pageDiv" class="ans-cc"><p>图文讲义</p><p><img src="/figure.png"></p></div>'
test('a settled article is not a completed job and advances once to a delayed quiz', async () => {
  const io = framedHost(markup(), chapterURL(101), [
    {id:'cards', selector:'#iframe', url:cardsURL(), html:article},
    {id:'quiz', parent:'cards', selector:'#quiz', url:'https://mooc1.chaoxing.com/work/', html:'<div>测验</div>'},
  ])
  let clicked = false, waits = 0
  io.onClick = node => {
    assert.equal(node.id, 'dct1')
    clicked = true
    io.window.document.querySelector('#dct0').classList.remove('active')
    node.classList.add('active')
  }
  io.onWait = () => {
    if (clicked && ++waits === 2) io.child('cards').navigate(cardsURL(101, 1), '')
    if (waits === 3) io.child('cards').window.document.body.innerHTML = '<div class="ans-attach-ct"><span class="ans-job-icon"></span><iframe id="quiz" src="/ananas/modules/work/index.html"></iframe></div>'
  }
  try {
    const observed = await execute('chapter_state', {}, io)
    assert.equal(observed.chapter.content_only, true)
    assert.equal(observed.chapter.complete, false)
    assert.equal(observed.chapter.jobs.length, 0)
    assert(!clicked)
    const result = await execute('study', {current_only:true}, io)
    assert.equal(result.status, 'needs_quiz')
    assert.match(result.message, /无任务点/)
    assert.equal(result.chapter.tab, 2)
    assert.equal(result.chapter.content_only, false)
    assert.equal(result.complete, false)
    assert.equal(io.events.filter(row => row.op === 'document.click').length, 1)
    assert(!io.events.some(row => /^(media\.|document\.(navigate|fill|reveal))/.test(row.op)))
  } finally { io.close() }
})
test('transient article is rechecked before skipping and a late task is handled in place', async () => {
  const io = fixture({jobs:article})
  let loading = true
  io.onWait = () => {
    if (loading) { io.child('cards').window.document.body.innerHTML = jobs; loading = false }
  }
  io.child('player').onMediaEnd = () => credit(io)
  try {
    const result = await execute('study', {current_only:true}, io)
    assert.equal(result.status, 'chapter_complete')
    assert.equal(io.events.filter(row => row.op === 'media.play').length, 1)
    assert(!io.events.some(row => row.op === 'document.click'))
  } finally { io.close() }
})
test('empty, loading and interactive cards stop with no progress rather than skipping or continuing', async () => {
  for (const content of ['', '<p>加载中</p>', '<p>课件</p><iframe></iframe>', '<p>内容</p><span class="ans-job-icon"></span>', '<p>题目</p><input>']) {
    const io = fixture({jobs:'<div class="ans-cc">' + content + '</div>'})
    try {
      const result = await execute('study', {current_only:true}, io)
      assert.equal(result.status, 'chapter_loading')
      assert.equal(result.noProgress, true)
      assert(!result.workflowContinue)
      assert(!result.complete)
      assert.equal(result.pageLoadTimedOut, true)
      const delay = io.events.reduce((ms, e) => ms + (e.args.ms || 0), 0)
      assert(delay >= 10000 && delay < 30000)
      assert(!io.events.some(e => e.op === 'document.click'))
    } finally { io.close() }
  }
})
test('a dispatched tab click that did not change the active card is never repeated', async () => {
  const io = fixture({jobs:article})
  try {
    const result = await execute('study', {current_only:true}, io)
    assert.equal(result.status, 'tab_unconfirmed')
    assert.equal(result.noProgress, true)
    assert.equal(result.workflowPending, true)
    assert.equal(io.checkpoint.tab, 2)
    const retry = await execute('study', {current_only:true}, io, {state:io.checkpoint})
    assert(retry.pageLoadTimedOut && retry.workflowPending)
    io.child('player').onMediaEnd = () => credit(io)
    io.onWait = () => {
      io.onWait = () => {}
      io.window.document.querySelector('#dct0').classList.remove('active')
      io.window.document.querySelector('#dct1').classList.add('active')
      io.child('cards').navigate(cardsURL(101, 1), jobs)
    }
    const recovered = await execute('study', {current_only:true}, io, {state:io.checkpoint})
    assert.equal(recovered.status, 'chapter_complete')
    assert.equal(recovered.chapter.tab, 2)
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
  } finally { io.close() }
})

test('the course tree on studentstudy lists chapters and advances past completed rows by id', async () => {
  const io = fixture({ count:0, jobs:jobs.replace('ans-job-icon', 'ans-job-icon ans-job-icon-finish') })
  const add = (id, number, complete) => '<button class="posCatalog_select" id="cur' + id + '"><span class="posCatalog_name">同名课文</span><span class="posCatalog_sbar">' + number + '</span>' +
    (complete ? '<i class="icon_Completed"></i>' : '<span class="orangeNew">1</span>') + '</button>'
  const tree = io.window.document.querySelector('#coursetree')
  tree.insertAdjacentHTML('afterbegin', add(100, '0.1', false))
  tree.insertAdjacentHTML('beforeend', add(102, '1.2', true) + add(103, '1.3', false))
  io.onClick = node => {
    assert.equal(node.id, 'cur103')
    io.navigate(chapterURL(103), markup(0).replaceAll('cur101','cur103'))
    io.child('cards').navigate(cardsURL(103))
  }
  try {
    const directory = await execute('catalog', {kind:'chapters', read_only:true}, io)
    assert.equal(directory.status, 'listed')
    assert.equal(directory.total, 4)
    assert.deepEqual(directory.items.map(row => row.status), ['pending','complete','complete','pending'])
    assert(!io.events.some(event => event.op === 'document.click'))
    const result = await execute('study', {}, io)
    assert.equal(result.status, 'directory_unconfirmed')
    assert.equal(result.complete, false)
    assert.equal(io.events.filter(event => event.op === 'document.click').length, 1)
    assert.equal(io.checkpoint.chapter, '42:7:103')
  } finally { io.close() }
})

function pendingNavigation() {
  const io = fixture({count: 0, jobs:jobs.replace('ans-job-icon', 'ans-job-icon ans-job-icon-finish')})
  io.window.document.querySelector('#coursetree').insertAdjacentHTML('beforeend',
    '<button class="posCatalog_select" id="cur102"><span class="posCatalog_name">下一节</span><span class="posCatalog_sbar">2.4</span><span class="orangeNew">1</span></button>')
  return io
}

test('slow redirects, late sidebar and late task frame stay in one study call', async () => {
  const io = pendingNavigation()
  let elapsed = 0, clicked = false, active = false, loaded = false
  io.child('player').onMediaEnd = () => credit(io)
  io.onClick = node => { assert.equal(node.id, 'cur102'); clicked = true }
  io.onWait = delay => {
    assert(clicked)
    elapsed += delay
    if (elapsed >= 11931 && io.window.location.href !== chapterURL(102)) io.navigate(chapterURL(102), '')
    if (elapsed >= 27460 && !active) {
      active = true
      io.window.document.body.innerHTML = markup().replaceAll('cur101', 'cur102')
    }
    if (elapsed >= 33000 && !loaded) {
      loaded = true
      io.child('cards').navigate(cardsURL(102), jobs)
    }
  }
  try {
    const result = await execute('study', {}, io)
    assert.equal(result.status, 'directory_unconfirmed')
    assert(loaded && elapsed < 42000)
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
    assert.equal(io.events.filter(e => e.op === 'media.play').length, 1)
    assert(!io.events.some(e => e.op === 'document.navigate'))
  } finally { io.close() }
})

test('a stalled chapter keeps the exact target, even if its old directory is still visible on resume', async () => {
  const io = pendingNavigation()
  try {
    const first = await execute('study', {}, io)
    assert.equal(first.status, 'chapter_unconfirmed')
    assert(first.workflowPending && first.pageLoadTimedOut && first.noProgress && !first.workflowContinue)
    assert.equal(io.checkpoint.chapter, '42:7:102')
    const elapsed = io.events.reduce((ms, e) => ms + (e.args.ms || e.args.timeoutMs || 0), 0)
    assert(elapsed >= 30000 && elapsed < 45000)
    io.onWait = () => io.navigate(chapterURL(102), markup(0).replaceAll('cur101', 'cur102'))
    const second = await execute('study', {}, io, {state:io.checkpoint})
    assert.equal(second.status, 'directory_unconfirmed')
    assert.equal(second.chapter.key, '42:7:102')
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
    assert(!io.events.some(e => e.op === 'document.navigate' || e.op === 'media.play'))
  } finally { io.close() }
})

test('load events wake the observer early but the old chapter is not accepted', async () => {
  const io = pendingNavigation()
  let signals = 0
  io.onPageWait = () => {
    if (++signals === 2) io.navigate(chapterURL(102), markup(0).replaceAll('cur101', 'cur102'))
    return {ok:true, event:'page.loaded'}
  }
  try {
    const result = await execute('catalog', {kind:'chapters', open_id:'42:7:102'}, io)
    assert.equal(result.status, 'opened')
    assert.equal(signals, 2)
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
  } finally { io.close() }
})

test('chapter-only navigation waits for its target and never studies or acts on another course', async () => {
  for (const changed of [false, true]) {
    const io = pendingNavigation()
    let elapsed = 0
    io.onWait = delay => {
      elapsed += delay
      if (elapsed >= 12000) io.navigate(changed ? chapterURL(102).replace('42', '99') : chapterURL(102), markup().replaceAll('cur101', 'cur102'))
    }
    try {
      const result = await execute('catalog', {kind:'chapters', open_id:'42:7:102'}, io)
      assert.equal(result.status, changed ? 'workflow_mismatch' : 'opened')
      assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
      assert(!io.events.some(e => e.op.startsWith('media.')))
    } finally { io.close() }
  }
})

test('ambiguous or unrelated course trees never cause a navigation', async () => {
  const io = fixture({ count:0 })
  const row = io.window.document.querySelector('#cur101')
  row.insertAdjacentHTML('afterend', row.outerHTML)
  try {
    assert.equal((await execute('catalog', {kind:'chapters', read_only:true}, io)).status, 'directory_unavailable')
    assert(!io.events.some(event => event.op === 'document.click'))
  } finally { io.close() }
})

const directoryURL = 'https://mooc1.chaoxing.com/mycourse/studentcourse?courseid=42&clazzid=7'
const row = (id, count) => `<div class="chapter_item" id="cur${id}"><div class="catalog_title" role="link"><span class="catalog_name">第${id}节</span><input class="knowledgeJobCount" type="hidden" value="${count}"></div></div>`

test('a rated directory, a task-free directory and contradictory totals are distinct', async () => {
  for (const [total, status, item] of [['0/0','no_tasks','no_tasks'], ['0/1','directory_unconfirmed','unknown'], ['1/1','course_complete','complete']]) {
    const io = framedHost('<div class="chapter_head clearfix"><h2 class="xs_head_name">已完成任务点： <span>' +
      total[0] + '</span> / ' + total[2] + '</h2></div>' + row(101, 0), directoryURL, [])
    try {
      const list = await execute('catalog', {kind:'chapters'}, io)
      assert.equal(list.items[0].status, item)
      const result = await execute('study', {}, io)
      assert.equal(result.status, status)
      assert.equal(result.complete, status === 'course_complete')
      if (result.complete) {
        assert.equal(result.total, 1)
        assert.deepEqual(result.items, list.items)
        assert.equal(result.chapter, undefined)
      }
      assert(!io.events.some(e => e.op === 'document.click'))
    } finally { io.close() }
  }
})

test('a single text-only leaf is readable without claiming a completed task or entering another section', async () => {
  const tree = markup(0).replace('posCatalog_select posCatalog_active','posCatalog_select firstLayer posCatalog_active')
    .replace('<li cardid="1" id="dct1">测验</li>', '')
  const io = framedHost(tree, chapterURL(101), [{id:'cards',selector:'#iframe',url:cardsURL(),html:article}])
  try {
    const state = await execute('chapter_state', {}, io)
    assert.equal(state.chapter.content_only, true)
    assert.equal(state.complete, false)
    const result = await execute('study', { current_only:true }, io)
    assert.equal(result.status, 'no_tasks')
    assert.equal(result.complete, false)
    assert(!io.events.some(e => e.op === 'document.click'))
  } finally { io.close() }
})

test('an explicit empty student directory returns quickly and is never course completion', async () => {
  for (const tool of ['catalog','study']) {
    const io = framedHost('<span>已完成任务点: 0/0</span><div class="nodata"><p>暂无章节内容</p></div>', directoryURL, [])
    try {
      const res = await execute(tool, tool === 'catalog' ? {kind:'chapters'} : {}, io)
      assert.equal(res.status, tool === 'catalog' ? 'listed' : 'directory_empty')
      assert.equal(res.total, 0)
      assert.equal(res.complete, false)
      assert.equal(io.events.filter(e => e.op === 'browser.wait').length, 1)
      assert.ok(!io.events.some(e => e.op === 'document.click'))
    } finally { io.close() }
  }
})
test('a placeholder, a hidden notice or a short-lived empty directory never hides a late chapter', async () => {
  for (const mark of ['<span>已完成任务点: 0/0</span>', '<div class="nodata" hidden><p>暂无章节内容</p></div>', '<div class="nodata"><p>暂无章节内容</p></div>']) {
    const io = framedHost(mark, directoryURL, [])
    io.onWait = () => { io.window.document.body.innerHTML = row(101, 1) }
    try {
      const res = await execute('catalog', {kind:'chapters'}, io)
      assert.equal(res.total, 1)
      assert.equal(res.items[0].status, 'pending')
    } finally { io.close() }
  }
})

test('a partial directory cannot declare completion while delayed work is loading', async () => {
  for (const busy of [true, false]) {
    const io = framedHost(`<section aria-busy="${busy}">${row(101, 0)}</section>`, directoryURL, [])
    let waits = 0
    io.onWait = () => {
      const section = io.window.document.querySelector('section')
      if (++waits === 1) section.insertAdjacentHTML('beforeend', row(102, 0))
      if (waits === (busy ? 4 : 2)) {
        section.setAttribute('aria-busy', 'false')
        section.insertAdjacentHTML('beforeend', row(103, 1))
      }
    }
    io.onClick = node => {
      assert.equal(node.parentElement.id, 'cur103')
      io.navigate(chapterURL(103), markup(0).replaceAll('cur101', 'cur103'))
    }
    try {
      const result = await execute('study', {}, io)
      assert.equal(result.status, 'directory_unconfirmed')
      assert.equal(result.complete, false)
      assert.equal(io.checkpoint.chapter, '42:7:103')
      assert.equal(io.events.filter(event => event.op === 'document.click').length, 1)
    } finally { io.close() }
  }
})

test('a persistently busy directory times out without replaying navigation or claiming completion', async () => {
  const io = framedHost('<div class="chapter_loading">加载中</div>' + row(101, 0), directoryURL, [])
  try {
    const result = await execute('study', {}, io)
    assert.equal(result.pageLoadTimedOut, true)
    assert.equal(result.complete, false)
    assert.equal(result.noProgress, true)
    assert(!io.events.some(event => event.op === 'document.click'))
  } finally { io.close() }
})

test('a delayed directory needs two snapshots from the same document without repeating the full backoff', async () => {
  const io = framedHost('<div class="catalog_loading">加载中</div>' + row(101, 0), directoryURL, [])
  const delays = []
  io.onWait = ms => {
    delays.push(ms)
    if (delays.length === 4) io.window.document.querySelector('.catalog_loading').remove()
    if (delays.length === 5) io.reload()
  }
  try {
    const result = await execute('study', {}, io)
    assert.equal(result.status, 'course_complete')
    assert.equal(result.complete, true)
    assert.deepEqual(delays, [200, 400, 800, 1500, 200, 200])
  } finally { io.close() }
})

test('a stable completed directory needs one short confirmation and pending work opens immediately', async () => {
  for (const count of [0, 1]) {
    const io = framedHost('<div class="chapter_loading" hidden></div>' + row(101, count), directoryURL, [])
    io.onClick = () => io.navigate(chapterURL(101), markup(0))
    try {
      const result = await execute('study', {}, io)
      assert.equal(result.status, count ? 'directory_unconfirmed' : 'course_complete')
      assert.equal(result.complete, !count)
      assert.deepEqual(io.events.filter(event => event.op === 'browser.wait').map(event => event.args.ms), count ? [] : [200])
    } finally { io.close() }
  }
})

test('completion continues to the next verified directory chapter in the same invocation', async () => {
  const io = framedHost(markup(0) + '<iframe id="directory"></iframe>', chapterURL(101), [
    { id:'directory', selector:'#directory', url:directoryURL, html:row(101,0)+row(102,1) },
    { id:'cards', selector:'#iframe', url:cardsURL(102), html:jobs },
    { id:'player', parent:'cards', selector:'#player', url:'https://mooc1.chaoxing.com/ananas/modules/video/index.html', html:'<video></video>' },
  ])
  io.child('directory').onClick = () => { io.navigate(chapterURL(102), markup(1).replaceAll('cur101','cur102') + '<iframe id="directory"></iframe>') }
  io.child('player').onMediaEnd = () => { credit(io); io.child('directory').window.document.querySelector('#cur102 .knowledgeJobCount').value='0' }
  try { const result = await execute('study', {}, io); assert.equal(result.status,'course_complete'); assert.equal(result.complete,true); assert(io.events.some(row => row.op === 'media.play' && row.args.document.frameId === 'player')) }
  finally { io.close() }
})

test('read-only chapter inspection never reveals, plays or moves a tab', async () => {
  const io = fixture()
  try { const read = await execute('study',{read_only:true},io); assert.equal(read.chapter.key,'42:7:101'); assert(!io.events.some(row => /^(media\.(play|mute|wait)|document\.(click|reveal))$/.test(row.op))) }
  finally { io.close() }
})
test('resume refuses a different course and current-only requests cannot escape their confirmed range', async () => {
  const io = fixture()
  try {
    assert.equal((await execute('study',{},io,{state:{course:'99:7',chapter:'99:7:101'}})).status,'workflow_mismatch')
    assert.equal((await execute('study',{current_only:true,chapter_range:{start:2,end:3}},io)).status,'range_unconfirmed')
    assert(!io.events.some(row => /^(media\.play|document\.(navigate|click|reveal))$/.test(row.op)))
  } finally { io.close() }
})
test('start_course resumes the verified current course without replaying login or course navigation', async () => {
  const io = fixture(); io.child('player').onMediaEnd = () => credit(io)
  try {
    const result = await execute('start_course',{open_id:'saved',current_only:true},io,{state:{phase:'media',course:'42:7',chapter:'42:7:101',job:'video1'}})
    assert.equal(result.status,'chapter_complete')
    assert(!io.events.some(row => /^(credentials\.|document\.navigate)/.test(row.op)))
  } finally { io.close() }
})
test('passive page automation publishes source-owned task state and never starts a video', async () => {
  const io = fixture()
  try {
    const result=await execute('sync_page',{},io)
    assert.equal(result.retryAfterMs,5000)
    assert.equal(io.context.thisSection.title,'合成章节')
    assert.deepEqual(io.context.leftJobs,['video'])
    assert(!io.events.some(row => /^(media\.(play|mute|wait)|document\.(click|reveal|navigate))$/.test(row.op)))
  } finally { io.close() }
})
test('chapter question reading only accepts the current quiz owner, never a preloaded paper', async () => {
  const paper='<div class="questionLi"><h3 class="mark_name">单选题 合成测验</h3><input type="hidden" id="answertype1" value="0"><button class="answerBg">A 甲</button><button class="answerBg">B 乙</button></div>'
  const io=framedHost(markup()+'<iframe id="unrelated"></iframe>',chapterURL(101),[
    {id:'cards',selector:'#iframe',url:cardsURL(),html:'<div class="ans-attach-ct"><span class="ans-job-icon"></span><iframe id="quiz" mid="quiz1" src="/ananas/modules/work/index.html"></iframe></div>'},
    {id:'quiz',parent:'cards',selector:'#quiz',url:'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWork?courseid=42&clazzid=7&knowledgeid=101',html:paper},
    {id:'unrelated',selector:'#unrelated',url:'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWork?courseid=99&clazzid=8&knowledgeid=102',html:paper.replace('合成测验','过期题目')},
  ])
  try {
    const read=await execute('read_questions',{},io)
    assert.equal(read.questions.length,1)
    assert(read.questions[0].stem.includes('合成测验'))
    assert(!JSON.stringify(read).includes('过期题目'))
    io.child('cards').navigate(cardsURL(102))
    const stale=await execute('answer_questions',{answers:[{question_id:read.questions[0].id,choices:['A']}]},io)
    assert.equal(stale.items[0].status,'stale')
    assert(!io.events.some(row => row.op==='document.click'))
  } finally { io.close() }
})

test('listening groups keep all five sets of A-D, bind the CDN track and protect drafts', async () => {
  const options = [...'ABCD'].map(k => '<li><span class="num_option">'+k+'</span><span class="after">Answer '+k+'</span></li>').join('')
  const paper = '<div class="questionLi"><h3 class="mark_name">1 【听力题】Listen.</h3><iframe id="audio" src="/ananas/common-modules/audioplay/audioplay.html"></iframe>' +
    ('<ul class="Zy_ulTop choice">'+options+'</ul>').repeat(5) + '</div><a class="btnSave workBtnIndex">暂时保存</a><a class="btnSubmit workBtnIndex">提交</a>'
  const io = framedHost(markup(),chapterURL(101),[
    {id:'cards',selector:'#iframe',url:cardsURL(),html:'<div class="ans-attach-ct"><span class="ans-job-icon"></span><iframe id="quiz" src="/ananas/modules/work/index.html"></iframe></div>'},
    {id:'quiz',parent:'cards',selector:'#quiz',url:'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWork?courseid=42&clazzid=7&knowledgeid=101',html:paper},
    {id:'audio',parent:'quiz',selector:'#audio',url:'https://mooc1.chaoxing.com/ananas/common-modules/audioplay/audioplay.html',html:'<audio><source src="https://s2.cldisk.com/audio/test.mp3"></audio>'},
  ])
  const base = io.execute, clicked = []
  io.execute = (op,args) => op === 'media.transcribe' ? {ok:true,transcripts:['Sample fixture']} : base(op,args)
  io.child('quiz').onClick = node => { clicked.push(node.tagName); if (node.tagName === 'LI') node.classList.add('check_answer_dx') }
  try {
    const read = async () => (await execute('read_questions',{transcribe:true},io)).questions[0]
    const playerDoc = io.child('audio').window.document
    const delayed = playerDoc.querySelector('audio')
    delayed.remove()
    io.onWait = () => playerDoc.body.append(delayed)
    const question = await read()
    assert.equal(io.events.filter(e => e.op === 'browser.wait').length,1)
    assert.equal(question.listening_groups,5)
    assert.equal(question.options[19].key,'5D')
    assert.equal(question.supported,false)
    assert(question.listening_id)
    const answer = {question_id:question.id,listening_id:question.listening_id,choices:['1D','2C','3D','4B','5A']}
    const fill = (changes={},save_draft=false) => execute('answer_questions',{answers:[{...answer,...changes}],save_draft},io)
    assert.equal((await fill({choices:['1A','1B','3C','4D','5B']})).items[0].status,'invalid_answer')
    const track = io.child('audio').window.document.querySelector('source')
    track.src = 'https://s2.cldisk.com/audio/changed.mp3'
    assert.equal((await fill()).items[0].status,'stale')
    track.src = 'https://s2.cldisk.com/audio/test.mp3'
    assert.equal((await fill({listening_id:''})).items[0].status,'unsupported')
    assert.deepEqual(clicked,[])
    assert.equal((await fill()).items[0].status,'verified')
    assert.equal((await fill({choices:['1B','2C','3D','4B','5A']},true)).items[0].status,'existing_answer_conflict')
    assert.deepEqual(clicked,Array(5).fill('LI'))
    assert.equal((await fill({},true)).status,'draft_requested')
    assert.deepEqual(clicked,[...Array(5).fill('LI'),'A'])
    const request = {confirm:true,reviewed:[answer]}
    assert.equal((await execute('submit_listening',{...request,confirm:false},io)).status,'not_pending')
    assert.equal((await execute('submit_listening',{...request,reviewed:[{...answer,choices:['1A']}]},io)).status,'review_required')
    assert.equal((await execute('submit_listening',{...request,reviewed:[{...answer,listening_id:'old'}]},io)).status,'review_required')
    assert.equal(clicked.length,6)
    assert.equal((await execute('submit_listening',request,io)).status,'submission_requested')
    assert.equal(clicked.length,7)
    const confirm = {...request,phase:'confirm'}
    assert.equal((await execute('submit_listening',confirm,io)).status,'review_required')
    io.window.document.body.insertAdjacentHTML('beforeend','<div class="popDiv Marking">提示 确认提交？<div class="popBottom"><a id="popok">提交</a> 取消</div></div>')
    assert.equal((await execute('submit_listening',request,io)).status,'review_required')
    assert.equal((await execute('submit_listening',confirm,io)).status,'confirmation_requested')
    track.src = 'https://s2.cldisk.com.invalid/audio/test.mp3'
    assert.equal((await read()).listening_status,'source_unavailable')
    io.child('quiz').window.document.querySelector('li').remove()
    assert.equal((await read()).listening_groups,undefined)
  } finally { io.close() }
})

test('listening transcription is opt-in, scoped to the question player and never authorizes auto-answer', async () => {
  const paper = '<div class="questionLi"><h3 class="mark_name">1 【听力题】Listen.</h3><iframe id="audio" src="/ananas/common-modules/audioplay/audioplay.html"></iframe><button class="answerBg">A 甲</button><button class="answerBg">B 乙</button></div>'
  const io = framedHost(markup(),chapterURL(101),[
    {id:'cards',selector:'#iframe',url:cardsURL(),html:'<div class="ans-attach-ct"><span class="ans-job-icon"></span><iframe id="quiz" src="/ananas/modules/work/index.html"></iframe></div>'},
    {id:'quiz',parent:'cards',selector:'#quiz',url:'https://mooc1.chaoxing.com/mooc-ans/work/doHomeWork?courseid=42&clazzid=7&knowledgeid=101',html:paper},
    {id:'audio',parent:'quiz',selector:'#audio',url:'https://mooc1.chaoxing.com/ananas/common-modules/audioplay/audioplay.html',html:'<audio src="https://media.chaoxing.com/test.mp3"></audio>'},
  ])
  const base = io.execute
  let calls = 0
  io.execute = (op,args) => {
    if (op !== 'media.transcribe') return base(op,args)
    assert.equal(args.document.frameId,'audio')
    assert.deepEqual(args.sources,['https://media.chaoxing.com/test.mp3'])
    calls++
    return {ok:true,transcripts:['Sample fixture']}
  }
  try {
    await execute('read_questions',{},io)
    assert.equal(calls,0)
    const question = (await execute('read_questions',{transcribe:true},io)).questions[0]
    assert.equal(question.transcript,'Sample fixture')
    assert.equal(question.supported,false)
    const track = io.child('audio').window.document.querySelector('audio')
    track.removeAttribute('src')
    track.innerHTML = '<source src="https://media.chaoxing.com/test.mp3" type="audio/mpeg">'
    const nested = (await execute('read_questions',{transcribe:true},io)).questions[0]
    assert.equal(nested.transcript,'Sample fixture')
    assert.equal(nested.supported,false)
    track.insertAdjacentHTML('beforeend', '<source src="https://media.chaoxing.com/other.mp3">')
    assert.equal((await execute('read_questions',{transcribe:true},io)).questions[0].listening_status,'ambiguous_audio')
    track.src = 'https://other.invalid/unknown.mp3'
    const changed = await execute('read_questions',{transcribe:true},io)
    assert.equal(changed.questions[0].listening_status,'source_unavailable')
    assert.equal(calls,2)
    assert(!io.events.some(e => /^(document.click|media.play|document.fill)$/.test(e.op)))
  } finally { io.close() }
})

test('PDF workflow follows the owned nested reader and recognizes actual page advancement', async () => {
  const io=framedHost(markup(),chapterURL(101),[
    {id:'cards',selector:'#iframe',url:cardsURL(),html:'<div class="ans-attach-ct"><span class="ans-job-icon"></span><iframe id="doc" mid="doc1" src="/ananas/modules/pdf/index.html"></iframe></div>'},
    {id:'doc',parent:'cards',selector:'#doc',url:'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html',html:'<iframe id="reader"></iframe>'},
    {id:'reader',parent:'doc',selector:'#reader',url:'https://mooc1.chaoxing.com/reader/document',html:'<span id="pageNumber">1</span><button id="next">下一页</button>'},
  ])
  let clicks=0
  io.child('reader').onClick=()=>{ clicks++; io.child('reader').window.document.querySelector('#pageNumber').textContent=String(clicks+1); if(clicks===3)credit(io) }
  try {
    assert.equal((await execute('read_document',{read_only:true},io)).status,'document')
    assert.equal(clicks,0)
    const result=await execute('study',{current_only:true},io)
    assert.equal(result.status,'chapter_complete')
    assert.equal(clicks,3)
    assert(io.events.filter(row=>row.op==='document.click').every(row=>row.args.document.frameId==='reader'))
  } finally { io.close() }
})

test('long readers request another host batch only after confirmed movement and recheck credit on resume', async () => {
  const io = framedHost(markup(), chapterURL(101), [
    {id:'cards', selector:'#iframe', url:cardsURL(), html:'<div class="ans-attach-ct"><span class="ans-job-icon"></span><iframe id="doc" mid="doc1" src="/ananas/modules/pdf/index.html"></iframe></div>'},
    {id:'doc', parent:'cards', selector:'#doc', url:'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html', html:'<span id="pageNumber">1</span><button id="next">下一页</button>'},
  ])
  let page = 1
  io.child('doc').onClick = () => {
    io.child('doc').window.document.querySelector('#pageNumber').textContent = String(++page)
    if (page === 9) credit(io)
  }
  try {
    const first = await execute('study', {current_only:true}, io)
    assert(first.workflowPending && first.workflowContinue)
    assert.equal(page, 7)
    assert.equal(io.checkpoint.chapter, '42:7:101')
    assert(io.checkpoint.position)
    const second = await execute('study', {current_only:true}, io, {state:io.checkpoint})
    assert.equal(second.status, 'chapter_complete')
    assert.equal(page, 9)
  } finally { io.close() }
})

test('a paused player is resumed at most once and a quiz blocks recovery immediately', async () => {
  for(const blocked of [false,true]){
    const io=fixture(), player=io.child('player'), executeHost=player.execute.bind(player)
    if(blocked)player.window.document.body.insertAdjacentHTML('beforeend','<div class="questionLi">合成弹题</div>')
    player.execute=async(op,args)=>op==='media.wait'?{ok:true,ended:false,paused:true,event:'timeout',current:1,duration:5}:executeHost(op,args)
    try {
      const result=await execute('study',{current_only:true},io)
      assert.equal(result.status,blocked?'needs_review':'paused')
      assert.equal(io.events.filter(row=>row.op==='media.play').length,blocked?1:2)
    } finally { io.close() }
  }
})

test('the selected course can return its directory without entering even an exact title match', async () => {
  const io = framedHost('<iframe id="courses"></iframe>', 'https://i.chaoxing.com/', [
    { id:'courses', selector:'#courses', url:'https://mooc1.chaoxing.com/visit/courses',
      html:'<div class="tab-item current" coursetype="1">我学的课</div><ul id="courselistArea"><li><h3>英语</h3><a href="https://mooc1.chaoxing.com/mycourse/stu?courseid=42&clazzid=7">进入</a></li></ul>' },
    { id:'directory', selector:'#directory', url:'https://mooc1.chaoxing.com/mycourse/studentcourse?courseid=42&clazzid=7',
      html:'<div class="chapter_item" id="cur101"><div class="catalog_title" role="link"><span class="catalog_name">英语</span></div></div>' },
  ])
  const navigate = io.navigate
  io.navigate = url => navigate(url, '<iframe id="directory"></iframe>')
  try {
    const listed = await execute('catalog', {kind:'courses'}, io)
    const args = {kind:'courses', open_id:listed.items[0].id, title:'英语', include_chapters:true}
    assert.equal((await execute('catalog', {...args, read_only:true}, io)).status, 'course')
    assert.equal((await execute('catalog', {...args, open_id:'expired'}, io)).status, 'stale_course')
    const frame = io.child('directory'), queryFrame = frame.execute
    let replaced = false
    frame.execute = (op, target) => {
      if (!replaced && op === 'document.query') {
        replaced = true
        frame.reload()
        return {ok:false, reason:'document_changed', error:'document changed'}
      }
      return queryFrame(op, target)
    }
    const directory = await execute('catalog', args, io)
    assert(replaced)
    assert.equal(directory.status, 'listed')
    assert.equal(directory.title, '英语')
    assert.equal(directory.total, 1)
    assert.equal(directory.items[0].id, '42:7:101')
    assert.equal(io.events.filter(e => e.op === 'document.navigate').length, 1)
    assert(!io.events.some(e => e.op === 'document.click' || e.op.startsWith('media.')))
  } finally { io.close() }
})

test('large catalogs checkpoint selection and batch chapter targets within the command budget', async () => {
  const courses=Array.from({length:80},(_,index)=>`<li><h3>合成课程${index}</h3><span class="teacher">合成教师</span><a href="https://mooc1.chaoxing.com/mycourse/stu?courseid=${index+42}&clazzid=7">进入</a></li>`).join('')
  const directory=Array.from({length:160},(_,index)=>`<div class="chapter_item" id="cur${index+101}"><div class="catalog_title" role="link"><span class="catalog_name">合成章节${index}</span><input class="knowledgeJobCount" type="hidden" value="1"></div></div>`).join('')
  const io=framedHost('<a id="zne_kc_icon">课程</a><iframe id="courses"></iframe>','https://i.chaoxing.com/',[
    {id:'courses',selector:'#courses',url:'https://mooc1-1.chaoxing.com/visit/courses',html:'<div class="tab-item current" coursetype="1">我学的课</div><ul id="courselistArea">'+courses+'</ul>'},
    {id:'directory',selector:'#directory',url:'https://mooc1.chaoxing.com/mycourse/studentcourse?courseid=42&clazzid=7',html:directory},
  ])
  const navigate=io.navigate
  io.navigate=(url)=>navigate(url,'<iframe id="directory"></iframe>')
  try {
    const listed=await execute('catalog',{kind:'courses'},io)
    io.events.length=0
    const result=await execute('start_course',{open_id:listed.items[0].id},io)
    assert.equal(result.status,'chapter_unconfirmed')
    assert.deepEqual(io.checkpoint,{phase:'opening_chapter',course:'42:7',chapter:'42:7:101'})
    assert.equal(io.events.filter(e => e.op === 'document.query' && e.args.selector.includes('catalog_title')).length, 4)
    assert.equal(io.events.filter(row=>row.op==='document.navigate').length,1)
    assert(io.events.length<512)
  } finally { io.close() }
})
