import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import releaseSync from '@jitl/quickjs-wasmfile-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
const quickjs = await newQuickJSWASMModuleFromVariant(releaseSync)
import { JSDOM } from 'jsdom'
import Ajv from 'ajv'
export const artifact = JSON.parse(await readFile(new URL('../dist/runtime.json', import.meta.url)))
const plain = value => JSON.parse(JSON.stringify(value))
const validate = new Ajv({ strict: false, allErrors: true })
export function host(html, url, frameId = 'main') {
  const dom = new JSDOM(html, { url }), window = dom.window
  let loader = 'loader-1'
  const events = [], receipts = [], check = () => ({ frameId, loaderId: loader, url: window.location.href })
  const visible = node => !node.hidden && node.type !== 'hidden' && !node.closest('[hidden]')
  const locator = node => {
    const parts = []
    for (let current = node; current; current = current.parentElement) {
      const siblings = current.parentElement ? [...current.parentElement.children].filter(other => other.tagName === current.tagName) : [current]
      parts.unshift(current.tagName.toLowerCase() + ':nth-of-type(' + (siblings.indexOf(current) + 1) + ')')
    }
    return parts.join(' > ')
  }
  const serviceResponses = new Map(), payloads = new Map(), saved = new Map(), publications = []
  let requestSequence = 0
  const state = { ok: true, paused: true, ended: false, muted: false, current: 0, duration: 5, ready: 4 }
  const io = { window, events, receipts, state, saved, publications, authenticated: true, bankRows: [], modelResponse: '[]', onService: () => ({ status: 404, data: {} }), imageHash: 'a'.repeat(64),
    document: () => check(), reload: () => { loader += '-new' },
    navigate: (url, html) => { dom.reconfigure({ url }); loader += '-new'; if (html !== undefined) window.document.body.innerHTML = html },
    onClick: () => {}, onWait: () => {}, onMediaEnd: () => {},
    async execute(op, args) {
      events.push({ op, args: plain(args) })
      let result
      if (op === 'resource.read') {
        const asset = artifact.resources?.find(row => row.id === args.id); assert(asset, 'declared resource')
        const bytes = Buffer.from(asset.data, 'base64'), end = Math.min(bytes.length, args.offset + args.length)
        result = { ok: true, bytes: [...bytes.subarray(args.offset, end)], total: bytes.length, next_offset: end < bytes.length ? end : -1 }
      }
      else if (op === 'document.glyphs') result = io.onGlyphs ? io.onGlyphs(args) : { ok: false, reason: 'font_unavailable' }
      else if (op === 'context.publish') { io.context = JSON.parse(args.json); result = { ok: true } }
      else if (op === 'questions.publish') { publications.push(plain(args)); result = { ok: true } }
      else if (op === 'service.session') result = io.authenticated ? { ok: true, authenticated: true, session_id: 'service-grant' } : args.interactive ? { ok: false, denied: true, reason: 'login_cancelled' } : { ok: true, authenticated: false }
      else if (op === 'service.check') result = io.authenticated ? { ok: true } : { ok: false, reason: 'session_changed' }
      else if (op === 'state.read') result = { ok: true, json: saved.get(args.key) || null }
      else if (op === 'state.write') { saved.set(args.key, args.json); result = { ok: true } }
      else if (op === 'payload.from_state') {
        const root = JSON.parse(args.json), rows = args.keys.flatMap(key => JSON.parse(saved.get(key)).subjects)
        root.data.paperSubjectList = rows; payloads.set('payload', root); result = { ok: true, payload_id: 'payload', count: rows.length }
      }
      else if (op === 'service.request') {
        const reply = io.onService(args, payloads.get(args.payload_id)); const request_id = 'request-' + ++requestSequence
        serviceResponses.set(request_id, reply.data)
        result = { ok: true, request_id, status: reply.status, authenticationRejected: reply.status === 401 }
      }
      else if (op === 'service.read') {
        let value = serviceResponses.get(args.request_id)
        for (const key of args.pointer.split('/').slice(1)) value = value?.[key]
        if (Array.isArray(value)) { const offset = args.offset || 0, limit = args.limit || 16; result = { ok: true, total: value.length, items: value.slice(offset, offset + limit), next_offset: offset + limit < value.length ? offset + limit : -1 } }
        else result = { ok: true, found: value !== undefined, value: value ?? null }
      }
      else if (op === 'knowledge.search') result = { ok: true, rows: io.bankRows, truncated: false }
      else if (op === 'model.generate') result = { ok: true, text: typeof io.modelResponse === 'function' ? io.modelResponse(args) : io.modelResponse }
      else if (op === 'document.edit') {
        assert(args.edits.length > 0 && args.edits.length <= 12)
        for (const edit of args.edits) {
          assert.equal(edit.action, 'click')
          const applied = await io.execute('document.click', {document: args.document, selector: edit.selector})
          assert(applied.ok && applied.dispatched)
        }
        result = {ok:true, dispatched:true, applied:args.edits.length}
      }
      else if (op === 'document.list') result = { ok: true, documents: [check()] }
      else if (op === 'browser.wait') { io.onWait(args.ms); result = { ok: true } }
      else if (op === 'page.wait') {
        if (io.onPageWait) result = io.onPageWait(args.timeoutMs)
        else { io.onWait(args.timeoutMs); result = { ok: false, reason: 'timeout' } }
      }
      else if (op === 'workflow.checkpoint') { io.checkpoint = plain(args.state); result = { ok: true, checkpoint_id: 'saved' } }
      else {
        assert.deepEqual(args.document, check(), 'stale document must not reach DOM actions')
        if (op === 'document.navigate') { io.navigate(args.url); result = { ok: true } }
        else if (op === 'credentials.request') result = { ok: true, credential_id: 'grant' }
        else {
          const all = [...window.document.querySelectorAll(args.selector || 'body')]
          const node = args.nth ? all[args.nth - 1] : all.length === 1 ? all[0] : undefined
          if (op === 'document.query') {
            const offset = args.offset || 0
            result = { ok: true, nodes: all.slice(offset, offset + args.limit).map((node, index) => ({
              selector: locator(node), index: offset + index + 1, tag: node.tagName.toLowerCase(),
              text: node.type === 'password' || node.hasAttribute('data-zerror-private') || node.tagName === 'TEXTAREA' ? '' : node.textContent.slice(0, 2048),
              visible: visible(node), disabled: node.disabled || false, checked: node.checked || false, selected: node.selected || false,
              choice: ['radio', 'checkbox'].includes(node.type) && /^[A-Z]$/.test(node.value) ? node.value : '', hasValue: Boolean(node.value), valueIsTrue: node.type === 'hidden' && /^(1|true)$/i.test(node.value), scroll: { top: 0, max: 0, viewport: 100 },
              fontFamily: window.getComputedStyle(node).fontFamily || '',
              attributes: Object.fromEntries([...new Set([...args.attributes || [], 'id', 'class', 'type', 'name', 'role', 'href', 'src', 'alt', 'title', 'aria-label', 'aria-checked', 'aria-selected', 'aria-disabled', 'placeholder'])].map(key => [key, node.getAttribute(key) || ''])),
            })), total: all.length, truncated: all.length > offset + args.limit }
          } else if (!node && !op.startsWith('media.')) result = { ok: false, reason: 'not_found' }
          else if (op === 'credentials.fill') {
            assert.equal(args.credential_id, 'grant'); node.value = args.field === 'account' ? 'fixture-user' : 'fixture-private-password'
            node.setAttribute('data-zerror-private', 'true'); result = { ok: true, filled: true }
          } else if (op === 'document.image') result = { ok: true, image_id: io.imageHash, image: 'data:image/png;base64,' + 'A'.repeat(44) }
          else if (op === 'document.fill') {
            assert.notEqual(node.type, 'password'); assert(!node.hasAttribute('data-zerror-private'))
            node.value = args.text; node.dispatchEvent(new window.Event('input', { bubbles: true })); result = { ok: true, filled: true }
          } else if (op === 'document.value') result = node.type === 'password' || node.hasAttribute('data-zerror-private') ? { ok: false, reason: 'private_input' } : { ok: true, value: node.value || '' }
          else if (op === 'document.compare') result = node.type === 'password' || node.hasAttribute('data-zerror-private') ? { ok: false, reason: 'private_input' } : { ok: true, matches: node.value === args.text }
          else if (op === 'document.click') { node.click(); io.onClick(node); result = { ok: true, dispatched: true } }
          else if (op === 'document.reveal' || op === 'document.scroll' || op === 'document.select') result = { ok: true }
          else if (op === 'media.read') result = { ...state }
          else if (op === 'media.mute') { state.muted = args.muted; result = { ...state } }
          else if (op === 'media.play') { state.paused = false; result = { ...state } }
          else if (op === 'media.wait') { state.ended = true; state.current = 5; state.paused = true; io.onMediaEnd(); result = { ...state, event: 'ended' } }
          else throw new Error('Unexpected host command ' + op)
        }
      }
      receipts.push(plain(result)); return plain(result)
    },
    close: () => window.close(),
  }
  return io
}
export async function execute(tool, args, io, resume) {
  const spec = artifact.tools.find(row => row.name === tool); assert(spec, 'declared tool')
  assert(validate.validate(spec.parameters, args), JSON.stringify(validate.errors))
  const runtime = quickjs.newRuntime()
  runtime.setMemoryLimit(8 * 1024 * 1024); runtime.setMaxStackSize(256 * 1024)
  let deadline = 0, initialized = false
  runtime.setInterruptHandler(() => performance.now() > deadline)
  const context = runtime.newContext()
  const evaluate = (source, initialize = false) => {
    deadline = performance.now() + (initialize && !initialized ? 500 : 100)
    initialized = true
    const result = context.evalCode(source)
    if (result.error) { const error = context.dump(result.error); result.error.dispose(); throw new Error(JSON.stringify(error)) }
    try { return JSON.parse(context.getString(result.value)) } finally { result.value.dispose() }
  }
  try {
    evaluate(artifact.bundle.code + '\n;const task = ZErrorSitePackage.create(' + JSON.stringify({ tool, args, resume }) + '); JSON.stringify(true)', true)
    let receipt = null
    for (let index = 0; index < 512; index++) {
      const step = evaluate('JSON.stringify(task.next(' + JSON.stringify(receipt) + '))')
      if (step.done) {
        assert(validate.validate(spec.result, step.value), JSON.stringify(validate.errors))
        return step.value
      }
      const command = step.value
      assert(spec.commands.includes(command.op), 'undeclared command ' + command.op)
      receipt = await io.execute(command.op, command.args)
    }
    throw new Error('command budget exceeded')
  } finally { context.dispose(); runtime.dispose() }
}

