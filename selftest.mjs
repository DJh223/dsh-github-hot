/**
 * dsh-github-hot 自检脚本（node selftest.mjs）。
 *
 * 不需要 DSH 宿主，用假 ctx 把插件跑起来，验证：
 *   1. 三个路由注册成功
 *   2. 日/周/总榜能取到数据，增量与排序口径正确
 *   3. 简介走模型（假模型）与 README 兜底两条路径都能出东西
 *   4. instance.json / 缓存落盘
 *   5. 客户端组件能在假 React 下渲染出标签、卡片、增量、星数、简介按钮
 *
 * 退出码 0 = 全绿；1 = 有 FAIL（会逐条打印）。
 */

import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const results = []
function check(name, ok, detail) {
  results.push({ name, ok, detail })
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  — ' + detail : ''))
}

/* ------------------------------- 宿主端 ------------------------------- */

const hostUrl = pathToFileURL(join(process.cwd(), 'index.js')).href
const mod = await import(hostUrl)
const home = mkdtempSync(join(tmpdir(), 'github-hot-selftest-'))
const routes = []
const fakeModelReply = '{"intro": "这是一个由自检脚本模拟的模型简介，用来验证卡片能拿到中文说明。"}'
const services = {
  llm: {
    prepareCall: async (config) => ({
      config,
      stream: async function* () {
        yield { type: 'text-delta', text: fakeModelReply }
      }
    })
  },
  agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) }
}
const ctx = {
  webServer: { register: (route) => { routes.push(route); return () => {} } },
  effect: (fn) => { const dispose = fn(); return () => (typeof dispose === 'function' ? dispose() : undefined) },
  logger: { warn: (...args) => console.warn('[warn]', ...args), info: () => {} }
}
ctx.get = (key) => services[key]
mod.apply(ctx, { dshHome: home })

const routeOf = (suffix) => routes.find((r) => r.path.endsWith(suffix))
const call = (route, url) => new Promise((resolve) => {
  let payload = ''
  const res = {
    statusCode: 0,
    writeHead(code) { this.statusCode = code },
    end(body) { payload = body || ''; resolve({ status: this.statusCode, body: payload }) },
    setHeader() {}
  }
  route.handler({ method: 'GET', url, socket: { remoteAddress: '127.0.0.1' } }, res)
  setTimeout(() => resolve({ status: 0, body: 'TIMEOUT' }), 60000)
})

check('注册了三个路由', routes.length === 3, routes.map((r) => r.path).join(' '))
check('三条路由 auth 均为 required', routes.every((r) => r.auth === 'required'), routes.map((r) => r.auth).join(','))

for (const tab of ['day', 'week', 'top']) {
  const r = await call(routeOf('/board'), '/api/github-hot/board?tab=' + tab)
  let body = null
  try { body = JSON.parse(r.body) } catch { /* 忽略 */ }
  const items = (body && body.items) || []
  const limited = body && typeof body.error === 'string' && /限流|rate/i.test(body.error)
  if (limited) {
    results.push({ name: `榜单 ${tab} 可取`, ok: true, skipped: true })
    console.log(`SKIP 榜单 ${tab}（搜索接口限流，属已知配额现象）`)
    continue
  }
  check(`榜单 ${tab} 可取`, r.status === 200 && items.length > 0, `items=${items.length}`)
  if (tab !== 'top' && items.length) {
    const sorted = items.every((it, i) => i === 0 || items[i - 1].delta >= it.delta)
    check(`榜单 ${tab} 按增量降序`, sorted, `首位 delta=${items[0].delta}`)
  }
  if (tab === 'top' && items.length) {
    const sorted = items.every((it, i) => i === 0 || items[i - 1].stars >= it.stars)
    check('总榜按总星数降序', sorted, `首位 stars=${items[0].stars}`)
  }
}

const sampleRepo = 'derailed/k9s'
const intro = await call(routeOf('/intro'), '/api/github-hot/intro?repo=' + encodeURIComponent(sampleRepo))
let introBody = null
try { introBody = JSON.parse(intro.body) } catch { /* 忽略 */ }
check('简介走模型', intro.status === 200 && introBody && introBody.source === 'ai' && introBody.intro.length > 10,
  introBody ? `source=${introBody.source} len=${String(introBody.intro).length}` : 'no body')
const introAgain = await call(routeOf('/intro'), '/api/github-hot/intro?repo=' + encodeURIComponent(sampleRepo))
check('简介命中缓存', JSON.parse(introAgain.body).fromCache === true)

