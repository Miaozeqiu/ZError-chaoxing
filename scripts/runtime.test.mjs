import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, access } from 'node:fs/promises'
import { artifact, host, execute } from './runtime-test-host.mjs'
import { login, catalog, questions, chapter } from '../src/runtime/rules.js'
const website = JSON.parse(await readFile(new URL('../skills/chaoxing/website.json', import.meta.url)))
const cx = website.id === 'chaoxing'
const space = cx ? 'https://i.chaoxing.com/' : 'https://www.zjooc.cn/'
const loggedHtml = cx ? '<button id="zne_kc_icon">课程</button>' : '<div class="front-header-top"><div class="ta-r"><a>退出</a></div></div>'
const loginUrl = cx ? login.entry : 'https://background.zjooc.cn/gxptLogin'
const loginHtml = cx ? '<input id="phone" type="text"><input id="pwd" type="password"><button id="loginBtn">登录</button><input type="hidden" id="needVcode" value="0">'
  : '<div class="login_box"><input id="login_name" type="text"><input id="password" type="password"><div class="forms code"><input name="captchaCode"><img alt="点击刷新" src="/captcha"></div><button class="dologin">登录</button></div><div id="error_msg"></div>'
const paperUrl = cx ? 'https://mooc1.chaoxing.com/mooc-ans/work/doWork' : 'https://www.zjooc.cn/course/study/sample/homework/do/paper'
function questionHtml(count = 1, completion = false) {
  return (cx ? '<div>' : '<div class="common_look_main">') + Array.from({ length: count }, (_, i) => cx
    ? `<div class="questionLi"><h3 class="mark_name">${i + 1}.（${completion ? '填空' : '单选'}题）合成测试题目 ${i + 1}</h3><input type="hidden" id="answertype${i}" value="${completion ? 2 : 0}">${completion ? '<input type="text"><textarea></textarea>' : '<button class="answerBg"><span class="num_option">A</span><span class="answer_p">选项一</span></button><button class="answerBg"><span class="num_option">B</span><span class="answer_p">选项二</span></button>'}</div>`
    : `<div class="questiono-item"><div class="questiono-header">${i + 1}.（${completion ? '填空' : '单选'}题）合成测试题目 ${i + 1}</div>${completion ? '<div class="blanks_box"><input><textarea></textarea></div>' : '<button class="common_test_option"><input type="radio">选项一</button><button class="common_test_option"><input type="radio">选项二</button>'}</div>`).join('') + '</div>'
}
function paper(count = 1, completion = false) {
  const io = host(questionHtml(count, completion), paperUrl)
  io.onClick = node => {
    if (!node.matches('.answerBg,.common_test_option')) return
    for (const other of node.parentElement.querySelectorAll('.answerBg,.common_test_option')) {
      other.classList.remove('checked'); const input = other.querySelector('input'); if (input) input.checked = false
    }
    node.classList.add('checked'); const input = node.querySelector('input'); if (input) input.checked = true
  }
  return io
}
test('one verified compiled runtime, no legacy artifact or host-side business operation', async () => {
  assert.equal(artifact.apiVersion, 2)
  assert.equal(createHash('sha256').update(artifact.bundle.code).digest('hex'), artifact.bundle.sha256)
  assert(Buffer.byteLength(artifact.bundle.code) < 256 * 1024)
  assert(!/ZErrorSiteScript|op:["'](?:process|lookup|fill_credentials|catalog)["']/.test(artifact.bundle.code))
  await assert.rejects(access(new URL('../dist/script-manifest.json', import.meta.url)))
  await assert.rejects(access(new URL('../site-tools/tools.json', import.meta.url)))
})
test('already logged in returns immediately without requesting credentials', async () => {
  const io = host(loggedHtml, space)
  try {
    assert.equal((await execute('login', {}, io)).loggedIn, true)
    assert.deepEqual(io.events.map(e => e.op), ['document.list', 'document.query'])
    assert(!io.events.some(event => event.op.startsWith('credentials.')))
  } finally { io.close() }
})
test('login replaces the legacy form before requesting credentials and recognizes the course frame', async () => {
  const io = host(loginHtml, 'https://passport2.chaoxing.com/login')
  io.onClick = () => io.navigate(space + 'base', '<iframe id="frame_content" src="https://mooc2-ans.chaoxing.com/mooc2-ans/visit/interaction?from=menu"></iframe>')
  try {
    assert.equal((await execute('login', {}, io)).loggedIn, true)
    const grants = io.events.filter(e => e.op === 'credentials.request')
    assert.equal(grants.length, 1)
    assert.equal(grants[0].args.document.url, login.entry)
    assert.equal(io.events.filter(e => e.op === 'document.navigate').length, 1)
  } finally { io.close() }
})
test('personal space with a signed iframe URL confirms login on the first observation', async () => {
  const io = host(loginHtml, loginUrl)
  io.onClick = () => io.navigate(space + 'base?from=login',
    '<iframe id="frame_content" src="https://mooc1-1.chaoxing.com/visit/interaction?s=fixture#home"></iframe>')
  try {
    assert.equal((await execute('login', {}, io)).loggedIn, true)
    assert.equal(io.events.filter(e => e.op === 'browser.wait').length, 1)
    assert.equal(io.events.filter(e => e.op === 'document.query').length, 3)
    assert.equal((await execute('login', {}, io)).loggedIn, true)
    assert.equal(io.events.filter(e => e.op === 'credentials.request').length, 1)
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
    assert(!io.events.some(e => e.op === 'document.navigate'))
  } finally { io.close() }
})
test('a delayed course frame is observed without restarting login', async () => {
  const io = host('', 'https://i.mooc.chaoxing.com/base/')
  io.onWait = () => { io.window.document.body.innerHTML = '<iframe id="frame_content" src="https://mooc1.chaoxing.com/visit/courses/?from=menu"></iframe>' }
  try {
    assert.equal((await execute('login', {}, io)).loggedIn, true)
    assert(!io.events.some(e => e.op.startsWith('credentials.') || e.op === 'document.navigate'))
  } finally { io.close() }
})
test('unconfirmed spaces never trigger login redirects or accept unrelated frames', async () => {
  for (const attrs of ['src="https://fake.invalid/visit/interaction?s=1"', 'src="https://mooc1.chaoxing.com/visit/courses-extra"',
    'hidden src="https://mooc1.chaoxing.com/visit/courses"', 'src="https://mooc1.chaoxing.com@other.test/visit/courses"']) {
    const io = host('<iframe id="frame_content" ' + attrs + '></iframe>', space + 'base')
    try {
      assert.equal((await execute('login', {}, io)).status, 'pending')
      assert(io.events.every(e => ['document.list', 'document.query', 'browser.wait'].includes(e.op)))
    } finally { io.close() }
  }
})
test('an ambiguous post-submit page has bounded polling and no replay', async () => {
  const io = host(loginHtml, loginUrl)
  try {
    assert.equal((await execute('login', {}, io)).status, 'pending')
    const waits = io.events.filter(e => e.op === 'browser.wait')
    assert(waits.length <= 10)
    assert(waits.reduce((ms, e) => ms + e.args.ms, 0) <= 30000)
    assert.equal(io.events.filter(e => e.op === 'document.query').length, waits.length + 2)
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
    assert.equal(io.events.filter(e => e.op === 'credentials.request').length, 1)
  } finally { io.close() }
})
test('a late personal-space menu after SSO confirms login without a course iframe or resubmission', async () => {
  const io = host(loginHtml, loginUrl)
  let elapsed = 0
  io.onClick = () => io.window.document.body.insertAdjacentHTML('beforeend', '<div id="loginTip">正在登录，请稍候</div>')
  io.onWait = ms => {
    elapsed += ms
    if (elapsed >= 16000) io.window.document.body.insertAdjacentHTML('beforeend', loggedHtml)
    else if (elapsed >= 9000) io.navigate(space + 'base?ws=1', '<iframe id="frame_content" src="https://i.chaoxing.com/notice"></iframe>')
    else if (elapsed >= 6000) io.navigate('https://passport2.chaoxing.com/sso', '')
  }
  try {
    assert.equal((await execute('login', {}, io)).status, 'logged_in')
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
    assert.equal(io.events.filter(e => e.op === 'credentials.request').length, 1)
    assert.equal(io.events.filter(e => e.op === 'document.navigate').length, 0)
    assert(io.events.slice(io.events.findIndex(e => e.op === 'document.click') + 1).every(e => ['document.list', 'document.query', 'browser.wait'].includes(e.op)))
  } finally { io.close() }
})
test('a recheck on a changing personal space remains read-only, even when sent back to sign-in', async () => {
  for (const success of [true, false]) {
    const io = host('', space + 'base?ws=1')
    const base = io.execute.bind(io)
    let replaced = false
    io.execute = async (op, args) => {
      if (op === 'document.query' && !replaced) {
        replaced = true
        io.navigate(success ? space + 'base?ws=2' : loginUrl, success ? loggedHtml : loginHtml)
        return { ok: false, reason: 'document_changed' }
      }
      return base(op, args)
    }
    try {
      const outcome = await execute('login', {}, io)
      assert.equal(outcome.status, success ? 'logged_in' : 'pending')
      assert(io.events.every(e => ['document.list', 'document.query', 'browser.wait'].includes(e.op)))
    } finally { io.close() }
  }
})
test('replacement, cleared fields or a challenge after secure fill never submit the obsolete form', async () => {
  for (const [change, status] of [['replace', 'stale'], ['clear', 'stale'], ['captcha', 'verification_required'], ['redirect', 'logged_in']]) {
    const io = host(loginHtml, loginUrl)
    const base = io.execute.bind(io)
    io.execute = async (op, args) => {
      const receipt = await base(op, args)
      if (op === 'credentials.fill' && args.field === 'password') {
        if (change === 'replace') io.reload()
        if (change === 'clear') io.window.document.querySelector('#pwd').value = ''
        if (change === 'captcha') io.window.document.querySelector('#needVcode').value = '1'
        if (change === 'redirect') io.navigate(space + 'base?ws=1', '')
      }
      return receipt
    }
    io.onWait = () => { io.window.document.body.innerHTML = loggedHtml }
    try {
      assert.equal((await execute('login', {}, io)).status, status)
      assert(!io.events.some(e => e.op === 'document.click' || e.op === 'document.navigate'))
      assert.equal(io.events.filter(e => e.op === 'credentials.request').length, 1)
    } finally { io.close() }
  }
})
test('an uncertain click receipt or navigation during observation never replays the login', async () => {
  for (const replaceAt of ['document.click', 'document.query', 'document.list']) {
    const io = host(loginHtml, loginUrl)
    const base = io.execute.bind(io)
    let submitted = false, replaced = false
    io.onClick = () => { submitted = true }
    io.execute = async (op, args) => {
      const receipt = await base(op, args)
      if (submitted && !replaced && op === replaceAt) {
        replaced = true
        io.navigate(space + 'base?ws=1', loggedHtml)
        if (op === 'document.list') return { ok: true, documents: [] }
        return { ok: false, reason: 'document_changed' }
      }
      return receipt
    }
    try {
      assert.equal((await execute('login', {}, io)).status, 'logged_in')
      assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
      assert.equal(io.events.filter(e => e.op === 'credentials.request').length, 1)
    } finally { io.close() }
  }
})
test('login failures, verification and required password changes take precedence over markers', async () => {
  for (const [url, body, status] of [
    [loginUrl, '<div id="loginTip">登录失败，请稍后重试</div>', 'login_rejected'],
    [loginUrl, '<div id="pwdMsg">请先完成安全验证</div>', 'verification_required'],
    [loginUrl, loginHtml.replace('value="0"', 'value="1"'), 'verification_required'],
    [space + 'base?ws=1', loggedHtml + '<div class="geetest_panel"></div>', 'verification_required'],
    [space + 'base?ws=1', loggedHtml + '<input id="newPwd" type="password">', 'password_reset'],
    ['https://passport2.chaoxing.com/account/resetPassword', loggedHtml, 'password_reset'],
  ]) {
    for (const afterClick of [false, true]) {
      const io = host(afterClick ? loginHtml : body, afterClick ? loginUrl : url)
      io.onClick = () => io.navigate(url, body)
      try {
        const result = await execute('login', {}, io)
        assert.equal(result.status, status)
        assert.equal(result.loggedIn, false)
        assert.equal(io.events.filter(e => e.op === 'document.click').length, Number(afterClick))
        assert.equal(io.events.filter(e => e.op === 'credentials.request').length, Number(afterClick))
        assert(!io.events.some(e => e.op === 'document.navigate'))
      } finally { io.close() }
    }
  }
})
test('rejected credentials request secure replacement once without a second submit', async () => {
  const io = host(loginHtml, loginUrl)
  io.onClick = () => io.window.document.body.insertAdjacentHTML('beforeend', '<div id="pwdMsg">账号或密码错误</div>')
  try {
    const result = await execute('login', {}, io)
    assert.equal(result.status, 'credentials_replaced')
    assert.equal(result.loggedIn, false)
    assert.equal(io.events.filter(e => e.op === 'credentials.request' && e.args.replaceRejected).length, 1)
    assert.equal(io.events.filter(e => e.op === 'document.click').length, 1)
  } finally { io.close() }
})
test('secure login fills through opaque grants and confirms the resulting page', async () => {
  const io = host(loginHtml, loginUrl)
  io.onClick = node => { if (node.matches(login.submit)) io.navigate(space, loggedHtml) }
  try {
    let result = await execute('login', {}, io)
    if (!cx) {
      assert.equal(result.status, 'captcha'); assert(result.captchaImage.startsWith('data:image/'))
      result = await execute('login', { captcha_id: result.captcha_id, captcha_code: 'ABCDE' }, io)
    }
    assert.equal(result.loggedIn, true)
    assert.equal(io.events.filter(event => event.op === 'credentials.request').length, 1)
    assert(!JSON.stringify(io.receipts).includes('fixture-private-password'))
    assert(!JSON.stringify(io.events).includes('fixture-private-password'))
  } finally { io.close() }
})
test('captcha is bound to the document and pixels; missing pairs never submit', { skip: cx }, async () => {
  const io = host(loginHtml, loginUrl)
  try {
    const first = await execute('login', {}, io)
    io.imageHash = 'b'.repeat(64)
    assert.equal((await execute('login', { captcha_id: first.captcha_id, captcha_code: 'ABCDE' }, io)).status, 'stale')
    assert.equal((await execute('login', { captcha_code: 'ABCDE' }, io)).status, 'invalid_captcha')
    io.imageHash = 'a'.repeat(64); io.reload()
    assert.equal((await execute('login', { captcha_id: first.captcha_id, captcha_code: 'ABCDE' }, io)).status, 'stale')
    assert(!io.events.some(event => event.op === 'document.click'))
  } finally { io.close() }
})
test('a rejected password opens the replacement form once and does not loop submissions', { skip: cx }, async () => {
  const io = host(loginHtml, loginUrl)
  io.onClick = node => { if (node.matches(login.submit)) io.window.document.querySelector('#error_msg').textContent = '用户名或密码错误' }
  try {
    const first = await execute('login', {}, io)
    const second = await execute('login', { captcha_id: first.captcha_id, captcha_code: 'ABCDE' }, io)
    assert.equal(second.status, 'captcha')
    assert.equal(io.events.filter(event => event.op === 'document.click').length, 1)
    assert.equal(io.events.filter(event => event.op === 'credentials.request' && event.args.replaceRejected).length, 1)
  } finally { io.close() }
})
test('reads a bounded question batch and fills only the unchanged question, preserving conflicts', async () => {
  const io = paper(10)
  try {
    const batch = await execute('read_questions', { limit: 2 }, io)
    assert.equal(batch.questions.length, 2); assert.equal(batch.total, 10); assert.equal(batch.next_offset, 2)
    assert.equal(batch.questions[0].options.length, 2)
    const id = batch.questions[0].id
    assert.equal((await execute('answer_questions', { answers: [{ question_id: id, choices: ['A'] }] }, io)).items[0].status, 'verified')
    const clicks = io.events.filter(event => event.op === 'document.click').length
    assert.equal((await execute('answer_questions', { answers: [{ question_id: id, choices: ['B'] }] }, io)).items[0].status, 'existing_answer_conflict')
    assert.equal(io.events.filter(event => event.op === 'document.click').length, clicks)
    io.window.document.querySelector(cx ? 'h3' : '.questiono-header').textContent = '单选题 changed'
    assert.equal((await execute('answer_questions', { answers: [{ question_id: id, choices: ['A'] }] }, io)).items[0].status, 'stale')
  } finally { io.close() }
})
test('completion answers are preflighted as a batch and verified without leaking values', async () => {
  const io = paper(1, true)
  try {
    const initial = await execute('read_questions', {}, io), id = initial.questions[0].id
    assert.equal(initial.questions[0].supported, true)
    assert.equal((await execute('answer_questions', { answers: [{ question_id: id, blanks: ['合成值一', '合成值二'] }] }, io)).items[0].status, 'verified')
    assert((await execute('read_questions', {}, io)).questions[0].blanks.every(blank => blank.filled))
    assert(!JSON.stringify(io.receipts.filter(value => value.nodes)).includes('合成值一'))
    assert.equal((await execute('answer_questions', { answers: [{ question_id: id, blanks: ['不同值', '另一值'] }] }, io)).items[0].status, 'existing_answer_conflict')
  } finally { io.close() }
})
function videoHost() {
  const html = cx ? '<div id="coursetree"><div id="cur1" class="posCatalog_select posCatalog_active"><span class="posCatalog_name">合成小节</span></div></div><div class="video-js"><video></video></div>'
    : '<div class="el-tabs__header"><button role="tab" aria-selected="true" class="is-active">合成视频<span class="icon-shipin"></span></button></div><div class="contain-video"><video></video></div>'
  return host(html, cx ? 'https://mooc1.chaoxing.com/mycourse/studentstudy' : 'https://www.zjooc.cn/course/study/sample/plan/detail/video')
}





test('one completed video tab cannot complete another unfinished tab', { skip: cx }, async () => {
  const io = videoHost()
  io.window.document.querySelector('.icon-shipin').classList.add('complete')
  io.window.document.querySelector('.el-tabs__header').insertAdjacentHTML('beforeend', '<button role="tab" aria-selected="false"><span class="icon-shipin"></span>未完成页签</button>')
  try { assert.equal((await execute('study', { read_only: true }, io)).complete, false) }
  finally { io.close() }
})
test('discussion publishing is targeted, preserves drafts, and never replays an uncertain post', { skip: !cx }, async () => {
  const html = '<div id="subPageMain"><div class="topicDetail_detail"><h3 class="topicDetail_title">合成讨论</h3><div class="topicDetail_main"><div class="richText">如何设计可靠的软件？</div></div></div><div class="topicDetail_replyWrap"><div class="topicDetail_replyList"><div class="topicDetail_replyItem"><div class="topicReply_right"><div class="replyContent">合成匿名样本</div></div></div></div></div><div class="topicDetail_editContainer"><div class="replyEdit"><div class="textareawrap"><textarea></textarea></div></div><div class="replyEditBtnGroup"><button class="addReply">发送</button></div></div></div>'
  const io = host(html, 'https://mooc1.chaoxing.com/bbs/topicDetail')
  try {
    const first = await execute('discussion', {}, io), args = { discussion_id: first.discussion_id, reply: '合成测试回复' }
    assert.equal(first.replies.length, 1)
    io.window.document.querySelector('textarea').value = '用户已有草稿'
    assert.equal((await execute('discussion', args, io)).status, 'draft_conflict')
    io.window.document.querySelector('textarea').value = ''
    assert.equal((await execute('discussion', args, io)).workflowPending, true)
    const clicks = io.events.filter(event => event.op === 'document.click').length
    assert.equal((await execute('discussion', args, io, { state: io.checkpoint })).status, 'reply_unconfirmed')
    assert.equal(io.events.filter(event => event.op === 'document.click').length, clicks)
  } finally { io.close() }
})


test('hidden question rows are not read into the model batch', async () => {
  const io = paper(2)
  io.window.document.querySelector(cx ? '.questionLi' : '.questiono-item').hidden = true
  try {
    const result = await execute('read_questions', {}, io)
    assert.equal(result.questions.length, 1)
    assert.equal(result.questions[0].number, 2)
  } finally { io.close() }
})
test('a truncated tab list cannot prove the whole section complete', { skip: cx }, async () => {
  const io = videoHost(), doc = io.window.document
  doc.querySelector('.icon-shipin').classList.add('complete')
  doc.querySelector('.el-tabs__header').insertAdjacentHTML('beforeend', '<button role="tab"><span class="complete"></span></button>'.repeat(40))
  try { assert.equal((await execute('study', { read_only: true }, io)).complete, false) }
  finally { io.close() }
})
test('automatic answering queries the bank and publishes actual progress without a model round trip', async () => {
  const io = paper(6)
  io.bankRows = [{ id: 7, answer: '选项一' }]
  try {
    const done = await execute('auto_answer', { limit: 2, use_model: false }, io)
    assert.equal(done.items.length, 2)
    assert(done.items.every(item => item.status === 'verified' && item.source === 'bank'))
    assert(io.publications.some(update => update.phase === 'read' && update.questions.length === 2))
    assert(io.publications.some(update => update.phase === 'result' && update.questions[0].actual.choices[0] === 'A'))
    assert(!io.events.some(event => event.op === 'model.generate'))
  } finally { io.close() }
})
test('model fallback receives only unresolved questions in the current batch', async () => {
  const io = paper(10)
  io.modelResponse = args => JSON.stringify(JSON.parse(args.prompt).map(question => ({ id: question.id, answer: ['B'] })))
  try {
    const done = await execute('auto_answer', { limit: 2 }, io)
    assert(done.items.every(item => item.status === 'verified' && item.source === 'model'))
    const [request] = io.events.filter(event => event.op === 'model.generate')
    assert.equal(JSON.parse(request.args.prompt).length, 2)
    assert(!request.args.prompt.includes('合成测试题目 3'))
  } finally { io.close() }
})
test('server answers are matched by option content after reordering', { skip: cx }, async () => {
  const io = paper()
  io.onService = args => ({ status: 200, data: { data: { id: 'paper', courseId: 'sample', paperSubjectList: [{ subjectName: '合成测试题目 1', subjectType: 1,
    rightAnswer: 'B', subjectOptions: [{ optionHead: 'A', optionContent: '选项二' }, { optionHead: 'B', optionContent: '选项一' }] }] } } })
  try {
    const done = await execute('auto_answer', { use_model: false }, io)
    assert.equal(done.items[0].source, 'server'); assert.equal(done.items[0].status, 'verified')
    assert(io.window.document.querySelector('.common_test_option').classList.contains('checked'))
    assert(!io.events.some(event => event.op === 'knowledge.search'))
  } finally { io.close() }
})
test('cancelled bank login or account changes never continue filling', { skip: cx }, async () => {
  const io = paper(); io.authenticated = false
  try {
    await assert.rejects(execute('auto_answer', {}, io), /login_cancelled/)
    assert(!io.events.some(event => event.op === 'document.click' || event.op === 'knowledge.search' || event.op === 'model.generate'))
  } finally { io.close() }
})
test('complete official review is uploaded automatically and is not duplicated', { skip: cx }, async () => {
  const html = '<div class="common_look_title"><h6>合成解析试卷</h6></div><div class="common_look_main"><div class="el-col">共 1 题</div><div class="questiono-item"><div class="questiono-header"><b>1</b><h6><span class="processing_img">合成题干</span></h6>单选题</div><button class="common_test_option"><input type="radio" value="A"><p>选项一</p></button><button class="common_test_option"><input type="radio" value="B"><p>选项二</p></button><span class="common_test_correct">正确答案</span><span class="common_test_html">A</span></div></div>'
  const io = host(html, 'https://www.zjooc.cn/course/study/sample/homework/result/paper')
  const uploads = []
  io.onService = (args, payload) => {
    if (args.method === 'POST') { uploads.push(payload); return { status: 200, data: { ok: true } } }
    return { status: 200, data: { has_original_json: uploads.length > 0 } }
  }
  try {
    assert.equal((await execute('sync_review', {}, io)).status, 'synced')
    assert.equal(uploads.length, 1); assert.equal(uploads[0].data.paperSubjectList.length, 1)
    assert.equal(uploads[0].data.paperSubjectList[0].rightAnswer, 'A')
    assert.equal((await execute('sync_review', {}, io)).status, 'synced')
    assert.equal(uploads.length, 1)
    assert(!io.events.some(event => event.op === 'model.generate' || event.op === 'document.click'))
  } finally { io.close() }
})
test('partial review cannot occupy the server slot for a complete paper', { skip: cx }, async () => {
  const io = host('<div class="common_look_title"><h6>未完整加载</h6></div><div class="common_look_main"><div class="el-col">共 2 题</div><div class="questiono-item"><div class="questiono-header">单选题 合成题</div></div></div>', 'https://www.zjooc.cn/course/study/sample/homework/result/paper')
  try {
    assert.equal((await execute('sync_review', {}, io)).status, 'loading')
    assert(!io.events.some(event => event.op === 'service.request'))
  } finally { io.close() }
})

test('displayed question ranges are isolated and duplicate displayed numbers cannot authorize writes', async () => {
  const io = paper(3); io.bankRows = [{ answer: '选项一' }]
  try {
    const done = await execute('auto_answer', { question_range: { start: 2, end: 2 }, use_model: false }, io)
    assert.equal(done.items.length, 1); assert.equal(done.items[0].status, 'verified')
    const read = await execute('read_questions', {}, io)
    assert.deepEqual(read.questions.map(question => question.actual.choices), [[], ['A'], []])
    const heading = io.window.document.querySelectorAll(cx ? '.mark_name' : '.questiono-header')[2]
    heading.textContent = heading.textContent.replace('3.', '2.')
    assert.equal((await execute('auto_answer', { question_range: { start: 2, end: 2 } }, io)).status, 'ambiguous_range')
  } finally { io.close() }
})
test('long option text and unbounded control lists require review instead of matching truncated text', async () => {
  const io = paper()
  io.window.document.querySelector(cx ? '.answer_p' : '.common_test_option').textContent = '长'.repeat(500)
  try { assert.equal((await execute('read_questions', {}, io)).questions[0].supported, false) }
  finally { io.close() }
})
test('changed questions during inference and conflicting bank hits do not authorize a click', async () => {
  const io = paper(); io.bankRows = [{ answer: '选项一' }, { answer: '选项二' }]
  try {
    const conflict = await execute('auto_answer', { use_model: false }, io)
    assert.equal(conflict.items[0].status, 'no_match')
    io.modelResponse = args => {
      const data = JSON.parse(args.prompt)
      io.window.document.querySelector(cx ? '.mark_name' : '.questiono-header').textContent = '另一道题'
      return JSON.stringify([{ id: data[0].id, answer: ['A'] }])
    }
    assert.equal((await execute('auto_answer', {}, io)).status, 'stale')
    assert(!io.events.some(event => event.op === 'document.click'))
  } finally { io.close() }
})
test('forbidden server responses stop before local or model fallback', { skip: cx }, async () => {
  const io = paper(); io.onService = () => ({ status: 403, data: { error: 'denied' } })
  try {
    assert.equal((await execute('auto_answer', {}, io)).status, 'access_denied')
    assert(!io.events.some(event => ['document.click','knowledge.search','model.generate'].includes(event.op)))
  } finally { io.close() }
})
test('duplicate server subjects are ambiguous even when one answer looks usable', { skip: cx }, async () => {
  const io = paper()
  const subject = { subjectName: '合成测试题目 1', subjectType: 1, rightAnswer: 'A', subjectOptions: [{ optionHead: 'A', optionContent: '选项一' }, { optionHead: 'B', optionContent: '选项二' }] }
  io.onService = () => ({ status: 200, data: { data: { id: 'paper', courseId: 'sample', paperSubjectList: [subject, { ...subject, rightAnswer: 'B' }] } } })
  try {
    assert.equal((await execute('auto_answer', { use_model: false }, io)).items[0].status, 'no_match')
    assert(!io.events.some(event => event.op === 'document.click'))
  } finally { io.close() }
})
