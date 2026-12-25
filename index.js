/**
 * dsh-github-hot — 宿主端。
 *
 * 对外提供三个同源路由（只服务本机回环请求）：
 *
 *   GET /api/github-hot/board?tab=day|week|month|top[&refresh=1]
 *   GET /api/github-hot/intro?repo=owner/name[&refresh=1]
 *   GET /api/github-hot/health
 *
 * 数据来源：
 *   · day / week / month：抓 https://github.com/trending?since=…，
 *     排序用 GitHub 自己给出的「今日 / 本周 / 本月新增星」，也就是真增量；
 *   · top：GitHub Search API 按总星数排序（两万星以上），即历史总榜。
 *
 * 项目介绍：抓仓库 README，交给 Harness 的 llm 服务（当前默认模型）
 * 生成 2-3 句中文简介；模型不可用时退化为 README 首段原文。
 * 结果落盘缓存 30 天，失败（没抽到）缓存 6 小时，用户可强制重试。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const name = 'github-hot'
const inject = ['webServer']

const API_BASE = '/api/github-hot'
const VERSION = '0.1.2'
const UA = `dsh-github-hot/${VERSION} (dsh web plugin; read-only discovery)`

/** 可选：来自 config.token / 环境变量的 GitHub token（只用于抬高 API 速率上限）。 */
let authToken = ''
/** raw.githubusercontent 一旦网络层失败，10 分钟内直接跳过它，省掉每个仓库 7 次超时。 */
let rawBlockedUntil = 0

const BOARD_VERSION = 2
const BOARD_TTL_MS = 30 * 60 * 1000
const TOP_LIMIT = 30
const RESULT_LIMIT = 30
const TOP_QUERY = 'stars:>50000'
const FETCH_TIMEOUT_MS = 12000

const INTRO_VERSION = 3
const INTRO_TTL_MS = 30 * 24 * 60 * 60 * 1000
const INTRO_MISS_TTL_MS = 6 * 60 * 60 * 1000
const README_MAX_CHARS = 7000
const README_MAX_BYTES = 220 * 1024
const INTRO_MAX_CHARS = 260
const INTRO_MODEL_TIMEOUT_MS = 90000
const INTRO_CONCURRENCY = 2
const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/
const BADGE_NOISE_RE = /(shields\.io|badgen\.net|codecov|travis-ci|circleci|appveyor)/i

const README_CANDIDATES = [
  'README.md',
  'readme.md',
  'README.markdown',
  'README.rst',
  'README',
  'Readme.md',
  'docs/README.md'
]

const TABS = {
  day: { since: 'daily', label: '今日' },
  week: { since: 'weekly', label: '本周' },
  month: { since: 'monthly', label: '本月' },
  top: { since: null, label: '总榜' }
}

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

function writeJson(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text)
  })
  res.end(text)
}

function isLoopback(req) {
  const raw = req.socket?.remoteAddress || ''
  const plain = String(raw).startsWith('::ffff:') ? String(raw).slice(7) : String(raw)
  return plain === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(plain)
}

function cacheDirFor(dshHome) {
  return join(dshHome, 'github-hot')
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return undefined
  }
}

async function writeJsonFile(file, payload) {
  try {
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, JSON.stringify(payload), 'utf8')
  } catch {
    /* 缓存写失败不影响返回 */
  }
}

function daysAgo(days) {
  const at = new Date(Date.now() - days * 86400000)
  return at.toISOString().slice(0, 10)
}

function isSafeRepo(repo) {
  if (typeof repo !== 'string' || !REPO_NAME_RE.test(repo)) return false
  return repo.split('/').every((part) => part !== '.' && part !== '..')
}

const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

async function fetchOnce(url, accept, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const ua = /^https:\/\/github\.com\//.test(url) ? BROWSER_UA : UA
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'user-agent': ua,
        accept: accept || 'text/html,application/json;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.8',
        ...(authToken && /^https:\/\/api\.github\.com\//.test(url) ? { authorization: `Bearer ${authToken}` } : {})
      }
    })
    const text = await response.text()
    return { status: response.status, text }
  } catch {
    return { status: 0, text: null }
  } finally {
    clearTimeout(timer)
  }
}

