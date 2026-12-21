# dsh-github-hot

DSH 右侧栏的 GitHub 热门面板：**今日 / 本周 / 本月**按「新增星」排序，**总榜**按仓库总星数排序；每张卡片带一段 **AI 生成的中文简介**。

- 安装形态：`link:F:/DSH-Player/dsh-github-hot`（本目录就是运行体，删了面板就没了）
- 宿主路由（仅本机回环）：
  - `GET /api/github-hot/board?tab=day|week|month|top[&refresh=1]`
  - `GET /api/github-hot/intro?repo=owner/name[&refresh=1]`
  - `GET /api/github-hot/health`
- 数据来源：
  - 日/周/月：抓 `https://github.com/trending?since=daily|weekly|monthly`，用页面上 GitHub 自己算好的「x stars today / this week / this month」做增量排序
  - 总榜：GitHub Search API，`q=stars:>50000&sort=stars`，取前 30
- AI 简介：抓 README → 交给 Harness 的 `llm` 服务（当前默认模型）产出 2-3 句中文 → 落盘缓存 30 天；模型不可用时退化为 README 首段原文（`source: readme`）

## 配置（可选）

```yaml
- id: dsh-github-hot
  name: dsh-github-hot
  config:
    token: ''      # 可选 GitHub token：只为抬高 API 速率上限（匿名 60 次/小时 → 5000 次/小时）
```

不配置 token 也能用：每个仓库的简介抓一次、缓存 30 天；没抽到的 6 小时后自动重试。

## 数据落盘

`~/.dsh/github-hot/`
- `board-<tab>.json`：榜单缓存，30 分钟 TTL
- `intro-cache.json`：简介缓存，30 天 TTL（miss 6 小时）

## 卸载

```powershell
dsh plugin --profile desktop remove dsh-github-hot
Remove-Item -Recurse -Force "$HOME\.dsh\github-hot"
```

卸载/回退后刷新页面或重启 DSH Desktop 生效。

详细结论、验证记录与已知边界见 [SUMMARY.md](SUMMARY.md)。
