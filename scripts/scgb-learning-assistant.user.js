// ==UserScript==
// @name         四川干部网络学院 · 青川专题班学习助手
// @namespace    scgb.qingchuan.local
// @version      1.0.0
// @description  前台辅助选课、续播、核对学时，遇到人工确认暂停
// @match        https://web.scgb.gov.cn/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  // ==================== 一、集中配置 ====================

  const C = {
    id: '01a25996-d94b-7b33-a7aa-c729111d575c',
    name: '青川县2026年全县乡科级党政领导干部、一级主任科员及相当层次职级以下公务员网络专题培训班',

    load: 90000,       // 页面加载超时，毫秒
    open: 100000,      // 等待课程标签页接手
    sync: 45000,       // 等待平台进度同步
    stall: 50000,      // 视频播放停滞超时
    settle: 700,       // DOM 稳定观察时间
    retry: 2,          // 同一阶段最大重试次数
    maxPages: 60,      // 分页安全上限
    auditMin: 60,      // 随机只读检查最小间隔，秒
    auditMax: 240      // 随机只读检查最大间隔，秒
  };

  const K = 'qc.study.v1.' + C.id;
  const HOME = '/#/myClass?id=' + C.id + '&collected=0';

  // ==================== 二、通用工具 ====================

  const $ = (q, r = document) => r.querySelector(q);
  const $$ = (q, r = document) => Array.from(r.querySelectorAll(q));

  const txt = e => (e?.textContent || '').replace(/\s+/g, '');

  const visible = e =>
    !!e &&
    e.getClientRects().length > 0 &&
    getComputedStyle(e).visibility !== 'hidden';

  const now = () => Date.now();

  const fmt = t => Number.isFinite(t) && t >= 0
    ? [
        Math.floor(t / 3600),
        Math.floor(t / 60) % 60,
        Math.floor(t) % 60
      ].map(x => String(x).padStart(2, '0')).join(':')
    : '--';

  // 只允许目标培训班及其课程详情页运行。
  function route() {
    const [path, qs] = location.hash.split('?');
    const p = new URLSearchParams(qs);

    if (location.pathname !== '/') return '';

    if (path === '#/myClass' && p.get('id') === C.id) {
      return 'list';
    }

    if (
      path === '#/course' &&
      p.get('classId') === C.id &&
      /^[a-f0-9-]{36}$/i.test(p.get('id') || '')
    ) {
      return p.get('id');
    }

    return '';
  }

  // ==================== 三、课程名称与学时解析 ====================

  /*
   * 实际网站的课程名称印在封面图片中。
   * 以下名称依据本培训班的24张课程封面逐一整理。
   * 前8位仅用于显示名称，匹配详情页时使用完整图片文件名。
   */

  const names = {
    af5db3e8: '落实全面从严治党责任',
    '4d6cf261': '认真学习习近平总书记关于树立和践行正确政绩观的重要论述',
    e545a5ef: '树立和践行正确政绩观起决定性作用的是党性',
    f3552204: '密切党群关系始终是中国共产党立于不败之地的根基',
    '36dc9a85': '习近平新时代中国特色社会主义思想和《习近平谈治国理政》第五卷讲解',
    baa44f32: '四川建设经济大省和国家战略大后方研究（总论）',
    '17143576': '在推进乡村振兴上全面发力研究',
    e06b4005: '坚持党的领导是中国特色社会主义最本质的特征',
    ed800cc1: '坚持锤炼坚强党性',
    '86a27cd8': '坚持用党的创新理论凝心铸魂',
    '83f0423c': '坚持用严明的纪律管全党治全党',
    c02462e3: '坚持制度治党、依规治党',
    '37c73099': '深入学习贯彻习近平党建思想',
    '42d28116': '跟习近平总书记学调查研究',
    '6ec8d902': '持续落实中央八项规定精神，更好发挥政治引领和政治保障作用',
    '093e6eb2': '坚持全面从严治党',
    dc42c816: '坚持一体推进不敢腐不能腐不想腐',
    dd79d971: '提高应急处突能力',
    '8dbef2fe': '增强防范化解风险本领',
    '99144b3e': '推动人工智能开源社区建设，促进开源生态繁荣',
    '73b9ffcd': '坚持党建引领，提升基层治理效能',
    '4c9adafb': '政府执政与改革创新本领',
    '49c5ca35': '提高舆论引导能力',
    '0f0a436d': 'AI时代的领导力变革'
  };

  // 只提取封面文件名，忽略查询参数。
  function cover(img) {
    const file = (img?.getAttribute('src') || '')
      .split(/[?#]/)[0]
      .split('/')
      .pop();

    return /^[a-f0-9-]{32,36}\.(png|jpe?g|webp)$/i.test(file)
      ? file
      : '';
  }

  /*
   * 使用百分之一学时作为整数单位，避免浮点误差。
   * 空值、0/0、错误格式均不得认定为完成。
   * 班级总指标允许实际学时超过要求学时。
   */
  function hours(str, goal = false) {
    const m = str.match(
      /^(\d+(?:\.\d{1,2})?)学时\/(\d+(?:\.\d{1,2})?)学时$/
    );

    if (!m) return null;

    const a = Math.round(+m[1] * 100);
    const b = Math.round(+m[2] * 100);

    return b > 0 && (goal || a <= b)
      ? { a, b, done: a >= b }
      : null;
  }

  // 根据网站实际显示的章节状态分类。
  function chapter(str) {
    if (/^已完成[（(]\d+(?:\.\d+)?[）)]学时$/.test(str)) {
      return 'done';
    }

    const m = str.match(/^已学习[：:](\d+(?:\.\d+)?)%$/);

    if (!m || +m[1] > 100) return '';

    // 即使显示100%，也继续等待平台的正式完成标记。
    return +m[1] === 100 ? 'sync' : 'todo';
  }

  // ==================== 四、课程列表读取 ====================

  function pageData() {
    const box = $('.class-box');

    if (
      !box ||
      txt($('.class-info .title-box .fw_bold', box)) !== C.name ||
      txt($('.ivu-tabs-tab-active', box)) !== '课程表' ||
      txt($('.tab .item.active', box)) !== '全部'
    ) {
      return null;
    }

    const goal = hours(
      txt($('.class-info .c_red', box)?.parentElement),
      true
    );

    const pg = $('.pages .ivu-page', box);

    if (!pg || !goal) return null;

    const n = +txt($('.ivu-page-item-active', pg));

    const size = parseInt(
      txt($('.ivu-select-selected-value', pg)),
      10
    );

    const next = $('.ivu-page-next', pg);

    const more = next &&
      !next.classList.contains('ivu-page-disabled');

    const cards = $$('.course-list > .item', box);

    if (
      !n ||
      !size ||
      !next ||
      !cards.length ||
      cards.length > size ||
      (more && cards.length !== size)
    ) {
      return null;
    }

    const rows = [];

    for (const e of cards) {
      const img = $('.cover img', e);
      const key = cover(img);

      const h = hours(txt($('.info-box .progress', e)));

      const label = txt($('.cover-box span', e))
        .match(/^学时数[：:](\d+(?:\.\d+)?)$/);

      // 同时校验封面学时数及右下角总学时。
      if (
        !key ||
        !h ||
        !label ||
        Math.round(+label[1] * 100) !== h.b
      ) {
        return null;
      }

      const name =
        names[key.slice(0, 8)] ||
        img.title ||
        img.alt ||
        txt($('.speaker', e));

      rows.push({
        key,
        name,
        img,
        ...h
      });
    }

    // 用完整卡片内容识别翻页是否真正完成。
    return {
      n,
      size,
      more,
      next,
      pg,
      rows,
      goal,
      sig: rows
        .map(r => r.key + '@' + r.a + '/' + r.b)
        .join('|')
    };
  }

  // ==================== 五、详情页及章节读取 ====================

  function courseData() {
    const root = $('.list-box');

    if (!root) return null;

    const key = cover($('.right .r-box img.cover', root));

    const h = hours(txt($('.r-box .p-text', root)));

    const count = +txt($('.catalog .c-title-txt', root))
      .match(/共(\d+)节/)?.[1];

    const items = $$('.catalog .introduce-box > .item', root)
      .map((el, i) => ({
        el,
        i,
        name: txt($('.name', el)),
        state: chapter(txt($('.i-num', el))),
        active: el.classList.contains('active')
      }));

    // 平台刚打开详情页时可能暂时显示共0节。
    if (
      !key ||
      !h ||
      !count ||
      count !== items.length ||
      items.some(x => !x.name || !x.state)
    ) {
      return null;
    }

    const active = items.filter(x => x.active);

    if (
      active.length !== 1 ||
      active[0].name !== txt($('.course-info .title', root))
    ) {
      return null;
    }

    return {
      key,
      h,
      items,
      cur: active[0],
      sig:
        key + h.a + '|' + active[0].i + '|' +
        items.map(x => x.name + x.state).join('|')
    };
  }

  // ==================== 六、任务持久化 ====================

  /*
   * 只读写本脚本自己的存储项。
   * 不读取登录表单、Cookie、Token 或平台认证存储。
   *
   * mode:
   * idle / go / pause / stop / done
   *
   * phase:
   * scan / open / study / check
   */

  const initial = () => ({
    mode: 'idle',
    phase: 'scan',
    log: [],
    tries: 0,
    msg: '请在课程表开始'
  });

  const read = () =>
    JSON.parse(localStorage.getItem(K) || 'null') || initial();

  const save = s =>
    localStorage.setItem(K, JSON.stringify(s));

  const log = (s, msg) => {
    s.msg = msg;

    s.log = [
      ...s.log.slice(-17),
      new Date().toLocaleTimeString() + ' ' + msg
    ];
  };

  let panel;
  let ui;
  let working = false;
  let leaving = false;
  let live = null;
  let activeVideo = null;
  let wake;
  let fault = '';
  let local = '';
  let userAction = 0;

  const cancelled = Symbol();

  const manual = msg => {
    throw { manual: true, msg };
  };

  const later = msg => {
    throw { retry: true, msg };
  };

  // 用户操作时更新任务版本，防止旧任务继续执行。
  function control(mode, reset = false) {
    try {
      const old = read();

      if (reset && (route() !== 'list' || old.mode === 'go')) {
        return;
      }

      const s = reset ? initial() : old;

      if (mode === 'go') {
        if (!navigator.locks) {
          manual('浏览器不支持 Web Locks');
        }

        if (
          !route() ||
          (
            route() !== 'list' &&
            (!s.key || (s.cid && s.cid !== route()))
          )
        ) {
          manual('请回到目标班级课程表操作');
        }

        s.tries = 0;

        if (route() === 'list') {
          s.phase = 'scan';
          s.cid = '';
        } else {
          s.phase = 'study';
        }
      }

      s.mode = mode;
      s.id = crypto.randomUUID();

      log(s, {
        go: reset ? '开始核查' : '继续核查',
        pause: '已手动暂停',
        stop: '已停止'
      }[mode]);

      save(s);

      if (mode !== 'go') {
        activeVideo?.pause();
      } else {
        userAction = 0;
      }

      fault = '';
      wake?.();
      render();

      // 开始时刷新课程表，获取最新平台记录。
      if (mode === 'go' && route() === 'list') {
        reload();
      }
    } catch (e) {
      fault = e.msg || '无法保存任务，请检查浏览器站点存储权限';
      render();
    }
  }

  // ==================== 七、悬浮控制面板 ====================

  function mount() {
    panel = document.createElement('div');

    panel.style.cssText =
      'position:fixed;right:12px;bottom:12px;' +
      'z-index:2147483646';

    // 使用独立 Shadow DOM，避免影响原网站样式。
    ui = panel.attachShadow({ mode: 'closed' });

    ui.innerHTML = `
      <style>
        section {
          width: min(334px, 90vw);
          max-height: 75vh;
          overflow: auto;
          background: #152437;
          color: #f5f8ff;
          font: 13px/1.65 system-ui;
          padding: 12px;
          border-radius: 12px;
          box-shadow: 0 5px 22px #0004;
          text-align: left;
        }
        button {
          cursor: pointer;
          border: 0;
          background: #d9edff;
          color: #143454;
          border-radius: 6px;
          padding: 5px 10px;
          margin: 3px;
        }
        button:disabled {
          opacity: .42;
          cursor: default;
        }
        b {
          color: #84ead3;
        }
        pre {
          font: 12px/1.5 system-ui;
          white-space: pre-wrap;
          max-height: 122px;
          overflow: auto;
          background: #0e192b;
          padding: 6px;
          margin: 6px 0;
        }
        article {
          overflow-wrap: anywhere;
        }
        aside {
          color: #ffdb98;
        }
        section.mini {
          width: auto;
        }
        section.mini article {
          display: none;
        }
      </style>
      <section>
        <b></b>
        <button id="fold">收起</button>
        <article>
          <div></div>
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
        $('section', ui).classList.toggle('mini')
          ? '展开'
          : '收起';
    };

    $('#start', ui).onclick = () => control('go', true);
    $('#pause', ui).onclick = () => control('pause');
    $('#resume', ui).onclick = () => control('go');
    $('#stop', ui).onclick = () => control('stop');

    document.documentElement.append(panel);
  }

  function render() {
    const r = route();

    if (!r) {
      if (panel) panel.hidden = true;
      return;
    }

    if (!panel) mount();

    panel.hidden = false;

    let s;

    try {
      s = read();
    } catch {
      s = initial();
      fault = '站点存储不可用';
    }

    const on = s.mode === 'go';

    const put = (q, t) => {
      const el = $(q, ui);
      if (el.textContent !== t) el.textContent = t;
    };

    put(
      'b',
      '青川学习 · ' + ({
        go: '运行中',
        pause: '待处理',
        stop: '已停止',
        done: '已完成',
        idle: '就绪'
      }[s.mode])
    );

    const v = activeVideo;

    const line = s.total
      ? '课程 ' + s.done + '/' + s.total + ' 门 · ' +
        s.sum / 100 + '/' + s.all / 100 +
        ' 学时（' + (100 * s.sum / s.all).toFixed(1) + '%）' +
        '\n班级指标 ' + s.goal.a / 100 + '/' +
        s.goal.b / 100 + ' 学时'
      : '等待扫描课程表';

    $('article div', ui).style.whiteSpace = 'pre-line';

    put(
      'article div',
      line +
      '\n课程 ' + (s.title || '—') +
      '\n小节 ' + (s.section || '—') +
      '\n视频 ' +
      (v ? fmt(v.currentTime) + ' / ' + fmt(v.duration) : '—')
    );

    put('aside', fault || (on && local) || s.msg);

    put('pre', s.log.slice().reverse().join('\n'));

    $('#start', ui).disabled = on || r !== 'list';
    $('#resume', ui).disabled = s.mode !== 'pause';
    $('#pause', ui).disabled = !on;
    $('#stop', ui).disabled = !on && s.mode !== 'pause';
  }

  // ==================== 八、人工交互与安全检查 ====================

  /*
   * 普通续播倒计时交由站点自行处理。
   * 不点击身份验证、在场确认、签到、答题等弹窗。
   * 无法识别的可见弹窗一律暂停。
   */
  function overlay(doc = document) {
    const sel =
      '.ivu-modal-wrap,.ivu-modal-mask,' +
      '.el-dialog__wrapper,.el-message-box__wrapper,' +
      '.v-modal,[aria-modal="true"],dialog[open],' +
      '.ivu-drawer-wrap,.el-overlay,' +
      '[role="alertdialog"],[role="dialog"]';

    const boxes = $$(sel, doc).filter(visible);

    const alerts = $$(
      '.ivu-message-notice,.el-message,' +
      '.ivu-notice-notice,[role="alert"]',
      doc
    ).filter(visible).map(txt).join('');

    if (
      /登录|认证|验证|签到|确认|人脸|答题|超时|访问限制|多端|重复播放|禁止/
        .test(alerts)
    ) {
      manual('平台有提示，请本人查看并处理后继续');
    }

    if (!boxes.length) return false;

    const dialogs = boxes.filter(e =>
      !e.matches('.ivu-modal-mask') &&
      !boxes.some(outer =>
        outer !== e && outer.contains(e)
      )
    );

    // 弹窗过渡动画期间暂时等待。
    if (!dialogs.length) return true;

    if (
      dialogs.length === 1 &&
      dialogs[0].matches('.ivu-modal-wrap.error-modal') &&
      /^系统提示是否从(?:\d+小时)?\d+分\d+秒继续播放[?？]取消确定[（(]\d+[）)]$/
        .test(
          (dialogs[0].innerText || '')
            .replace(/[\s\uE000-\uF8FF]/g, '')
        )
    ) {
      return true;
    }

    manual('有弹窗或确认要求，请本人处理，再点继续');
  }

  // 所有异步阶段共用运行条件检查。
  function guard(s) {
    const cur = read();

    if (
      s.id !== cur.id ||
      cur.mode !== 'go' ||
      leaving
    ) {
      throw cancelled;
    }

    if (route() !== live) {
      manual('已离开目标页，请检查登录状态或返回班级');
    }

    // 站点可能在目录稳定前自行播放。
    // 先绑定原生视频，以便暂停及保护待核实章节。
    if (
      live !== 'list' &&
      cover($('.list-box .right .r-box img.cover')) === s.key
    ) {
      const v = $('.play-box #videoPlayer video');

      if (v) {
        bind(v);

        if (s.pending && !v.paused) {
          v.pause();
        }
      }
    }

    if (document.hidden) {
      manual('页面已转入后台，请回到学习页继续');
    }

    if (navigator.onLine === false) {
      later('网络已断开');
    }

    if (overlay()) return false;

    return !$$('.el-loading-mask,.ivu-spin-fix').some(visible);
  }

  // ==================== 九、异步等待与动态唤醒 ====================

  const sleep = ms => new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      wake = null;
      resolve();
    };

    const timer = setTimeout(finish, ms);

    wake = finish;
  });

  /*
   * MutationObserver 或视频事件能提前唤醒等待。
   * 仍保留低频轮询，兼容不会引起DOM变化的媒体状态。
   */
  async function wait(
    s,
    fn,
    why,
    timeout = C.load,
    stable = C.settle
  ) {
    let last = '';
    let since = 0;

    const end = now() + timeout;

    local = why;

    while (now() < end) {
      const v = guard(s) && fn();

      if (v) {
        const sig = v.sig || 'ok';

        if (last !== sig) {
          last = sig;
          since = now();
        }

        if (now() - since >= stable) {
          return v;
        }
      } else {
        last = '';
      }

      await sleep(450);
    }

    if (overlay()) {
      manual('续播窗口未消失，请手动处理');
    }

    later(why + '超时');
  }

  function record(s, msg) {
    log(s, msg);
    save(s);
    render();
  }

  function reload() {
    leaving = true;
    location.reload();
  }

  // ==================== 十、课程扫描与切换 ====================

  async function list(s) {
    // 课程完成后重新加载列表，防止读取旧缓存。
    if (s.phase === 'check' || s.phase === 'study') {
      s.phase = 'scan';
      s.cid = '';
      save(s);
      reload();
      return;
    }

    await wait(
      s,
      () => txt($('.class-info .title-box .fw_bold')) === C.name,
      '等待目标班级'
    );

    if (txt($('.class-detail-box .status')) !== '进行中') {
      manual('班级当前不在进行中');
    }

    const first = await wait(
      s,
      () => pageData(),
      '等候课程表，请保持筛选为全部'
    );

    if (first.n !== 1) {
      later('需从第一页重新核对');
    }

    let p = first;

    // 本班实测支持每页24条，优先扩大显示容量。
    if (
      p.more &&
      p.size < 24 &&
      $('.ivu-select-selection', p.pg)
    ) {
      $('.ivu-select-selection', p.pg).click();

      const opt = await wait(
        s,
        () => $$('.ivu-select-item', first.pg)
          .find(e => visible(e) && txt(e) === '24条/页'),
        '等待分页选项',
        8000,
        100
      );

      opt.click();

      p = await wait(s, () => {
        const d = pageData();

        return (
          d?.size === 24 &&
          d.n === 1 &&
          d.rows.length > first.rows.length &&
          d
        );
      }, '等待24条视图');
    }

    const size = p.size;
    const rows = [];
    const seen = new Set();

    let target;

    // 即使将来课程数量超过24门，也继续遍历其他页面。
    for (;;) {
      for (const row of p.rows) {
        if (seen.has(row.key)) {
          later('多页重复或重复封面，停止选课');
        }

        seen.add(row.key);
        rows.push(row);

        if (!row.done && !target) {
          target = {
            ...row,
            n: p.n,
            sig: p.sig
          };
        }
      }

      if (!p.more) break;

      if (p.n >= C.maxPages) {
        manual('页数超出限制');
      }

      const old = p;

      p.next.click();

      // 网页会先更新页码，再异步更新课程。
      // 页码及卡片内容必须同时变化。
      p = await wait(s, () => {
        const d = pageData();

        return (
          d?.n === old.n + 1 &&
          d.size === size &&
          d.sig !== old.sig &&
          d
        );
      }, '等待下一页');
    }

    Object.assign(s, {
      total: rows.length,
      done: rows.filter(x => x.done).length,
      goal: p.goal,
      sum: rows.reduce((n, r) => n + r.a, 0),
      all: rows.reduce((n, r) => n + r.b, 0)
    });

    record(s, '已核对 ' + s.done + '/' + s.total + ' 门修满');

    // 详情页显示完成后，还必须在班级课程表再次核实。
    if (s.verify) {
      if (!rows.find(x => x.key === s.verify)?.done) {
        await wait(
          s,
          () => pageData()?.rows.some(
            x => x.key === s.verify && x.done
          ),
          '等待课程学时回写',
          C.sync
        );

        s.phase = 'scan';
        save(s);
        reload();
        return;
      }

      s.verify = '';
      s.tries = 0;
      s.pending = null;
    }

    // 用户要求核实全部课程，因此不会仅因达到50学时就结束。
    if (!target) {
      if (!p.goal.done) {
        later('所有卡片已满，但班级汇总未达标');
      }

      Object.assign(s, {
        mode: 'done',
        title: '',
        section: '',
        key: '',
        pending: null
      });

      record(s, '已核实全部课程学时及班级指标');
      return;
    }

    // 若目标课程不在末页，返回已核对的目标页。
    if (p.n !== target.n) {
      const link = $$('.ivu-page-item', p.pg)
        .find(e => +txt(e) === target.n);

      if (link) {
        link.click();
      } else {
        while (p.n > target.n) {
          const prev = $('.ivu-page-prev', p.pg);
          const old = p;

          if (!prev || prev.classList.contains('ivu-page-disabled')) {
            later('无法返回目标页');
          }

          prev.click();

          p = await wait(s, () => {
            const d = pageData();

            return (
              d?.n === old.n - 1 &&
              d.sig !== old.sig &&
              d
            );
          }, '等待上一页');
        }
      }
    }

    // 开课前最后一次核对完整页面内容。
    p = await wait(s, () => {
      const d = pageData();

      return (
        d?.n === target.n &&
        d.size === size &&
        d.sig === target.sig &&
        d
      );
    }, '开课前复核');

    const row = p.rows.find(x => x.key === target.key);

    if (!row || row.done || !row.img.isConnected) {
      later('课程进度发生变化');
    }

    if (s.key !== row.key) {
      s.pending = null;
      s.tries = 0;
    }

    Object.assign(s, {
      key: row.key,
      title: row.name,
      b: row.b,
      section: '',
      cid: '',
      phase: 'open',
      until: now() + C.open
    });

    record(
      s,
      '等待课程页接手，如被拦截请手动打开「' + row.name + '」'
    );

    local = '';

    // 使用网站原有课程卡片点击入口。
    row.img.click();
  }

  // ==================== 十一、视频查找与事件监听 ====================

  function video() {
    const root = $('.list-box .play-box');

    if (!root) return null;

    const found = [];

    function walk(r) {
      if (r.nodeType === 9 && overlay(r)) return;

      for (const e of $$('video', r)) {
        if (visible(e)) found.push(e);
      }

      // 支持同源iframe，跨域时遵守浏览器权限边界。
      for (const f of $$('iframe', r).filter(visible)) {
        let d;

        try {
          d = f.contentDocument;
        } catch {
          d = null;
        }

        if (!d) {
          manual('跨域播放器，请手动学习');
        }

        walk(d);
      }

      // 支持开放的Shadow DOM。
      for (const e of $$('*', r)) {
        if (e.shadowRoot) walk(e.shadowRoot);
      }
    }

    walk(root);

    if (found.length > 1) {
      manual('发现多个播放器，请核对');
    }

    return found[0] || null;
  }

  const events = [
    'ended',
    'error',
    'waiting',
    'stalled',
    'playing',
    'pause',
    'loadedmetadata'
  ];

  let buffered = 0;

  function releaseVideo() {
    if (!activeVideo) return;

    for (const event of events) {
      activeVideo.removeEventListener(event, signal);
    }

    activeVideo = null;
  }

  function signal(e) {
    if (e.type === 'waiting' || e.type === 'stalled') {
      buffered = now();
    }

    if (e.type === 'playing') {
      buffered = 0;
    }

    wake?.();
  }

  function bind(v) {
    if (activeVideo === v) return;

    releaseVideo();

    activeVideo = v;
    buffered = 0;

    for (const event of events) {
      v.addEventListener(event, signal);
    }
  }

  // ==================== 十二、课程及章节状态判断 ====================

  function verified(s) {
    const d = courseData();

    if (!d) return null;

    if (d.key !== s.key || d.h.b !== s.b) {
      manual('封面或学时不符，请回班级复核');
    }

    return d;
  }

  function choose(d, pending) {
    // 上一小节播放结束但尚未入账时禁止直接重播或跳过。
    if (pending) {
      const item = d.items[pending.i];

      if (item?.name !== pending.name) {
        manual('目录已经变化，请核查原小节');
      }

      if (item.state !== 'done') {
        return 'sync';
      }
    }

    if (d.items.every(x => x.state === 'done')) {
      return d.h.done ? 'return' : 'sync';
    }

    if (d.h.done) {
      return 'sync';
    }

    const item = d.items.find(x => x.state !== 'done');

    return item.state === 'sync' ? 'sync' : item;
  }

  // ==================== 十三、视频播放与异常恢复 ====================

  async function watch(s, item) {
    let v = null;
    let last = -1;
    let moved = now();
    let played = false;
    let attempts = 0;
    let paused = 0;
    let audit = 0;
    let busy = 0;

    for (;;) {
      const ready = guard(s);
      const d = ready && verified(s);

      if (!d) {
        busy ||= now();

        if (now() - busy > C.load) {
          later('播放器或页面长时间未就绪');
        }

        await sleep(600);
        continue;
      }

      busy = 0;

      const current = d.items[item.i];

      if (current?.name !== item.name) {
        manual('小节发生变化');
      }

      // 平台明确标记小节完成后才允许进入下一阶段。
      if (current.state === 'done') {
        return;
      }

      if (d.cur.i !== item.i) {
        manual('当前小节改变，原小节尚未确认完成');
      }

      const media = video();

      // ended只作为待核实信号。
      if (
        current.state === 'sync' ||
        d.h.done ||
        media?.ended
      ) {
        s.pending = {
          i: item.i,
          name: item.name
        };

        record(s, '等待平台确认小节，暂不重播');
        return;
      }

      if (media !== v && media) {
        v = media;
        bind(v);
        last = -1;
        paused = 0;
      }

      if (media && media.error) {
        later('视频加载失败');
      }

      if (
        media &&
        !media.paused &&
        Math.abs(media.currentTime - last) > 0.05
      ) {
        last = media.currentTime;
        moved = now();
        played = true;
        paused = 0;
      }

      if (now() - moved > C.stall) {
        later('视频长时间未推进');
      }

      if (media?.paused && !media.seeking) {
        paused ||= now();

        const user =
          userAction && now() - userAction < 3500;

        if (user) {
          manual('检测到手动暂停，点继续可恢复');
        }

        if (now() - paused > 1800) {
          /*
           * 已经播放过，且没有缓冲故障证据时，
           * 保留平台或使用者主动暂停的可能性。
           */
          if (
            played &&
            (!buffered || now() - buffered > C.stall)
          ) {
            manual('视频意外暂停，请检查是否需要本人操作');
          }

          if (attempts >= C.retry) {
            manual('播放未成功，请手动播放后继续');
          }

          if (!guard(s)) continue;

          attempts++;

          let timer;

          try {
            await Promise.race([
              media.play(),

              new Promise((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error('timeout')),
                  12000
                );
              })
            ]);
          } catch (e) {
            guard(s);

            if (e.name === 'NotAllowedError') {
              manual('浏览器限制自动播放，请手动点播放再继续');
            }

            later('播放请求未成功');
          } finally {
            clearTimeout(timer);
          }

          guard(s);

          played = true;
          paused = 0;
        }
      }

      /*
       * 随机间隔只进行真实页面状态读取及日志更新。
       * 不模拟鼠标、键盘、签到、心跳或学习者在场行为。
       */
      if (now() >= audit) {
        const min = Math.max(1, Math.min(300, C.auditMin));

        const max = Math.min(
          300,
          Math.max(min, C.auditMax)
        );

        audit = now() +
          1000 * (min + Math.random() * (max - min));

        record(
          s,
          '只读复核 ' +
          txt($('.i-num', d.cur.el)) +
          ' · ' +
          d.h.a / 100 + '/' +
          d.h.b / 100 + ' 学时'
        );
      }

      local = media
        ? media.paused
          ? '等待播放'
          : '正在播放，等待平台记录'
        : '等待视频元素';

      await sleep(800);
    }
  }

  // ==================== 十四、章节调度与返回课程表 ====================

  async function study(s) {
    let d = await wait(
      s,
      () => verified(s),
      '核对课程与目录'
    );

    s.phase = 'study';
    s.cid = live;

    // 封面变更时，使用详情页第一节名称作为显示回退。
    if (!names[s.key.slice(0, 8)]) {
      s.title = d.items[0].name.replace(/[（(]上[）)]$/, '');
    }

    record(s, '目录共 ' + d.items.length + ' 节');

    let switches = 0;

    for (;;) {
      d = await wait(
        s,
        () => verified(s),
        '核对小节'
      );

      const target = choose(d, s.pending);

      if (target === 'sync') {
        activeVideo?.pause();

        await wait(s, () => {
          const v = verified(s);

          return (
            v &&
            choose(v, s.pending) !== 'sync' &&
            v
          );
        }, '等待平台学时同步', C.sync);

        continue;
      }

      if (s.pending) {
        s.pending = null;
        s.tries = 0;
        save(s);
      }

      if (target === 'return') {
        activeVideo?.pause();

        Object.assign(s, {
          phase: 'check',
          verify: s.key,
          tries: 0,
          section: ''
        });

        record(s, '详情页已修满，返回课程表复核');

        // 实际站点通常通过新标签页进入课程。
        if (window.opener && !window.opener.closed) {
          window.close();

          // 浏览器若不允许脚本关闭标签，则使用当前标签返回。
          setTimeout(() => {
            if (
              !window.closed &&
              route() === s.cid &&
              read().phase === 'check'
            ) {
              location.replace(HOME);
            }
          }, 700);
        } else {
          location.replace(HOME);
        }

        return;
      }

      if (d.cur.i !== target.i) {
        if (++switches > d.items.length + 2) {
          manual('小节反复切换，请检查目录');
        }

        activeVideo?.pause();

        record(s, '进入第 ' + (target.i + 1) + ' 节');

        // 使用网站原有章节列表点击逻辑。
        ($('.name', target.el) || target.el).click();

        await wait(s, () => {
          const x = verified(s);

          return (
            x &&
            x.cur.i === target.i &&
            x
          );
        }, '等待小节切换');

        continue;
      }

      s.section = target.name;

      record(s, '学习第 ' + (target.i + 1) + ' 节');

      await watch(s, target);
    }
  }

  // ==================== 十五、跨标签任务锁 ====================

  /*
   * Web Locks 确保同一浏览器同一站点只有一个执行者。
   * 列表完成点击后释放锁，由课程标签页重新申请。
   */

  function eligible(s, r) {
    if (
      !r ||
      document.hidden ||
      s.mode !== 'go' ||
      leaving
    ) {
      return false;
    }

    if (r === 'list') {
      return s.phase !== 'open' || now() > s.until;
    }

    return (
      (s.phase === 'open' || s.phase === 'study') &&
      !!s.key &&
      (!s.cid || s.cid === r)
    );
  }

  async function run() {
    if (working || leaving || !route()) return;

    working = true;

    try {
      const state = read();

      if (!eligible(state, route()) || !navigator.locks) {
        return;
      }

      await navigator.locks.request(
        K,
        { ifAvailable: true },

        async lock => {
          if (!lock) return;

          const s = read();
          const r = route();

          if (!eligible(s, r)) return;

          live = r;

          try {
            if (r === 'list' && s.phase === 'open') {
              manual('未检测到课程页，请允许本站弹窗后点继续');
            }

            if (r === 'list') {
              await list(s);
            } else {
              await study(s);
            }
          } catch (e) {
            // 用户主动暂停、停止或任务版本已经改变。
            if (
              e === cancelled ||
              read().id !== s.id ||
              leaving
            ) {
              return;
            }

            activeVideo?.pause();

            // 可恢复故障进行有限次重载。
            if (
              e.retry &&
              s.tries < C.retry &&
              navigator.onLine !== false &&
              !document.hidden &&
              route() === live
            ) {
              ++s.tries;

              record(
                s,
                e.msg + '，重新加载 ' +
                s.tries + '/' + C.retry
              );

              reload();
            } else {
              s.mode = 'pause';

              record(
                s,
                e.msg || '页面结构或播放状态异常，请人工检查'
              );
            }
          } finally {
            releaseVideo();

            live = null;
            local = '';

            render();
          }
        }
      );
    } catch {
      fault = '浏览器锁或存储不可用，已暂停操作';
      activeVideo?.pause();
    } finally {
      working = false;
    }
  }

  // ==================== 十六、DOM及浏览器事件 ====================

  let lastWake = 0;

  const observer = new MutationObserver(() => {
    // 限制视频进度条等高频DOM更新造成的重复唤醒。
    if (wake && now() - lastWake >= 200) {
      lastWake = now();
      wake();
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'hidden']
  });

  // 记录真实的使用者播放器操作，尊重手动暂停。
  function touched(e) {
    if (
      e.isTrusted &&
      (
        e.target.closest?.('.play-box') ||
        (
          e.type === 'keydown' &&
          ['Space', 'KeyK', 'MediaPlayPause'].includes(e.code)
        )
      )
    ) {
      userAction = now();
    }
  }

  document.addEventListener('pointerdown', touched, true);
  document.addEventListener('keydown', touched, true);

  // 同步课程列表标签页和播放器标签页的控制状态。
  window.addEventListener('storage', e => {
    if (e.key !== K) return;

    if (read().mode !== 'go') {
      activeVideo?.pause();
    }

    wake?.();
    render();
    run();
  });

  // SPA 路由变化及登录失效跳转处理。
  function routeChanged() {
    if (!route() && (live || (panel && !panel.hidden))) {
      const s = read();

      if (
        s.mode === 'go' &&
        (live || s.phase === 'open')
      ) {
        activeVideo?.pause();

        s.mode = 'pause';

        log(s, '已离开学习页，请核对登录状态后继续');

        save(s);
      }
    }

    wake?.();
    render();
    run();
  }

  window.addEventListener('hashchange', routeChanged);
  window.addEventListener('popstate', routeChanged);

  window.addEventListener('offline', () => {
    wake?.();
  });

  // 页面进入后台时暂停，不规避平台的前台学习要求。
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && activeVideo) {
      activeVideo.pause();
    }

    wake?.();
    render();
    run();
  });

  window.addEventListener('pagehide', () => {
    leaving = true;
    wake?.();
  });

  window.addEventListener('pageshow', () => {
    leaving = false;
    render();
    run();
  });

  // ==================== 十七、统一调度及初始化 ====================

  // 每个顶层页面只创建一个常驻调度器。
  setInterval(() => {
    if (
      route() ||
      live ||
      (panel && !panel.hidden)
    ) {
      render();
      run();
    }
  }, 1000);

  render();
  run();
})();
