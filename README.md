# dsh-github-hot

DeepSeek Harness（DSH）右侧栏的 GitHub 热门面板：**今日 / 本周 / 本月**按「新增星」排序，**总榜**按仓库总星数排序；每张卡片可附一段 **AI 生成的中文简介**。

## 功能

- **四个榜单标签**：今日、本周、本月、总榜。
  - 今日 / 本周 / 本月：抓取 `https://github.com/trending?since=daily|weekly|monthly`，使用页面给出的「x stars today / this week / this month」作为新增星，按新增星降序（同增量按总星数）排序。
  - 总榜：GitHub Search API，查询 `stars:>50000` 并按总星数降序，取前 30。
- **AI 简介**：抓取仓库 README，交给 Harness 的 `llm` 服务（当前默认模型）生成 2–3 句中文简介；卡片默认自动请求前 10 条，也可手动为单条生成/重新生成。
- **缓存与兜底**：
  - 榜单缓存 30 分钟（内存 + 落盘），支持强制刷新。
  - 简介缓存 30 天；未生成成功的条目缓存 6 小时后自动重试。
  - 模型不可用、未配置默认模型或调用失败时，简介退化为 README 首段原文（`source: "readme"`），不会留空。
  - GitHub API 限流时卡片会给出「额度用尽 · 稍后重试」提示。

## 安装

需要 **DSH ≥ 0.2.3**（`package.json` 的 `engines.dsh` 为 `>=0.2.3`；更低版本会因不满足引擎范围被拒绝加载）。

```bash
dsh plugin add github:DJh223/dsh-github-hot
```

安装后重载页面或重启 DSH 使客户端面板注入生效；右侧栏点 `+`，选择「GitHub 热门」即可打开面板。命令默认作用于当前 profile，需要指定 profile 时按 `dsh plugin --help` 中的 profile 选项附加。

## 配置（可选）

```yaml
- id: dsh-github-hot
  name: dsh-github-hot
  config:
    token: ''      # 可选：GitHub token，仅用于抬高 api.github.com 的速率上限
```

- `token` 不填也能用；也可通过环境变量 `GITHUB_TOKEN` 或 `GH_TOKEN` 提供。
- token 只会随发往 `api.github.com` 的请求发送；匿名访问 GitHub API 的额度为 60 次/小时，配置后为 5000 次/小时。
- 数据目录默认为 `~/.dsh/github-hot/`（可用 `DSH_HOME` 改变 `.dsh` 根目录）。

## 路由

三条路由都声明 `auth: 'required'`：由 DSH 宿主统一做登录/会话准入（`webserver/authorize`，仅已登录的 DSH Web GUI 会话可访问），未通过时由宿主直接返回 401/403/503，请求不会进入 handler。插件侧另外保留基于 socket 的回环校验（仅接受本机回环地址）作为纵深防御。

- `GET /api/github-hot/board?tab=day|week|month|top[&refresh=1]`
- `GET /api/github-hot/intro?repo=owner/name[&refresh=1]`
- `GET /api/github-hot/health`

## 数据目录

`~/.dsh/github-hot/`

| 文件 | 内容 |
|---|---|
| `board-<tab>.json` | 榜单缓存，TTL 30 分钟 |
| `intro-cache.json` | 简介缓存，TTL 30 天（失败条目 6 小时） |
| `instance.json` | 启动实例信息（版本、启动时间、pid、token 是否启用） |

## 网络行为与隐私

- 访问 `github.com`（Trending 页面）、`api.github.com`（Search API 与 README 接口）、`raw.githubusercontent.com`（优先尝试读取 README；部分网络下不可达时会自动改走 API）。
- 榜单抓取失败时会尝试借助 Harness 的 `web` 服务重试。
- **生成 AI 简介时，从 README 中提取的内容会发送给当前 DSH 默认模型**；若不想让某仓库的 README 外发，请不要触发该仓库的简介生成。
- 生成结果与榜单只落盘在本地数据目录，不上传到其他服务。

## 自检

```bash
cd dsh-github-hot
node --check index.js && node --check client.js && node --check selftest.mjs
node selftest.mjs
```

`selftest.mjs` 使用假的宿主上下文运行，但会真实访问 GitHub（Trending / Search / README），需要外网；全部断言通过时退出码为 0，个别接口限流时可能标记 SKIP 而非 FAIL。

## 卸载

```bash
dsh plugin remove dsh-github-hot
```

按实际 profile 可加 `--profile <profile>`；如需清理缓存，可手动删除 `~/.dsh/github-hot/`。

## 参考 / 先例（Credits）

本插件的 `index.js` / `client.js` 实质复用或改编了以下两个 MIT 项目的代码，其版权声明与 MIT 许可全文保留在 [LICENSE](LICENSE) 与 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 中：

- [dsh-github-radar](https://github.com/goodboys155/dsh-github-radar)（作者 fengboy，MIT，`Copyright (c) 2026 fengboy`）：右侧栏标签页注册与槽位接入、README 抽取与简介缓存规则、仅回环路由校验及 `safeService` 等辅助函数。
- [dsh-github-trending-masonry](https://github.com/wzvx/dsh-github-trending-masonry)（MIT，`Copyright (c) 2026 dsh-github-trending-masonry contributors`）：GitHub Trending HTML 解析、HTML 实体/计数/仓库链接解析，以及使用 `prepareCall` + `stream` 生成简介的用法。

以下项目仅在调研/选型阶段做过功能对比，未复用其代码：

- [Royalsan/dsh-github-trending](https://github.com/Royalsan/dsh-github-trending)
- [kx121/dsh-github-digest](https://github.com/kx121/dsh-github-digest)
- [ZhaoDezhang9998/dsh-github-repo-search](https://github.com/ZhaoDezhang9998/dsh-github-repo-search)
- [morehao/dsh-github-trending](https://github.com/morehao/dsh-github-trending)
- [514006234/dsh-weekly-check](https://github.com/514006234/dsh-weekly-check)（含 `dsh-weekly-panel`）
- [Fectivnfy112357/github-explore](https://github.com/Fectivnfy112357/github-explore)
- `dsh-starharbor`（作者 Richology；未核实仓库链接，仅记录名称）

## License

[MIT](LICENSE)。第三方来源与许可声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
