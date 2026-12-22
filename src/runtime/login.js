import { call, query, pause, urlParts, sameDocument, result, loadDelays, DocumentChanged } from './host.js'
import { login } from './rules.js'

const pending = () => result('pending', '登录状态待核对。用 browser_get_page 查看当前标签的账号和退出入口等证据，不要重复填写或提交。', { loggedIn: false })
const stale = () => result('stale', '登录表单已变化，请重新核对当前页面，不要重复提交。', { loggedIn: false })
const rejected = () => result('login_rejected', '网站返回登录错误，请核对网页提示。', { loggedIn: false })
const ready = state => state.kind === 'form' && (!login.modern || state.modern)
function terminal(state) {
  if (state.kind === 'space') return result('logged_in', '已核对站点的登录标记。', { loggedIn: true })
  if (state.kind === 'reset') return result('password_reset', '网站要求修改密码，请在网页完成。', { loggedIn: false })
  if (state.kind === 'challenge') return result('verification_required', '网站要求人工验证，请在网页处理。', { loggedIn: false })
  if (state.rejection === 'other') return rejected()
}

function* observe() {
  try {
    const document = (yield* call('document.list')).documents?.[0]
    if (!document) return { kind: 'changing' }
    const location = urlParts(document.url)
    let state = login.observe(location)
    if (state.selector) {
      const snapshot = yield* query(document, state.selector)
      if (snapshot.truncated) return { kind: 'changing' }
      state = login.observe({ ...location, nodes: snapshot.nodes })
    }
    return { ...state, document, host: location.host }
  } catch (error) {
    if (!(error instanceof DocumentChanged) && error.message !== 'document_changed') throw error
    return { kind: 'changing' }
  }
}
function* fill(state, replaceRejected) {
  const grant = yield* call('credentials.request', { document: state.document, ...(replaceRejected ? { replaceRejected: true } : {}) })
  if (!grant.credential_id) throw new Error('凭据表单未完成')
  for (const field of ['account', 'password']) {
    yield* call('credentials.fill', { document: state.document, selector: login[field], credential_id: grant.credential_id, field })
  }
}

// Landing pages may traverse SSO, replace the main document, or hydrate their menu late.
// After submit (or when opened in personal space), polling must never navigate or submit.
function* confirm(submitted) {
  for (const delay of loadDelays.slice(1, 10)) {
    yield* pause(delay)
    const current = yield* observe()
    const outcome = terminal(current)
    if (outcome) return outcome
    if (current.rejection === 'credentials') {
      if (!submitted || !sameDocument(current.document, submitted) || !ready(current)) return rejected()
      if (delay < 800) continue
      yield* fill(current, true)
      return result('credentials_replaced', '已安全更换凭据，请再次调用登录工具核对并提交。', { loggedIn: false })
    }
  }
  return pending()
}

export function* loginFlow(args) {
  if (Boolean(args.captcha_id) !== Boolean(args.captcha_code)) return result('invalid_captcha', 'captcha_id 与 captcha_code 必须一起提供。', { loggedIn: false })
  if (args.captcha_code && !/^[a-z\d]{5}$/i.test(args.captcha_code)) return result('invalid_captcha', '验证码应为五位字母或数字。', { loggedIn: false })
  let state = yield* observe()
  const initial = terminal(state)
  if (initial) return initial
  if (state.kind === 'space_loading' || state.kind === 'changing') return yield* confirm()
  // Chaoxing currently exposes an interactive challenge, never an image-bound grant.
  if (args.captcha_code) return result('stale', '验证码或文档已更新，请在当前页面核对。', { loggedIn: false })
  if (state.host !== login.formHost || login.modern && !state.modern) {
    yield* call('document.navigate', { document: state.document, url: login.entry })
  }
  for (const delay of loadDelays.slice(1, 9)) {
    if (ready(state)) break
    yield* pause(delay)
    state = yield* observe()
    const outcome = terminal(state)
    if (outcome) return outcome
    if (state.kind === 'space_loading') return yield* confirm()
  }
  if (!ready(state)) return pending()
  yield* fill(state, args.replace_credentials === true || state.rejection === 'credentials')
  const filled = yield* observe()
  const outcome = terminal(filled)
  if (outcome) return outcome
  if (filled.kind === 'changing' || filled.kind === 'space_loading') return yield* confirm()
  if (!sameDocument(filled.document, state.document) || !ready(filled) || !filled.populated) return stale()
  if (filled.rejection && !state.rejection) return rejected()

  // The last snapshot verified a single enabled submit control in the document we filled.
  const click = yield { op: 'document.click', args: { document: filled.document, selector: login.submit } }
  if (click?.dispatched === false) return stale()
  if (!click?.ok && click?.reason !== 'document_changed') throw new Error(click?.error || click?.reason || '登录提交失败')
  return yield* confirm(filled.document)
}