/** 429 / 5xx / 网络错误退避重试一次；404 / 403 直接放弃。 */
async function fetchDetailed(url, accept, timeoutMs = FETCH_TIMEOUT_MS) {
  const first = await fetchOnce(url, accept, timeoutMs)
  if (first.status >= 200 && first.status < 300 && first.text) return first
  if (first.status === 404) return first
  await new Promise((resolve) => setTimeout(resolve, 900))
  const second = await fetchOnce(url, accept, timeoutMs)
  if (second.status >= 200 && second.status < 300 && second.text) return second
  return first.status === 0 || second.status === 0 ? second : second
}

async function fetchText(url, accept, timeoutMs = FETCH_TIMEOUT_MS) {
  const result = await fetchDetailed(url, accept, timeoutMs)
  return result.status >= 200 && result.status < 300 && result.text ? result.text : null
}

/** 直连失败时借 Harness 的 web 服务再试一次（它对 github.com 有自己的出口）。 */
async function fetchViaWebService(ctx, url) {
  const web = safeService(ctx, 'web')
  if (!web || typeof web.fetch !== 'function') return null
  try {
    const result = await web.fetch({ url })
    const body = result && result.body
    const text = typeof body === 'string' ? body : String((body && body.content) ?? '')
    return text && text.length > 200 ? text : null
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* trending 抓取与解析                                                  */
/* ------------------------------------------------------------------ */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

function decodeEntities(input) {
  return String(input ?? '').replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body) => {
    if (body.charAt(0) === '#') {
      const hex = body.charAt(1) === 'x' || body.charAt(1) === 'X'
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    const named = ENTITIES[body.toLowerCase()]
    return named === undefined ? match : named
  })
}

function cleanText(input) {
  return decodeEntities(
    String(input ?? '')
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim()
}

function parseCount(input) {
  if (!input) return 0
  const raw = String(input).replace(/[, _]/g, '').trim()
  const match = /^([0-9]*\.?[0-9]+)([kKmM]?)$/.exec(raw)
  if (!match) return 0
  const base = Number.parseFloat(match[1])
  if (!Number.isFinite(base)) return 0
  const suffix = match[2].toLowerCase()
  if (suffix === 'k') return Math.round(base * 1000)
  if (suffix === 'm') return Math.round(base * 1000000)
  return Math.round(base)
}

const ARTICLE_RE = /<article\b[^>]*class="[^"]*\bBox-row\b[^"]*"[^>]*>/g
const REPO_LINK_RE = /href="\/([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9][A-Za-z0-9._-]*)"/g
const SKIP_OWNERS = new Set(['login', 'signup', 'topics', 'orgs', 'sponsors', 'settings', 'explore', 'collections', 'trending', 'marketplace', 'features', 'pricing'])

function repoOf(chunk) {
  const h2 = chunk.search(/<h2\b/i)
  const scope = h2 >= 0 ? chunk.slice(h2) : chunk
  REPO_LINK_RE.lastIndex = 0
  let match = REPO_LINK_RE.exec(scope)
  while (match) {
    const owner = match[1]
    const repo = match[2]
    if (!SKIP_OWNERS.has(owner.toLowerCase()) && repo !== 'stargazers' && repo !== 'forks' && repo !== 'issues') {
      return { owner, repo }
    }
    match = REPO_LINK_RE.exec(scope)
  }
  return null
}

function descriptionOf(chunk) {
  const afterHeading = chunk.search(/<\/h2>/i)
  const scope = afterHeading >= 0 ? chunk.slice(afterHeading + 5) : chunk
  const start = scope.search(/<p\b/i)
  if (start < 0) return ''
  const end = scope.indexOf('</p>', start)
  if (end < 0) return ''
  const text = cleanText(scope.slice(start, end))
  return text.length > 500 ? text.slice(0, 497) + '…' : text
}

function languageOf(chunk) {
  const span = /<span[^>]*itemprop="programmingLanguage"[^>]*>([\s\S]*?)<\/span>/i.exec(chunk)
  const language = span ? cleanText(span[1]) : ''
  const color = /class="repo-language-color"[^>]*style="[^"]*background-color:\s*(#[0-9a-fA-F]{3,8})/i.exec(chunk)
  return {
    language: language || null,
    languageColor: color ? color[1] : null
  }
}

function countOf(chunk, suffix) {
  const re = new RegExp(`href="\\/[^"]*\\/${suffix}"[^>]*>([\\s\\S]*?)<\\/a>`, 'i')
  const match = re.exec(chunk)
  return match ? parseCount(cleanText(match[1])) : 0
}

/** 「1,234 stars today / this week / this month」里的增量数字。 */
function deltaOf(chunk) {
  const match = /([0-9][0-9,.]*)\s+stars?\s+(today|this week|this month)/i.exec(chunk)
  return match ? parseCount(match[1]) : 0
}

function parseTrending(html, tab) {
  const source = String(html ?? '')
  const starts = []
  ARTICLE_RE.lastIndex = 0
  let match = ARTICLE_RE.exec(source)
  while (match) {
    starts.push(match.index + match[0].length)
    match = ARTICLE_RE.exec(source)
  }
  if (!starts.length) return []
  const items = []
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index]
    const end = index + 1 < starts.length ? starts[index + 1] : source.length
    const chunk = source.slice(start, end)
    const repo = repoOf(chunk)
    if (!repo) continue
    const { language, languageColor } = languageOf(chunk)
    const fullName = `${repo.owner}/${repo.repo}`
    items.push({
      fullName,
      owner: repo.owner,
      name: repo.repo,
      url: `https://github.com/${fullName}`,
      description: descriptionOf(chunk) || '',
      language,
      languageColor,
      stars: countOf(chunk, 'stargazers'),
      forks: countOf(chunk, 'forks'),
      delta: deltaOf(chunk),
      tab
    })
  }
  return items
}

