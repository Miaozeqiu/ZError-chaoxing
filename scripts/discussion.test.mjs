import { test } from 'node:test'
import assert from 'node:assert/strict'
import { host, execute } from './runtime-test-host.mjs'

function discussion(t) {
  const io = host('<div id="subPageMain"><div class="topicDetail_detail"><h3 class="topicDetail_title">合成讨论</h3></div>'
    + '<div class="topicDetail_replyWrap"><div class="topicDetail_replyList"></div></div>'
    + '<div class="topicDetail_editContainer"><div class="replyEdit"><div class="textareawrap"><textarea></textarea></div></div>'
    + '<div class="replyEditBtnGroup"><button class="addReply">发送</button></div></div></div>', 'https://mooc1.chaoxing.com/bbs/topicDetail')
  t.after(() => io.close())
  const document = io.window.document
  const add = (text, hidden = false) => {
    const row = document.createElement('div')
    row.className = 'topicDetail_replyItem'
    row.innerHTML = '<div class="topicReply_right"><div class="replyContent"></div></div>'
    const content = row.querySelector('.replyContent')
    content.textContent = text
    content.hidden = hidden
    document.querySelector('.topicDetail_replyList').append(row)
    return content
  }
  const read = () => execute('discussion', {}, io)
  const run = (topic, reply, state) => execute('discussion', { discussion_id: topic.discussion_id, reply }, io, state && { state })
  const writes = () => io.events.filter(e => e.op === 'document.click' || e.op === 'document.fill').map(e => e.op)
  return { io, document, add, read, run, writes }
}

test('discussion checks full existing replies beyond the six visible samples, before writing', async t => {
  const { add, read, run, writes } = discussion(t)
  add('隐藏回复', true)
  for (let i = 1; i <= 40; i++) add(i === 7 ? '原有第七条' : i === 40 ? '长'.repeat(550) : '样本' + i)
  const topic = await read()
  assert.deepEqual(topic.replies, Array.from({ length: 6 }, (_, i) => '样本' + (i + 1)))
  for (const wanted of ['原有第七条', '长'.repeat(550)]) {
    const result = await run(topic, wanted)
    assert.equal(result.status, 'reply_exists')
    assert.equal(result.complete, false)
    assert.equal(result.replies.length, 6)
  }
  assert.deepEqual(writes(), [])
})

test('discussion compares complete text, neither its sample nor a truncated DOM prefix', async t => {
  const { io, document, add, read, run, writes } = discussion(t)
  const long = '原'.repeat(2100)
  add(long)
  // Match the native host's single-node textLimit and textTruncated fields.
  const executeHost = io.execute.bind(io)
  io.execute = async (op, args) => {
    const result = await executeHost(op, args)
    if (op === 'document.query') for (const node of result.nodes) {
      const element = document.querySelector(node.selector)
      if (!element.matches('.replyContent')) continue
      if (args.textLimit) assert.equal(args.limit, 1)
      node.text = element.textContent.slice(0, args.textLimit || 2048)
      node.textTruncated = element.textContent.length > node.text.length
    }
    return result
  }
  const topic = await read()
  assert.deepEqual(topic.replies, [long.slice(0, 500)])
  assert.equal((await run(topic, long)).status, 'reply_exists')
  assert.deepEqual(writes(), [])
  const shorter = long.slice(0, 2048)
  io.onClick = () => add(shorter)
  assert.equal((await run(topic, shorter)).status, 'reply_observed')
  assert.deepEqual(writes(), ['document.fill', 'document.click'])
})

test('discussion ignores hidden and unrelated replies, and observes late evidence on resume without reposting', async t => {
  const { io, add, read, run, writes } = discussion(t)
  const wanted = '合成测试回复'
  add(wanted, true)
  const topic = await read()
  assert.deepEqual(topic.replies, [])
  io.onClick = () => { add(wanted, true); add('其他人的正文') }
  const result = await run(topic, wanted)
  assert.equal(result.status, 'reply_unconfirmed')
  assert(result.workflowPending && !result.complete)
  assert.equal((await run(topic, wanted, io.checkpoint)).status, 'reply_unconfirmed')
  add(wanted)
  assert.equal((await run(topic, wanted, io.checkpoint)).status, 'reply_observed')
  assert.deepEqual(writes(), ['document.fill', 'document.click'])
})

test('discussion stops before submission if the topic changes in the same document during composition', async t => {
  const { io, document, read, run, writes } = discussion(t)
  const topic = await read()
  const executeHost = io.execute.bind(io)
  io.execute = async (op, args) => {
    const result = await executeHost(op, args)
    if (op === 'document.fill') document.querySelector('h3').textContent = '另一讨论'
    return result
  }
  assert.equal((await run(topic, '合成回复')).status, 'stale')
  assert.deepEqual(writes(), ['document.fill'])
})

test('discussion only accepts a new visible reply in the same topic and never claims chapter credit', async t => {
  for (const mode of ['unchanged', 'edited', 'revealed', 'other-topic', 'added']) {
    const { io, document, add, read, run, writes } = discussion(t)
    const old = add('旧正文')
    const wanted = '我的新正文'
    const hidden = add(wanted, true)
    const topic = await read()
    let elapsed = 0
    io.onWait = ms => {
      elapsed += ms
      if (elapsed !== 1400) return
      if (mode === 'edited') old.textContent = wanted
      if (mode === 'revealed') hidden.hidden = false
      if (mode === 'other-topic') document.querySelector('h3').textContent = '另一讨论'
      if (mode === 'added' || mode === 'other-topic') add(wanted)
    }
    const result = await run(topic, wanted)
    assert.equal(result.status, mode === 'added' ? 'reply_observed' : 'reply_unconfirmed', mode)
    assert.equal(result.complete, false)
    assert.deepEqual(writes(), ['document.fill', 'document.click'])
  }
})
