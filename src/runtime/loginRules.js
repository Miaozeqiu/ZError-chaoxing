// One DOM snapshot per observation keeps warnings, controls and identity in the same document.
const controls = [
  '#phoneMsg,#pwdMsg,#loginTip',
  '#vercode,.geetest_panel,.geetest_slider,.geetest_captcha,.nc-container,iframe[src*="captcha" i],input#needVcode[type=hidden]',
  'input[type=password]:is(#newPwd,#newPassword,#confirmPwd,[name=newPassword],[autocomplete=new-password])',
  'input#phone:is([type=text],[type=tel],[type=email],[type=number],:not([type])),input#pwd[type=password],#loginBtn',
].join(',')
const markers = '#zne_kc_icon,#zne_sy_icon,a[href*="logout" i],a[href*="loginOut" i],iframe#frame_content[src]'
const courseFrame = /^https:\/\/(?:[a-z0-9-]+\.)+chaoxing\.com\/(?:mooc2?-ans\/)?visit\/(?:interaction|courses)\/?$/i
const resetPath = /\/(?:(?:reset|modify|change|update|set|forget|forgot|find)(?:pwd|password)|(?:pwd|password)\/(?:reset|modify|change|update|set|forget|forgot|find))(?:\/|\.|$)/i

export function observation({ origin, path, query, nodes }) {
  const personal = ['https://i.chaoxing.com', 'https://i.mooc.chaoxing.com'].includes(origin)
  const passport = origin === 'https://passport2.chaoxing.com'
  const space = personal && /^\/(?:$|(?:space|base)(?:\/|$))/i.test(path)
  if ((personal || passport) && resetPath.test(path)) return { kind: 'reset' }
  if (!space && !passport) return { kind: 'other' }
  if (!nodes) return { selector: space ? markers + ',' + controls : controls }

  const visible = nodes.filter(node => node.visible)
  const warning = visible.filter(node => /^(phoneMsg|pwdMsg|loginTip)$/.test(node.attributes.id)).map(node => node.text.trim()).join(' ').trim()
  if (/修改密码|重置密码|密码已过期|设置新密码/.test(warning) || visible.some(node =>
    node.tag === 'input' && node.attributes.type.toLowerCase() === 'password' && node.attributes.id !== 'pwd')) return { kind: 'reset' }
  if (/验证码|滑块|安全验证|人机验证/.test(warning) ||
    nodes.some(node => node.attributes.id === 'needVcode' && node.valueIsTrue) ||
    visible.some(({ attributes: attr, tag }) => attr.id === 'vercode' || /(?:^|\s)(?:geetest_(panel|slider|captcha)|nc-container)(?:\s|$)/.test(attr.class) ||
      tag === 'iframe' && /captcha/i.test(attr.src))) return { kind: 'challenge' }
  if (space) {
    if (warning || visible.some(node => /^(phone|pwd|loginBtn)$/.test(node.attributes.id))) return { kind: 'space_loading' }
    const frames = nodes.filter(node => node.tag === 'iframe' && node.attributes.id === 'frame_content')
    const menu = visible.some(({ attributes: attr, tag }) => /^(zne_kc_icon|zne_sy_icon)$/.test(attr.id) || tag === 'a' && /logout|loginout/i.test(attr.href))
    const course = /^\/base\/?$/i.test(path) && frames.length === 1 && frames[0].visible && courseFrame.test(frames[0].attributes.src.split(/[?#]/, 1)[0])
    return { kind: menu || course ? 'space' : 'space_loading' }
  }
  if (!/^\/login\/?$/i.test(path)) return { kind: 'passport' }
  const unique = id => {
    const found = nodes.filter(node => node.attributes.id === id)
    if (found.length === 1 && found[0].visible && !found[0].disabled && found[0].attributes['aria-disabled'] !== 'true') return found[0]
  }
  const phone = unique('phone'), password = unique('pwd')
  const form = phone?.tag === 'input' && password?.attributes.type.toLowerCase() === 'password' && unique('loginBtn')
  const rejection = /(?:账号|帐号|用户名|手机号|密码|学号).*(?:有误|不正确|错误|不匹配|不存在)/.test(warning) ? 'credentials' :
    !warning || /^(?:正在登录|登录中|请稍候|请稍等)/.test(warning) ? '' : 'other'
  return { kind: form ? 'form' : 'loading', populated: phone?.hasValue && password?.hasValue, rejection, modern: query.split('&').includes('newversion=true') }
}
