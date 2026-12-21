# dsh-github-hot 阶段总结

> 当前阶段：**已开发完成、已安装、宿主 fiber 已激活**；客户端面板需要用户 **重载/重启一次** 才能在右侧栏出现（新建插件时客户端 bundle 只在页面加载时注入）。
> 用户当时已去休息，本轮按「全权处理」执行：调研 → 自研 → 进程内验证 → 安装 → 写文档，未做需要用户确认的破坏性操作。

## 1. 项目做什么

解决上一版 `dsh-github-radar` 不达预期的问题：更贴合「热门项目榜单 + 每项一句话说明」的需求。

| 需求 | 实现 |
|---|---|
| 每日 / 每周 / 每月 榜单，按**新增星** | 抓 `github.com/trending?since=daily/weekly/monthly`，直接用页面给出的「x stars today / this week / this month」排序 |
| 总榜 | GitHub Search API，`stars:>50000` 按总星数排序取 30 |
| 右侧栏面板 | `sidebarRightTabs.register` + 槽位 `sidebar.right.pane.tab`（与 radar 同一套机制） |
| 每项附简要介绍 | 宿主抓 README → Harness `llm`（当前默认模型）写 2–3 句中文 → 缓存 30 天；模型失败退化 README 首段 |

## 2. 现状

| 项 | 值 |
|---|---|
| 代码 | `F:\DSH-Player\dsh-github-hot\`（`index.js` ~760 行 + `client.js` ~520 行） |
| 版本 | 0.1.0 |
| 安装 | `link:F:/DSH-Player/dsh-github-hot`，在 `~/.dsh/profiles/desktop` |
| fiber | `include:dsh-github-hot` → `enabled:true, fiberPhase:active`（2026-12-12 实测） |
| 路由 | `/api/github-hot/{board,intro,health}`，仅回环 |
| 数据目录 | `~/.dsh/github-hot/`（`board-*.json`、`intro-cache.json`） |

## 3. 为什么自研而不是改现成的

调研了两处：

1. **插件市场索引**（`gcore.jsdelivr.net` 镜像，13995 条）：相关候选为 `dsh-github-radar`（已装，仅 Search API 推算星速，无真增量、无 AI 简介）、`@royalsan/dsh-github-trending`（抓 trending + 模型分析，但只有日/周/月三档，无总榜，且为第三方包）、`dsh-github-trending-masonry`（有翻译无 AI）、`dsh-github-digest` / `dsh-github-repo-search`（不是面板）。
2. **GitHub 搜索**：`dsh plugin trending` 共 49 条结果，多为插件市场/工具集合，没有「四档榜单 + 每项 AI 简介」的现成实现。

结论：现成的要么缺总榜、要么缺 AI 简介，改造第三方包还要承担其代码风格与升级风险；本机又已经趟平了 DSH 客户端插件的一堆坑（`exports` 必须声明 `./package.json`、服务要用 `ctx.get`、槽位注册方式），自研成本更低、可控性更高。

## 4. 关键决策

| 决策 | 理由 |
|---|---|
| 日/周/月用 **trending 页面**而不是 Search API 推算 | Search API 没有历史星数，「星/天 = 总数/存在天数」是伪增量；trending 页面直接给出真实窗口增量 |
| 总榜用 Search API | trending 没有全时段榜；Search API 按 stars 排序即可，且能拿到创建时间 |
| 简介走 **Harness llm 服务**（当前默认模型） | 用户明确说「不要担心 token」；比机器翻译自然，且能真正读 README 内容 |
| 简介强力缓存 + 模型失败退化 README 首段 | `raw.githubusercontent.com` 在本机已不可达，只能走 API（匿名 60 次/小时），必须靠缓存摊薄 |
| 路由只允许回环 | 与 radar 一致的只读面板安全基线 |

### 3.1 0.1.1 加固（2026-12-12 15:31）

| 改动 | 原因 |
|---|---|
| 抓 `github.com/trending` 改用**浏览器 UA**，403 也退避重试一次 | 实测 `day` 档偶发 `trending 页面不可用`（临时 403/限流）；换 UA + 重试后三档连续跑通 |
| 直连失败时借 Harness `web` 服务再抓一次（`ctx.get('web').fetch`） | 与本机出口无关的第二条通路，避免单点失败 |
| 模型回复容错：无 JSON 但返回中文段落时直接采用 | 模型偶尔不按 JSON 输出，原来会整条丢弃退化成 README 首段 |
| `apply()` 写 `~/.dsh/github-hot/instance.json`（版本/启动时间/pid/node/token 有无） | 重启后能一眼确认运行的是哪个版本，也是「新代码是否已加载」的可验证凭据 |
| 版本 0.1.0 → 0.1.1 | 便于对账 |

## 5. 验证记录（均为进程内调用真实 handler）

| 项 | 结果 |
|---|---|
| 四档榜单 | day 15 条 / week 18 条 / month 18 条 / top 30 条，`delta` 为真实增量（例：month 首位 `+35721 本月`） |
| 排序口径 | day/week/month 用 GitHub 给出的窗口增量；top 按总星数（568789 / 551306 / 504398） |
| 简介（有模型） | 走 `llm.prepareCall` + `stream`，返回 `source: "ai"`，二次调用 `fromCache: true` |
| 简介（无模型） | 退化 README 首段，`source: "readme"`，实测 build-your-own-x / k9s 均返回正文 |
| 榜单缓存 | 写入 `<dshHome>/github-hot/board-<tab>.json` |
| 语法/加载 | `node --check` 通过；安装后 fiber `active`，无 `[github-hot]` 告警 |
| 0.1.1 复测 | day 15 / week 18 / top 30 全部 200；模型回复三种形态（标准 JSON、纯文本、带 ```json 围栏）都能解析成 `source: "ai"`；`instance.json` 写入 `{"version":"0.1.1","pid":…}` |
| 抓取失败复现 | 15:31 一次 `day` 档 403 → 换浏览器 UA + 重试后连续三次成功；另加了 `web` 服务兜底 |

