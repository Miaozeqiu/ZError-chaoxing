import { test } from 'node:test'
import assert from 'node:assert/strict'
import { framedHost, execute } from './runtime-test-host.mjs'
const url = 'https://i.chaoxing.com/base', listURL = 'https://mooc1-1.chaoxing.com/visit/courses'
const card = (id, name, teacher) => `<li><h3 title="${name}">${name}</h3><span class="teacher">${teacher}</span><a href="https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=${id}&clazzid=7">进入学习</a></li>`
const list = cards => '<div class="tab-item current" coursetype="1">我学的课</div><ul id="courselistArea">' + cards + '</ul>'
const fixture = html => framedHost('<iframe id="courses"></iframe>', url, [{ id: 'courses', selector: '#courses', url: listURL, html }])
test('classic /visit/interaction binds the student link and last teacher line even when both roles share li.course', async () => {
  const html = (type, address) => `<input type="hidden" id="courseType" value="${type}">
    <div class="tab-item ${type ? '' : 'current'}" coursetype="0">我教的课</div>
    <div class="tab-item ${type ? 'current' : ''}" coursetype="1">我学的课</div>
    <div class="courselistArea"><ul id="courseList" class="course-list"><li class="course clearfix">
    <div class="course-cover"><a href="${address}"></a></div>
    <div class="course-info"><h3 class="inlineBlock"><a class="color1" href="${address}"><span title="测试课程" class="course-name overHidden2">测试课…</span></a></h3>
    <p class="margint10 line2">教学班</p><p class="line2">测试教师</p></div></li></ul></div>`
  const io = framedHost('<iframe id="courses"></iframe>', url, [{ id: 'courses', selector: '#courses', url: 'https://mooc1-1.chaoxing.com/visit/interaction',
    html: html(0, 'https://mooc1-1.chaoxing.com/mooc-ans/coursecontroller/isNewCourse?courseid=42') }])
  const frame = io.child('courses')
  frame.onClick = () => { frame.window.document.body.innerHTML = html(1, 'https://mooc1-1.chaoxing.com/mooc-ans/visit/stucoursemiddle?courseid=42&clazzid=7&v=1') }
  try {
    const listed = await execute('catalog', {}, io)
    assert.equal(listed.status, 'listed')
    assert.deepEqual(listed.items.map(x => [x.title, x.teacher]), [['测试课程', '测试教师']])
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
  } finally { io.close() }
})
test('course names and teachers are read from the actual student iframe, and only the root navigates', async () => {
  const io = fixture(list(card(42, '数据库基础', '张老师') + card(43, '数据库基础', '李老师')))
  try {
    const listed = await execute('catalog', { kind: 'courses', title: '数据库基础' }, io)
    assert.equal(listed.status, 'listed')
    assert.deepEqual(listed.items.map(row => row.teacher), ['张老师','李老师'])
    assert(!io.events.some(event => event.op === 'document.navigate'))
    const opened = await execute('catalog', { kind: 'courses', open_id: listed.items[0].id }, io)
    assert.equal(opened.status, 'opened')
    assert.equal(io.events.filter(event => event.op === 'document.navigate').length, 1)
    assert.equal(io.events.find(event => event.op === 'document.navigate').args.document.frameId, 'root')
    assert(io.window.location.href.includes('courseid=42'))
  } finally { io.close() }
})
test('empty student frame can reload and receive delayed rows without re-opening the menu', async () => {
  const io = fixture(list(''))
  let elapsed = 0
  io.onWait = delay => {
    elapsed += delay
    const frame = io.child('courses')
    frame.reload()
    if (elapsed >= 15000) frame.window.document.body.innerHTML = list(card(42, '示例课程甲', '张老师'))
  }
  try {
    const result = await execute('catalog', {kind:'courses'}, io)
    assert.equal(result.status, 'listed')
    assert.equal(result.items[0].title, '示例课程甲')
    assert(!io.events.some(e => e.op === 'document.click' || e.op === 'document.navigate'))
  } finally { io.close() }
})

test('fast course selection does not wait or replay start_course from inside a course', async () => {
  const io = fixture(list(card(42, '示例课程甲', '张老师')))
  try {
    const listed = await execute('catalog', {kind:'courses'}, io)
    const open_id = listed.items[0].id
    io.navigate('https://mooc1.chaoxing.com/mycourse/stu?courseid=42&clazzid=7', '')
    const result = await execute('start_course', {open_id}, io)
    assert.equal(result.status, 'course_open')
    assert(!io.events.some(e => ['document.click', 'document.navigate', 'browser.wait'].includes(e.op)))
  } finally { io.close() }
})

