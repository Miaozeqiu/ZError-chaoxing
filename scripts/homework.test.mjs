import { test } from 'node:test'
import assert from 'node:assert/strict'
import { framedHost, execute } from './runtime-test-host.mjs'

const course = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=10&clazzid=20'
const work = 'https://mooc1.chaoxing.com/mooc2/work/list?courseId=10&classId=20'
const entry = '<a title="作业">作业</a>', frame = '<iframe id="work"></iframe>'
const row = (title, status = '未交', time = '') => '<li data="fixture"><p class="overHidden2">' + title + '</p><p class="status">' + status + '</p>' + time + '</li>'
const list = (rows, count = '0/1', page = '') => '<div class="task-list"><div class="filter"><input type="radio" name="show" checked><div class="operate-list-group">全部</div><input type="radio" name="show"><div class="operate-list-group">已完成</div><div class="work-progress-box">' + count + '</div></div><div class="bottomList"><ul>' + rows + '</ul></div>' + page + '</div>'
const fixture = (t, html, opened = true, url = work) => {
  const io = framedHost(entry + (opened ? frame : ''), course, [{ id: 'work', selector: '#work', url, html }])
  t.after(() => io.close())
  return io
}
const catalog = (io, args = {}) => execute('catalog', { kind: 'homework', ...args }, io)
const clicks = io => io.events.filter(e => e.op === 'document.click')
function studentSpace(t) {
  const io = framedHost('<iframe id="frame_content"></iframe>', 'https://i.chaoxing.com/base', [
    { id: 'courses', selector: '#frame_content', url: 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/interaction',
      html: '<button class="tab-item current" coursetype="1">我学的课</button>' +
        '<ul id="courseList"><li><h3>同名练习</h3><a href="' + course + '">学习</a></li></ul>' },
    { id: 'work', selector: '#work', url: work, html: list(row('同名练习')) },
  ])
  t.after(() => io.close())
  const navigate = io.navigate
  io.navigate = url => navigate(url, entry)
  io.onClick = node => {
    assert.equal(node.title, '作业')
    io.window.document.body.innerHTML += frame
  }
  return io
}