> 注：GitHub trending 页面当前每页 15 条（文章数实测 = 解析数），不是解析丢条。

### 5.1 0.1.1 第二轮：发现 trending 页顺序并非按增量

实测（2026-12-12 15:36）抓当日 trending 页，增量依次是 `468, 462, 1556, 675, 178, 1279…` —— **GitHub 自己的顺序不是严格按「今日新增星」降序**。原实现照抄页面顺序，等于没按用户要的口径排。

修法：解析后显式 `sort((a,b) => b.delta - a.delta || b.stars - a.stars)`，再截前 30。

复测：`day 首位 delta=1556`、`week 首位 delta=19578`，自检脚本的「按增量降序」两条断言由 FAIL 转 PASS。

### 5.2 自检脚本 `selftest.mjs`

新增并跑通 **19/19**：

```bash
cd F:/DSH-Player/dsh-github-hot && node selftest.mjs
```

覆盖：三个路由注册、日/周/总榜取数与排序口径、简介走模型 + 缓存命中、`instance.json` 落盘、客户端注册（标签类型 + 面板槽位）、客户端在假 React 下渲染四档标签/卡片/增量/星数/简介文本/取简介按钮/空简介/错误态、客户端按增量兜底排序。搜索接口撞限流时该条标 SKIP 而不是 FAIL。

### 5.3 真机验收证据（2026-12-12 15:37，由真实 GUI 产生）

宿主仍是 15:08 启动的进程（未重启），但页面在 15:37 被重载并打开了面板，直接留下了两处真机产物：

| 产物 | 内容 | 说明 |
|---|---|---|
| `~/.dsh/github-hot/board-day.json` | `v=2, tab=day, items=15, fetchedAt=15:37:37` | 面板真的发出了 `/board?tab=day` 请求并成功 |
| `~/.dsh/github-hot/intro-cache.json` | `v=3, entries=10`，其中 **9 条 `source=ai`**、1 条 `source=readme` | **真机模型调用跑通了**：中文简介由当前默认模型生成；1 条失手时退化 README 首段，符合设计 |

样例（缓存里的实际中文）：`Context Mode 是终端里的编码 agent 上下文支持…`、`LangBot 是一个面向即时通讯的开源机器人平台…`。

同时这份 `board-day.json` 也暴露了旧宿主的排序问题：`delta` 依次 `468, 462, 1556, 675, 178…` 并非降序——正是 5.1 节修的 bug。**客户端已加兜底排序**，所以即便宿主还是旧版，面板展示顺序也正确；要彻底让宿主管线也用新逻辑，仍需重启一次。

## 6. 已知边界与风险（重要）

1. **`raw.githubusercontent.com` 在本机不可达**（`fetch failed`），README 只能走 `api.github.com/repos/{repo}/readme`，匿名额度 **60 次/小时**。
   - 影响：首次打开一档要取 10 条简介 ≈ 10 次；连开四档可能把额度用光，卡片会显示「额度用尽 · 稍后重试」。
   - 缓解：简介缓存 30 天；配 `token` 可把额度提到 5000 次/小时（需用户自愿）。
2. **模型调用已真机验证**（见 5.3：9/10 条 `source=ai`）。极端情况下模型超时/额度不足会退化 README 首段，不会空白。
3. 首次打开一档、前 10 条简介需逐条生成（客户端并发 2），大约 5–15 秒陆续出现。
4. 面板只在**页面加载**时注入；新装插件后必须重载页面或重启 DSH Desktop。
5. 与 `dsh-github-radar` 并存时右侧栏会有两个入口（radar 可自行卸载）。

## 7. 待办 / 验收步骤

1. **退出 DSH Desktop 再打开**（本轮又改了宿主代码：模型 token 预算 1800、推理档最低、加了 ready/失败日志）。
2. 右侧栏 → `+` → 「GitHub 热门」→ 切四个档位。
3. 看三件事：① 四档都有数据且日/周/月显示 `+N 今日/本周/本月`；② 前 10 条陆续出现中文简介；③ 若出现「额度用尽」，说明匿名 API 额度耗尽，可配 token 或等一小时。
4. 排查入口：`%APPDATA%\DSH Desktop\logs\host\dsh-*.log` 搜 `github-hot`（ready / 模型失败原因）。

## 8. 运维

```powershell
# 卸载
dsh plugin --profile desktop remove dsh-github-hot
Remove-Item -Recurse -Force "$HOME\.dsh\github-hot"
# 改了宿主代码后：重启 DSH Desktop；只改 client.js：页面重载即可
```