export function framedHost(html, url, children) {
  const root = host(html, url, 'root'), base = root.execute.bind(root)
  const frames = new Map([['root', root], ...children.map(child => [child.id, host(child.html, child.url, child.id)])])
  const live = () => {
    const ids = new Set(['root'])
    for (let depth = 0; depth < 16; depth++) {
      const previous = ids.size
      for (const child of children) if (ids.has(child.parent || 'root') && frames.get(child.parent || 'root').window.document.querySelector(child.selector)) ids.add(child.id)
      if (ids.size === previous) break
    }
    return ids
  }
  root.child = id => frames.get(id)
  root.execute = async (op, args) => {
    if (op === 'document.list') {
      root.events.push({ op, args: plain(args) })
      return { ok: true, documents: [...live()].map(id => frames.get(id).document()) }
    }
    if (op === 'document.frames') {
      root.events.push({ op, args: plain(args) })
      const parent = frames.get(args.document.frameId)
      assert.deepEqual(parent?.document(), args.document, 'stale parent frame')
      const owners = [...parent.window.document.querySelectorAll(args.selector)]
      if (owners.length !== 1 || !['IFRAME','FRAME'].includes(owners[0].tagName)) return { ok: false, reason: 'not_found' }
      const matched = children.filter(child => (child.parent || 'root') === args.document.frameId && parent.window.document.querySelector(child.selector) === owners[0] && live().has(child.id))
      return { ok: true, documents: matched.map(child => frames.get(child.id).document()) }
    }
    const target = args.document && frames.get(args.document.frameId)
    if (target && target !== root) {
      assert(live().has(args.document.frameId), 'orphaned frame cannot execute')
      root.events.push({ op, args: plain(args) })
      return target.execute(op, args)
    }
    return base(op, args)
  }
  const close = root.close
  root.close = () => { for (const [id, frame] of frames) if (id !== 'root') frame.close(); close() }
  return root
}