test('a student course id lists assignments in one call and never selects a paper by title', async t => {
  const io = studentSpace(t)
  const [courseItem] = (await execute('catalog', {}, io)).items
  const data = await catalog(io, { open_id: courseItem.id, title: courseItem.title })
  assert.equal(data.status, 'listed')
  assert.equal(data.title, courseItem.title)
  assert.equal(data.all_read, true)
  assert.deepEqual(data.items.map(item => item.title), [courseItem.title])
  assert.equal(io.events.filter(e => e.op === 'document.navigate').length, 1)
  assert.equal((await catalog(io, { title: courseItem.title })).status, 'listed')
  assert.deepEqual(clicks(io).map(e => e.args.document.frameId), ['root'])
  assert.equal((await catalog(io, { open_id: data.items[0].id })).status, 'opened')
  assert.deepEqual(clicks(io).map(e => e.args.document.frameId), ['root', 'work'])
})
test('a read-only, stale or mixed-scope course selection does not navigate or click', async t => {
  const io = studentSpace(t)
  const open_id = (await execute('catalog', {}, io)).items[0].id
  assert.equal((await catalog(io, { open_id, read_only: true })).status, 'course')
  assert.equal((await catalog(io, { open_id, next_page: true })).status, 'invalid_scope')
  assert.equal((await catalog(io, { open_id: '同名练习' })).status, 'invalid_id')
  io.child('courses').window.document.querySelector('a').href = course.replace('clazzid=20', 'clazzid=21')
  assert.equal((await catalog(io, { open_id })).status, 'stale_course')
  assert(!io.events.some(e => ['document.click', 'document.navigate'].includes(e.op)))
})
test('a class switch between the verified course landing and the homework menu aborts before clicking', async t => {
  const io = studentSpace(t)
  const open_id = (await execute('catalog', {}, io)).items[0].id
  const executeHost = io.execute
  io.execute = async (op, args) => {
    const reply = await executeHost(op, args)
    if (op === 'document.list' && reply.documents[0].url === course) io.navigate(course.replace('clazzid=20', 'clazzid=21'))
    return reply
  }
  assert.equal((await catalog(io, { open_id })).status, 'course_changed')
  assert.equal(clicks(io).length, 0)
})
test('the menu, homework frame and count can load slowly without polling or clicking from the agent', async t => {
  const io = fixture(t, '', false)
  io.window.document.body.innerHTML = ''
  let elapsed = 0, clickedAt, probedAt
  io.onClick = () => { clickedAt = elapsed }
  io.onWait = ms => {
    elapsed += ms
    if (elapsed >= 8000 && !clickedAt) io.window.document.body.innerHTML = entry
    if (clickedAt) probedAt ??= elapsed
    if (elapsed >= 17000) io.window.document.body.innerHTML = entry + frame
    if (elapsed >= 22000) io.child('work').window.document.body.innerHTML = list('', '0/0')
  }
  const data = await execute('list_homework', {}, io)
  assert.equal(data.status, 'listed')
  assert.deepEqual(data.progress, { completed: 0, total: 0 })
  assert.equal(data.all_read, true)
  assert.equal(probedAt - clickedAt, 200)
  assert.equal(clicks(io).length, 1)
  assert(!io.events.some(e => e.op === 'page.wait'))
})
test('a busy list, a transient 0/0 and partial rows cannot hide a later assignment', async t => {
  const io = fixture(t, '<div aria-busy="true">' + list('', '0/0') + '</div>')
  let elapsed = 0
  io.onWait = ms => {
    elapsed += ms
    if (elapsed < 7000) return
    io.child('work').window.document.body.innerHTML = elapsed < 10000
      ? list('', '0/0') : elapsed < 14000 ? list(row('甲'), '0/2') : list(row('甲') + row('乙'), '0/2')
  }
  const data = await execute('list_homework', {}, io)
  assert.equal(data.all_read, true)
  assert.deepEqual(data.items.map(i => i.title), ['甲', '乙'])
  assert.equal(clicks(io).length, 0)
})
test('a stalled homework frame returns a bounded no-progress receipt and never invents a zero', async t => {
  const io = fixture(t, '', false)
  const data = await execute('list_homework', {}, io)
  assert.equal(data.status, 'list_unconfirmed')
  assert.equal(data.pageLoadTimedOut, true)
  assert.equal(data.noProgress, true)
  assert.equal(data.total, undefined)
  assert.equal(clicks(io).length, 1)
  const waited = io.events.filter(e => e.op === 'browser.wait').reduce((n, e) => n + e.args.ms, 0)
  assert(waited >= 30000 && waited < 50000)
})
test('switching to all must not accept the previous empty filter before the new rows arrive', async t => {
  const io = fixture(t, list('', '0/0', '<div class="empty">暂无作业</div>'))
  const doc = io.child('work').window.document
  doc.querySelectorAll('input')[1].checked = true
  let elapsed = 0
  io.onWait = ms => {
    elapsed += ms
    if (elapsed >= 1200) doc.body.innerHTML = list(row('未交练习'))
  }
  const result = await execute('list_homework', {}, io)
  assert.deepEqual(result.items.map(item => item.title), ['未交练习'])
  assert.equal(clicks(io).length, 1)
})
test('one catalog call opens the course list, waits for the frame and returns status, progress and visible deadlines', async t => {
  const io = fixture(t, '', false)
  io.onClick = () => { io.window.document.body.innerHTML += frame }
  let waits = 0
  io.onWait = () => {
    if (++waits === 2) io.child('work').window.document.body.innerHTML = list(row('练习甲') + row('练习乙', '已交', '<span>截止时间：2026-10-20 23:59</span>'), '1/2')
  }
  const data = await execute('list_homework', {}, io)
  assert.equal(data.status, 'listed')
  assert.deepEqual(data.progress, { completed: 1, total: 2 })
  assert.deepEqual(data.items.map(i => [i.title,i.status,i.deadline]), [['练习甲','未交',''],['练习乙','已交','2026-10-20 23:59']])
  assert.equal(data.all_read, true)
  assert.equal(data.has_next_page, false)
  assert.deepEqual(clicks(io).map(e => e.args.document.frameId), ['root'])
})
test('read_only cannot open the menu, change filter, page or open an assignment', async t => {
  const io = fixture(t, list(row('甲')), false)
  assert.equal((await catalog(io, { read_only: true })).status, 'not_found')
  io.window.document.body.innerHTML += frame
  const item = (await catalog(io, { read_only: true })).items[0]
  assert.equal((await catalog(io, { read_only: true, open_id: item.id })).status, 'homework')
  assert.equal((await catalog(io, { read_only: true, next_page: true })).status, 'read_only')
  io.child('work').window.document.querySelectorAll('input')[1].checked = true
  assert.equal((await catalog(io, { read_only: true })).status, 'filtered')
  assert.equal(clicks(io).length, 0)
})
test('only use an explicitly confirmed empty list, never an unloaded frame or different class', async t => {
  const empty = await catalog(fixture(t, list('', '0/0')))
  assert.equal(empty.all_read, true)
  assert.equal(empty.total, 0)
  assert.equal((await catalog(fixture(t, ''))).status, 'list_unconfirmed')
  assert.equal((await catalog(fixture(t, list(row('错误班级')), true, work.replace('classId=20','classId=22')))).status, 'course_unconfirmed')
})
test('site paging waits for changed rows, separately from the offset within this page', async t => {
  const io = fixture(t, list(row('甲'), '0/2', '<div class="pageDiv"><button class="xl-nextPage">下一页</button></div>'))
  const first = await catalog(io)
  assert.equal(first.has_next_page, true)
  assert.equal(first.next_offset, -1)
  assert.equal(first.all_read, false)
  let waits = 0
  io.onWait = () => {
    if (++waits === 2) io.child('work').window.document.body.innerHTML = list(row('乙'), '0/2', '<div class="pageDiv"><button class="xl-nextPage xl-disabled">下一页</button></div>')
  }
  const second = await catalog(io, { next_page: true })
  assert.equal(second.items[0].title, '乙')
  assert.equal(second.has_next_page, false)
  assert.equal(second.all_read, false)
  assert.equal(clicks(io).length, 1)
})
test('a single page of over forty assignments needs an offset and no page click', async t => {
  const io = fixture(t, list(Array.from({ length: 41 }, (_, i) => row('练习' + i)).join(''), '0/41'))
  const first = await catalog(io)
  assert.equal(first.next_offset, 40)
  assert.equal(first.has_next_page, false)
  assert.equal(first.all_read, false)
  const last = await catalog(io, {offset: first.next_offset})
  assert.equal(last.items[0].title, '练习40')
  assert.equal(last.next_offset, -1)
  assert.equal(clicks(io).length, 0)
})