test('teacher courses are not used; a unique student tab is clicked before rereading', async () => {
  const io = fixture('<div class="tab-item current" coursetype="2">我教的课</div><button class="tab-item" coursetype="1">我学的课</button><ul id="courselistArea">' + card(99, '教师课程', '教研组') + '</ul>')
  io.child('courses').onClick = () => { io.child('courses').window.document.body.innerHTML = list(card(42, '学生课程', '张老师')) }
  try {
    const readOnly = await execute('catalog', { kind: 'courses', read_only: true }, io)
    assert.equal(readOnly.status, 'student_unconfirmed')
    assert(!io.events.some(event => event.op === 'document.click'))
    const result = await execute('catalog', { kind: 'courses' }, io)
    assert.deepEqual(result.items.map(item => item.title), ['学生课程'])
    assert.equal(io.events.filter(event => event.op === 'document.click').length, 1)
  } finally { io.close() }
})
test('a collapsed folder or unread rows cannot prove a course name unique', async () => {
  const io = fixture(list(card(42, '目标课程', '张老师')) + '<button class="folder">文件夹</button>')
  try {
    const listed = await execute('catalog', { kind: 'courses', title: '目标课程' }, io)
    assert.match(listed.message, /未读/)
    assert(!io.events.some(event => event.op === 'document.navigate'))
  }
  finally { io.close() }
})

const modern = (id, title) => `<div class="course clearfix learnCourse stu_7">
  <div class="course-cover"><a href="https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=${id}&clazzid=7&cpi=10">学习</a>
    <ul hidden><li onclick="move()">移动</li></ul></div>
  <div class="course-info"><h3><a href="https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=${id}&clazzid=7&cpi=10">
    <span class="course-name" title="${title}">短标题</span></a> 已结课</h3><p class="line2 color3">张老师</p></div></div>`
const studentView = cards => '<div class="tab-item current" coursetype="1">我学的课</div><div id="courselistArea"><div class="course-list"><div id="stuNormalCourseListDiv">' + cards + '</div></div></div>'

test('switch once, wait for student cards, and use the exact returned id only', async () => {
  const io = fixture('<div class="tab-item current" coursetype="0">我教的课</div><button class="tab-item" coursetype="1">我学的课</button><div class="course-list"><div class="teachCourse course-item">英语教师课</div></div>')
  let waits = 0
  io.onWait = () => {
    if (++waits === 2) io.child('courses').window.document.body.innerHTML = studentView('')
    if (waits === 3) io.child('courses').window.document.body.innerHTML = studentView(modern(11, '大学英语') + modern(12, '英语听力'))
  }
  try {
    const listed = await execute('catalog', {kind:'courses', title:'英语'}, io)
    assert.deepEqual(listed.items.map(row => [row.title, row.teacher, row.url]), [['大学英语','张老师',''],['英语听力','张老师','']])
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
    assert(!io.events.some(e => e.op === 'document.navigate'))
    const navigate = io.navigate
    io.navigate = url => navigate(url.replace('visit/stucoursemiddle','mycourse/stu'))
    const opened = await execute('catalog', {kind:'courses', open_id: listed.items[1].id}, io)
    assert.equal(opened.status, 'opened')
    assert.equal(new URL(io.window.location.href).searchParams.get('courseid'), '12')
  } finally { io.close() }
})

const teachingView = '<div class="tab-item current" coursetype="0">我教的课</div><button class="tab-item" coursetype="1">我学的课</button><ul id="courselistArea">' + card(99, '不应返回的课', '教师') + '</ul>'

const courseType = type => '<input type="hidden" id="courseType" value="' + type + '">'
test('a highlighted student tab is not enough while the list still belongs to the teacher', async () => {
  const io = fixture(teachingView + courseType(0)), frame = io.child('courses')
  let waits = 0
  frame.onClick = () => {
    frame.window.document.body.innerHTML = list(card(99, '教师旧数据', '教师')) + courseType(0)
  }
  io.onWait = () => {
    if (++waits === 3) {
      assert(!io.events.some(e => e.args.selector?.includes('courselistArea')))
      frame.window.document.body.innerHTML = list(card(42, '学生新数据', '老师')) + courseType(1)
    }
  }
  try {
    const result = await execute('catalog', {}, io)
    assert.deepEqual(result.items.map(row => row.title), ['学生新数据'])
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
  } finally { io.close() }
})

