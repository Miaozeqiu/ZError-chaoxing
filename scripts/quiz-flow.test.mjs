import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execute, framedHost } from './runtime-test-host.mjs'

const page = 'https://mooc1.chaoxing.com'
const paperURL = page + '/mooc-ans/work/doHomeWorkNew?courseId=42&classId=7&knowledgeid=101&workId=5'
const reviewed_options = ['森林', '海洋', '高山', '草地']
function fixture(t, url = paperURL) {
  const root = '<div id="coursetree"><div id="cur101" class="posCatalog_select posCatalog_active"><span class="posCatalog_name">合成章节</span><span class="posCatalog_sbar">1</span><input class="jobUnfinishCount" type="hidden" value="1"></div></div>' +
    '<div id="prev_tab"><ul class="prev_ul"><li cardid="0" id="dct0" class="active">测验</li></ul></div><iframe id="iframe" info="card"></iframe>'
  const options = ['森林','甲乙','高山','草地'].map((text,i) =>
    '<li class="before-after"><label class="before"><span class="num_option">' + 'ABCD'[i] + '</span></label><a class="after' +
    (i === 1 ? ' font-cxsecret' : '') + '">' + text + '</a></li>').join('')
  const paper = '<div class="singleQuesId"><h3 class="Zy_TItle">1.【单选题】选出海水所在环境</h3><ul class="Zy_ulTop">' +
    options + '</ul></div><a class="btnSubmit workBtnIndex">提交</a>'
  const io = framedHost(root, page + '/mycourse/studentstudy?courseid=42&clazzid=7&chapterId=101', [
    {id:'cards', selector:'#iframe', url:page + '/knowledge/cards?courseid=42&clazzid=7&knowledgeid=101&num=0',
      html:'<div class="ans-attach-ct"><span class="ans-job-icon"></span><iframe id="quiz" src="/ananas/modules/work/index.html"></iframe></div>'},
    {id:'quiz', parent:'cards', selector:'#quiz', url, html:paper},
  ])
  t.after(() => io.close())
  const quiz = io.child('quiz'), clicked = []
  quiz.onClick = node => {
    clicked.push(node.tagName)
    if (node.tagName === 'LI') node.querySelector('.num_option').classList.add('check_answer_dx')
    if (node.matches('.btnSubmit')) io.window.document.body.insertAdjacentHTML('beforeend',
      '<div class="popDiv Marking">提示 确认提交？<div class="popBottom"><a id="popok">提交</a> 取消</div></div>')
  }
  io.onClick = node => {
    assert.equal(node.id, 'popok')
    clicked.push('confirm')
    io.child('cards').window.document.querySelector('.ans-job-icon').classList.add('ans-job-icon-finish')
    io.window.document.querySelector('.jobUnfinishCount').value = '0'
  }
  const read = async () => (await execute('read_questions', {}, io)).questions[0]
  const fill = async (q, texts = reviewed_options, choices = ['B']) => (await execute('answer_questions', {
    answers: [{question_id:q.id, choices, reviewed_options:texts}],
  }, io)).items[0].status
  const submit = (q, patch = {}) => execute('submit_quiz', { phase:'request', confirm:true,
    reviewed:[{question_id:q.id, choices:['B'], reviewed_options}], ...patch }, io)
  return {io, quiz, clicked, read, fill, submit}
}

test('uncertain options require complete screenshot review, then read back and verify chapter credit', async t => {
  const {io, clicked, read, fill, submit} = fixture(t)
  const batch = await execute('auto_answer', {}, io)
  assert.equal(batch.items[0].status, 'needs_review')
  const q = batch.questions[0]
  assert.equal(q.supported, false)
  assert.equal(q.visual_reviewable, true)
  assert.ok(!q.id.includes('https://'))
  assert.equal((await submit(q)).status, 'review_required')
  assert.equal(await fill(q, ['海洋']), 'visual_review_required')
  assert.equal(await fill(q, ['森林','〔请核对原图〕','高山','草地']), 'visual_review_required')
  assert.equal(await fill(q, ['草地','海洋','高山','森林']), 'visual_review_required')
  assert.deepEqual(clicked, [])
  assert.equal(await fill(q), 'verified')
  assert.deepEqual((await read()).actual.choices, ['B'])
  assert.equal(await fill(q, reviewed_options, ['A']), 'existing_answer_conflict')
  assert.equal((await submit(q, {confirm:false})).status, 'authorization_required')
  assert.equal((await submit(q, {phase:'confirm'})).status, 'review_required')
  assert.deepEqual(clicked, ['LI'])
  assert.equal((await submit(q)).status, 'confirmation_required')
  assert.equal((await submit(q)).status, 'review_required')
  const credit = await submit(q, {phase:'confirm'})
  assert.equal(credit.status, 'quiz_recorded')
  assert.equal(credit.complete, true)
  assert.equal((await execute('chapter_state', {}, io)).complete, true)
  assert.equal((await submit(q)).status, 'not_pending')
  assert.deepEqual(clicked, ['LI','A','confirm'])
})