test('list-only tool switches back to all and cannot select or open a paper', async t => {
  const io = fixture(t, list(row('甲', '已交'), '1/2'))
  const child = io.child('work')
  child.window.document.querySelectorAll('input')[1].checked = true
  child.onClick = node => {
    assert.equal(node.tagName, 'INPUT')
    let waits = 0
    io.onWait = () => {
      if (++waits === 2) child.window.document.body.innerHTML = list(row('甲', '已交') + row('乙', '未交'), '1/2')
    }
  }
  const data = await execute('list_homework', {}, io)
  assert.equal(data.all_read, true)
  assert.deepEqual(data.items.map(item => item.status), ['已交', '未交'])
  await assert.rejects(execute('list_homework', { open_id: data.items[0].id }, io), /additionalProperties/)
  assert.equal(clicks(io).length, 1)
})
test('a stuck next button cannot make the tool return a duplicate page', async t => {
  const io = fixture(t, list(row('甲'), '0/2', '<div class="pageDiv"><button class="xl-nextPage">下一页</button></div>'))
  assert.equal((await execute('list_homework', { next_page: true }, io)).status, 'list_unconfirmed')
  assert.equal(clicks(io).length, 1)
})

const listeningFixture = t => {
  const options = [...'ABCD'].map(key => '<div class="hoverDiv"><span class="num_option">' + key + '</span><div class="answer_p">Choice ' + key + '</div></div>').join('')
  const groups = [1,2].map(i => '<div class="reading_answer"><div class="reader_answer_tit">(' + i + ') (单选题) Prompt ' + i + '</div><div class="stem_answer">' + options + '</div></div>').join('')
  const html = '<div class="questionLi"><h3 class="mark_name">1. (听力题) Listen.<audio src="https://mooc1.chaoxing.com/fixture.mp3"></audio></h3><div class="readComprehensionQues">' + groups + '</div></div><a class="btnSave workBtnIndex">暂时保存</a>'
  const io = framedHost(html, 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?courseId=10&workId=21', [])
  t.after(() => io.close())
  const original = io.execute
  io.execute = (op, args) => op === 'media.transcribe' ? { ok: true, transcripts: ['Fixture recording'] } : original(op,args)
  io.onClick = node => {
    assert(node.classList.contains('hoverDiv'))
    node.querySelector('.num_option').classList.add('check_answer')
  }
  return io
}
test('standalone listening work binds each prompt, audio and option group, without saving or submitting', async t => {
  const io = listeningFixture(t)
  const read = async () => (await execute('read_questions', { transcribe: true }, io)).questions[0]
  const q = await read()
  assert.equal(q.listening_groups, 2)
  assert.equal(q.supported, false)
  assert.equal(q.transcript, 'Fixture recording')
  assert.match(q.stem, /Prompt 1[\s\S]*Prompt 2/)
  assert.deepEqual(q.options.map(o => o.key), ['1A','1B','1C','1D','2A','2B','2C','2D'])
  const answer = {question_id: q.id, listening_id: q.listening_id, choices: ['1C','2D']}
  const fill = changes => execute('answer_questions', { answers: [{...answer,...changes}], save_draft:true }, io)
  assert.equal((await fill({listening_id:'mismatch'})).items[0].status,'stale')
  assert.equal((await fill({})).items[0].status,'verified')
  assert.deepEqual((await read()).actual.choices, ['1C','2D'])
  assert.equal((await fill({choices:['1B','2D']})).items[0].status,'existing_answer_conflict')
  io.window.document.querySelector('.reader_answer_tit').textContent = '(1) (单选题) Changed prompt'
  assert.equal((await fill({})).items[0].status,'stale')
  assert.equal(clicks(io).length,2)
})
test('ambiguous group numbering, incomplete options and exam routes never become fillable listening work', async t => {
  const io = listeningFixture(t)
  const read = async () => (await execute('read_questions',{transcribe:true},io)).questions[0]
  const prompt = io.window.document.querySelector('.reader_answer_tit')
  prompt.textContent = '(2) (单选题) Duplicate'
  assert.equal((await read()).listening_id, undefined)
  prompt.textContent = '(1) (单选题) Prompt'
  io.window.document.querySelector('.hoverDiv').remove()
  assert.equal((await read()).listening_groups, undefined)
  io.navigate('https://mooc1.chaoxing.com/mooc-ans/mooc2/exam/dowork?courseId=10')
  assert.equal((await read()).listening_id, undefined)
  assert.equal(clicks(io).length,0)
})

test('automatic listening sends one short request and edits one batch per question with full readback', async t => {
  const io = listeningFixture(t)
  const first = io.window.document.querySelector('.questionLi')
  const second = first.cloneNode(true)
  second.querySelector('h3').firstChild.textContent = '2. (听力题) Listen again.'
  first.after(second)
  io.modelResponse = args => {
    assert.equal(args.role, 'agent')
    assert.equal(args.disableThinking, true)
    assert(!args.prompt.includes('https://'))
    const batch = JSON.parse(args.prompt)
    assert.deepEqual(batch.map(x => [x.id,x.groups,x.transcript]), [['q1',2,'Fixture recording'],['q2',2,'Fixture recording']])
    assert.deepEqual(batch[1].questions.map(q => [q.number, q.prompt, q.options.map(o => o.label)]), [
      [1,'(1) (单选题) Prompt 1',['1A','1B','1C','1D']],
      [2,'(2) (单选题) Prompt 2',['2A','2B','2C','2D']],
    ])
    assert.deepEqual(batch[0].answerFormat, ['1[A-D]','2[A-D]'])
    return JSON.stringify([{id:'q2',answer:['1B','2D']},{id:'q1',answer:['1C','2A']}])
  }
  const result = await execute('auto_answer',{},io)
  assert.deepEqual(result.items.map(x => x.status),['verified','verified'])
  assert.equal(io.events.filter(e => e.op === 'model.generate').length,1)
  assert.equal(io.events.filter(e => e.op === 'knowledge.search').length,0)
  assert.deepEqual(io.events.filter(e => e.op === 'document.edit').map(e => e.args.edits.length),[2,2])
  assert.deepEqual(io.publications.filter(e => e.phase === 'result').map(e => e.questions[0].actual.choices),[['1C','2A'],['1B','2D']])
  const again = await execute('auto_answer',{},io)
  assert.deepEqual(again.items.map(x => x.status),['existing_answer','existing_answer'])
  assert.equal(io.events.filter(e => e.op === 'model.generate').length,1)
})
test('automatic listening skips incomplete groups, ambiguous replies, disabled model and unavailable media', async t => {
  const io = listeningFixture(t)
  await execute('auto_answer',{use_model:false},io)
  assert(!io.events.some(e => e.op === 'model.generate'))
  for (const answer of [['1A'],['1A','1C'],['2B','1A'],['1A','2E'],null,[]]) {
    io.modelResponse = JSON.stringify([{id:'q1', answer}])
    assert.equal((await execute('auto_answer',{},io)).items[0].status,'needs_review')
  }
  io.modelResponse = JSON.stringify(Array(2).fill({id:'q1',answer:['1B','2A']}))
  assert.equal((await execute('auto_answer',{},io)).items[0].status,'needs_review')
  for (const [reply, reason] of [
    ['not JSON', 'invalid_model_format'],
    [[{id:'q1',answer:[]}], 'model_abstained'],
    [[{id:'q2',answer:['1B','2A']}], 'model_id_mismatch'],
    [[{id:'q1',answer:['1D','1B']}], 'invalid_model_answer'],
  ]) {
    io.modelResponse = typeof reply === 'string' ? reply : JSON.stringify(reply)
    const result = await execute('auto_answer',{},io)
    assert.equal(result.items[0].status, 'needs_review')
    assert.ok(result.message.includes(reason),result.message)
  }
  io.window.document.querySelector('audio').remove()
  assert.equal((await execute('auto_answer',{},io)).items[0].status,'audio_unavailable')
  assert.equal(clicks(io).length,0)
})
test('automatic listening rechecks the track, existing answers and failed edit receipts without replay', async t => {
  for (const mode of ['stale','existing_answer','unconfirmed']) {
    const io = listeningFixture(t)
    io.modelResponse = () => {
      if (mode === 'stale') io.window.document.querySelector('audio').src = 'https://mooc1.chaoxing.com/other.mp3'
      if (mode === 'existing_answer') io.window.document.querySelector('.num_option').classList.add('check_answer')
      return JSON.stringify([{id:'q1',answer:['1A','2C']}])
    }
    const base = io.execute
    let edits = 0
    io.execute = (op,args) => {
      if (op !== 'document.edit') return base(op,args)
      edits++
      return {ok:false, reason:'partial_edit', applied:1}
    }
    const result = await execute('auto_answer',{},io)
    assert.equal(result.items[0].status, mode)
    assert.equal(edits, mode === 'unconfirmed' ? 1 : 0)
  }
})