test('conflicting role markers cannot expose or open a generic teacher row with a student URL', async () => {
  const io = fixture(list(card(42, '同名课程', '老师')) + courseType(1))
  try {
    const listed = await execute('catalog', {}, io)
    assert.equal(io.events.filter(e => e.op === 'browser.wait').length, 0)
    io.child('courses').window.document.querySelector('#courseType').value = '0'
    const stale = await execute('start_course', {open_id: listed.items[0].id}, io)
    assert.equal(stale.status, 'student_unconfirmed')
    assert.equal(stale.items, undefined)
    assert(!io.events.some(e => ['document.click','document.navigate'].includes(e.op)))
  } finally { io.close() }
})

test('an existing course does not hide another card whose link arrives later', async () => {
  const current = card(11, '已有课程', '张老师')
  const io = fixture(list(current + '<li><h3>新课程</h3></li>'))
  let waits = 0
  io.onWait = () => {
    if (++waits === 3) io.child('courses').window.document.body.innerHTML = list(current + card(42, '新课程', '李老师'))
  }
  try {
    const result = await execute('catalog', {}, io)
    assert.deepEqual(result.items.map(row => row.title), ['已有课程','新课程'])
    assert.equal(waits, 3)
    assert(!io.events.some(e => e.op === 'document.click' || e.op === 'document.navigate'))
  } finally { io.close() }
})

test('large course lists batch details and bind a delayed link to the correct row across pages', async () => {
  const cards = Array.from({length:80}, (_,i) => card(i + 1, '课程' + i, '老师' + i))
  const io = fixture(list(cards.slice(0,-1).join('') + '<li><h3>课程79</h3></li>'))
  let waits = 0
  io.onWait = () => {
    if (++waits === 2) io.child('courses').window.document.body.innerHTML = list(cards.join(''))
  }
  try {
    const result = await execute('catalog', {offset:40}, io)
    assert.equal(result.total, 80)
    assert.equal(result.items.at(-1).title, '课程79')
    assert.equal(result.items.at(-1).teacher, '老师79')
    assert.equal(waits, 2)
    assert(io.events.filter(e => e.op === 'document.query').length < 40)
    assert(io.events.every(e => !e.args.selector || e.args.selector.length <= 512))
    const opened = await execute('catalog', {open_id:result.items.at(-1).id}, io)
    assert.equal(opened.status, 'opened')
    assert.equal(new URL(io.window.location.href).searchParams.get('courseid'), '80')
    assert.equal(waits, 2)
  } finally { io.close() }
})

test('modern details beyond the observed course window do not discard the first page', async () => {
  const io = fixture(studentView(Array.from({length:120}, (_,i) => modern(i + 1, '课程' + i)).join('')))
  try {
    const result = await execute('catalog', {}, io)
    assert.equal(result.status, 'listed')
    assert.equal(result.items.length, 40)
    assert.equal(result.items.at(-1).title, '课程39')
    assert.equal(result.next_offset, 40)
    assert.match(result.message, /未读/)
    assert(!io.events.some(e => e.op === 'browser.wait'))
  } finally { io.close() }
})

test('only a visible, unambiguous student-list empty message establishes a zero count', async () => {
  for (const html of [list('<li class="empty">暂无课程</li>'), studentView('<div class="no-data">您还没有加入任何课程</div>')]) {
    const io = fixture(html)
    try {
      const result = await execute('catalog', {}, io)
      assert.equal(result.status, 'listed')
      assert.equal(result.total, 0)
      assert.deepEqual(result.items, [])
      assert(!result.pageLoadTimedOut)
      assert(!io.events.some(e => e.op === 'browser.wait'))
    } finally { io.close() }
  }
})