function trendingUrl(tab) {
  const since = TABS[tab]?.since
  return `https://github.com/trending?since=${since ?? 'daily'}`
}

/* ------------------------------------------------------------------ */
/* 总榜：GitHub Search API                                              */
/* ------------------------------------------------------------------ */

function topUrl() {
  const url = new URL('https://api.github.com/search/repositories')
  url.searchParams.set('q', TOP_QUERY)
  url.searchParams.set('sort', 'stars')
  url.searchParams.set('order', 'desc')
  url.searchParams.set('per_page', String(TOP_LIMIT))
  return url.href
}

function normalizeTopItem(item) {
  return {
    fullName: item.full_name,
    owner: item.owner ? item.owner.login : '',
    name: item.name,
    url: item.html_url,
    description: item.description || '',
    language: item.language || null,
    languageColor: null,
    stars: item.stargazers_count || 0,
    forks: item.forks_count || 0,
    delta: 0,
    created: item.created_at || '',
    tab: 'top'
  }
}

/* ------------------------------------------------------------------ */
/* README 抓取 + 首段兜底                                               */
/* ------------------------------------------------------------------ */

function shortenText(text, maxLength) {
  const value = String(text ?? '').trim()
  if (value.length <= maxLength) return value
  const cut = value.slice(0, maxLength)
  const at = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'))
  if (at >= maxLength * 0.5) return cut.slice(0, at + 1).trim()
  return cut.trimEnd() + '…'
}

function cleanBlock(raw) {
  return String(raw ?? '')
    .replace(/\[!\[[\s\S]*?\)\]\([^)]*\)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<img\b[^>]*>/gi, ' ')
    .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function firstParagraphOf(markdown) {
  if (typeof markdown !== 'string') return null
  let source = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  source = source.replace(/```[\s\S]*?```/g, '\n').replace(/~~~[\s\S]*?~~~/g, '\n').replace(/<!--[\s\S]*?-->/g, ' ')
  const candidates = []
  for (const block of source.split(/\n\s*\n/)) {
    const raw = block.trim()
    if (!raw) continue
    if (/^#{1,6}\s/.test(raw)) continue
    if (/^[-*+|>]/.test(raw) || /^\d+[.)]\s/.test(raw)) continue
    if (/^-{3,}$/.test(raw)) continue
    const text = cleanBlock(raw)
    if (!text) continue
    if (BADGE_NOISE_RE.test(text) && text.length < 160) continue
    if (!/[A-Za-z\u4e00-\u9fff]/.test(text)) continue
    candidates.push(text)
    if (text.length >= 40) return shortenText(text, 600)
  }
  const joined = candidates.join(' ').trim()
  return joined.length >= 30 ? shortenText(joined, 600) : null
}