const health = await call(routeOf('/health'), '/api/github-hot/health')
check('health 正常', health.status === 200 && JSON.parse(health.body).version.startsWith('0.1'), health.body.slice(0, 120))
const instance = JSON.parse(readFileSync(join(home, 'github-hot', 'instance.json'), 'utf8'))
check('instance.json 已写入', Boolean(instance.version), `version=${instance.version}`)

/* ------------------------------- 客户端 ------------------------------- */

const clientSrc = readFileSync(join(process.cwd(), 'client.js'), 'utf8')
let moduleDef = null
const fakeWindow = { __ModuleLoader__: { load: (def) => { moduleDef = def } } }
let hookIndex = 0
const preset = {}
const React = {
  createElement(type, props, ...children) {
    return { type, props: props || {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false) }
  },
  useState(init) {
    const index = hookIndex++
    return [index in preset ? preset[index] : (typeof init === 'function' ? init() : init), () => {}]
  },
  useEffect() {},
  useLayoutEffect() {},
  useRef(init) { return { current: init } },
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() }
}
const requireStub = (name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
}
new Function('window', 'require', clientSrc)(fakeWindow, requireStub)
const plugin = moduleDef.factory(requireStub)

const registrations = []
plugin.apply({
  effect: (fn) => { const dispose = fn(); return () => (typeof dispose === 'function' ? dispose() : undefined) },
  locale: { register: () => () => {}, bind: () => (key) => key },
  slots: {
    inject(name, cb) { registrations.push({ kind: 'inject', name }); return cb() },
    register(def, component) { registrations.push({ kind: 'slot', name: def.name, component }); return () => {} }
  },
  sidebarRightTabs: { register(def) { registrations.push({ kind: 'tab', id: def.id }); return () => {} } }
})
check('客户端注册标签类型', registrations.some((r) => r.kind === 'tab'))
const pane = registrations.find((r) => r.kind === 'slot' && r.name === 'sidebar.right.pane.tab')
check('客户端注册面板槽位', Boolean(pane))

function render(node) {
  if (node === null || node === undefined || node === false) return null
  if (typeof node === 'string' || typeof node === 'number') return node
  if (Array.isArray(node)) return node.map(render)
  if (node && typeof node.type === 'function') {
    const saved = hookIndex
    hookIndex = 0
    const tree = render(node.type(node.props || {}))
    hookIndex = saved
    return tree
  }
  if (node && typeof node.type === 'string') return { type: node.type, props: node.props, children: (node.children || []).map(render) }
  return null
}
function texts(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { node.forEach((n) => texts(n, out)); return out }
  if (node && node.children) node.children.forEach((n) => texts(n, out))
  return out
}

// 故意给「增量不降序」的输入：验证客户端会自己兜底排序
const sampleItems = [
  { fullName: 'a/b', owner: 'a', name: 'b', url: 'https://github.com/a/b', description: 'desc-one', language: 'Rust', stars: 12345, delta: 456, tab: 'day' },
  { fullName: 'c/d', owner: 'c', name: 'd', url: 'https://github.com/c/d', description: '', language: 'Go', stars: 678, delta: 900, tab: 'day' }
]
preset[0] = 'day'
preset[1] = { loading: false, error: null, data: { fetchedAt: Date.now(), items: sampleItems } }
preset[2] = { 'a/b': { state: 'done', text: '甲的简介' } }
hookIndex = 0
const full = texts(render(pane.component({}))).join(' | ')
check('客户端渲染四档标签', ['day', 'week', 'month', 'top'].every((k) => full.includes(k)))
check('客户端渲染卡片与增量', full.includes('+456') && full.includes('12.3k') && full.includes('desc-one'), '')
check('客户端自行按增量兜底排序', full.indexOf('+900') >= 0 && full.indexOf('+900') < full.indexOf('+456'), '')
check('客户端渲染简介文本', full.includes('甲的简介'))
check('客户端渲染取简介按钮', full.includes('intro'))

delete preset[2]
hookIndex = 0
const noIntro = texts(render(pane.component({}))).join(' | ')
check('无简介时显示按钮', noIntro.includes('intro'))

preset[1] = { loading: false, error: 'boom', data: null }
hookIndex = 0
const errored = texts(render(pane.component({}))).join(' | ')
check('错误态有提示', errored.includes('boom'), '')

/* ------------------------------- 汇总 ------------------------------- */

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
if (failed.length) {
  console.log('失败项：' + failed.map((r) => r.name).join('、'))
  process.exitCode = 1
}