test('hidden or busy empty messages and teacher placeholders do not establish an empty student list', async () => {
  for (const html of [
    studentView('<p hidden>暂无课程</p>'), studentView('<p>暂无课程</p><span class="loading"></span>'),
    studentView('<div aria-busy="true"><p>暂无课程</p></div>'), studentView('<p>暂无课程</p>') + '<button class="folder">分组</button>',
    studentView('<p>暂无课程</p>') + courseType(0),
  ]) {
    const io = fixture(html)
    io.onWait = () => { io.child('courses').window.document.body.innerHTML = list(card(42, '学生课程', '张老师')) + courseType(1) }
    try {
      const result = await execute('catalog', {}, io)
      assert.deepEqual(result.items.map(row => row.title), ['学生课程'])
      assert.equal(io.events.filter(e => e.op === 'browser.wait').length, 1)
    } finally { io.close() }
  }
})

test('catalog defaults to student courses and reselects a tab replaced before dispatch', async () => {
  for (const reason of ['stale', 'not_found']) {
    const io = fixture(teachingView)
    const frame = io.child('courses'), invoke = frame.execute
    let replaced = false, clicks = 0
    frame.execute = (op, args) => {
      if (!replaced && op === 'document.click') {
        replaced = true
        frame.reload()
        return {ok:false, dispatched:false, reason, error:'页面文档已更换'}
      }
      return invoke(op, args)
    }
    frame.onClick = () => { clicks++; frame.window.document.body.innerHTML = list(card(42, '示例课程甲', '老师')) }
    try {
      const result = await execute('catalog', {}, io)
      assert.equal(result.status, 'listed')
      assert.deepEqual(result.items.map(row => row.title), ['示例课程甲'])
      assert.equal(clicks, 1)
      const attempts = io.events.filter(e => e.op === 'document.click')
      assert.equal(attempts.length, 2)
      assert.notEqual(attempts[0].args.document.loaderId, attempts[1].args.document.loaderId)
    } finally { io.close() }
  }
})

test('an uncertain student tab click cannot be replayed or treated as an empty list', async () => {
  const io = fixture(teachingView)
  const frame = io.child('courses'), invoke = frame.execute
  frame.execute = (op, args) => op === 'document.click'
    ? {ok:false, reason:'stale', resultUncertain:true} : invoke(op, args)
  try {
    const result = await execute('catalog', {}, io)
    assert.equal(result.status, 'student_unconfirmed')
    assert.equal(result.items, undefined)
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
  } finally { io.close() }
})

test('student iframe replaced while reading rows is verified again before any course is returned', async () => {
  const io = fixture(list(card(11, '旧课程', '老师')))
  const frame = io.child('courses'), invoke = frame.execute
  let changed = false
  frame.execute = (op, args) => {
    if (!changed && op === 'document.query' && args.selector.includes('courselistArea')) {
      changed = true
      frame.reload()
      frame.window.document.body.innerHTML = teachingView
      return {ok:false,reason:'document_changed'}
    }
    return invoke(op, args)
  }
  frame.onClick = () => { frame.window.document.body.innerHTML = list(card(42, '示例课程甲', '老师')) }
  try {
    const result = await execute('catalog', {}, io)
    assert.deepEqual(result.items.map(row => row.title), ['示例课程甲'])
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
  } finally { io.close() }
})

test('the personal space can load its menu late and replace the frame during selection', async () => {
  const io = framedHost('', url, [{id:'courses', selector:'#frame_content', url:'https://mooc1.chaoxing.com/visit/interaction', html:teachingView}])
  let waits = 0, replaced = false
  io.onWait = () => {
    if (++waits === 2) io.window.document.body.innerHTML = '<button id="zne_kc_icon">课程</button>'
  }
  io.onClick = () => { io.window.document.body.innerHTML = '<iframe id="frame_content"></iframe>' }
  const frame = io.child('courses'), queryFrame = frame.execute
  frame.execute = (op, args) => {
    if (!replaced && op === 'document.query') {
      replaced = true
      frame.reload()
      return {ok:false, reason:'document_changed', error:'document changed'}
    }
    return queryFrame(op, args)
  }
  frame.onClick = () => { frame.window.document.body.innerHTML = studentView(modern(11, '英语')) }
  try {
    const listed = await execute('catalog', {kind:'courses'}, io)
    assert(replaced)
    assert.deepEqual(listed.items.map(row => row.title), ['英语'])
    assert.deepEqual(io.events.filter(e => e.op === 'document.click').map(e => e.args.document.frameId), ['root','courses'])
  } finally { io.close() }
})