function looksLikeReadme(text) {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  if (trimmed.length < 40) return false
  if (trimmed.startsWith('{"name"') || trimmed.startsWith('<!DOCTYPE') || trimmed.startsWith('<html')) return false
  return /[A-Za-z一-鿿]/.test(trimmed)
}

/** API /readme 在没带 raw accept 时返回 JSON（content 为 base64），这里统一解出来。 */
function decodeReadmePayload(text) {
  const raw = String(text ?? '').trim()
  if (!raw.startsWith('{')) return raw
  try {
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed.content === 'string') {
      return Buffer.from(parsed.content, parsed.encoding === 'base64' ? 'base64' : 'utf8').toString('utf8')
    }
  } catch {
    /* 不是 JSON，原样返回 */
  }
  return ''
}

/**
 * 取 README：先试 raw（不限速，但本机可能连不上），再走 API /readme（60 次/小时的匿名额度）。
 * 返回 { text } 或 { rateLimited: true } 或 { text: null }。
 */
async function fetchReadme(repo) {
  const [owner, repository] = String(repo).split('/')
  const base = `${encodeURIComponent(owner)}/${encodeURIComponent(repository)}`

  if (Date.now() >= rawBlockedUntil) {
    let rawFailedHard = false
    for (const candidate of README_CANDIDATES) {
      const path = candidate.split('/').map(encodeURIComponent).join('/')
      const result = await fetchDetailed(`https://raw.githubusercontent.com/${base}/HEAD/${path}`, 'text/plain', 7000)
      if (result.status >= 200 && result.status < 300 && looksLikeReadme(result.text)) {
        return { text: result.text.slice(0, README_MAX_BYTES) }
      }
      if (result.status === 0) {
        rawFailedHard = true
        break
      }
    }
    if (rawFailedHard) rawBlockedUntil = Date.now() + 10 * 60 * 1000
  }

  const api = await fetchDetailed(`https://api.github.com/repos/${base}/readme`, 'application/vnd.github.raw', 9000)
  if (api.status === 403 || api.status === 429) return { rateLimited: true }
  if (api.status >= 200 && api.status < 300 && api.text) {
    const text = decodeReadmePayload(api.text)
    if (looksLikeReadme(text)) return { text: text.slice(0, README_MAX_BYTES) }
  }
  return { text: null }
}

/* ------------------------------------------------------------------ */
/* 简介：模型撰写，失败退化 README 首段                                 */
/* ------------------------------------------------------------------ */

function safeService(ctx, key) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') return ctx.get(key)
  } catch {
    /* 服务不可用就当没有 */
  }
  return undefined
}

function introSystemPrompt() {
  return [
    '你在给一个 GitHub 热门项目面板写卡片简介。',
    '只输出一个 JSON 对象，键为 intro，值为字符串，不要任何别的文字。',
    '用简体中文写 2-3 句、总共 60-140 字：说清这个项目是什么、核心能力是什么、适合谁用。',
    '只依据给的 README 片段和仓库信息，不要编造功能、不要提 star 数、不要写安装步骤、不要营销腔。',
    '如果 README 信息太少，就写一句保守但准确的概括。'
  ].join('\n')
}

function introUserPrompt(input) {
  return [
    `仓库：${input.fullName}`,
    `GitHub 一句话描述：${input.description || '（无）'}`,
    `主语言：${input.language || '（未知）'}`,
    `README 片段：`,
    '"""',
    String(input.readme || '').slice(0, README_MAX_CHARS),
    '"""'
  ].join('\n')
}

