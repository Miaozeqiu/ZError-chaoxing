import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execute, framedHost } from './runtime-test-host.mjs'

const space = 'https://i.chaoxing.com/base'
const url = 'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/interaction'
const card = id => '<li><h3>课程' + id + '</h3><a href="/mycourse/stu?courseid=' + id + '&clazzid=7">学习</a></li>'
const view = (cards, controls = '') => '<div id="myLearn" class="tab-item current" coursetype="1">我学的课</div>' +
  '<div id="courselistArea">' + controls + '<ul id="courseList">' + cards + '</ul></div>'
const folder = '<ul id="fileList"><li id="folder_125"><div class="name-box"><h3 class="file-name">往期</h3></div>' +
  '<ul><li>重命名</li><li>删除</li></ul></li></ul>'
const path = '<ul id="courseNav"><li><a>全部课程</a></li><li>往期</li><li class="active"></li></ul>'
const empty = '<div class="null-data">暂无课程</div>'
const fixture = html => framedHost('<iframe id="frame_content"></iframe>', space,
  [{id:'mainView', selector:'#frame_content', url, html}])
const clicks = io => io.events.filter(event => event.op === 'document.click')

test('a busy student list with usable cards waits for the final rows and never reopens the menu', async () => {
  const io = fixture(view(card(1), '<div aria-busy="true"></div>'))
  let waits = 0
  io.onWait = () => {
    if (++waits === 3) io.child('mainView').window.document.body.innerHTML = view(card(1) + card(2))
  }
  try {
    const result = await execute('catalog', {}, io)
    assert.equal(result.total, 2)
    assert.equal(result.all_read, true)
    assert.equal(waits, 3)
    assert.equal(clicks(io).length, 0)
  } finally { io.close() }
})

test('stuck loading never supplies a partial list or grants a stale selection', async () => {
  const io = fixture(view(card(1)))
  try {
    const [row] = (await execute('catalog', {}, io)).items
    io.child('mainView').window.document.body.innerHTML = view(card(1), '<div class="loading"></div>')
    const result = await execute('catalog', {open_id:row.id}, io)
    assert.equal(result.pageLoadTimedOut, true)
    assert.equal(result.items, undefined)
    assert(!io.events.some(e => e.op === 'document.navigate'))
  } finally { io.close() }
})

test('only a visible course owner counts, including when an old iframe is the sole candidate', async () => {
  for (const fresh of [true, false]) {
    const io = framedHost('<iframe id="old" hidden></iframe><iframe id="frame_content"></iframe>', space, [
      { id:'old', selector:'#old', url, html:view(card(1)) },
      { id:'fresh', selector:'#frame_content', url:fresh ? url : 'https://i.chaoxing.com/other?next=/visit/courses', html:view(card(2)) },
    ])
    try {
      const result = await execute('catalog', { read_only:true }, io)
      if (fresh) assert.deepEqual(result.items.map(n => n.title), ['课程2'])
      else assert.equal(result.status, 'student_unconfirmed')
      assert.equal(clicks(io).length, 0)
    } finally { io.close() }
  }
})

test('folders arriving before the card request never produce a premature empty list', async () => {
  const io = fixture(view('', folder + empty))
  let waited = 0
  io.onWait = ms => {
    waited += ms
    if (waited >= 6000) io.child('mainView').window.document.body.innerHTML = view(card(1), folder)
  }
  try {
    const list = await execute('catalog', {}, io)
    assert.equal(list.items[0].title, '课程1')
    assert.equal(list.folders[0].title, '往期')
    assert.equal(list.all_read, false)
    assert.equal(clicks(io).length, 0)
    io.onWait = () => {}
    io.child('mainView').window.document.body.innerHTML = view('', folder + empty)
    const onlyFolders = await execute('catalog', {}, io)
    assert.equal(onlyFolders.total, 0)
    assert.equal(onlyFolders.folders.length, 1)
    assert.equal(onlyFolders.all_read, false)
  } finally { io.close() }
})

test('student folders are separate from courses and open only by id with a verified breadcrumb', async () => {
  const io = fixture(view(card(1), folder)), frame = io.child('mainView')
  let waits = 0
  try {
    const listed = await execute('catalog', {}, io)
    assert.equal(listed.all_read, false)
    assert.equal(listed.total, 1)
    assert.deepEqual(listed.folders.map(n => n.title), ['往期'])
    const folder_id = listed.folders[0].id
    for (const args of [{folder_id:'往期'}, {folder_id, read_only:true}, {folder_id, open_id:listed.items[0].id}]) {
      assert((await execute('catalog', args, io)).noProgress)
    }
    assert.equal(clicks(io).length, 0)
    frame.onClick = node => {
      assert.equal(node.className, 'file-name')
      frame.window.document.body.innerHTML = view(card(1), path)
    }
    io.onWait = () => {
      if (++waits === 2) frame.window.document.body.innerHTML = view('', path + empty)
    }
    const result = await execute('catalog', { folder_id }, io)
    assert.equal(result.all_read, true)
    assert.equal(result.total, 0)
    assert.match(result.message, /子目录/)
    assert.equal(clicks(io).length, 1)
    frame.onClick = node => {
      assert.equal(node.textContent, '全部课程')
      frame.window.document.body.innerHTML = view(card(1), folder)
    }
    const root = await execute('catalog', {}, io)
    assert.equal(root.items[0].title, '课程1')
    assert.equal(clicks(io).length, 2)
  } finally { io.close() }
})

test('a search-empty state is scoped and ordinary catalog clears the filter once', async () => {
  const io = fixture(view('', path + '<input id="searchInput" value="别的课">' + empty))
  const frame = io.child('mainView')
  try {
    const seen = await execute('catalog', {read_only:true}, io)
    assert.equal(seen.all_read, false)
    assert.equal(clicks(io).length, 0)
    frame.onClick = () => { frame.window.document.body.innerHTML = view(card(2)) }
    const list = await execute('catalog', {}, io)
    assert.equal(list.items[0].title, '课程2')
    assert.equal(clicks(io).length, 1)
  } finally { io.close() }
})

test('course next_page verifies both page and rows, read_only never clicks', async () => {
  const paging = n => '<div class="pagination"><span class="active">' + n + '</span>' +
    '<button class="next"' + (n === 2 ? ' disabled' : '') + '>下一页</button></div>'
  const io = fixture(view(card(1), paging(1))), frame = io.child('mainView')
  let waits = 0
  try {
    assert.equal((await execute('catalog', {}, io)).has_next_page, true)
    assert((await execute('catalog', {next_page:true, read_only:true}, io)).noProgress)
    assert.equal(clicks(io).length, 0)
    frame.onClick = () => { frame.window.document.body.innerHTML = view(card(1), paging(2)) }
    io.onWait = () => {
      if (++waits === 2) frame.window.document.body.innerHTML = view(card(2), paging(2))
    }
    const page = await execute('catalog', {next_page:true}, io)
    assert.equal(page.items[0].title, '课程2')
    assert.equal(page.has_next_page, false)
    assert.equal(page.all_read, true)
    assert.equal(clicks(io).length, 1)
  } finally { io.close() }
})
