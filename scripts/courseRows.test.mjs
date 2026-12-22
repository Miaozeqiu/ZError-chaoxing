import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execute, framedHost } from './runtime-test-host.mjs'

const address = id => '/mycourse/stu?courseid=' + id + '&clazzid=7'
const card = id => `<li><h3>课程 ${id}</h3><a href="${address(id)}">进入</a></li>`
const fixture = html => framedHost('<iframe id="frame_content"></iframe>', 'https://i.chaoxing.com/base', [{
  id: 'courses', selector: '#frame_content', url: 'https://mooc1.chaoxing.com/visit/interaction',
  html: '<div class="tab-item current" coursetype="1">我学的课</div>' + html,
}])
const assertFastRead = io => {
  assert(!io.events.some(e => ['browser.wait', 'document.navigate', 'document.click'].includes(e.op)))
  assert(io.events.every(e => !e.args.selector || e.args.selector.length <= 512))
}

test('student card variants bind visible titles and teachers to the closest card only', async () => {
  const io = fixture(`
    <div id="stuNormalCourseListDiv"><div class="learnCourse">
      <h3>课程状态 <span class="course-name" title="完整课名">完整…</span> 已结课</h3>
      <div class="course-cover"><a href="${address(1)}">进入</a>
        <ul><li class="course"><a href="${address(90)}">其他操作</a></li></ul></div>
      <span class="teacher" hidden>隐藏教师</span><span class="teacherName">甲老师</span>
    </div></div>
    <ul id="courseList"><li class="course"><h4>第二门</h4>
      <span data-href="${address(2)}">进入</span><span class="teacher">乙老师</span></li></ul>
    <div class="courselistArea"><ul><li><div class="course-card" data-url="${address(3)}">
      <h3 class="courseTitle">第三门</h3><a hidden href="${address(91)}">隐藏模板</a>
      <span class="teacher-name">丙老师</span></div></li></ul></div>
    <div class="course-item"><h3>课表外的推荐</h3><a href="${address(4)}">进入</a></div>`)
  try {
    const result = await execute('catalog', {}, io)
    assert.deepEqual(result.items.map(row => [row.title, row.teacher]),
      [['完整课名', '甲老师'], ['第二门', '乙老师'], ['第三门', '丙老师']])
    assertFastRead(io)
    assert.equal(io.events.filter(e => e.op === 'document.query' && e.args.attributes?.includes('data-url')).length, 2)
  } finally { io.close() }
})

test('teacher cards, teaching containers and ambiguous student links never become selections', async () => {
  const io = fixture(`
    <div class="course-list">
      <div class="teachCourse"><ul id="courseList">${card(91)}</ul></div>
      <div id="teaNormalCourseListDiv"><div class="course-card" data-url="${address(92)}"><h3>教师卡</h3></div></div>
      <div class="course teachCourse" data-url="${address(93)}"><h3>教师课程</h3></div>
      <div class="learnCourse"><h3>冲突课程</h3><a href="${address(94)}">甲</a><a href="${address(95)}">乙</a></div>
      <div class="learnCourse"><h3>学生课程</h3><a href="${address(1)}">进入</a></div>
    </div>`)
  try {
    const result = await execute('catalog', {}, io)
    assert.deepEqual(result.items.map(row => row.title), ['学生课程'])
    assert.match(result.message, /未读/)
    assertFastRead(io)
  } finally { io.close() }
})

test('local course offsets count unique students beyond 80 rows and revalidate the last id', async () => {
  const cards = Array.from({ length: 83 }, (_, i) => card(i + 1))
  cards.splice(39, 0, card(1), '<li hidden>隐藏</li>', '<li class="teachCourse">教师</li>')
  const io = fixture('<ul id="courselistArea">' + cards.join('') + '</ul>')
  try {
    const second = await execute('catalog', { offset: 40 }, io)
    assert.equal(second.total, 83)
    assert.equal(second.next_offset, 80)
    assert.equal(second.items.at(-1).title, '课程 80')
    const last = await execute('catalog', { offset: second.next_offset }, io)
    assert.deepEqual(last.items.map(row => row.title), ['课程 81', '课程 82', '课程 83'])
    assert.equal(last.next_offset, -1)
    const open_id = last.items.at(-1).id
    const link = io.child('courses').window.document.querySelector('li:last-child a')
    link.setAttribute('href', address(84))
    assert.equal((await execute('catalog', { open_id }, io)).status, 'stale_course')
    assertFastRead(io)
    link.setAttribute('href', address(83))
    const opened = await execute('catalog', { open_id }, io)
    assert.equal(opened.status, 'opened')
    assert.equal(new URL(io.window.location.href).searchParams.get('courseid'), '83')
    assert.equal(io.events.filter(e => e.op === 'document.navigate').length, 1)
  } finally { io.close() }
})

test('the command safety limit returns a verified prefix and marks remaining cards unread', async () => {
  const cards = Array.from({ length: 321 }, (_, i) => `<li title="课程 ${i + 1}" data-url="${address(i + 1)}"></li>`)
  const io = fixture('<ul id="courseList">' + cards.join('') + '</ul>')
  try {
    const result = await execute('catalog', { offset: 280 }, io)
    assert.equal(result.total, 320)
    assert.equal(result.items.at(-1).title, '课程 320')
    assert.match(result.message, /未读/)
    assertFastRead(io)
  } finally { io.close() }
})