function parseModelIntro(text) {
  if (typeof text !== 'string' || !text.trim()) return null
  const raw = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim()
  let data = null
  try {
    data = JSON.parse(raw)
  } catch {
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        data = JSON.parse(raw.slice(start, end + 1))
      } catch {
        data = null
      }
    }
  }
  const cjk = /[一-鿿]/
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    // 没有 JSON：模型可能直接回了一段口播文字，够长且是中文就直接用
    const plain = raw.replace(/^["'“”]+|["'“”]+$/g, '').replace(/\s+/g, ' ').trim()
    if (plain.length >= 20 && plain.length <= 320 && cjk.test(plain)) return shortenText(plain, INTRO_MAX_CHARS)
    return null
  }
  const intro = typeof data.intro === 'string' ? data.intro.replace(/\s+/g, ' ').trim() : ''
  if (intro.length < 20) return null
  return shortenText(intro, INTRO_MAX_CHARS)
}

/** 用 Harness 的 llm 服务跑一次生成；任何失败返回 null。 */
async function modelIntro(ctx, input) {
  const llm = safeService(ctx, 'llm')
  const selectionOwner = safeService(ctx, 'agentDefaultModel')
  if (!llm || typeof llm.prepareCall !== 'function') return null
  let route = null
  try {
    if (selectionOwner && typeof selectionOwner.currentSelection === 'function') {
      const selection = selectionOwner.currentSelection()
      if (selection && selection.provider && selection.model) {
        route = { provider: selection.provider, model: selection.model }
      }
    }
  } catch {
    route = null
  }
  if (!route) return null

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), INTRO_MODEL_TIMEOUT_MS)
  try {
    const call = await llm.prepareCall({ ...route, maxTokens: 1800 }, controller.signal, (controls, model) => ({
      ...controls,
      temperature: 0.2,
      // 推理模型只给最低档：简介不需要长思考，省时间也省 token
      ...(model && model.reasoning && Array.isArray(model.reasoning.efforts) && model.reasoning.efforts.length
        ? { reasoningEffort: model.reasoning.efforts[0].id }
        : {})
    }))
    const options = {
      ...call.config,
      messages: [{ role: 'user', content: [{ type: 'text', text: introUserPrompt(input) }] }],
      system: introSystemPrompt(),
      signal: controller.signal
    }
    let text = ''
    for await (const chunk of call.stream(options)) {
      if (controller.signal.aborted) break
      if (chunk && chunk.type === 'text-delta') text += chunk.text
    }
    const parsed = parseModelIntro(text)
    if (!parsed) {
      try {
        ctx.logger?.warn?.(`[github-hot] 模型返回无法解析（${String(text).slice(0, 120)}）`)
      } catch {
        /* ignore */
      }
    }
    return parsed
  } catch (error) {
    try {
      ctx.logger?.warn?.(`[github-hot] 模型调用失败: ${error instanceof Error ? error.message : String(error)}`)
    } catch {
      /* ignore */
    }
    return null
  } finally {
    clearTimeout(timer)
  }
}

/* ------------------------------------------------------------------ */
/* 路由                                                                */
/* ------------------------------------------------------------------ */

