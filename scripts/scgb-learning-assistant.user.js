// ==UserScript==
// @name         四川干部网络学院 · 通用学习助手
// @namespace    scgb.study.local
// @version      2.1.0
// @description  逐页核查课程，支持回页复核、章节续学、自动静音和有限恢复
// @match        https://web.scgb.gov.cn/*
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  // ==================== 一、集中配置 ====================

  const C = {
    load: 90000,       // 页面加载超时，毫秒
    open: 100000,      // 等待课程页面接手
    sync: 60000,       // 等待平台学时同步
    stall: 50000,      // 播放进度停滞超时
    settle: 900,       // DOM 内容连续稳定时间
    turn: 60000,       // 翻页数据更新超时
    ack: 7000,         // 翻页操作无响应时尝试备用入口
    retry: 2,          // 最大自动重载次数
    pages: 200,        // 分页安全上限，并非培训班总页数
    switchWait: 30000, // 章节切换超时
    resumeWait: 2600,  // 播放恢复观察时间
    auditMin: 60,      // 只读进度复核最小间隔，秒
    auditMax: 240      // 只读进度复核最大间隔，秒
  };

  const K = 'scgb.assist.v21';
  const M = 'scgb.assist.v2.mute';

  // ==================== 二、基础工具 ====================

  const $ = (q, r = document) => r?.querySelector(q);
  const all = (q, r = document) =>
    Array.from(r?.querySelectorAll(q) || []);

  const clean = s => (s || '').replace(/\s+/g, '');
  const text = e => clean(e?.textContent);

  const shown = e =>
    !!e?.getClientRects().length &&
    getComputedStyle(e).visibility !== 'hidden';

  const visible = (q, r) => all(q, r).filter(shown);

  const id = v => /^[\w.-]{1,120}$/.test(v || '') ? v : '';
  const now = () => performance.now();

  function fail(msg, retry = false) {
    throw { msg, retry };
  }

  const time = n =>
    !Number.isFinite(n)
      ? '--'
      : [
          Math.floor(n / 3600),
          Math.floor(n / 60) % 60,
          Math.floor(n) % 60
        ].map(v => String(v).padStart(2, '0')).join(':');

  // 学时全部转换成百分之一学时的整数，避免浮点误差。
  function hours(s, goal = false) {
    const m = clean(s).match(
      /^(?:学习进度[：:]?)?(\d+(?:\.\d{1,2})?)学时[\/／](\d+(?:\.\d{1,2})?)学时$/
    );

    if (!m) return null;

    const a = Math.round(+m[1] * 100);
    const b = Math.round(+m[2] * 100);

    return b > 0 && (goal || a <= b)
      ? { a, b, done: a >= b }
      : null;
  }

  // 章节已经播放到100%时，仍等待平台明确标记完成。
  function mark(s) {
    if (/^已完成(?:[（(]\d+(?:\.\d+)?[）)]学时)?$/.test(s)) {
      return 'done';
    }

    if (/^(未学习|未开始)$/.test(s)) return 'todo';

    const m = s.match(/^已学习[：:]?(\d+(?:\.\d+)?)%$/);

    return !m || +m[1] > 100
      ? ''
      : +m[1] === 100
        ? 'sync'
        : 'todo';
  }

  // 只提取封面文件名作为课程辅助标识，不保存完整资源地址。
  function cover(img) {
    const s = img?.getAttribute('src') || '';
    const f = s.split(/[?#]/)[0].split('/').pop();

    return !/^(data|blob):/i.test(s) &&
      /^[\w.-]{4,150}\.(png|jpe?g|webp|avif)$/i.test(f)
      ? f
      : '';
  }

  // ==================== 三、分页组件适配器 ====================

  const Pager = {
    // iView 的分页禁用状态通常由 CSS 类表示。
    disabled(e) {
      return !e ||
        !!e.disabled ||
        e.getAttribute('aria-disabled') === 'true' ||
        e.matches(
          '[disabled],.ivu-page-disabled,.is-disabled,.disabled'
        ) ||
        !!$('button:disabled,a[aria-disabled="true"]', e);
    },

    number(e) {
      const n = [
        text(e),
        e?.title,
        e?.getAttribute('aria-label'),
        e?.getAttribute('data-page')
      ]
        .map(v => clean(v).match(/^(?:第|page)?(\d+)页?$/i))
        .find(Boolean);

      return n ? +n[1] : 0;
    },

    // 只读取当前课程表中的可见分页组件。
    read(box, len) {
      const roots = visible(
        '.ivu-page,.el-pagination,.ant-pagination,' +
        'nav[aria-label*="分页"],' +
        '[role="navigation"][aria-label*="分页"]',
        box
      );

      const candidates = roots.filter(
        e => !roots.some(o => o !== e && e.contains(o))
      );

      if (candidates.length > 1) return null;

      const pg = candidates[0];

      const countText = text(visible(
        '.course-total,.course-count,.ivu-page-total,' +
        '.el-pagination__total,.ant-pagination-total-text',
        box
      )[0]);

      const count = +(
        countText.match(/(?:共|总计|合计|^)(\d+)(?:条|门|个)/)?.[1] || 0
      );

      if (!pg) {
        // 分页组件尚未渲染时，不能直接认定为单页。
        // 无分页控件时，需要独立的课程总数支持。
        if (!count || count !== len || visible('.pages', box).length) {
          return null;
        }

        return {
          n: 1,
          total: 1,
          lower: 1,
          size: len,
          count,
          last: true,
          links: new Map()
        };
      }

      const active = visible(
        '.ivu-page-item-active,' +
        '.el-pager .active,.el-pager .is-active,' +
        '.ant-pagination-item-active,[aria-current="page"]',
        pg
      );

      const current = [
        ...new Set(active.map(e => this.number(e)).filter(Boolean))
      ];

      const compact = text($(
        '.ivu-page-simple-pager,.page-current,.pagination-current',
        pg
      )).match(/^(\d+)\/(\d+)$/);

      const n = current.length === 1
        ? current[0]
        : !current.length && compact
          ? +compact[1]
          : 0;

      if (!n) return null;

      const links = new Map();

      for (const e of visible(
        '.ivu-page-item,.el-pager .number,' +
        '.ant-pagination-item,[data-page],a,button',
        pg
      )) {
        const num = this.number(e);

        if (num && !links.has(num)) {
          links.set(num, e);
        }
      }

      const byText = re =>
        visible('button,a,li[role="button"]', pg)
          .find(e => re.test(text(e)));

      const next = visible(
        '.ivu-page-next,.btn-next,.ant-pagination-next,' +
        '[rel="next"],[title="下一页"],[aria-label*="下一页"]',
        pg
      )[0] || byText(/^(下一页|下页)$/);

      const prev = visible(
        '.ivu-page-prev,.btn-prev,.ant-pagination-prev,' +
        '[rel="prev"],[title="上一页"],[aria-label*="上一页"]',
        pg
      )[0] || byText(/^(上一页|上页)$/);

      const sizeText = text($(
        '.ivu-select-selected-value,' +
        '.el-select__selected-item,.ant-select-selection-item',
        pg
      )) || $('.el-pagination__sizes input', pg)?.value || '';

      const size = +(
        clean(sizeText).match(/(\d+)(?:条|门|个)?\/页/)?.[1] || 0
      );

      const max = Math.max(n, ...links.keys());

      // 带省略号的分页不能直接拿可见最大页码作为最终页。
      const jump = visible(
        '.ivu-page-item-jump-next,.btn-quicknext,' +
        '.ant-pagination-jump-next',
        pg
      ).length > 0;

      const explicit = +(
        text(pg).match(/共(\d+)页/)?.[1] ||
        compact?.[2] ||
        0
      );

      const byCount = count && size
        ? Math.ceil(count / size)
        : 0;

      if (explicit && byCount && explicit !== byCount) {
        return null;
      }

      const exact = explicit || byCount;

      const numeric =
        pg.matches('.ivu-page,.el-pagination,.ant-pagination') &&
        links.has(1) &&
        links.has(n);

      const on = !!next && !this.disabled(next);

      // 已经能够证明存在的最小页数。
      const lower = Math.max(max, n + (on || jump ? 1 : 0));

      if (exact && lower > exact) return null;

      const total = exact ||
        (numeric && !jump && max >= lower ? max : 0);

      // 必须具备明确的末页证据。
      const last =
        !jump &&
        max === n &&
        (!exact || exact === n) &&
        (
          (
            !!next &&
            this.disabled(next) &&
            (
              n > 1 ||
              (prev && this.disabled(prev)) ||
              exact === 1
            )
          ) ||
          (
            !next &&
            exact === n &&
            !!count &&
            !!size
          )
        );

      if (!last && !on && this.disabled(links.get(n + 1))) {
        return null;
      }

      // 非末页课程数量不足时，继续等待数据加载。
      if (size && (len > size || (!last && len !== size))) {
        return null;
      }

      if (
        count &&
        size &&
        len !== Math.min(size, count - (n - 1) * size)
      ) {
        return null;
      }

      return {
        n,
        size,
        next,
        prev,
        links,
        total: last ? n : total,
        lower,
        count,
        last: !!last
      };
    },

    // 优先数字页码，其次相邻页，最后使用上一页或下一页。
    // 备用操作只允许在原操作没有响应的情况下执行一次。
    action(p, dest, backup = false) {
      const step = p.n + Math.sign(dest - p.n);

      const direct = p.links.get(dest);
      const near = p.links.get(step);
      const arrow = step > p.n ? p.next : p.prev;

      const choices = backup
        ? [[arrow, step], [near, step], [direct, dest]]
        : [[direct, dest], [near, step], [arrow, step]];

      for (const [e, n] of choices) {
        if (this.disabled(e) || !shown(e)) continue;

        const inner = $('a,button', e);

        const button = inner &&
          shown(inner) &&
          !this.disabled(inner)
          ? inner
          : e;

        if (button.isConnected) {
          return {
            button,
            n,
            arrow: e === arrow
          };
        }
      }

      return null;
    }
  };

  // ==================== 四、四川干部网络学院页面适配 ====================

  const Site = {
    route() {
      const [path, q] = location.hash.slice(1).split('?');
      const p = new URLSearchParams(q || location.search);

      const a = id(p.get('id'));
      const cls = id(p.get('classId'));

      const name = text(
        $('.class-box .class-info .title-box .fw_bold')
      );

      const other = ![
        '/index',
        '/login',
        '/course',
        '/myClass',
        '/personal'
      ].includes(path);

      if (
        path === '/myClass' ||
        (other && name && $('.class-box .course-list'))
      ) {
        const c = a || cls;

        const home = c && path === '/myClass'
          ? '/#/myClass?' +
            (a ? 'id' : 'classId') +
            '=' +
            encodeURIComponent(c) +
            (
              /^[01]$/.test(p.get('collected') || '')
                ? '&collected=' + p.get('collected')
                : ''
            )
          : '';

        return {
          kind: 'list',
          name,
          home,
          key: c ? 'class:' + c : name ? 'name:' + name : ''
        };
      }

      if (
        path === '/course' ||
        (other && $('.list-box .catalog') && this.player())
      ) {
        const cid =
          a ||
          id(p.get('courseId')) ||
          cover($('.list-box .r-box img.cover'));

        return {
          kind: 'course',
          cls,
          cid,
          key: !cid
            ? ''
            : cls
              ? 'class:' + cls
              : 'course:' + cid
        };
      }

      return { kind: '', key: '' };
    },

    // 读取当前页全部课程及学时。
    page() {
      const box = $('.class-box');

      const title = text(
        $('.class-info .title-box .fw_bold', box)
      );

      if (!box || !title) return null;

      const state = text($('.class-detail-box .status', box));
      const tab = text($('.ivu-tabs-tab-active', box));
      const filter = text($('.tab .item.active', box));

      if (state && state !== '进行中') {
        fail('请核实班级状态：' + state);
      }

      if (
        (tab && tab !== '课程表') ||
        (filter && filter !== '全部')
      ) {
        fail('请选中课程表和全部课程');
      }

      if (
        ($('.tab', box) && !filter) ||
        ($('.ivu-tabs-tab', box) && !tab)
      ) {
        return null;
      }

      const elem = $('.class-info .c_red', box);
      const goal = hours(text(elem?.parentElement), true);

      if (elem && !goal) return null;

      const cards = visible('.course-list > .item', box);

      // 空表可能是加载中或网络异常，不能判断为已完成。
      if (!cards.length) return null;

      const page = Pager.read(box, cards.length);
      if (!page) return null;

      const rows = [];

      for (const e of cards) {
        const img = $('.cover img', e);
        const file = cover(img);

        const cid = id(e.getAttribute('data-course-id'));
        const key = cid ? 'cid:' + cid : file;

        const h = hours(text(
          $('.info-box .progress,.progress', e)
        ));

        const label = text(
          $('.cover-box span', e)
        ).match(/^学时数[：:](\d+(?:\.\d+)?)$/);

        if (
          !key ||
          !h ||
          (label && Math.round(+label[1] * 100) !== h.b)
        ) {
          return null;
        }

        const name = text($(
          '.course-name,.course-title,.info-box .title',
          e
        )) || clean(
          e.getAttribute('data-course-title') ||
          img?.title ||
          img?.alt ||
          e.title
        );

        rows.push({
          key,
          file,
          cid,
          name,
          speaker: text($('.speaker .c-text,.speaker', e)),
          button: img || e,
          ...h
        });
      }

      // 课程身份与学时分开。
      // 仅仅是旧页面学时发生变化，不能视为翻页成功。
      const keys = rows.map(x => x.key);

      if (new Set(keys).size !== keys.length) {
        fail('本页课程标识重复，无法核对', true);
      }

      // 页码、课程标识、学时及分页结构共同构成稳定性签名。
      const sig = [
        page.n,
        page.size,
        page.count,
        page.total,
        page.lower,
        page.last,
        goal?.a,
        goal?.b,
        ...rows.map(x => x.key + '@' + x.a + '/' + x.b)
      ].join('|');

      return {
        ...page,
        title,
        goal,
        rows,
        keys,
        sig
      };
    },

    // 读取课程详情及章节目录。
    detail() {
      const root = $('.list-box');
      if (!root) return null;

      const file = cover($('.right .r-box img.cover', root));

      const h = hours(text($(
        '.r-box .p-text,.right .progress .p-text',
        root
      )));

      const count = text(
        $('.catalog .c-title-txt', root)
      ).match(/共(\d+)节/);

      const items = all(
        '.catalog .introduce-box > .item',
        root
      ).map((el, i) => ({
        el,
        i,
        name: text($('.name', el)),
        label: text($('.i-num', el)),
        active: el.matches(
          '.active,.is-active,[aria-current="true"]'
        )
      }));

      const cur = items.find(x => x.active);

      if (
        !h ||
        !items.length ||
        (count && +count[1] !== items.length) ||
        !cur ||
        items.filter(x => x.active).length !== 1
      ) {
        return null;
      }

      const title = text($('.course-info .title', root));

      if (title && title !== cur.name) return null;

      for (const item of items) {
        item.state = mark(item.label);

        if (!item.name || !item.state) return null;
      }

      const base = items.map(x => x.name.replace(
        /[（(](?:上|中|下|[一二三四五六七八九十\d]+)(?:集|篇|讲)?[）)]$/,
        ''
      ));

      const name = text($(
        '.r-box .course-title,.course-info .course-name',
        root
      )) || (
        items.length === 1
          ? cur.name
          : base.every(x => x === base[0])
            ? base[0]
            : ''
      );

      return {
        h,
        file,
        name,
        items,
        cur,
        sig: [
          file,
          h.a,
          h.b,
          cur.i,
          ...items.map(x => x.name + x.state)
        ].join('|')
      };
    },

    player() {
      return $('.list-box .play-box,.play-box,#videoPlayer');
    },

    busy() {
      return visible(
        '.el-loading-mask,.ivu-spin-fix,' +
        '.course-list[aria-busy="true"]'
      ).length > 0;
    },

    // 本人确认、身份验证、登录等操作交由用户处理。
    dialog(root = document) {
      const msg = visible(
        '.ivu-message-notice,.el-message,' +
        '.ivu-notice-notice,[role="alert"]',
        root
      ).map(text).join('');

      if (
        /登录|认证|验证|签到|人脸|答题|访问限制|多端|重复播放|禁止|本人确认/
          .test(msg)
      ) {
        return '平台要求处理登录、验证或学习提示';
      }

      if (
        visible(
          '.play-box button,.play-box [role="button"],' +
          '.play-box .confirm-btn',
          root
        ).some(e =>
          /^(继续|继续学习|确认学习|我在学习|点击验证|签到|继续观看)$/
            .test(text(e))
        )
      ) {
        return '播放器要求本人确认';
      }

      const a = visible(
        '.ivu-modal-wrap,.el-dialog__wrapper,' +
        '.el-message-box__wrapper,dialog[open],' +
        '.ivu-drawer-wrap,[aria-modal="true"],' +
        '[role="alertdialog"],[role="dialog"]',
        root
      );

      const b = a.filter(
        x => !a.some(y => x !== y && y.contains(x))
      );

      if (!b.length) {
        return visible(
          '.ivu-modal-mask,.v-modal,.el-overlay',
          root
        ).length ? 'wait' : '';
      }

      // 对于网站自带的历史进度续播倒计时，等待网站自行处理。
      if (
        b.length === 1 &&
        b[0].matches('.ivu-modal-wrap.error-modal') &&
        /^系统提示是否从(?:\d+小时)?\d+分\d+秒继续播放[?？]取消确定[（(]\d+[）)]$/
          .test(
            clean(b[0].innerText)
              .replace(/[\uE000-\uF8FF]/g, '')
          )
      ) {
        return 'resume';
      }

      return '发现弹窗，请本人处理后继续';
    }
  };

  // ==================== 五、任务持久化与并发控制 ====================

  const read = () =>
    JSON.parse(localStorage.getItem(K) || 'null');

  const save = s =>
    localStorage.setItem(K, JSON.stringify(s));

  function say(s, msg) {
    s.msg = msg;

    s.logs = [
      new Date().toLocaleTimeString() + ' ' + msg,
      ...s.logs
    ].slice(0, 24);

    save(s);
  }

  function belongs(p, s) {
    if (!p.key || !s) return false;

    if (s.solo) {
      return p.kind === 'course' &&
        p.cid === s.cid &&
        p.key === s.scope;
    }

    if (p.kind === 'list') return p.key === s.scope;

    if (s.cid && s.cid !== p.cid) return false;

    const file = cover($('.list-box .r-box img.cover'));

    if (
      s.phase === 'open' &&
      s.file &&
      file &&
      file !== s.file
    ) {
      return false;
    }

    return p.cls
      ? p.key === s.scope
      : !!s.file && s.file === file;
  }

  let run = null;
  let claiming = false;
  let leaving = false;
  let status = '';
  let error = '';
  let muted = true;

  let timer = 0;
  let due = Infinity;
  let dirty = true;
  let scanAt = 0;
  let touchAt = -Infinity;

  try {
    muted = localStorage.getItem(M) !== '0';
  } catch {
    error = '无法使用站点存储';
  }

  // 单一调度器，避免叠加多个轮询定时器。
  function wake(ms = 30) {
    if (leaving || due <= now() + ms) return;

    clearTimeout(timer);

    due = now() + ms;
    timer = setTimeout(pump, ms);
  }

  function release() {
    const r = run;

    run = null;
    status = '';

    r?.unlock();
  }

  function reload() {
    leaving = true;
    release();
    location.reload();
  }

  function enter(r, stage) {
    r.stage = stage;
    r.since = r.t;
    r.sig = '';
    r.stableAt = r.t;
  }

  function stable(r, sig) {
    if (r.sig !== sig) {
      r.sig = sig;
      r.stableAt = r.t;
      return false;
    }

    return r.t - r.stableAt >= C.settle;
  }

  function limit(r, ms, msg) {
    if (r.t - r.since > ms) fail(msg, true);
  }

  // 使用浏览器同源 Web Locks 防止多个标签页同时调度。
  function claim(p, s) {
    if (
      claiming ||
      leaving ||
      document.hidden ||
      !navigator.locks ||
      !belongs(p, s) ||
      s.mode !== 'go'
    ) {
      return;
    }

    if (
      p.kind === 'course' &&
      !['open', 'study'].includes(s.phase)
    ) {
      return;
    }

    if (
      p.kind === 'list' &&
      s.phase === 'open' &&
      Date.now() < s.until
    ) {
      return;
    }

    claiming = true;

    navigator.locks.request(
      K,
      { ifAvailable: true },
      lock => {
        const a = read();
        const q = Site.route();

        if (
          !lock ||
          leaving ||
          document.hidden ||
          !a ||
          a.id !== s.id ||
          a.mode !== 'go' ||
          a.phase !== s.phase ||
          !belongs(q, a) ||
          p.kind !== q.kind
        ) {
          return;
        }

        return new Promise(unlock => {
          run = {
            s: a,
            unlock,
            kind: q.kind,
            cid: q.cid,
            t: 0,
            last: now(),
            since: 0,
            stage: q.kind === 'list' ? 'init' : 'detail',
            flips: 0,
            hops: 0,
            plays: 0
          };

          wake(0);
        });
      }
    ).catch(() => {
      error = '无法取得任务锁';
    }).finally(() => {
      claiming = false;
      wake(1800);
    });
  }

  // ==================== 六、分页任务状态机 ====================

  // 每轮扫描独立记录经过的页码和课程身份。
  // 从课程详情回到原页时可以快速续学。
  // 只有从第一页开始的完整扫描才能最终宣布完成。
  function startPass(r, from = 1) {
    r.from = from;
    r.expected = from;
    r.pages = new Set();
    r.keys = new Set();
    r.size = null;
    r.bound = 1;
    r.count = 0;
    r.sum = 0;
    r.all = 0;
    r.done = 0;
    r.seek = from;
    r.skipped = false;

    enter(r, 'scan');
  }

  // 发起一次翻页操作。
  function requestPage(r, p, dest) {
    if (r.turn || p.n === dest) return;

    if (
      ++r.hops > C.pages * 3 + 6 ||
      dest < 1 ||
      dest > C.pages
    ) {
      fail('翻页次数或目标页超限');
    }

    const a = Pager.action(p, dest);

    if (!a || a.n === p.n) {
      fail(
        '第 ' + p.n + ' 页无法定位到第 ' + dest + ' 页',
        true
      );
    }

    r.turn = {
      from: p.n,
      to: a.n,
      keys: new Set(p.keys),
      at: r.t,
      arrow: a.arrow,
      alternate: false
    };

    r.sig = '';

    status = '翻页 ' + p.n + ' → ' + a.n + '，等待新课程';

    say(r.s, status);

    a.button.click();
  }

  // 验证翻页结果。
  // 同时要求目标页码正确、旧卡片消失、新数据稳定。
  function acceptPage(r, p) {
    const x = r.turn;

    if (x) {
      status =
        '翻页 ' + x.from + ' → ' + x.to +
        '，等待页码和卡片同步';

      if (r.t - x.at > C.turn) {
        fail(
          '第 ' + x.from + ' → ' + x.to + ' 页未更新',
          true
        );
      }

      // 只有页码没有变化、旧卡片仍然完整时才考虑备用入口。
      if (
        p &&
        p.n === x.from &&
        !x.alternate &&
        r.t - x.at > C.ack &&
        p.keys.length === x.keys.size &&
        p.keys.every(k => x.keys.has(k))
      ) {
        x.alternate = true;

        const a = Pager.action(p, x.to, true);

        if (
          a &&
          a.n === x.to &&
          a.arrow !== x.arrow
        ) {
          say(
            r.s,
            '页码未响应，改用备用入口前往第 ' + x.to + ' 页'
          );

          a.button.click();
        }

        r.sig = '';
        return false;
      }

      // 页码先更新而旧课程仍然存在时，继续等待。
      if (
        !p ||
        p.n !== x.to ||
        p.keys.some(k => x.keys.has(k))
      ) {
        r.sig = '';
        return false;
      }
    } else {
      limit(
        r,
        r.stage === 'credit' ? C.sync : C.load,
        r.stage === 'credit'
          ? '第 ' + r.s.source + ' 页学时未回写'
          : '分页、卡片或学时未就绪，请检查课程表'
      );
    }

    if (!p) {
      r.sig = '';
      return false;
    }

    if (!stable(r, p.sig)) return false;

    if (x) {
      r.turn = null;
      r.since = r.t;

      say(
        r.s,
        '已加载第 ' + p.n + ' 页，共 ' +
        p.rows.length + ' 门'
      );
    }

    return true;
  }

  // 核心扫描逻辑。
  function scan(r) {
    const s = r.s;

    if (s.phase === 'open') {
      fail('课程页未接手，请允许本站弹窗后继续');
    }

    if (s.phase === 'study' || s.phase === 'check') {
      // 原班级标签页可能保存开课前的旧数据。
      // 刷新后再定位原课程所在页。
      s.phase = 'scan';
      s.cid = '';

      save(s);
      reload();
      return;
    }

    const p = Site.page();

    status = r.stage === 'credit'
      ? '等待课程学时回写'
      : '等待分页和课程数据稳定';

    if (!acceptPage(r, p)) return;

    if (s.name && s.name !== p.title) {
      fail('班级标题变化，请重新开始');
    }

    s.name = p.title;
    s.page = p.n;
    s.pageTotal = p.total || 0;

    // 已经见过的后续页不能因分页器暂时缩短而消失。
    s.floor = Math.max(
      s.floorSize === p.size ? s.floor || 1 : 1,
      p.lower,
      p.total || 0
    );

    s.floorSize = p.size;

    if (p.last && p.n < s.floor) {
      fail('分页器提前显示末页，请核查总页数', true);
    }

    // 初次扫描，或者学完课程返回列表。
    if (r.stage === 'init') {
      const restore =
        s.verify &&
        s.source &&
        s.capacity === p.size &&
        (!p.total || s.source <= p.total);

      startPass(r, restore ? s.source : 1);

      if (s.verify) {
        say(
          s,
          restore
            ? '返回第 ' + s.source + ' 页核实学时'
            : '页容量或页数已变，从首页查找原课程'
        );
      }
    }

    // 定位指定页，支持直接跳页和逐页接近。
    if (r.seek) {
      if (p.n !== r.seek) {
        return requestPage(r, p, r.seek);
      }

      r.seek = 0;
    }

    if (p.n !== r.expected) {
      fail(
        '页码意外变化，预期 ' + r.expected +
        '，实际 ' + p.n,
        true
      );
    }

    if (p.n > C.pages) {
      fail('页数超过安全上限');
    }

    if (r.size !== null && r.size !== p.size) {
      fail('每页条数发生变化', true);
    }

    r.size = p.size;

    if (p.count && r.count && r.count !== p.count) {
      fail('课程总数发生变化', true);
    }

    r.count = p.count || r.count;

    r.bound = Math.max(
      r.bound,
      p.lower,
      p.total || 0
    );

    if (p.last && p.n < r.bound) {
      fail('末页标志和已知页数冲突', true);
    }

    // 核实刚刚学习的课程是否已被平台记录为修满。
    if (s.verify) {
      const old = p.rows.find(x => x.key === s.verify);

      if (!old && r.from > 1) {
        say(s, '原页未找到课程，改从首页按标识核实');

        startPass(r);
        return;
      }

      if (old && !old.done) {
        if (r.stage !== 'credit') {
          s.source = p.n;

          enter(r, 'credit');

          say(
            s,
            '第 ' + p.n + ' 页尚未入账，等待同步'
          );
        }

        status = '第 ' + p.n + ' 页等待学时回写';
        return;
      }

      if (old) {
        s.verify = '';
        s.pending = null;
        s.tries = 0;

        say(s, '第 ' + p.n + ' 页已确认原课程修满');

        // 查找原课程时如果经过了其他未完成课程，重新按顺序处理。
        if (r.skipped) {
          r.skipped = false;
          startPass(r);
          return;
        }

        enter(r, 'scan');
      } else if (p.last) {
        fail('遍历至末页仍未找到待核实课程', true);
      }
    }

    // 防止重复页、页码跳跃、跨页重复课程。
    if (
      r.pages.has(p.n) ||
      p.n !== r.from + r.pages.size ||
      p.keys.some(k => r.keys.has(k))
    ) {
      fail('重复页、重复课程或分页顺序异常', true);
    }

    r.pages.add(p.n);

    // prefix 仅用于恢复后的面板展示，不参与最终完成判定。
    const prefix = r.from > 1 ? s.before : null;

    const before = {
      n: r.keys.size + (prefix?.n || 0),
      sum: r.sum + (prefix?.sum || 0),
      all: r.all + (prefix?.all || 0)
    };

    for (const row of p.rows) {
      r.keys.add(row.key);
      r.sum += row.a;
      r.all += row.b;

      if (row.done) r.done++;
    }

    const target = p.rows.find(x => !x.done);
    const done = p.rows.filter(x => x.done).length;
    const known = before.n + p.rows.length;

    Object.assign(s, {
      seen: known,
      done: (prefix?.n || 0) + r.done,
      sum: r.sum + (prefix?.sum || 0),
      all: r.all + (prefix?.all || 0),
      total: p.count || (p.last ? known : 0),
      goal: p.goal,
      page: p.n,
      pageTotal: p.total || 0
    });

    say(
      s,
      '第 ' + p.n + '/' + (p.total || '?') +
      ' 页，已修满 ' + done + '/' +
      p.rows.length + ' 门'
    );

    // 当前页存在未完成课程，优先处理第一门。
    if (target && !s.verify) {
      if (!target.button?.isConnected) {
        fail('课程卡片已重建', true);
      }

      if (s.key !== target.key) {
        s.tries = 0;
        s.pending = null;
      }

      Object.assign(s, {
        key: target.key,
        file: target.file,
        cid: target.cid,
        b: target.b,
        title: target.name ||
          target.speaker ||
          '待详情页读取',
        section: '',
        phase: 'open',
        until: Date.now() + C.open,

        // 持久化原始页码、每页数量和此前已核实的统计。
        source: p.n,
        capacity: p.size,
        before
      });

      say(
        s,
        '第 ' + p.n + ' 页打开 ' + s.title +
        '，如被拦截请手动打开该课'
      );

      release();
      target.button.click();
      return;
    }

    if (target) r.skipped = true;

    // 本次分页修复的核心。
    // 当前页全部完成，只要仍有后续页，就继续向后扫描。
    if (!p.last) {
      r.expected = p.n + 1;
      return requestPage(r, p, r.expected);
    }

    // 从中间页恢复，只能用于继续学习。
    // 到达末页后，需要从第一页开始重新进行完整核验。
    if (r.from !== 1) {
      say(s, '已到末页，从首页逐页做最终核验');

      startPass(r);
      return;
    }

    // 最终完成条件必须全部成立。
    // 1. 没有待回写课程。
    // 2. 从第一页连续扫描至末页。
    // 3. 所有课程标识唯一。
    // 4. 已知总门数与实际扫描门数一致。
    // 5. 每一门课程均已修满。
    // 6. 全部课程实际学时与要求学时相等。
    if (
      s.verify ||
      r.skipped ||
      !r.keys.size ||
      r.pages.size !== p.n ||
      r.bound !== p.n ||
      (r.count && r.keys.size !== r.count) ||
      r.sum !== r.all ||
      s.done !== r.keys.size
    ) {
      fail('分页覆盖或学时核验不完整', true);
    }

    // 培训班汇总学时存在时，额外要求班级进度已达标。
    if (p.goal && !p.goal.done) {
      fail('课程已满，但班级汇总尚未达标', true);
    }

    s.mode = 'done';
    s.title = '';
    s.section = '';
    s.total = r.keys.size;

    say(
      s,
      '已确认全部 ' + p.n + ' 页、' +
      s.total + ' 门课程修满'
    );

    release();
  }

  // ==================== 七、播放器与自动静音 ====================

  const Media = {
    nodes: new Map(),
    frames: [],
    v: null,
    fault: '',

    // 关闭自动静音时，只撤销脚本自己设置的静音。
    mute(v) {
      const m = this.nodes.get(v);
      if (!m) return;

      if (!muted) {
        if (m.changed && v.muted) v.muted = false;
        m.changed = false;
      } else if (!v.muted) {
        m.changed = true;
        v.muted = true;
      }
    },

    preference(value) {
      muted = value;

      for (const v of this.nodes.keys()) {
        this.mute(v);
      }
    },

    add(v) {
      if (this.nodes.has(v)) {
        this.mute(v);
        return;
      }

      const m = {
        abort: new AbortController(),
        played: !v.paused,
        ended: v.ended
      };

      this.nodes.set(v, m);

      const on = e => {
        const type = e.type;

        if (type === 'loadstart' || type === 'emptied') {
          m.played = false;
          m.ended = false;
          m.buffer = false;
          m.manual = false;
          m.hidden = false;
        }

        if (
          /^(play|playing|loadstart|loadedmetadata|volumechange|canplay)$/
            .test(type)
        ) {
          this.mute(v);
        }

        if (type === 'playing') {
          m.played = true;
          m.buffer = false;
          m.manual = false;
          m.hidden = false;
          m.ended = false;
        }

        if (
          (type === 'waiting' || type === 'stalled') &&
          v.readyState < 3
        ) {
          m.buffer = true;
        }

        if (type === 'pause' && !v.ended) {
          m.manual = now() - touchAt < 2200;
          m.hidden = document.hidden;
        }

        if (type === 'ended') m.ended = true;

        wake();
      };

      for (const ev of [
        'loadstart',
        'emptied',
        'play',
        'playing',
        'loadedmetadata',
        'canplay',
        'volumechange',
        'waiting',
        'stalled',
        'pause',
        'ended',
        'error'
      ]) {
        v.addEventListener(ev, on, {
          signal: m.abort.signal
        });
      }

      this.mute(v);
    },

    // 检查播放器容器、同源 iframe 和开放式 Shadow DOM。
    refresh(p) {
      const root = p.kind === 'course' && Site.player();
      const seen = new Set();

      this.frames = [];
      this.fault = '';

      const visit = r => {
        if (r.matches?.('video,audio')) seen.add(r);

        for (const e of all('*', r)) {
          if (e.matches('video,audio')) seen.add(e);

          if (e.shadowRoot) visit(e.shadowRoot);

          if (e.matches('iframe') && shown(e)) {
            let d;

            try {
              d = e.contentDocument;
            } catch {}

            if (!d) {
              this.fault = '跨域播放器，请手动学习';
            } else {
              this.frames.push(d);
              visit(d);
            }
          }
        }
      };

      if (root) visit(root);

      // 清理已经被替换的播放器监听器。
      for (const [v, m] of this.nodes) {
        if (!seen.has(v)) {
          m.abort.abort();
          this.nodes.delete(v);
        }
      }

      for (const v of seen) this.add(v);

      const list = [...seen].filter(shown);

      if (!list.length && seen.size === 1) {
        list.push(...seen);
      }

      this.v = list.length === 1 ? list[0] : null;

      if (list.length > 1) {
        this.fault = '多个播放器同时可见，请核查';
      }

      dirty = false;
      scanAt = now() + 6000;
    }
  };

  // 尽早捕获媒体加载，减少播放器初始化时出现声音的机会。
  function early(e) {
    const v = e.target;

    if (
      v?.matches?.('video,audio') &&
      v.closest('.play-box,#videoPlayer') &&
      Site.route().kind === 'course'
    ) {
      Media.add(v);
      dirty = true;
      wake(0);
    }
  }

  for (const ev of ['loadstart', 'play', 'loadedmetadata']) {
    document.addEventListener(ev, early, true);
  }

  // ==================== 八、播放状态监测 ====================

  function playback(r, d) {
    const v = Media.v;
    const s = r.s;
    const m = Media.nodes.get(v);

    status = '等待播放器';

    if (!v || !m) {
      limit(r, C.load, '未找到可控制的媒体');
      return;
    }

    if (v.error) {
      fail('媒体错误 ' + v.error.code, v.error.code !== 4);
    }

    if (r.video !== v) {
      r.request = null;
      r.playError = '';
      r.video = v;
      r.pos = v.currentTime;
      r.progress = r.t;
      r.pausedAt = null;
    }

    // 视频结束只意味着进入同步等待。
    // 必须等待平台更新章节记录。
    if (
      v.ended ||
      m.ended ||
      d.cur.state === 'sync'
    ) {
      s.pending = {
        i: d.cur.i,
        name: d.cur.name,
        ended: !!(v.ended || m.ended)
      };

      say(s, '等待平台确认小节');
      enter(r, 'sync');
      return;
    }

    if (
      !v.paused &&
      Math.abs(v.currentTime - r.pos) > 0.04
    ) {
      r.pos = v.currentTime;
      r.progress = r.t;
      r.pausedAt = null;
      m.played = true;
    }

    if (r.playError === 'NotAllowedError') {
      fail('浏览器拒绝自动播放，请手动播放后继续');
    }

    if (
      r.playError ||
      (r.request && r.t - r.request.at > 15000)
    ) {
      fail('播放请求无响应', true);
    }

    if (v.paused && !v.seeking) {
      r.pausedAt ??= r.t;

      status = '等待播放器恢复';

      if (m.manual) {
        fail('检测到手动暂停');
      }

      if (
        r.t - r.pausedAt > C.resumeWait &&
        !r.request
      ) {
        // 后台暂停、未知暂停以及可能的主动确认，不强制恢复。
        if (m.hidden || (m.played && !m.buffer)) {
          fail('播放器暂停，请核查平台提示后继续');
        }

        if (r.plays >= C.retry + 1) {
          fail('播放恢复次数已达上限');
        }

        if (
          v.readyState >= 2 ||
          (!m.played && !r.plays)
        ) {
          r.plays++;

          Media.mute(v);

          const req = { at: r.t };
          r.request = req;

          say(
            s,
            m.buffer ? '缓冲后尝试恢复' : '请求播放'
          );

          Promise.resolve(v.play()).then(
            () => {
              if (run === r && r.request === req) {
                m.played = true;
              }
            },
            e => {
              if (run === r && r.request === req) {
                r.playError = e?.name || 'PlayError';
              }
            }
          ).finally(() => {
            if (r.request === req) r.request = null;
            wake();
          });
        }
      }
    } else {
      status = v.readyState < 3
        ? '等待缓冲'
        : '正在播放';
    }

    if (r.t - r.progress > C.stall) {
      fail(
        '视频长时间未推进',
        v.readyState < 3 || !!m.buffer
      );
    }

    // 随机间隔只读检查，不模拟鼠标、键盘或本人在场行为。
    if (!r.audit || r.t >= r.audit) {
      const a = Math.min(300, Math.max(1, C.auditMin));
      const b = Math.max(a, Math.min(300, C.auditMax));

      r.audit = r.t + 1000 * (
        a + Math.random() * (b - a)
      );

      say(
        s,
        '只读复核 ' + d.cur.label + ' · ' +
        d.h.a / 100 + '/' + d.h.b / 100 + ' 学时'
      );
    }
  }

  // ==================== 九、章节调度与课程返回 ====================

  function study(r, p) {
    const s = r.s;
    const d = Site.detail();

    status = '核对章节目录';

    if (Media.fault) fail(Media.fault);

    if (!d || (s.file && !d.file)) {
      r.missing ??= r.t;

      if (r.t - r.missing > C.load) {
        fail('目录或进度无法识别', true);
      }

      r.sig = '';
      return;
    }

    r.missing = null;

    if (
      (s.file && d.file !== s.file) ||
      (s.b && s.b !== d.h.b) ||
      (s.cid && s.cid !== p.cid)
    ) {
      fail('课程标识或学时不符');
    }

    if (r.stage === 'detail') {
      limit(r, C.load, '目录未稳定');

      if (!stable(r, d.sig)) return;

      s.cid = p.cid;
      s.file = d.file;
      s.b = d.h.b;
      s.phase = 'study';

      s.title = d.name ||
        s.title ||
        '首节 · ' + d.items[0].name;

      say(s, '目录共 ' + d.items.length + ' 节');

      enter(r, 'select');
    }

    if (r.stage === 'switch') {
      limit(r, C.switchWait, '切节超时');

      if (
        d.cur.i !== r.want ||
        !stable(r, d.sig)
      ) {
        status = '正在切换小节';
        return;
      }

      enter(r, 'select');
    }

    if (r.stage === 'watch') {
      const prev = d.items[r.item.i];

      if (prev?.name !== r.item.name) {
        fail('目录顺序发生变化');
      }

      if (prev.state === 'done') {
        s.tries = 0;
        s.pending = null;

        save(s);
        enter(r, 'select');
      } else if (
        d.cur.i !== prev.i ||
        d.h.done
      ) {
        s.pending = r.item;

        say(s, '等待上一节确认');
        enter(r, 'sync');
      } else {
        return playback(r, d);
      }
    }

    // 处理上一章节尚未同步的记录。
    if (s.pending) {
      const old = d.items[s.pending.i];

      if (old?.name !== s.pending.name) {
        fail('原小节与当前目录不符');
      }

      if (old.state === 'done') {
        s.pending = null;
        s.tries = 0;

        save(s);
        enter(r, 'select');
      } else if (
        s.pending.ended &&
        old.i === d.cur.i &&
        Media.v &&
        !Media.v.paused
      ) {
        Media.v.pause();
      }
    }

    const target = d.items.find(x => x.state !== 'done');

    if (
      s.pending ||
      (target && (
        target.state === 'sync' ||
        d.h.done
      )) ||
      (!target && !d.h.done)
    ) {
      if (r.stage !== 'sync') enter(r, 'sync');

      status = '等待平台更新章节及学时';

      limit(r, C.sync, '学时尚未同步');
      return;
    }

    // 课程详情的章节状态和总学时均已修满。
    if (!target && d.h.done) {
      Media.v?.pause();

      if (s.solo) {
        s.mode = 'done';

        say(s, '当前课程已修满，仅核实本课');

        release();
        return;
      }

      // 将待复核课程和原始页码交回列表页面。
      s.phase = 'check';
      s.verify = s.key;
      s.tries = 0;
      s.section = '';

      say(
        s,
        '详情已修满，返回第 ' + s.source + ' 页核对'
      );

      release();

      if (window.opener && !window.opener.closed) {
        window.close();
      }

      // 同标签页打开课程、或者浏览器不允许关闭标签时使用。
      if (s.home) {
        setTimeout(() => {
          const a = read();

          if (
            !window.closed &&
            !leaving &&
            a?.id === s.id &&
            a.mode === 'go' &&
            a.phase === 'check' &&
            Site.route().cid === s.cid
          ) {
            location.replace(s.home);
          }
        }, 500);
      }

      return;
    }

    // 优先等待网站自行切换章节，避免重复点击。
    limit(r, C.load, '小节选择不稳定');

    if (!stable(r, d.sig)) return;

    if (d.cur.i !== target.i) {
      if (++r.flips > d.items.length + 2) {
        fail('小节反复切换');
      }

      r.want = target.i;

      enter(r, 'switch');

      say(s, '进入第 ' + (target.i + 1) + ' 节');

      ($('.name', target.el) || target.el).click();
      return;
    }

    s.section = target.name;

    r.item = {
      i: target.i,
      name: target.name
    };

    r.video = null;
    r.plays = 0;
    r.request = null;
    r.playError = '';
    r.audit = 0;

    enter(r, 'watch');

    say(s, '学习第 ' + (target.i + 1) + ' 节');

    playback(r, d);
  }

  // ==================== 十、任务控制 ====================

  function control(k) {
    try {
      const p = Site.route();
      const prev = read();

      if (!navigator.locks) {
        fail('需要支持 Web Locks 的浏览器');
      }

      if (
        !p.key ||
        (k !== 'start' && !belongs(p, prev))
      ) {
        return;
      }

      const course = p.kind === 'course';

      const s = k === 'start'
        ? {
            scope: p.key,
            solo: course,
            cid: p.cid || '',
            home: p.home || '',
            name: p.name || '',
            logs: [],
            tries: 0
          }
        : prev;

      // 每次控制操作换一个任务版本，旧异步操作自动失效。
      s.id = crypto.randomUUID();

      if (k === 'pause' || k === 'stop') {
        s.mode = k;

        Media.v?.pause();

        say(
          s,
          k === 'pause' ? '已手动暂停' : '已停止'
        );
      } else {
        s.mode = 'go';
        s.tries = 0;
        s.phase = course ? 'study' : 'scan';

        if (!course) s.cid = '';

        touchAt = -Infinity;

        const m = Media.nodes.get(Media.v);

        if (m) {
          m.manual = false;
          m.hidden = false;
          m.buffer = false;
          m.played = !Media.v.paused;
        }

        say(
          s,
          k === 'start'
            ? '开始核查'
            : '按最新学时恢复'
        );
      }

      error = '';
      release();

      if (s.mode === 'go' && !course) {
        reload();
      } else {
        wake(0);
      }
    } catch (e) {
      error = e.msg || '任务存储不可用';
      wake();
    }
  }

  // ==================== 十一、悬浮控制面板 ====================

  let host;
  let ui;
  let oldTitle = '';

  function mount() {
    host = document.createElement('div');

    host.style.cssText =
      'position:fixed;right:12px;bottom:12px;' +
      'z-index:2147483646';

    ui = host.attachShadow({ mode: 'closed' });

    ui.innerHTML =
      '<style>' +
      'section{' +
        'width:min(345px,88vw);' +
        'max-height:76vh;' +
        'overflow:auto;' +
        'background:#142539;' +
        'color:#eff7ff;' +
        'border-radius:13px;' +
        'padding:13px;' +
        'box-shadow:0 4px 22px #0004;' +
        'font:13px/1.6 system-ui;' +
        'text-align:left' +
      '}' +
      'button{' +
        'border:0;' +
        'border-radius:6px;' +
        'padding:5px 10px;' +
        'background:#d7ecff;' +
        'color:#103651;' +
        'cursor:pointer;' +
        'margin:3px' +
      '}' +
      'button:disabled{opacity:.45}' +
      'b,strong{color:#80ebd2}' +
      'aside{color:#ffda91}' +
      'p,pre{' +
        'white-space:pre-wrap;' +
        'overflow-wrap:anywhere;' +
        'margin:6px 0' +
      '}' +
      'pre{' +
        'max-height:135px;' +
        'overflow:auto;' +
        'font:12px/1.5 system-ui;' +
        'background:#0b1728;' +
        'padding:7px' +
      '}' +
      'section.small{width:auto}' +
      '.small article{display:none}' +
      'label{cursor:pointer}' +
      '#stop{background:#ffd9d7}' +
      '</style>' +
      '<section>' +
        '<b></b> ' +
        '<button id="fold">收起</button>' +
        '<article>' +
          '<strong></strong> ' +
          '<label>' +
            '<input type="checkbox"> 自动静音' +
          '</label>' +
          '<p></p>' +
          '<aside></aside>' +
          '<button id="start">开始</button>' +
          '<button id="pause">暂停</button>' +
          '<button id="resume">继续</button>' +
          '<button id="stop">停止</button>' +
          '<pre></pre>' +
        '</article>' +
      '</section>';

    $('#fold', ui).onclick = e => {
      e.target.textContent =
        $('section', ui).classList.toggle('small')
          ? '展开'
          : '收起';
    };

    $('input', ui).onchange = e => {
      Media.preference(e.target.checked);

      try {
        localStorage.setItem(M, muted ? '1' : '0');
      } catch {
        error = '无法保存静音设置';
      }

      wake(0);
    };

    for (const k of ['start', 'pause', 'resume', 'stop']) {
      $('#' + k, ui).onclick = () => control(k);
    }

    document.documentElement.append(host);
  }

  function draw(p, s) {
    const mine = belongs(p, s);
    const warn = mine && s.mode === 'pause';

    if (warn && !oldTitle) {
      oldTitle = document.title;
      document.title = '【待处理】' + oldTitle;
    }

    if (!warn && oldTitle) {
      if (document.title === '【待处理】' + oldTitle) {
        document.title = oldTitle;
      }

      oldTitle = '';
    }

    if (!p.kind) {
      if (host) host.hidden = true;
      return;
    }

    if (!host) mount();

    host.hidden = false;

    const put = (q, v) => {
      const e = $(q, ui);

      if (e.textContent !== v) e.textContent = v;
    };

    const x = mine ? s : {};
    const v = Media.v;

    const phase = {
      go: '运行中',
      pause: '待处理',
      stop: '已停止',
      done: '已完成'
    }[x.mode] || '就绪';

    put('b', '学院助手 · ' + phase);

    $('input', ui).checked = muted;

    const box = p.kind === 'list'
      ? $('.class-box')
      : null;

    const info = box
      ? Pager.read(
          box,
          visible('.course-list > .item', box).length
        )
      : null;

    const page = info?.n || x.page;
    const total = info?.total || x.pageTotal || '?';

    const pg = run?.turn
      ? '翻页 ' + run.turn.from +
        ' → ' + run.turn.to + ' / ' + total
      : page
        ? '课程表 ' + page + ' / ' + total + ' 页'
        : p.kind === 'list'
          ? '课程表待扫描'
          : '独立课程';

    put('strong', pg);

    const stats = x.seen
      ? '已核对 ' + x.seen +
        ' 门，修满 ' + x.done +
        ' 门，总数 ' + (x.total || '待末页') +
        '\n已核对学时 ' + x.sum / 100 +
        '/' + x.all / 100 +
        '（' + (100 * x.sum / x.all).toFixed(1) + '%）\n'
      : '';

    const goal = x.goal
      ? '班级进度 ' + x.goal.a / 100 +
        '/' + x.goal.b / 100 + ' 学时\n'
      : '';

    const title = text($('.course-info .title'));

    put(
      'p',
      stats +
      goal +
      '课程 ' + (x.title || title || '—') +
      '\n章节 ' + (title || x.section || '—') +
      '\n视频 ' +
      (
        v
          ? time(v.currentTime) + ' / ' +
            time(v.duration) +
            (v.muted ? ' · 静音' : '')
          : '—'
      )
    );

    put(
      'aside',
      error ||
      (!p.key && '等待班级或课程标识') ||
      (run && status) ||
      x.msg ||
      Media.fault ||
      (
        s?.mode === 'go'
          ? '开始新任务将替换当前任务'
          : p.kind === 'list'
            ? '按课程表顺序核查全部分页'
            : '可单独学习当前课程'
      )
    );

    put('pre', (x.logs || []).join('\n'));

    $('#start', ui).disabled = !p.key || x.mode === 'go';
    $('#resume', ui).disabled = !warn;
    $('#pause', ui).disabled = x.mode !== 'go';
    $('#stop', ui).disabled = !warn && x.mode !== 'go';
  }

  // ==================== 十二、主状态机 ====================

  function step(r, p) {
    if (
      r.kind !== p.kind ||
      (r.kind === 'course' && r.cid !== p.cid) ||
      !belongs(p, r.s)
    ) {
      fail('页面已切换，请检查登录和课程');
    }

    const stamp = now();
    const gap = stamp - r.last;

    r.last = stamp;

    const pop = [
      Site.dialog(),
      ...Media.frames.map(f => Site.dialog(f))
    ].filter(Boolean);

    const prompt = pop.find(
      a => a !== 'wait' && a !== 'resume'
    );

    if (prompt) fail(prompt);

    // 后台保持网站原生播放行为。
    // 暂缓导航、翻页、重载和超时判定，避免浏览器节流误判。
    if (document.hidden) {
      r.hidden = true;

      status = '后台保留原生播放，回前台后核对';
      return;
    }

    if (navigator.onLine === false) {
      if (!r.offline) {
        r.wasPlaying = !!Media.v && !Media.v.paused;
      }

      r.offline = true;

      status = '网络断开，等待联网';
      return;
    }

    // 只累计有效运行时间。
    if (r.hidden || r.offline || gap > 8000) {
      if (r.offline && r.wasPlaying && Media.v) {
        const m = Media.nodes.get(Media.v);

        if (m && !m.manual && !m.hidden) {
          m.buffer = true;
        }
      }

      r.hidden = false;
      r.offline = false;
      r.progress = r.t;
      r.pausedAt = null;
      r.sig = '';
    } else {
      r.t += Math.max(0, gap);
    }

    // 加载遮罩或自动续播倒计时存在时，等待页面处理完毕。
    if (pop.length || Site.busy()) {
      r.busy ??= r.t;
      r.sig = '';

      status = pop.includes('resume')
        ? '等待网站自行续播'
        : r.turn
          ? '正在加载第 ' + r.turn.to + ' 页'
          : '等待页面加载';

      if (r.t - r.busy > C.load) {
        fail(status + '超时', !pop.length);
      }

      return;
    }

    if (r.busy != null) {
      const spent = r.t - r.busy;

      r.since += spent;

      if (r.turn) r.turn.at += spent;

      r.busy = null;
      r.progress = r.t;
    }

    if (p.kind === 'list') {
      scan(r);
    } else {
      study(r, p);
    }
  }

  // ==================== 十三、统一调度及错误恢复 ====================

  function pump() {
    due = Infinity;
    timer = 0;

    if (leaving || !document.documentElement) return;

    let delay = 5000;

    try {
      const p = Site.route();

      if (
        !p.kind &&
        !run &&
        !host &&
        !Media.nodes.size
      ) {
        return;
      }

      if (
        run?.kind === 'course' &&
        (
          p.kind !== 'course' ||
          p.cid !== run.cid ||
          !belongs(p, run.s)
        )
      ) {
        (run.video || Media.v)?.pause();
      }

      if (dirty || now() >= scanAt || !p.kind) {
        Media.refresh(p);
      }

      const s = read();

      // 其他标签页已经暂停、停止或替换了任务。
      if (
        run &&
        (
          s?.id !== run.s.id ||
          s?.mode !== 'go'
        )
      ) {
        if (run.kind === 'course') Media.v?.pause();

        release();
      }

      if (run) {
        const r = run;

        try {
          step(r, p);
        } catch (e) {
          if (run === r && read()?.id === r.s.id) {
            if (r.kind === 'course' && r.cid === p.cid) {
              Media.v?.pause();
            }

            const a = r.s;
            const msg = e.msg || '页面结构异常，请人工核查';

            if (
              e.retry &&
              a.tries < C.retry &&
              !document.hidden &&
              navigator.onLine !== false
            ) {
              a.tries++;

              say(
                a,
                msg + '，重载 ' + a.tries + '/' + C.retry
              );

              reload();
              return;
            }

            a.mode = 'pause';

            say(a, msg);

            release();
          }
        }
      } else if (!error) {
        claim(p, s);
      }

      draw(p, read());

      if (document.hidden) {
        delay = 12000;
      } else if (run) {
        delay = run.stage === 'watch' ? 1200 : 500;
      } else if (
        p.kind === 'course' &&
        Media.v &&
        !Media.v.paused
      ) {
        delay = 1500;
      } else if (s?.mode === 'go') {
        delay = 2500;
      }
    } catch {
      error = '存储或页面访问异常，请刷新核查';

      if (run) {
        Media.v?.pause();
        release();
      }

      if (ui) $('aside', ui).textContent = error;
    } finally {
      if (!leaving && (run || Site.route().kind)) {
        wake(delay);
      }
    }
  }

  // ==================== 十四、DOM 动态监听 ====================

  const observer = new MutationObserver(records => {
    for (const m of records) {
      const e = m.target.nodeType === 1
        ? m.target
        : m.target.parentElement;

      if (!e || e === host) continue;

      // 播放器被创建、删除或替换时立即重新绑定。
      if (
        m.type === 'childList' &&
        [...m.addedNodes, ...m.removedNodes].some(n =>
          n.nodeType === 1 &&
          (
            n.matches('video,audio,iframe,.play-box') ||
            n.querySelector('video,audio,iframe,.play-box')
          )
        )
      ) {
        dirty = true;
        wake(0);
        return;
      }

      // 忽略播放器时间文字、进度条等高频变化。
      if (e.closest?.('.video-js,.ivu-progress,head')) {
        continue;
      }

      if (
        run ||
        e.closest?.('.class-box,.list-box,.ivu-modal-wrap,#app')
      ) {
        wake(180);
        return;
      }
    }
  });

  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      'class',
      'hidden',
      'disabled',
      'aria-disabled',
      'aria-current',
      'aria-hidden',
      'src'
    ]
  });

  // ==================== 十五、浏览器事件与初始化 ====================

  // 识别用户主动操作，避免覆盖用户手动暂停。
  function touch(e) {
    if (
      e.isTrusted &&
      (
        e.target.closest?.(
          'video,audio,.vjs-play-control,.vjs-big-play-button'
        ) ||
        (
          e.type === 'keydown' &&
          ['Space', 'KeyK', 'MediaPlayPause'].includes(e.code)
        )
      )
    ) {
      touchAt = now();
    }
  }

  document.addEventListener('pointerdown', touch, true);
  document.addEventListener('keydown', touch, true);

  document.addEventListener('visibilitychange', () => {
    if (run) {
      run.hidden = true;
      run.last = now();
    }

    dirty = true;
    wake(0);
  });

  // 同源多个标签页之间同步控制状态和静音偏好。
  window.addEventListener('storage', e => {
    if (e.key === M) {
      Media.preference(e.newValue !== '0');
    }

    if (e.key === M || e.key === K || e.key === null) {
      wake(0);
    }
  });

  for (const event of [
    'hashchange',
    'popstate',
    'online',
    'offline',
    'focus',
    'pageshow'
  ]) {
    window.addEventListener(event, () => {
      if (event === 'pageshow') leaving = false;

      if (event === 'offline' && run) {
        run.wasPlaying = !!Media.v && !Media.v.paused;
        run.offline = true;
      }

      dirty = true;
      wake(0);
    });
  }

  window.addEventListener('pagehide', () => {
    leaving = true;

    clearTimeout(timer);
    due = Infinity;

    release();

    for (const m of Media.nodes.values()) {
      m.abort.abort();
    }

    Media.nodes.clear();
    Media.v = null;
    Media.frames = [];
    dirty = true;
  });

  document.addEventListener(
    'DOMContentLoaded',
    () => wake(0),
    { once: true }
  );

  wake(0);
})();