test('an empty student list replaced by a new iframe is rediscovered and the new role is checked', async () => {
  const io = framedHost('<iframe id="before"></iframe>', url, [
    { id:'before', selector:'#before', url:listURL, html:list('') },
    { id:'after', selector:'#after', url:'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/interaction?new=1', html:teachingView },
  ])
  let waits = 0
  io.onWait = () => {
    if (++waits === 1) io.window.document.body.innerHTML = '<iframe id="after"></iframe>'
  }
  const frame = io.child('after')
  frame.onClick = () => { frame.window.document.body.innerHTML = list(card(42, '示例课程甲', '老师')) }
  try {
    const result = await execute('catalog', {}, io)
    assert.deepEqual(result.items.map(row => row.title), ['示例课程甲'])
    assert.deepEqual(io.events.filter(e => e.op === 'document.click').map(e => e.args.document.frameId), ['after'])
    assert(waits < 4)
  } finally { io.close() }
})

test('a student card rendered before its link is not treated as an empty course list', async () => {
  const io = fixture(list('<li><h3>示例课程甲</h3></li>'))
  io.onWait = () => { io.child('courses').window.document.body.innerHTML = list(card(42, '示例课程甲', '老师')) }
  try {
    const result = await execute('catalog', {}, io)
    assert.equal(result.status, 'listed')
    assert.deepEqual(result.items.map(row => row.title), ['示例课程甲'])
    assert(!io.events.some(e => e.op === 'document.click' || e.op === 'document.navigate'))
  } finally { io.close() }
})

test('a premature tab click is recovered in the same catalog call using the new iframe', async () => {
  const io = fixture(teachingView)
  const frame = io.child('courses')
  let clicks = 0
  frame.onClick = node => {
    assert.equal(node.getAttribute('coursetype'), '1')
    if (++clicks === 1) frame.reload()
    else frame.window.document.body.innerHTML = studentView(modern(11, '英语'))
  }
  try {
    const listed = await execute('catalog', {kind:'courses'}, io)
    assert.equal(clicks, 2)
    assert.deepEqual(listed.items.map(row => row.title), ['英语'])
    assert(!io.events.some(e => e.op === 'document.navigate'))
  } finally { io.close() }
})

test('a stuck frame reopens the course menu internally, then waits for student cards', async () => {
  const io = fixture(teachingView)
  const frame = io.child('courses')
  io.window.document.body.insertAdjacentHTML('afterbegin', '<button id="zne_kc_icon">课程</button>')
  let reopens = 0, loading = 0
  io.onClick = node => {
    assert.equal(node.id, 'zne_kc_icon')
    reopens++
    frame.reload()
    frame.onClick = () => { frame.window.document.body.innerHTML = studentView(''); loading = 1 }
  }
  io.onWait = () => {
    if (loading && ++loading === 4) frame.window.document.body.innerHTML = studentView(modern(11, '英语'))
  }
  try {
    const listed = await execute('catalog', {kind:'courses'}, io)
    assert.equal(reopens, 1)
    assert.deepEqual(listed.items.map(row => row.title), ['英语'])
  } finally { io.close() }
})

test('when no switch takes effect the adapter stops without reading teacher cards', async () => {
  const io = fixture(teachingView)
  try {
    const result = await execute('catalog', {kind:'courses'}, io)
    assert.equal(result.status, 'student_unconfirmed')
    assert.equal(result.items, undefined)
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
    assert.equal(result.pageLoadTimedOut, true)
    assert(!io.events.some(e => e.args.selector?.includes('courselistArea')))
  } finally { io.close() }
})

test('stale row or guessed name cannot navigate, and empty lists report no progress', async () => {
  const io = fixture(studentView(modern(11, '大学英语')))
  try {
    const listed = await execute('catalog', {kind:'courses'}, io)
    io.child('courses').window.document.body.innerHTML = studentView(modern(12, '大学英语'))
    for (const open_id of [listed.items[0].id, '大学英语', '']) {
      const stale = await execute('start_course', {open_id}, io)
      assert.equal(stale.status, 'stale_course')
      assert.equal(stale.noProgress, true)
    }
    io.child('courses').window.document.body.innerHTML = studentView('')
    const empty = await execute('catalog', {kind:'courses'}, io)
    assert.equal(empty.status, 'courses_unavailable')
    assert.equal(empty.noProgress, true)
    assert.equal(empty.total, undefined)
    assert.equal(empty.items, undefined)
    assert(!io.events.some(e => e.op === 'document.navigate'))
  } finally { io.close() }
})