function makeRoutes(deps) {
  const { dshHome, logError, ctx } = deps
  const dir = cacheDirFor(dshHome)
  const boardMemory = new Map()

  /* ---- 榜单 ---- */
  async function loadBoard(tab, force) {
    const file = join(dir, `board-${tab}.json`)
    const memory = boardMemory.get(tab)
    if (!force && memory && Date.now() - memory.fetchedAt < BOARD_TTL_MS) {
      return { ...memory, fromCache: false }
    }
    const disk = await readJson(file)
    if (!force && disk && disk.v === BOARD_VERSION && Date.now() - disk.fetchedAt < BOARD_TTL_MS) {
      boardMemory.set(tab, disk)
      return { ...disk, fromCache: true }
    }
    try {
      let items = []
      if (tab === 'top') {
        // 匿名 Search API 只有 10 次/分钟，撞上了就退避重试两轮，再不行借 web 服务
        let text = null
        for (let attempt = 0; attempt < 3 && !text; attempt += 1) {
          text = await fetchText(topUrl())
          if (!text) await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)))
        }
        if (!text) text = await fetchViaWebService(ctx, topUrl())
        if (!text) throw new Error('搜索接口限流或不可用')
        const body = JSON.parse(text)
        if (body && body.message && !body.items) throw new Error('GitHub API: ' + body.message)
        items = (body.items || []).map(normalizeTopItem).slice(0, RESULT_LIMIT)
      } else {
        const target = trendingUrl(tab)
        let html = await fetchText(target)
        if (!html) html = await fetchViaWebService(ctx, target)
        if (!html) throw new Error('trending 页面不可用')
        // GitHub 的 trending 页顺序并非严格按增量，这里按「本窗口新增星」重排
        items = parseTrending(html, tab)
          .sort((a, b) => b.delta - a.delta || b.stars - a.stars)
          .slice(0, RESULT_LIMIT)
        if (!items.length) throw new Error('trending 页面结构变了，解析到 0 条')
      }
      if (!items.length) throw new Error('没有拿到任何仓库')
      const payload = {
        v: BOARD_VERSION,
        tab,
        fetchedAt: Date.now(),
        label: TABS[tab].label,
        items
      }
      boardMemory.set(tab, payload)
      await writeJsonFile(file, payload)
      return { ...payload, fromCache: false }
    } catch (error) {
      logError(`${tab} 榜单抓取失败: ${error instanceof Error ? error.message : String(error)}`)
      if (disk && disk.v === BOARD_VERSION) return { ...disk, fromCache: true, stale: true }
      throw error
    }
  }

  /* ---- 简介 ---- */
  const introFile = join(dir, 'intro-cache.json')
  let introEntries = null
  let introLoading = null
  let introChain = Promise.resolve()
  let introActive = 0
  const introWaiters = []
  const introInflight = new Map()

  async function introLoad() {
    if (introEntries) return introEntries
    if (!introLoading) {
      introLoading = (async () => {
        const raw = await readJson(introFile)
        introEntries = raw && raw.v === INTRO_VERSION && raw.entries && typeof raw.entries === 'object' ? raw.entries : {}
        introLoading = null
        return introEntries
      })()
    }
    return introLoading
  }

  function introPersist() {
    const snapshot = { v: INTRO_VERSION, updatedAt: Date.now(), entries: introEntries }
    introChain = introChain.then(() => writeJsonFile(introFile, snapshot))
    return introChain
  }

  async function introGet(repo) {
    const map = await introLoad()
    const hit = map[repo]
    if (!hit || typeof hit.at !== 'number') return null
    const ttl = hit.miss ? INTRO_MISS_TTL_MS : INTRO_TTL_MS
    if (Date.now() - hit.at > ttl) return null
    return hit
  }

  async function introPut(repo, value) {
    const map = await introLoad()
    map[repo] = { ...value, at: Date.now() }
    const keys = Object.keys(map)
    if (keys.length > 800) {
      keys.sort((a, b) => (map[a].at || 0) - (map[b].at || 0)).slice(0, keys.length - 800).forEach((old) => delete map[old])
    }
    await introPersist()
  }

  async function acquire() {
    while (introActive >= INTRO_CONCURRENCY) {
      await new Promise((resolve) => introWaiters.push(resolve))
    }
    introActive += 1
  }

  function release() {
    introActive = Math.max(0, introActive - 1)
    const next = introWaiters.shift()
    if (next) next()
  }

  async function buildIntro(repo) {
    const fetched = await fetchReadme(repo)
    if (fetched.rateLimited) {
      // 额度用尽不写 miss 缓存，等额度恢复后还能自动补上
      return { intro: null, source: 'rate-limited', rateLimited: true }
    }
    const readme = fetched.text
    if (!readme) {
      await introPut(repo, { intro: null, source: 'none', miss: true })
      return { intro: null, source: 'none' }
    }
    const guess = {
      fullName: repo,
      description: '',
      language: '',
      readme
    }
    const byModel = await modelIntro(ctx, guess)
    if (byModel) {
      await introPut(repo, { intro: byModel, source: 'ai' })
      return { intro: byModel, source: 'ai' }
    }
    const paragraph = firstParagraphOf(readme)
    if (paragraph) {
      await introPut(repo, { intro: paragraph, source: 'readme' })
      return { intro: paragraph, source: 'readme' }
    }
    await introPut(repo, { intro: null, source: 'none', miss: true })
    return { intro: null, source: 'none' }
  }

  async function loadIntro(repo, force) {
    if (!force) {
      const cached = await introGet(repo)
      if (cached) return { intro: cached.intro || null, source: cached.source || 'cache', fromCache: true }
    }
    const running = introInflight.get(repo)
    if (running) return running
    const task = (async () => {
      await acquire()
      try {
        return await buildIntro(repo)
      } finally {
        release()
      }
    })().finally(() => introInflight.delete(repo))
    introInflight.set(repo, task)
    return task
  }

  return [
    {
      kind: 'exact',
      auth: 'required',
      path: `${API_BASE}/board`,
      handler: async (req, res) => {
        if (!isLoopback(req)) return writeJson(res, 403, { error: 'loopback only' })
        if (req.method !== 'GET') return writeJson(res, 405, { error: 'method not allowed' })
        const url = new URL(req.url ?? '/', 'http://x')
        const tab = url.searchParams.get('tab') || 'day'
        if (!Object.prototype.hasOwnProperty.call(TABS, tab)) {
          return writeJson(res, 400, { error: 'tab 必须是 day|week|month|top' })
        }
        try {
          const payload = await loadBoard(tab, url.searchParams.get('refresh') === '1')
          writeJson(res, 200, payload)
        } catch (error) {
          writeJson(res, 502, { error: '榜单不可用: ' + (error instanceof Error ? error.message : String(error)) })
        }
      }
    },
    {
      kind: 'exact',
      auth: 'required',
      path: `${API_BASE}/intro`,
      handler: async (req, res) => {
        if (!isLoopback(req)) return writeJson(res, 403, { error: 'loopback only' })
        if (req.method !== 'GET') return writeJson(res, 405, { error: 'method not allowed' })
        const url = new URL(req.url ?? '/', 'http://x')
        const repo = (url.searchParams.get('repo') || '').trim()
        if (!isSafeRepo(repo)) return writeJson(res, 400, { error: 'repo 必须是 owner/name' })
        try {
          const result = await loadIntro(repo, url.searchParams.get('refresh') === '1')
          writeJson(res, 200, { repo, ...result })
        } catch (error) {
          logError(`intro 失败 ${repo}: ${error instanceof Error ? error.message : String(error)}`)
          writeJson(res, 200, { repo, intro: null, source: 'error' })
        }
      }
    },
    {
      kind: 'exact',
      auth: 'required',
      path: `${API_BASE}/health`,
      handler: async (req, res) => {
        if (!isLoopback(req)) return writeJson(res, 403, { error: 'loopback only' })
        const map = await introLoad()
        writeJson(res, 200, {
          ok: true,
          tabs: Object.keys(TABS),
          introEntries: Object.keys(map).length,
          model: Boolean(safeService(ctx, 'llm')),
          dataDir: dir,
          version: VERSION
        })
      }
    }
  ]
}

function apply(ctx, config) {
  const logError = (message) => {
    try {
      ctx.logger?.warn?.('[github-hot] ' + message)
    } catch {
      console.warn('[github-hot]', message)
    }
  }
  authToken = String((config && config.token) || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim()
  const dshHome = (config && config.dshHome) || process.env.DSH_HOME || join(homedir(), '.dsh')
  const routes = makeRoutes({ dshHome, logError, ctx })
  try {
    ctx.logger?.info?.(`[github-hot] ready (data=${dshHome}, token=${authToken ? 'yes' : 'no'})`)
  } catch {
    /* 日志失败不影响功能 */
  }
  // 落一份实例信息：重启后可以直接确认运行的是哪个版本（也方便我远程核对）
  void writeJsonFile(join(cacheDirFor(dshHome), 'instance.json'), {
    version: VERSION,
    startedAt: new Date().toISOString(),
    pid: process.pid,
    node: process.versions.node,
    token: Boolean(authToken)
  })
  ctx.effect(() => {
    const disposers = routes.map((route) => ctx.webServer.register(route))
    return () => {
      for (const dispose of disposers) dispose()
    }
  }, 'github-hot: routes')
}

export { apply, inject, name }
