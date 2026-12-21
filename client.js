/**
 * dsh-github-hot — 客户端（Web 半边）。
 *
 * 在右侧栏注册一个「GitHub 热门」标签页：
 *   · 四个档位：今日 / 本周 / 本月（按 GitHub 页面给出的新增星排序）+ 总榜（按总星数）
 *   · 每张卡片带 AI 简介（宿主端用当前默认模型读 README 生成，30 天缓存）
 *   · 列表前 10 条自动取简介，其余点「AI 简介 ›」再取
 */

window.__ModuleLoader__.load({
  id: 'dsh-github-hot',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'github-hot';
    const TAB_KIND = 'github-hot';
    const TAB_ID = 'dsh-github-hot';
    const API_BASE = 'api/github-hot';

    const TABS = ['day', 'week', 'month', 'top'];
    const AUTO_INTRO_COUNT = 10;
    const INTRO_CONCURRENCY = 2;

    const ZH = {
      tab: 'GitHub 热门',
      tabShort: '热门',
      guideDesc: '日/周/月新增星 + 总榜 · 每项附 AI 简介',
      refresh: '刷新',
      loading: '正在拉取 GitHub…',
      failed: '拉取失败',
      retry: '重试',
      empty: '这个榜单暂时没有数据',
      stale: '离线缓存',
      open: '在 GitHub 打开',
      day: '今日',
      week: '本周',
      month: '本月',
      top: '总榜',
      dayHint: '按「今日新增星」排序',
      weekHint: '按「本周新增星」排序',
      monthHint: '按「本月新增星」排序',
      topHint: '按仓库总星数排序的历史榜单',
      todayDelta: '今日',
      weekDelta: '本周',
      monthDelta: '本月',
      intro: 'AI 简介',
      introLoading: 'AI 正在读 README…',
      introAgain: 'AI 简介 ›',
      introRetry: '重新生成 ›',
      introNone: '暂无简介',
      introLimited: '额度用尽 · 稍后重试',
      created: '创建于'
    };
    const EN = {
      tab: 'GitHub Hot',
      tabShort: 'Hot',
      guideDesc: 'Daily / weekly / monthly star gains + all-time top, with AI intros',
      refresh: 'Refresh',
      loading: 'Fetching from GitHub…',
      failed: 'Failed to load',
      retry: 'Retry',
      empty: 'Nothing here for this tab',
      stale: 'cached',
      open: 'Open on GitHub',
      day: 'Today',
      week: 'Week',
      month: 'Month',
      top: 'Top',
      dayHint: 'Ranked by stars gained today',
      weekHint: 'Ranked by stars gained this week',
      monthHint: 'Ranked by stars gained this month',
      topHint: 'All-time repositories ranked by total stars',
      todayDelta: 'today',
      weekDelta: 'week',
      monthDelta: 'month',
      intro: 'AI intro',
      introLoading: 'Reading README…',
      introAgain: 'AI intro ›',
      introRetry: 'Regenerate ›',
      introNone: 'No intro',
      introLimited: 'Rate limited · retry later',
      created: 'created'
    };

    const CSS = ''
      + '.gh-root{display:flex;flex-direction:column;height:100%;min-height:0;font-size:13px;color:var(--dsw-alias-label-primary)}'
      + '.gh-hd{display:flex;align-items:center;gap:8px;padding:13px 14px 6px;flex:none}'
      + '.gh-ttl{font-weight:650;font-size:13.5px;letter-spacing:.2px}'
      + '.gh-grow{flex:1}'
      + '.gh-meta{font-size:10.5px;color:var(--dsw-alias-label-caption)}'
      + '.gh-icon{width:23px;height:23px;display:inline-flex;align-items:center;justify-content:center;'
      +   'border-radius:6px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);'
      +   'color:var(--dsw-alias-label-tertiary);cursor:pointer;font-size:12px;line-height:1;padding:0}'
      + '.gh-icon:hover{color:var(--dsw-alias-label-primary)}'
      + '.gh-icon:disabled{opacity:.45;cursor:default}'
      + '.gh-tabs{display:flex;gap:2px;padding:2px 14px 8px;flex:none}'
      + '.gh-tab{flex:1;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);'
      +   'font-family:inherit;font-size:11.5px;padding:5px 0;border-radius:6px;cursor:pointer}'
      + '.gh-tab:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}'
      + '.gh-tab[data-on="1"]{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary);font-weight:600}'
      + '.gh-list{overflow-y:auto;min-height:0;flex:1;padding:2px 10px 14px}'
      + '.gh-card{display:block;text-decoration:none;color:inherit;padding:9px 10px;border-radius:9px;'
      +   'border:1px solid transparent}'
      + '.gh-card:hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l1)}'
      + '.gh-row1{display:flex;align-items:baseline;gap:7px;min-width:0}'
      + '.gh-rank{flex:none;width:16px;font-size:10.5px;color:var(--dsw-alias-label-caption);text-align:right}'
      + '.gh-nm{font-size:12.5px;font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
      + '.gh-nm em{font-style:normal;font-weight:400;color:var(--dsw-alias-label-tertiary);font-size:11.5px}'
      + '.gh-stat{margin-left:auto;flex:none;font-size:10.5px;color:var(--dsw-alias-label-tertiary);display:inline-flex;gap:5px;align-items:center}'
      + '.gh-delta{color:var(--dsw-alias-brand-primary);font-weight:600}'
      + '.gh-desc{margin-top:3px;font-size:11.5px;line-height:1.45;color:var(--dsw-alias-label-secondary);'
      +   'overflow:hidden;text-overflow:ellipsis;white-space:nowrap}'
      + '.gh-intro{margin-top:4px;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-secondary);'
      +   'display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}'
      + '.gh-introDim{opacity:.55}'
      + '.gh-introBtn{margin-top:4px;padding:0;border:0;background:transparent;font-family:inherit;'
      +   'font-size:10.5px;line-height:1.4;color:var(--dsw-alias-brand-primary);cursor:pointer}'
      + '.gh-introBtn:hover{text-decoration:underline}'
      + '.gh-r3{display:flex;align-items:center;gap:6px;margin-top:5px;font-size:10px;color:var(--dsw-alias-label-tertiary)}'
      + '.gh-dot{width:7px;height:7px;border-radius:50%;display:inline-block}'
      + '.gh-center{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;'
      +   'padding:44px 20px;color:var(--dsw-alias-label-tertiary);font-size:12px;text-align:center;flex:1}'
      + '.gh-err{color:var(--dsw-alias-state-warn-primary);line-height:1.5;word-break:break-word}'
      + '.gh-btn{border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-secondary);'
      +   'border-radius:7px;padding:4px 12px;font-size:11.5px;cursor:pointer;font-family:inherit}'
      + '.gh-btn:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}';

    const LANG_COLOR = {
      TypeScript: '#3178c6', JavaScript: '#f1e05a', Python: '#3572A5', Rust: '#dea584', Go: '#00ADD8',
      Java: '#b07219', 'C++': '#f34b7d', C: '#666666', 'C#': '#178600', Ruby: '#701516', PHP: '#4F5D95',
      Swift: '#F05138', Kotlin: '#A97BFF', Shell: '#89e051', HTML: '#e34c26', CSS: '#563d7c', Vue: '#41b883',
      Dart: '#00B4AB', Zig: '#ec915c', Lua: '#000080', Haskell: '#5e5086', Elixir: '#6e4a7e', Scala: '#c22d40'
    };

    function fmtStars(n) {
      if (typeof n !== 'number') return '';
      if (n >= 100000) return Math.round(n / 1000) + 'k';
      if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
      return String(n);
    }

    function fmtDelta(n) {
      if (typeof n !== 'number' || n <= 0) return '';
      if (n >= 10000) return '+' + (Math.round(n / 1000)) + 'k';
      if (n >= 1000) return '+' + (n / 1000).toFixed(1) + 'k';
      return '+' + n;
    }

    function fmtTime(ts) {
      if (!ts) return '';
      const d = new Date(ts);
      return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    }

    /** 页面/宿主顺序不可靠时，客户端再兜一次底：日/周/月按增量，总榜按总星数。 */
    function sortItems(items, tab) {
      const list = Array.isArray(items) ? items.slice() : [];
      if (tab === 'top') {
        list.sort(function (a, b) { return (b.stars || 0) - (a.stars || 0); });
      } else {
        list.sort(function (a, b) {
          return ((b.delta || 0) - (a.delta || 0)) || ((b.stars || 0) - (a.stars || 0));
        });
      }
      return list;
    }

    function HotIcon() {
      return h('svg', {
          width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round'
        },
        h('path', { d: 'M8 1.6c2.1 2.4 1.2 3.9.4 5.1-.6.9-1.1 1.6-.5 2.6.5.8 1.5 1 2.1.3.5-.6.6-1.3.6-2 1.3 1.2 2 2.6 2 4.1A4.6 4.6 0 0 1 8 16a4.6 4.6 0 0 1-4.6-4.3c0-3 2.2-4.2 3-6.1.5-1.2.5-2.4 1.6-4z' })
      );
    }

    function Card({ item, index, t, intro, onIntro }) {
      const color = LANG_COLOR[item.language] || '#9aa0a6';
      const introText = intro && intro.state === 'done' ? intro.text : '';
      const introBusy = intro && intro.state === 'loading';
      const deltaLabel = item.tab === 'week' ? t('weekDelta') : item.tab === 'month' ? t('monthDelta') : t('todayDelta');
      return h('a', {
          className: 'gh-card',
          href: item.url,
          target: '_blank',
          rel: 'noreferrer noopener',
          title: t('open') + ': ' + item.url
        },
        h('div', { className: 'gh-row1' },
          h('span', { className: 'gh-rank' }, String(index + 1)),
          h('span', { className: 'gh-nm' },
            item.owner ? h('em', null, item.owner) : null,
            item.owner ? h('span', { className: 'gh-slash' }, ' / ') : null,
            item.name
          ),
          h('span', { className: 'gh-stat' },
            item.tab !== 'top' && item.delta > 0
              ? h('span', { className: 'gh-delta' }, fmtDelta(item.delta) + ' ' + deltaLabel)
              : null,
            h('span', null, '★ ' + fmtStars(item.stars))
          )
        ),
        item.description ? h('div', { className: 'gh-desc' }, item.description) : null,
        introText
          ? h('div', { className: 'gh-intro' }, introText)
          : introBusy
            ? h('div', { className: 'gh-intro gh-introDim' }, t('introLoading'))
            : h('button', {
                type: 'button',
                className: 'gh-introBtn',
                onClick: function (e) {
                  e.preventDefault();
                  e.stopPropagation();
                  onIntro(item.fullName);
                }
              }, (function () {
                if (intro && intro.state === 'limited') return t('introLimited');
                if (intro && intro.state) return t('introRetry');
                return t('introAgain');
              })()),
        h('div', { className: 'gh-r3' },
          item.language
            ? h('span', { className: 'gh-lang' },
                h('i', { className: 'gh-dot', style: { background: color } }),
                item.language
              )
            : null,
          item.tab === 'top' && item.created
            ? h('span', null, t('created') + ' ' + String(item.created).slice(0, 7))
            : null
        )
      );
    }

    function HotView({ t }) {
      const [tab, setTab] = React.useState('day');
      const [board, setBoard] = React.useState({ loading: true, error: null, data: null });
      const [intros, setIntros] = React.useState({});
      const abortRef = React.useRef(null);
      const introQueued = React.useRef(new Set());
      const introQueue = React.useRef([]);
      const introActive = React.useRef(0);

      const requestIntro = React.useCallback(function (repo, force) {
        if (!repo) return Promise.resolve();
        setIntros(function (m) {
          if (!force && m[repo] && m[repo].state !== 'error') return m;
          const next = Object.assign({}, m);
          next[repo] = { state: 'loading', text: '' };
          return next;
        });
        return fetch(API_BASE + '/intro?repo=' + encodeURIComponent(repo) + (force ? '&refresh=1' : ''), {
          credentials: 'same-origin'
        })
          .then(function (r) { return r.json(); })
          .then(function (body) {
            const text = body && typeof body.intro === 'string' ? body.intro.trim() : '';
            const limited = Boolean(body && body.rateLimited);
            setIntros(function (m) {
              const next = Object.assign({}, m);
              next[repo] = text
                ? { state: 'done', text: text }
                : { state: limited ? 'limited' : 'none', text: '' };
              return next;
            });
            if (limited) {
              // 额度用尽：清空队列，别继续撞墙
              introQueue.current.length = 0;
            }
          })
          .catch(function () {
            setIntros(function (m) {
              const next = Object.assign({}, m);
              next[repo] = { state: 'error', text: '' };
              return next;
            });
          });
      }, []);

      const pumpIntro = React.useCallback(function () {
        while (introActive.current < INTRO_CONCURRENCY && introQueue.current.length) {
          const job = introQueue.current.shift();
          introActive.current += 1;
          requestIntro(job.repo, job.force).finally(function () {
            introActive.current -= 1;
            pumpIntro();
          });
        }
      }, [requestIntro]);

      const wantIntro = React.useCallback(function (repo, force) {
        if (!repo) return;
        if (force) introQueued.current.delete(repo);
        if (introQueued.current.has(repo)) return;
        introQueued.current.add(repo);
        introQueue.current.push({ repo: repo, force: Boolean(force) });
        pumpIntro();
      }, [pumpIntro]);

      const loadBoard = React.useCallback(function (nextTab, force) {
        if (abortRef.current) abortRef.current.abort();
        const controller = new AbortController();
        abortRef.current = controller;
        setBoard(function (s) { return { loading: true, error: null, data: s.data }; });
        const url = API_BASE + '/board?tab=' + encodeURIComponent(nextTab) + (force ? '&refresh=1' : '');
        fetch(url, { credentials: 'same-origin', signal: controller.signal })
          .then(function (r) { return r.json().then(function (b) { return { ok: r.ok, body: b }; }); })
          .then(function (res) {
            if (!res.ok || res.body.error) {
              setBoard({ loading: false, error: res.body.error || 'HTTP error', data: null });
              return;
            }
            setBoard({ loading: false, error: null, data: res.body });
          })
          .catch(function (err) {
            if (err && err.name === 'AbortError') return;
            setBoard({ loading: false, error: String((err && err.message) || err), data: null });
          });
      }, []);

      React.useEffect(function () {
        loadBoard(tab, false);
        return function () { if (abortRef.current) abortRef.current.abort(); };
      }, [tab, loadBoard]);

      React.useEffect(function () {
        if (!board.data || !Array.isArray(board.data.items)) return;
        sortItems(board.data.items, board.data.tab || tab).slice(0, AUTO_INTRO_COUNT).forEach(function (it) {
          wantIntro(it.fullName);
        });
      }, [board.data, wantIntro]);

      const items = React.useMemo(function () {
        return sortItems(board.data && board.data.items, tab);
      }, [board.data, tab]);
      let content;
      if (board.error) {
        content = h('div', { className: 'gh-center' },
          h('div', { className: 'gh-err' }, t('failed') + '：' + board.error),
          h('button', { className: 'gh-btn', onClick: function () { loadBoard(tab, true); } }, t('retry'))
        );
      } else if (!items.length) {
        content = h('div', { className: 'gh-center' }, h('span', null, board.loading ? t('loading') : t('empty')));
      } else {
        content = h('div', { className: 'gh-list' },
          items.map(function (it, index) {
            return h(Card, {
              key: it.fullName,
              item: it,
              index: index,
              t: t,
              intro: intros[it.fullName],
              onIntro: function (repo) { wantIntro(repo, true); }
            });
          })
        );
      }

      const meta = board.data
        ? fmtTime(board.data.fetchedAt) + (board.data.stale ? ' ' + t('stale') : '')
        : '';

      return h('div', { className: 'gh-root' },
        h('style', { key: 'styles' }, CSS),
        h('div', { className: 'gh-hd' },
          h('span', { className: 'gh-ttl' }, t('tab')),
          h('span', { className: 'gh-grow' }),
          meta ? h('span', { className: 'gh-meta' }, meta) : null,
          h('button', {
            className: 'gh-icon',
            disabled: board.loading,
            title: t('refresh'),
            onClick: function () { loadBoard(tab, true); }
          }, '⟳')
        ),
        h('div', { className: 'gh-tabs' },
          TABS.map(function (key) {
            return h('button', {
              key: key,
              className: 'gh-tab',
              'data-on': key === tab ? '1' : '0',
              title: t(key + 'Hint'),
              onClick: function () { setTab(key); }
            }, t(key));
          })
        ),
        content
      );
    }

    function registerLocales(ctx) {
      const entries = [['zh', ZH], ['zh-CN', ZH], ['en', EN], ['en-US', EN]];
      const disposers = [];
      for (const [lang, dict] of entries) {
        try {
          disposers.push(ctx.locale.register(NS, lang, dict));
        } catch {
          /* 已注册过 */
        }
      }
      return disposers;
    }

    return {
      inject: ['slots', 'locale', 'sidebarRightTabs'],
      apply(ctx) {
        const disposers = registerLocales(ctx);
        ctx.effect(function () {
          return function () {
            for (let i = 0; i < disposers.length; i += 1) disposers[i]();
          };
        });

        const bindLocale = (ns) => {
          try {
            const bound = ctx.locale.bind(ns);
            if (typeof bound === 'function') return bound;
          } catch {
            /* 退回静态字典 */
          }
          return (key) => (ZH[key] !== undefined ? ZH[key] : key);
        };
        const t = bindLocale(NS);

        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: TAB_ID,
          kind: TAB_KIND,
          priority: 'extension',
          title: () => t('tabShort'),
          guide: [{
            id: 'github-hot',
            order: 61,
            title: () => t('tab'),
            description: () => t('guideDesc'),
            icon: HotIcon
          }]
        }), 'github-hot: tab type');

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: TAB_ID,
          locale: NS,
          inject: () => ({})
        }, function GithubHotPane() {
          return h(HotView, { t: t });
        })), 'github-hot: pane body');

        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: TAB_ID
        }, function GithubHotTitle() {
          return h('span', null, t('tabShort'));
        })), 'github-hot: pane title');
      }
    };
  }
});