test('uncertain option review does not authorize images, inferred labels, stale text or a replaced paper', async t => {
  const {quiz, clicked, read, fill} = fixture(t)
  const doc = quiz.window.document, q = await read()
  doc.querySelector('.font-cxsecret').textContent = '丙丁'
  assert.equal(await fill(q), 'stale')
  quiz.reload()
  assert.equal(await fill(q), 'stale')
  const image = doc.createElement('img')
  doc.querySelector('.Zy_TItle').append(image)
  assert.equal(await fill(await read()), 'unsupported')
  image.remove()
  doc.querySelector('.before').remove()
  assert.equal(await fill(await read()), 'unsupported')
  assert.deepEqual(clicked, [])
})

test('submission rejects another class, unreviewed rows, changed choices and non-confirmation dialogs', async t => {
  const foreign = fixture(t, paperURL.replace('classId=7','classId=99'))
  const q0 = await foreign.read()
  foreign.quiz.window.document.querySelectorAll('.num_option')[1].classList.add('check_answer_dx')
  assert.equal((await foreign.submit(q0)).status, 'review_required')
  assert.deepEqual(foreign.clicked, [])
  const {io, quiz, clicked, read, fill, submit} = fixture(t)
  const q = await read()
  assert.equal(await fill(q), 'verified')
  const doc = quiz.window.document, row = doc.querySelector('.singleQuesId')
  row.after(row.cloneNode(true))
  assert.equal((await submit(q)).status, 'review_required')
  row.nextElementSibling.remove()
  assert.equal((await submit(q)).status, 'confirmation_required')
  io.window.document.querySelector('.Marking').prepend('再答一次扣分')
  assert.equal((await submit(q, {phase:'confirm'})).status, 'review_required')
  doc.querySelector('.after').textContent = '变化'
  assert.equal((await submit(q, {phase:'confirm'})).status, 'review_required')
  assert.deepEqual(clicked, ['LI','A'])
})

test('late dialog, interrupted turn and delayed credit never replay request or confirmation', async t => {
  const {io, quiz, clicked, read, fill, submit} = fixture(t)
  const q = await read()
  assert.equal(await fill(q), 'verified')
  const onClick = quiz.onClick
  let waits = 0, requests = 0, confirmations = 0
  quiz.onClick = node => {
    requests++
    io.onWait = () => { if (++waits === 5) onClick(node) }
  }
  assert.equal((await submit(q)).status, 'confirmation_required')
  const onConfirm = io.onClick
  io.onClick = node => {
    confirmations++
    waits = 0
    io.onWait = () => { if (++waits === 3) onConfirm(node) }
  }
  const receipt = await submit(q, {phase:'confirm'})
  assert.equal(receipt.status, 'quiz_recorded')
  assert.equal(receipt.chapter.remaining, 0)
  assert.equal(requests, 1)
  assert.equal(confirmations, 1)
  assert.deepEqual(clicked, ['LI','A','confirm'])
})

test('a confirmation click without platform credit is never counted as complete', async t => {
  const {io, clicked, read, fill, submit} = fixture(t)
  const q = await read()
  assert.equal(await fill(q), 'verified')
  assert.equal((await submit(q)).status, 'confirmation_required')
  io.onClick = () => { clicked.push('confirm'); io.window.document.querySelector('.Marking').remove() }
  const receipt = await submit(q, {phase:'confirm'})
  assert.equal(receipt.status, 'confirmation_requested')
  assert.ok(!receipt.complete)
  assert.equal((await submit(q, {phase:'confirm'})).status, 'review_required')
  assert.deepEqual(clicked, ['LI','A','confirm'])
})

test('when the last task icon updates first, observe the counter without re-submitting', async t => {
  const {io, clicked, read, fill, submit} = fixture(t)
  const q = await read()
  assert.equal(await fill(q), 'verified')
  assert.equal((await submit(q)).status, 'confirmation_required')
  io.onClick = () => {
    clicked.push('confirm')
    io.child('cards').window.document.querySelector('.ans-job-icon').classList.add('ans-job-icon-finish')
    let ticks = 0
    io.onWait = () => { if (++ticks === 3) io.window.document.querySelector('.jobUnfinishCount').value = '0' }
  }
  const receipt = await submit(q, {phase:'confirm'})
  assert.equal(receipt.status, 'quiz_recorded')
  assert.equal(receipt.chapter.remaining, 0)
  assert.equal(receipt.complete, true)
  assert.deepEqual(clicked, ['LI','A','confirm'])
})
