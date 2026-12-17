// ==UserScript==
// @name         四川干部网络学院 · 通用学习助手
// @namespace    scgb.study.local
// @version      2.0.0
// @description  自动静音、课程与章节核查、有限恢复、跨标签任务协调
// @match        https://web.scgb.gov.cn/*
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  // ============================================================
  // 一、统一配置
  // ============================================================

  const C = {
    load: 90000,          // 页面加载超时，毫秒
    open: 100000,         // 等待新课程标签页接手
    sync: 60000,          // 等待平台学时同步
    stall: 50000,         // 播放停滞超时
    settle: 850,          // DOM 稳定观察时间
    switchWait: 30000,    // 章节切换超时
    resumeWait: 2600,     // 暂停后的观察时间
    retry: 2,             // 最大异常重试次数
    pages: 100,           // 最大扫描页数
    auditMin: 60,         // 随机只读检查最小间隔，秒
    auditMax: 240         // 随机只读检查最大间隔，秒
  };

  const K = 'scgb.assist.v2';
  const M = K + '.mute';

  // ============================================================
  // 二、公共工具
  // ============================================================

  const $ = (q, r = document) =>
    r?.querySelector(q);

  const all = (q, r = document) =>
    Array.from(r?.querySelectorAll(q) || []);

  const clean = s =>
    (s || '').replace(/\s+/g, '').trim();

  const text = e =>
    clean(e?.textContent);

  const shown = e =>
    !!e?.getClientRects().length &&
    getComputedStyle(e).visibility !== 'hidden';

  const tidy = v =>
    /^[\w.-]{1,100}$/.test(v || '') ? v : '';

  const now = () => performance.now();

  const fail = (msg, retry = false) => {
    throw { msg, retry };
  };

  const time = n => !Number.isFinite(n)
    ? '--'
    : [
        Math.floor(n / 3600),
        Math.floor(n / 60) % 60,
        Math.floor(n) % 60
      ].map(x => String(x).padStart(2, '0')).join(':');

  // 使用百分之一学时作为整数计算单位。
  // 班级总学时可以超过指标，单门课程异常超额则停止识别。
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

  // 章节状态分类。
  // 100%仍需等待平台正式显示已完成。
  function mark(s) {
    if (/^已完成(?:[（(]\d+(?:\.\d+)?[）)]学时)?$/.test(s)) {
      return 'done';
    }

    if (/^(未学习|未开始)$/.test(s)) {
      return 'todo';
    }

    const m = s.match(/^已学习[：:]?(\d+(?:\.\d+)?)%$/);

    return !m || +m[1] > 100
      ? ''
      : +m[1] === 100
        ? 'sync'
        : 'todo';
  }

  // 动态提取课程封面标识，不保存查询参数。
  function imageKey(img) {
    const src = img?.getAttribute('src') || '';

    if (!src || /^(data|blob):/i.test(src)) {
      return '';
    }

    const file = src.split(/[?#]/)[0].split('/').pop();

    return /^[\w.-]{4,150}\.(png|jpe?g|webp|avif)$/i.test(file)
      ? file
      : '';
  }

  // 从章节目录推导课程名称。
  // 多章节只有在去除分节后缀后名称一致时才采用。
  function titleOf(items) {
    const names = items.map(x => x.name);

    if (names.length === 1) return names[0];

    const base = names.map(n =>
      n.replace(
        /[（(](?:上|中|下|[一二三四五六七八九十\d]+)(?:集|篇|讲)?[）)]$/,
        ''
      )
    );

    return base[0] && base.every(x => x === base[0])
      ? base[0]
      : '';
  }

  // ============================================================
  // 三、四川干部网络学院页面适配层
  // 网站改版后优先维护本模块。
  // ============================================================

  const Site = {

    // 动态识别班级、课程及当前路由。
    route() {
      const [path, query] = location.hash.slice(1).split('?');

      const p = new URLSearchParams(query || location.search);

      const id = tidy(p.get('id'));
      const cls = tidy(p.get('classId'));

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
        const c = id || cls;

        const home = c && path === '/myClass'
          ? '/#/myClass?' +
            (id ? 'id' : 'classId') +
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
          cls: c,
          name,
          home,
          key: c
            ? 'class:' + c
            : name
              ? 'name:' + name
              : ''
        };
      }

      if (
        path === '/course' ||
        (other && $('.list-box .catalog') && this.player())
      ) {
        const cid =
          id ||
          tidy(p.get('courseId')) ||
          imageKey($('.list-box .r-box img.cover'));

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

      return {
        kind: '',
        key: ''
      };
    },

    // 检查真实的页面加载遮罩。
    busy() {
      return all('.el-loading-mask,.ivu-spin-fix').some(shown);
    },

    /*
     * 识别平台弹窗。
     * 普通断点续播倒计时由网站自行处理。
     * 无法确认性质的弹窗交给本人处理。
     */
    dialog(root = document) {
      const msg = all(
        '.ivu-message-notice,.el-message,' +
        '.ivu-notice-notice,[role="alert"]',
        root
      ).filter(shown).map(text).join('');

      if (
        /登录|认证|验证|签到|人脸|答题|访问限制|多端|重复播放|禁止|本人确认/
          .test(msg)
      ) {
        return '平台要求处理登录、验证或学习提示';
      }

      const ask = all(
        '.play-box button,' +
        '.play-box [role="button"],' +
        '.play-box .confirm-btn',
        root
      ).some(e =>
        shown(e) &&
        /^(继续|继续学习|确认学习|我在学习|点击验证|签到|继续观看)$/
          .test(text(e))
      );

      if (ask) {
        return '播放器要求确认，请本人操作';
      }

      const boxes = all(
        '.ivu-modal-wrap,' +
        '.el-dialog__wrapper,' +
        '.el-message-box__wrapper,' +
        'dialog[open],' +
        '.ivu-drawer-wrap,' +
        '[aria-modal="true"],' +
        '[role="alertdialog"],' +
        '[role="dialog"]',
        root
      ).filter(shown);

      const outer = boxes.filter(e =>
        !boxes.some(o => o !== e && o.contains(e))
      );

      if (!outer.length) {
        return all(
          '.ivu-modal-mask,.v-modal,.el-overlay',
          root
        ).some(shown)
          ? 'wait'
          : '';
      }

      const first = outer[0];

      const s = clean(first.innerText)
        .replace(/[\uE000-\uF8FF]/g, '');

      if (
        outer.length === 1 &&
        first.matches('.ivu-modal-wrap.error-modal') &&
        /^系统提示是否从(?:\d+小时)?\d+分\d+秒继续播放[?？]取消确定[（(]\d+[）)]$/
          .test(s)
      ) {
        return 'resume';
      }

      return '发现弹窗，请本人处理后再继续';
    },

    // 读取课程表当前页。
    page() {
      const box = $('.class-box');

      if (!box) return null;

      const title = text(
        $('.class-info .title-box .fw_bold', box)
      );

      const status = text(
        $('.class-detail-box .status', box)
      );

      const tab = text(
        $('.ivu-tabs-tab-active', box)
      );

      const filter = text(
        $('.tab .item.active', box)
      );

      if (!title) return null;

      if (status && status !== '进行中') {
        fail('班级状态为“' + status + '”，请核实');
      }

      if (
        (tab && tab !== '课程表') ||
        (filter && filter !== '全部')
      ) {
        fail('请选中“课程表”和“全部”后继续');
      }

      const goal = hours(
        text($('.class-info .c_red', box)?.parentElement),
        true
      );

      const pg = $(
        '.pages .ivu-page,.el-pagination',
        box
      );

      const n = pg
        ? +text(
            $(
              '.ivu-page-item-active,' +
              '.el-pager .active,' +
              '.el-pager .is-active',
              pg
            )
          )
        : 1;

      const size = parseInt(
        text($('.ivu-select-selected-value', pg)),
        10
      ) || 0;

      const next = $('.ivu-page-next,.btn-next', pg);

      const more = !!next && !this.disabled(next);

      const cards = all('.course-list > .item', box);

      if (
        !cards.length ||
        !n ||
        (pg && !next) ||
        (
          size &&
          (
            cards.length > size ||
            (more && cards.length !== size)
          )
        )
      ) {
        return null;
      }

      if (!pg && !goal) return null;

      const rows = [];

      for (const e of cards) {
        const img = $('.cover img', e);

        const file = imageKey(img);

        const cid = tidy(
          e.getAttribute('data-course-id')
        );

        const key = file || (cid ? 'cid:' + cid : '');

        const h = hours(
          text($('.info-box .progress,.progress', e))
        );

        const label = text(
          $('.cover-box span', e)
        ).match(/^学时数[：:](\d+(?:\.\d+)?)$/);

        if (
          !h ||
          !key ||
          (
            label &&
            Math.round(+label[1] * 100) !== h.b
          )
        ) {
          return null;
        }

        const name =
          text(
            $('.course-name,.course-title,.info-box .title', e)
          ) ||
          clean(
            e.getAttribute('data-course-title') ||
            img?.title ||
            img?.alt ||
            e.title
          );

        const speaker = text(
          $('.speaker .c-text,.speaker', e)
        );

        rows.push({
          key,
          file,
          cid,
          name,
          speaker,
          button: img || e,
          ...h
        });
      }

      return {
        title,
        goal,
        n,
        size,
        pg,
        next,
        more,
        rows,
        sig: rows.map(x =>
          x.key + '@' + x.a + '/' + x.b
        ).join('|')
      };
    },

    disabled(e) {
      return (
        !e ||
        e.disabled ||
        e.getAttribute('aria-disabled') === 'true' ||
        e.matches('.ivu-page-disabled,.is-disabled,.disabled')
      );
    },

    // 读取详情页、课程总学时及完整章节目录。
    detail() {
      const root = $('.list-box');

      if (!root) return null;

      const file = imageKey(
        $('.right .r-box img.cover', root)
      );

      const h = hours(
        text(
          $('.r-box .p-text,.right .progress .p-text', root)
        )
      );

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

      const title = text(
        $('.course-info .title', root)
      );

      if (title && title !== cur.name) {
        return null;
      }

      for (const item of items) {
        item.state = mark(item.label);

        if (!item.name || !item.state) {
          return null;
        }
      }

      const name =
        text(
          $('.r-box .course-title,.course-info .course-name', root)
        ) ||
        titleOf(items);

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
          ...items.map(i => i.name + i.state)
        ].join('|')
      };
    },

    player() {
      return $('.list-box .play-box,.play-box,#videoPlayer');
    }
  };

  // ============================================================
  // 四、任务持久化与作用域管理
  // ============================================================

  const read = () =>
    JSON.parse(localStorage.getItem(K) || 'null');

  const save = s =>
    localStorage.setItem(K, JSON.stringify(s));

  const say = (s, msg) => {
    s.msg = msg;

    s.logs = [
      new Date().toLocaleTimeString() + ' ' + msg,
      ...s.logs
    ].slice(0, 18);

    save(s);
  };

  /*
   * 防止不同培训班、不同课程之间发生任务串联。
   * 班级任务通过动态班级标识匹配。
   * 独立课程任务通过课程标识匹配。
   */
  function belongs(p, s) {
    if (!p.kind || !s || !p.key) {
      return false;
    }

    if (s.solo) {
      return (
        p.kind === 'course' &&
        p.cid === s.cid &&
        p.key === s.scope
      );
    }

    if (p.kind === 'list') {
      return p.key === s.scope;
    }

    if (s.cid && s.cid !== p.cid) {
      return false;
    }

    if (p.cls) {
      const file = imageKey(
        $('.list-box .r-box img.cover')
      );

      if (
        s.phase === 'open' &&
        s.file &&
        file &&
        file !== s.file
      ) {
        return false;
      }

      return p.key === s.scope;
    }

    return (
      !!s.file &&
      imageKey($('.list-box .r-box img.cover')) === s.file
    );
  }

  let muted = true;
  let error = '';
  let status = '';
  let run = null;
  let claiming = false;
  let leaving = false;

  let timer = 0;
  let due = Infinity;
  let dirty = true;
  let scanAt = 0;
  let recentTouch = -Infinity;

  try {
    muted = localStorage.getItem(M) !== '0';
  } catch {
    error = '无法使用站点存储';
  }

  // 统一唤醒调度器，避免多个轮询定时器并存。
  function wake(ms = 30) {
    if (leaving || due <= now() + ms) {
      return;
    }

    clearTimeout(timer);

    due = now() + ms;
    timer = setTimeout(pump, ms);
  }

  // ============================================================
  // 五、播放器管理与自动静音
  // ============================================================

  const Media = {
    nodes: new Map(),
    frames: [],
    blocked: false,
    v: null,
    fault: '',

    /*
     * 静音只操作HTMLMediaElement.muted。
     * 不修改音量数值、播放位置、播放速率和平台学习记录。
     * 关闭开关时保留媒体原本的静音状态。
     */
    mute(v) {
      const meta = this.nodes.get(v);

      if (!meta) return;

      if (!muted) {
        if (meta.changed && v.muted) {
          v.muted = false;
        }

        meta.changed = false;
      } else if (!v.muted) {
        meta.changed = true;
        v.muted = true;
      }
    },

    // 每个媒体节点只注册一次事件。
    add(v) {
      if (this.nodes.has(v)) {
        this.mute(v);
        return;
      }

      const m = {
        changed: false,
        abort: new AbortController(),
        buffer: false,
        manual: false,
        hidden: false,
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
          m.manual = now() - recentTouch < 2200;
          m.hidden = document.hidden;
        }

        if (type === 'ended') {
          m.ended = true;
        }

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

    /*
     * 扫描播放器区域。
     * 支持原生video、audio、Video.js、同源iframe及开放Shadow DOM。
     */
    refresh(p) {
      const root =
        p.kind === 'course' &&
        Site.player();

      const seen = new Set();

      this.frames = [];
      this.blocked = false;
      this.fault = '';

      const visit = r => {
        if (r.matches?.('video,audio')) {
          seen.add(r);
        }

        for (const el of all('*', r)) {
          if (el.matches('video,audio')) {
            seen.add(el);
          }

          if (el.shadowRoot) {
            visit(el.shadowRoot);
          }

          if (el.matches('iframe') && shown(el)) {
            let d;

            try {
              d = el.contentDocument;
            } catch {
              d = null;
            }

            if (!d) {
              this.blocked = true;
            } else {
              this.frames.push(d);
              visit(d);
            }
          }
        }
      };

      if (root) {
        visit(root);
      }

      // 播放器更换时释放旧节点及其全部事件。
      for (const [v, m] of this.nodes) {
        if (!seen.has(v)) {
          m.abort.abort();
          this.nodes.delete(v);
        }
      }

      for (const v of seen) {
        this.add(v);
      }

      const list = [...seen].filter(shown);

      if (!list.length && seen.size === 1) {
        list.push(...seen);
      }

      this.v = list.length === 1
        ? list[0]
        : null;

      if (this.blocked) {
        this.fault = '跨域播放器无法核查，请手动学习';
      } else if (list.length > 1) {
        this.fault = '多个播放器同时可见，请手动选择';
      }

      dirty = false;
      scanAt = now() + 6000;
    },

    preference(value) {
      muted = value;

      for (const v of this.nodes.keys()) {
        this.mute(v);
      }
    }
  };

  // 在页面初始化早期捕获播放器加载事件，尽早执行静音。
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

  for (const ev of [
    'loadstart',
    'play',
    'loadedmetadata'
  ]) {
    document.addEventListener(ev, early, true);
  }

  // ============================================================
  // 六、悬浮控制面板
  // ============================================================

  let host;
  let ui;
  let oldTitle = '';

  function panel() {
    host = document.createElement('div');

    host.style.cssText =
      'position:fixed;' +
      'right:12px;' +
      'bottom:12px;' +
      'z-index:2147483646';

    ui = host.attachShadow({
      mode: 'closed'
    });

    ui.innerHTML = `
      <style>
        section {
          width: min(340px, 88vw);
          max-height: 76vh;
          overflow: auto;
          background: #142539;
          color: #eff7ff;
          border-radius: 13px;
          padding: 13px;
          box-shadow: 0 4px 22px #0004;
          font: 13px/1.6 system-ui;
          text-align: left;
        }

        button {
          border: 0;
          border-radius: 6px;
          padding: 5px 10px;
          background: #d7ecff;
          color: #103651;
          cursor: pointer;
          margin: 3px;
        }

        button:disabled {
          opacity: .43;
          cursor: default;
        }

        b {
          color: #80ebd2;
        }

        aside {
          color: #ffda91;
        }

        p, pre {
          white-space: pre-wrap;
          overflow-wrap: anywhere;
          margin: 6px 0;
        }

        pre {
          max-height: 124px;
          overflow: auto;
          font: 12px/1.5 system-ui;
          background: #0b1728;
          padding: 7px;
        }

        section.small {
          width: auto;
        }

        .small article {
          display: none;
        }

        label {
          cursor: pointer;
        }

        input {
          accent-color: #32c6a0;
          vertical-align: middle;
        }

        #stop {
          background: #ffd9d7;
          color: #842c29;
        }

        #start, #resume {
          background: #a7eddc;
          color: #104939;
        }
      </style>

      <section>
        <b></b>
        <button id="fold">收起</button>

        <article>
          <label>
            <input type="checkbox">
            自动静音
          </label>

          <p></p>
          <aside></aside>

          <button id="start">开始</button>
          <button id="pause">暂停</button>
          <button id="resume">继续</button>
          <button id="stop">停止</button>

          <pre></pre>
        </article>
      </section>
    `;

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
        error = '静音设置无法持久化';
      }

      wake(0);
    };

    for (const k of [
      'start',
      'pause',
      'resume',
      'stop'
    ]) {
      $('#' + k, ui).onclick = () => control(k);
    }

    document.documentElement.append(host);
  }

  function draw(p, s) {
    const mine = belongs(p, s);

    const warn =
      mine &&
      s.mode === 'pause';

    // 后台出现人工处理要求时，通过标签标题提示。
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

    if (!host) panel();

    host.hidden = false;

    const set = (q, v) => {
      const e = $(q, ui);

      if (e.textContent !== v) {
        e.textContent = v;
      }
    };

    const x = mine ? s : {};
    const v = Media.v;

    const stats = x.total
      ? '已完成 ' + x.done + '/' + x.total + ' 门 · ' +
        x.sum / 100 + '/' + x.all / 100 +
        ' 学时（' +
        (100 * x.sum / x.all).toFixed(1) +
        '%）\n'
      : '';

    const goal = x.goal
      ? '班级进度 ' +
        x.goal.a / 100 + '/' +
        x.goal.b / 100 +
        ' 学时\n'
      : '';

    const title = text(
      $('.course-info .title')
    );

    const mode = {
      go: '运行中',
      pause: '待处理',
      stop: '已停止',
      done: '已完成'
    }[x.mode] || '就绪';

    set('b', '学院助手 · ' + mode);

    $('input', ui).checked = muted;

    set(
      'p',
      stats +
      goal +
      '课程 ' + (x.title || title || '—') +
      '\n章节 ' + (title || x.section || '—') +
      '\n视频 ' +
      (
        v
          ? time(v.currentTime) +
            ' / ' +
            time(v.duration) +
            (v.muted ? ' · 静音' : '')
          : '—'
      )
    );

    set(
      'aside',
      error ||
      (!p.key && '等待可识别的班级或课程标识') ||
      (run && status) ||
      x.msg ||
      Media.fault ||
      (
        s?.mode === 'go'
          ? '开始新任务将替换另一项任务'
          : p.kind === 'list'
            ? '按课程表顺序核查全部课程'
            : '可单独学习当前课程'
      )
    );

    set(
      'pre',
      (x.logs || []).join('\n')
    );

    $('#start', ui).disabled =
      !p.key || x.mode === 'go';

    $('#resume', ui).disabled =
      !warn;

    $('#pause', ui).disabled =
      x.mode !== 'go';

    $('#stop', ui).disabled =
      !warn && x.mode !== 'go';
  }

  // ============================================================
  // 七、任务控制与锁释放
  // ============================================================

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

      const solo = p.kind === 'course';

      const s = k === 'start'
        ? {
            scope: p.key,
            solo,
            cls: p.cls,
            cid: p.cid || '',
            home: p.home || '',
            name: p.name || '',
            logs: [],
            tries: 0
          }
        : prev;

      // 每次控制操作生成新版本，旧异步请求随即失效。
      s.id = crypto.randomUUID();

      if (k === 'pause' || k === 'stop') {
        s.mode = k;

        Media.v?.pause();

        say(
          s,
          k === 'pause'
            ? '已手动暂停'
            : '已停止'
        );
      } else {
        s.mode = 'go';
        s.tries = 0;
        s.phase = solo ? 'study' : 'scan';

        if (!solo) s.cid = '';

        recentTouch = -Infinity;

        const m = Media.nodes.get(Media.v);

        if (m) {
          m.manual = false;
          m.hidden = false;
          m.played = !Media.v.paused;
          m.buffer = false;
        }

        say(
          s,
          k === 'start'
            ? '开始核查'
            : '恢复任务，重新核对进度'
        );
      }

      error = '';

      release();

      if (s.mode === 'go' && !solo) {
        reload();
      } else {
        wake(0);
      }
    } catch (e) {
      error = e.msg || '任务存储不可用';
      wake();
    }
  }

  // ============================================================
  // 八、状态机及跨标签页互斥
  // ============================================================

  function enter(r, stage) {
    r.stage = stage;
    r.since = r.t;
    r.sig = '';
    r.stableAt = r.t;
  }

  // 多次观察一致的数据后才允许执行下一步。
  function stable(r, sig) {
    if (r.sig !== sig) {
      r.sig = sig;
      r.stableAt = r.t;
      return false;
    }

    return r.t - r.stableAt >= C.settle;
  }

  function limit(r, ms, msg) {
    if (r.t - r.since > ms) {
      fail(msg, true);
    }
  }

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
          q.kind !== p.kind
        ) {
          return;
        }

        return new Promise(unlock => {
          run = {
            s: a,
            unlock,
            kind: q.kind,
            cid: q.cid,

            // 有效观察时间。
            t: 0,
            last: now(),
            since: 0,

            stage: q.kind === 'list'
              ? 'scan'
              : 'detail',

            rows: new Map(),
            expected: 1,
            flips: 0,
            hidden: false,
            offline: false,
            plays: 0
          };

          wake(0);
        });
      }
    ).catch(() => {
      error = '不能取得任务锁，请核对浏览器权限';
    }).finally(() => {
      claiming = false;
      wake(1800);
    });
  }

  // ============================================================
  // 九、通用课程表扫描
  // ============================================================

  function scan(r, p) {
    const s = r.s;

    if (s.phase === 'open') {
      fail('课程页未接手，请允许本站弹窗后继续');
    }

    if (
      s.phase === 'study' ||
      s.phase === 'check'
    ) {
      s.phase = 'scan';
      s.cid = '';

      save(s);
      reload();
      return;
    }

    const check = r.stage === 'credit';

    status = check
      ? '等待列表学时同步'
      : '正在核查第 ' + r.expected + ' 页';

    limit(
      r,
      check ? C.sync : C.load,
      check
        ? '列表学时尚未同步'
        : '课程表不完整或分页超时'
    );

    const page = Site.page();

    /*
     * 实站翻页时先改变页码，再异步刷新卡片。
     * 防止旧课程被当做下一页新数据。
     */
    if (
      !page ||
      page.n !== r.expected ||
      page.sig === r.old
    ) {
      r.sig = '';
      return;
    }

    if (s.name && s.name !== page.title) {
      fail('班级标题发生变化');
    }

    if (
      !stable(
        r,
        page.n + '|' + page.sig + '|' + page.more
      )
    ) {
      return;
    }

    if (check) {
      if (
        page.rows.some(x =>
          x.key === s.verify &&
          x.done
        )
      ) {
        reload();
      }

      return;
    }

    function turn(btn, n) {
      if (Site.disabled(btn)) {
        fail('分页控件不可用');
      }

      r.expected = n;
      r.old = page.sig;

      enter(r, r.stage);

      btn.click();
    }

    if (r.stage === 'scan') {
      s.name = page.title;

      if (
        r.size !== undefined &&
        r.size !== page.size
      ) {
        fail('分页容量已更改，请重新扫描');
      }

      r.size = page.size;

      for (const x of page.rows) {
        if (r.rows.has(x.key)) {
          fail('课程标识重复，无法安全区分');
        }

        r.rows.set(x.key, {
          a: x.a,
          b: x.b,
          done: x.done
        });

        if (!x.done && !r.first) {
          r.first = {
            key: x.key,
            page: page.n,
            sig: page.sig
          };
        }
      }

      if (page.more) {
        if (page.n >= C.pages) {
          fail('超过分页安全上限');
        }

        return turn(
          page.next,
          page.n + 1
        );
      }

      const rows = [...r.rows.values()];

      Object.assign(s, {
        total: rows.length,
        done: rows.filter(x => x.done).length,
        sum: rows.reduce((n, x) => n + x.a, 0),
        all: rows.reduce((n, x) => n + x.b, 0),
        goal: page.goal
      });

      say(
        s,
        '课程表已修满 ' +
        s.done + '/' + s.total + ' 门'
      );

      // 已完成课程返回列表后必须再次核实。
      if (s.verify) {
        if (!r.rows.get(s.verify)?.done) {
          enter(r, 'credit');
          return;
        }

        s.verify = '';
        s.tries = 0;
        s.pending = null;

        save(s);
      }

      if (!r.first) {
        if (page.goal && !page.goal.done) {
          fail('课程已满，但班级指标尚未确认', true);
        }

        s.mode = 'done';
        s.title = '';
        s.section = '';

        say(s, '已核实课程表全部学时');

        release();
        return;
      }

      enter(r, 'back');
    }

    // 返回第一门未完成课程所在页。
    const target = r.first;

    if (target.page !== page.n) {
      const jump = all(
        '.ivu-page-item,.el-pager li.number',
        page.pg
      ).find(e => +text(e) === target.page);

      return jump
        ? turn(jump, target.page)
        : turn(
            $('.ivu-page-prev,.btn-prev', page.pg),
            page.n - 1
          );
    }

    const row = page.rows.find(
      x => x.key === target.key
    );

    if (
      !row ||
      row.done ||
      page.sig !== target.sig ||
      !row.button?.isConnected
    ) {
      fail('开课前数据改变，需重新扫描', true);
    }

    if (row.key !== s.key) {
      s.pending = null;
      s.tries = 0;
    }

    Object.assign(s, {
      key: row.key,
      file: row.file,
      cid: row.cid,
      b: row.b,
      title:
        row.name ||
        row.speaker ||
        '待详情页读取',
      section: '',
      phase: 'open',
      until: Date.now() + C.open
    });

    say(
      s,
      '等待课程页接手，被拦截时可手动打开 ' +
      s.title
    );

    // 释放列表页执行权，交给即将打开的课程页。
    release();

    // 通过平台原生入口进入课程。
    row.button.click();
  }

  // ============================================================
  // 十、视频播放状态管理
  // ============================================================

  function playback(r, d) {
    const v = Media.v;
    const s = r.s;
    const m = Media.nodes.get(v);

    status = '等待当前播放器';

    if (Media.fault) {
      fail(Media.fault);
    }

    if (!v || !m) {
      limit(r, C.load, '没有找到受支持的媒体元素');
      return;
    }

    if (v.error) {
      if (v.error.code === 4) {
        fail('媒体格式或来源不支持');
      }

      fail('媒体错误 ' + v.error.code, true);
    }

    // 播放器被网站重新创建时重置旧媒体观察状态。
    if (r.video !== v) {
      r.request = null;
      r.playError = '';

      r.video = v;
      r.pos = v.currentTime;
      r.progress = r.t;
      r.pausedAt = null;
    }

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

      say(s, '视频进入完成核实阶段，等待目录确认');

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

    if (r.playError) {
      if (r.playError === 'NotAllowedError') {
        fail('浏览器拒绝自动播放，请手动播放后继续');
      }

      fail('播放请求未完成，需重新加载', true);
    }

    if (
      r.request &&
      r.t - r.request.at > 15000
    ) {
      fail('播放器无响应', true);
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
        /*
         * 不强制恢复平台在后台主动做出的暂停。
         * 已播放过且没有缓冲证据的暂停也需人工核实。
         */
        if (
          m.hidden ||
          (m.played && !m.buffer)
        ) {
          fail('播放器已暂停，原因未确认。请核对页面后继续');
        }

        if (r.plays >= C.retry + 1) {
          fail('恢复次数已达上限，请手动播放');
        }

        if (
          v.readyState >= 2 ||
          (!m.played && !r.plays)
        ) {
          r.plays++;

          Media.mute(v);

          const req = {
            at: r.t
          };

          r.request = req;

          say(
            s,
            m.buffer
              ? '缓冲后尝试恢复'
              : '请求正常播放'
          );

          Promise.resolve(v.play()).then(
            () => {
              if (
                run === r &&
                r.request === req
              ) {
                m.played = true;
              }
            },

            e => {
              if (
                run === r &&
                r.request === req
              ) {
                r.playError =
                  e?.name || 'PlayError';
              }
            }
          ).finally(() => {
            if (r.request === req) {
              r.request = null;
            }

            wake();
          });
        }
      }
    } else {
      status = v.readyState < 3
        ? '等待缓冲'
        : '正在播放';
    }

    // 仅使用有效观察时间判断停滞。
    if (r.t - r.progress > C.stall) {
      if (
        v.readyState < 3 ||
        m.buffer
      ) {
        fail('缓冲长时间未恢复', true);
      }

      fail('播放时间没有推进，请检查播放器或平台提示');
    }

    /*
     * 随机间隔只读检查。
     * 不模拟鼠标、键盘或学习者在线活动。
     */
    if (!r.audit || r.t >= r.audit) {
      const a = Math.min(
        300,
        Math.max(1, C.auditMin)
      );

      const b = Math.max(
        a,
        Math.min(300, C.auditMax)
      );

      r.audit =
        r.t +
        1000 * (a + Math.random() * (b - a));

      say(
        s,
        '只读复核 ' +
        d.cur.label +
        ' · ' +
        d.h.a / 100 + '/' +
        d.h.b / 100 +
        ' 学时'
      );
    }
  }

  // ============================================================
  // 十一、章节调度、进度核实及跨课程切换
  // ============================================================

  function study(r, p) {
    const s = r.s;
    const d = Site.detail();

    status = '等待章节目录与播放器';

    if (Media.fault) {
      fail(Media.fault);
    }

    if (
      !d ||
      (s.file && !d.file)
    ) {
      r.missing ??= r.t;

      if (r.t - r.missing > C.load) {
        fail('目录、进度或课程类型无法识别', true);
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
      fail('课程标识、封面或总学时不一致');
    }

    if (r.stage === 'detail') {
      limit(r, C.load, '目录没有稳定');

      if (!stable(r, d.sig)) return;

      s.cid = p.cid;
      s.file = d.file;
      s.b = d.h.b;
      s.phase = 'study';

      s.title =
        d.name ||
        s.title ||
        '首节 · ' + d.items[0].name;

      say(
        s,
        '已核对目录，共 ' +
        d.items.length +
        ' 节'
      );

      enter(r, 'select');
    }

    if (r.stage === 'switch') {
      limit(r, C.switchWait, '切换小节超时');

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
        // 网站可能自行切节，保留上一节待确认状态。
        s.pending = r.item;

        say(s, '章节已变化，等待原小节确认');

        enter(r, 'sync');
      } else {
        return playback(r, d);
      }
    }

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
        /*
         * 只有确实播放结束且仍待入账的原小节
         * 才阻止网站刷新后的重复播放。
         */
        Media.v.pause();
      }
    }

    const target = d.items.find(
      x => x.state !== 'done'
    );

    if (
      s.pending ||
      (
        target &&
        (
          target.state === 'sync' ||
          d.h.done
        )
      ) ||
      (!target && !d.h.done)
    ) {
      if (r.stage !== 'sync') {
        enter(r, 'sync');
      }

      status = '等待平台更新小节及课程学时';

      limit(
        r,
        C.sync,
        '进度仍未同步，请复核'
      );

      return;
    }

    // 章节和详情页学时都完成。
    if (!target && d.h.done) {
      Media.v?.pause();

      // 独立课程模式到此结束。
      if (s.solo) {
        s.mode = 'done';

        say(s, '当前课程已由详情页确认修满');

        release();
        return;
      }

      // 班级任务需要返回课程表核实。
      s.phase = 'check';
      s.verify = s.key;
      s.tries = 0;
      s.section = '';

      say(s, '详情已修满，返回班级复核');

      release();

      if (
        window.opener &&
        !window.opener.closed
      ) {
        window.close();
      }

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

    /*
     * 网站本身可能已经完成自动切节。
     * 等待目录稳定后再判断是否需要点击。
     */
    status = '核对下一节';

    limit(r, C.load, '小节选择不稳定');

    if (!stable(r, d.sig)) return;

    if (d.cur.i !== target.i) {
      if (++r.flips > d.items.length + 2) {
        fail('小节反复切换，请人工核查');
      }

      r.want = target.i;

      enter(r, 'switch');

      say(
        s,
        '进入第 ' +
        (target.i + 1) +
        ' 节'
      );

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

    say(
      s,
      '学习第 ' +
      (target.i + 1) +
      ' 节'
    );

    playback(r, d);
  }

  // ============================================================
  // 十二、后台、网络及有效时间管理
  // ============================================================

  function step(r, p) {
    if (
      r.kind !== p.kind ||
      (
        r.kind === 'course' &&
        r.cid !== p.cid
      ) ||
      !belongs(p, r.s)
    ) {
      fail('页面已切换，请检查登录状态并重新核对');
    }

    const stamp = now();
    const gap = stamp - r.last;

    r.last = stamp;

    // 优先检查人工交互要求。
    const pop = [
      Site.dialog(),
      ...Media.frames.map(f => Site.dialog(f))
    ].filter(Boolean);

    const prompt = pop.find(
      a => a !== 'wait' && a !== 'resume'
    );

    if (prompt) {
      fail(prompt);
    }

    /*
     * 页面隐藏时保留播放器的自然行为。
     *
     * 不主动暂停正常播放的视频。
     * 不强制恢复平台在后台做出的暂停。
     * 不修改document.hidden或visibilityState。
     * 不执行后台自动切节或自动开课。
     */
    if (document.hidden) {
      r.hidden = true;

      status = '后台保留原生播放，回前台后复核';

      return;
    }

    // 网络断开期间停止计算故障等待时间。
    if (navigator.onLine === false) {
      if (!r.offline) {
        r.wasPlaying =
          !!Media.v &&
          !Media.v.paused;
      }

      r.offline = true;

      status = '网络断开，等待重新联网';

      return;
    }

    /*
     * 后台恢复、网络恢复和浏览器长时间挂起时
     * 重建时间基线，避免错误累计超时。
     */
    if (
      r.hidden ||
      r.offline ||
      gap > 8000
    ) {
      if (
        r.offline &&
        r.wasPlaying &&
        Media.v
      ) {
        const m = Media.nodes.get(Media.v);

        if (
          m &&
          !m.manual &&
          !m.hidden
        ) {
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

    if (
      pop.length ||
      Site.busy()
    ) {
      r.busy ??= r.t;

      r.sig = '';

      status = pop.includes('resume')
        ? '等待网站自行续播'
        : '等待页面加载';

      if (r.t - r.busy > C.load) {
        fail(
          '页面加载或弹窗等待超时',
          !pop.length
        );
      }

      return;
    }

    if (r.busy != null) {
      r.since += r.t - r.busy;
      r.busy = null;
      r.progress = r.t;
    }

    if (p.kind === 'list') {
      scan(r, p);
    } else {
      study(r, p);
    }
  }

  // ============================================================
  // 十三、统一事件调度器及异常恢复
  // ============================================================

  function pump() {
    due = Infinity;
    timer = 0;

    if (
      leaving ||
      !document.documentElement
    ) {
      return;
    }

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

      /*
       * 路由切换时先暂停旧播放器，
       * 再释放旧节点监听器。
       */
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

      if (
        dirty ||
        now() >= scanAt ||
        !p.kind
      ) {
        Media.refresh(p);
      }

      const s = read();

      // 其他标签页的暂停、停止及新任务操作优先。
      if (
        run &&
        (
          s?.id !== run.s.id ||
          s?.mode !== 'go'
        )
      ) {
        if (run.kind === 'course') {
          Media.v?.pause();
        }

        release();
      }

      if (run) {
        const r = run;

        try {
          step(r, p);
        } catch (e) {
          if (
            run === r &&
            read()?.id === r.s.id
          ) {
            if (
              r.kind === 'course' &&
              r.cid === p.cid
            ) {
              Media.v?.pause();
            }

            const a = r.s;

            const msg =
              e.msg ||
              '页面结构异常，请人工核对';

            /*
             * 只对明确允许重试的异常进行重载。
             * 重试次数保存在任务状态中，刷新不会清零。
             */
            if (
              e.retry &&
              a.tries < C.retry &&
              !document.hidden &&
              navigator.onLine !== false
            ) {
              a.tries++;

              say(
                a,
                msg +
                '，重载 ' +
                a.tries +
                '/' +
                C.retry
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

      /*
       * 自适应调度间隔。
       * 媒体事件和DOM变化可以提前唤醒。
       */
      if (document.hidden) {
        delay = 12000;
      } else if (run) {
        delay = run.stage === 'watch'
          ? 1200
          : 500;
      } else if (
        p.kind === 'course' &&
        Media.v &&
        !Media.v.paused
      ) {
        delay = 1500;
      } else if (s?.mode === 'go') {
        delay = 2500;
      }
    } catch (e) {
      error = '存储或页面访问异常，请刷新核查';

      if (run) {
        Media.v?.pause();
        release();
      }

      if (ui) {
        $('aside', ui).textContent = error;
      }
    } finally {
      if (
        !leaving &&
        (run || Site.route().kind)
      ) {
        wake(delay);
      }
    }
  }

  // ============================================================
  // 十四、DOM变化监听
  // ============================================================

  const observer = new MutationObserver(records => {
    for (const m of records) {
      const e = m.target.nodeType === 1
        ? m.target
        : m.target.parentElement;

      if (!e || e === host) continue;

      // 新播放器、iframe或媒体元素出现时立即重新扫描。
      if (
        m.type === 'childList' &&
        [
          ...m.addedNodes,
          ...m.removedNodes
        ].some(n =>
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

      // 忽略视频进度条和普通动画造成的高频变化。
      if (
        e.closest?.('.video-js,.ivu-progress,head')
      ) {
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
      'aria-hidden'
    ]
  });

  // ============================================================
  // 十五、用户操作、SPA路由和浏览器生命周期
  // ============================================================

  // 仅观察真实用户操作，不生成虚假交互事件。
  function touch(e) {
    if (
      e.isTrusted &&
      (
        e.target.closest?.(
          'video,audio,.vjs-play-control,.vjs-big-play-button'
        ) ||
        (
          e.type === 'keydown' &&
          [
            'Space',
            'KeyK',
            'MediaPlayPause'
          ].includes(e.code)
        )
      )
    ) {
      recentTouch = now();
    }
  }

  document.addEventListener(
    'pointerdown',
    touch,
    true
  );

  document.addEventListener(
    'keydown',
    touch,
    true
  );

  /*
   * 页面可见性改变只更新观察基线。
   * 不因为切换标签、窗口或最小化而主动暂停播放器。
   */
  document.addEventListener('visibilitychange', () => {
    if (run) {
      run.hidden = true;
      run.last = now();
    }

    dirty = true;
    wake(0);
  });

  // 其他标签页修改任务状态或静音设置时立即同步。
  window.addEventListener('storage', e => {
    if (e.key === M) {
      Media.preference(e.newValue !== '0');
    }

    if (
      e.key === M ||
      e.key === K ||
      e.key === null
    ) {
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
      if (event === 'pageshow') {
        leaving = false;
      }

      if (event === 'offline' && run) {
        run.wasPlaying =
          !!Media.v &&
          !Media.v.paused;

        run.offline = true;
      }

      dirty = true;
      wake(0);
    });
  }

  // 页面真正退出时释放绑定和任务锁。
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

  // ============================================================
  // 十六、初始化
  // ============================================================

  document.addEventListener(
    'DOMContentLoaded',
    () => wake(0),
    { once: true }
  );

  wake(0);

})();
