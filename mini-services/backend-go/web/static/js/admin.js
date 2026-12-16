/**
 * admin.js —— 管理后台交互逻辑（vanilla JS / ES6，零依赖）。
 *
 * 服务端渲染初始数据（web/templates/admin/admin.html），本文件负责：
 * 1. 顶部 tab 切换（原生 display 切换）
 * 2. fetch 封装 api()：502 后端不可达提示 + 非 2xx 读 JSON error/detail → toast
 * 3. 轻量 toast（右下角）
 * 4. 各 tab 的全部交互：总览健康探测 / 规则 CRUD / 任务生命周期（状态机控件 +
 *    行展开日志与编辑 + 10s 可见轮询）/ 书籍搜索分页删除 / 分类 CRUD+智能归并 /
 *    章节工具（Task 45-b：分卷结构/目录体检/乱序重排/字数重算）/
 *    PSEO 搜索生成删除 / 站点设置（基础+页脚 JSON+SEO JSON+homeConfig 区块编辑器）
 *
 * XSS：所有动态拼 HTML 的用户数据必须过 escapeHtml()；静态部分由 html/template 转义。
 * 契约对照：api_scrape_rules.go / api_scrape_tasks.go / api_novels.go / api_categories.go /
 *           api_categories_merge.go / api_pseo.go / api_settings.go / api_health.go /
 *           api_chapters.go（Task 45-b: chapters/audit、chapters/volumes）+ api_noveltools.go（resort/recalc）
 */
(function () {
  'use strict';

  /* ==================== 工具 ==================== */

  // R135 P0：管理令牌接入——URL ?token=xxx 首次访问时写入 localStorage，
  // 之后 api() 封装统一携带 X-Admin-Token 头（后端 ADMIN_TOKEN 启用态必需；
  // 未启用态后端忽略该头，零副作用）。
  try {
    var qs = new URLSearchParams(location.search);
    var qtok = qs.get('token');
    if (qtok) { localStorage.setItem('adminToken', qtok); qs.delete('token');
      var clean = location.pathname + (qs.toString() ? '?' + qs.toString() : '') + location.hash;
      history.replaceState(null, '', clean); // URL 去痕（token 不进历史/分享链接）
    }
  } catch (e) { /* localStorage 不可用环境降级为无令牌（后端关闭态不受影响） */ }

  function adminToken() {
    try { return localStorage.getItem('adminToken') || ''; } catch (e) { return ''; }
  }

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function escapeHtml(s) {
    if (s === null || s === undefined) return '';
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /** fetch 封装：502 → 后端不可达；非 2xx → 读 JSON error/detail 抛错；成功返回解析后的 JSON */
  async function api(method, url, body) {
    var opt = { method: method, headers: {} };
    var tk = adminToken();
    if (tk) opt.headers['X-Admin-Token'] = tk; // R135 P0：写保护令牌（未启用态后端忽略）
    if (body !== undefined && body !== null) {
      opt.headers['Content-Type'] = 'application/json';
      opt.body = JSON.stringify(body);
    }
    var res;
    try {
      res = await fetch(url, opt);
    } catch (e) {
      throw new Error('网络请求失败（' + (e && e.message ? e.message : '未知错误') + '）');
    }
    if (res.status === 502) throw new Error('后端服务不可达（502），请确认 backend-go 是否在运行');
    var data = null;
    var text = await res.text();
    if (text) { try { data = JSON.parse(text); } catch (e) { /* 非 JSON 响应体 */ } }
    if (!res.ok) {
      var msg = data && (data.error || data.detail || data.message);
      throw new Error(msg || ('请求失败（HTTP ' + res.status + '）'));
    }
    return data;
  }

  function toast(msg, type) {
    var wrap = $('#adm-toast-wrap');
    if (!wrap) return;
    var el = document.createElement('div');
    el.className = 'adm-toast' + (type === 'ok' ? ' adm-toast-ok' : type === 'err' ? ' adm-toast-err' : '');
    el.textContent = msg; // textContent 防二次注入
    wrap.appendChild(el);
    setTimeout(function () { el.remove(); }, type === 'err' ? 4200 : 3000);
  }

  function handleErr(e) { toast((e && e.message) ? e.message : '操作失败', 'err'); }

  function fmtTs(ms) {
    var n = Number(ms);
    if (!n || n <= 0) return '—';
    var d = new Date(n);
    function p(x) { return (x < 10 ? '0' : '') + x; }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function fmtWords(n) {
    var v = Number(n) || 0;
    if (v >= 10000) {
      var w = (v / 10000).toFixed(1).replace(/\.0$/, '');
      return w + '万字';
    }
    return v + '字';
  }

  function fmtIso(s) { // ISO 字符串（pseo 列表 updatedAt）→ 日期部分
    if (!s || typeof s !== 'string') return '—';
    return s.slice(0, 10);
  }

  function busyKey(act, id) { return act + ':' + id; }

  /** Task 36-b: 提交型按钮防连点——await 期间 disabled（创建/保存类重复提交会产出重复任务/重复关键词） */
  function withBusy(btn, fn) {
    return function () {
      if (!btn || btn.disabled) return;
      btn.disabled = true;
      var self = this;
      var p;
      try { p = Promise.resolve(fn.apply(self, arguments)); }
      catch (e) { p = Promise.resolve(); }
      return p.catch(function () { /* 处理器内部已自行 toast/容错 */ })
        .then(function () { btn.disabled = false; });
    };
  }

  /* ==================== 状态常量（与模板 admBadge 定义保持一致） ==================== */

  var STATUS_CLS = {
    pending: 'adm-badge-neutral', running: 'adm-badge-run', paused: 'adm-badge-warn',
    success: 'adm-badge-ok', partial: 'adm-badge-partial', failed: 'adm-badge-bad', canceled: 'adm-badge-gray'
  };
  var STATUS_LABEL = {
    pending: '待执行', running: '执行中', paused: '已暂停', success: '成功',
    partial: '部分成功', failed: '失败', canceled: '已取消'
  };
  /** 可编辑状态：除执行中外全部可改参数（终态改完可重启重采） */
  var EDITABLE = ['pending', 'paused', 'failed', 'partial', 'canceled', 'success'];
  /** 可停止/取消状态 */
  var CANCELABLE = ['pending', 'running', 'paused'];
  /** 可重启状态：终态 → 进度清零重新入队 */
  var RESTARTABLE = ['failed', 'partial', 'canceled', 'success'];

  function inArr(arr, v) { return arr.indexOf(v) !== -1; }

  function badgeHtml(status) {
    var cls = STATUS_CLS[status] || 'adm-badge-neutral';
    var label = STATUS_LABEL[status] || status;
    return '<span class="adm-badge ' + cls + '">' + escapeHtml(label) + '</span>';
  }

  /* ==================== Tab 切换 ==================== */

  var currentTab = 'overview';
  var settingsLoaded = false;
  var translateLoaded = false; // R139：翻译缓存页签懒加载标记

  function switchTab(name) {
    currentTab = name;
    $all('.adm-tab').forEach(function (b) {
      b.classList.toggle('adm-tab-on', b.dataset.tab === name);
    });
    $all('.adm-panel').forEach(function (p) {
      p.classList.toggle('hidden', p.id !== 'tab-' + name);
    });
    if (name === 'settings' && !settingsLoaded) loadSettingsData();
    // R111: 页签首次切入时拉取实时数据——旧版书籍/分类页签只显示 SSR 首屏，
    // 书籍管理页码恒「1 / 1」，无法管理全量在库数据（1436 本只可见前 20 本）
    if (name === 'novels' && !novelsLoaded) { novelsLoaded = true; refreshNovels(); loadNovelCatOptions(); }
    if (name === 'categories' && !catsLoaded) { catsLoaded = true; refreshCats(); }
    if (name === 'tasks' && !tasksLoaded) { tasksLoaded = true; refreshTasks(true); }
    if (name === 'rules' && !rulesLoaded) { rulesLoaded = true; refreshRules(true); }
    if (name === 'translate' && !translateLoaded) { translateLoaded = true; refreshTranslateCache(); }
    if (name === 'ads' && !adsLoaded) { adsLoaded = true; refreshAdsOverview(); }
  }

  function initTabs() {
    $('#adm-tabs').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-tab]');
      if (btn) switchTab(btn.dataset.tab);
    });
  }

  /* ==================== 总览：健康探测 ==================== */

  async function checkHealth() {
    var pill = $('#adm-health');
    var detail = $('#adm-health-detail');
    try {
      var h = await api('GET', '/api/health');
      var dot = function (ok) { return ok ? '✅' : '❌'; };
      if (pill) {
        pill.textContent = h.ok && h.dbOk ? '后端正常 · DB 正常' : (h.ok ? '后端正常 · DB 异常' : '后端异常');
        pill.style.background = h.ok && h.dbOk ? '#065f46' : '#991b1b';
      }
      if (detail) {
        var extra = '';
        // E22（61-R10）: 规则健康汇总 + 引擎吞吐（fail-open，缺键静默省略不影响主探测）
        var rh = h.ruleHealth;
        if (rh && rh.checked > 0) {
          var allGood = rh.healthy === rh.checked;
          extra += '<span>' + (allGood ? '✅' : '⚠️') + ' 规则健康 <b>' + escapeHtml(rh.healthy) + '/' + escapeHtml(rh.checked) + '</b></span>';
        }
        var en = h.engine;
        if (en && en.ok) {
          extra += '<span>' + (en.totalOK > 0 ? '✅' : '⚠️') + ' 引擎整链 ok=' + escapeHtml(en.totalOK) + ' fail=' + escapeHtml(en.totalFail) + '</span>';
        } else if (en && en.ok === false) {
          extra += '<span class="text-amber-600">⚠️ 引擎统计不可达</span>';
        }
        detail.innerHTML =
          '<span>' + dot(h.ok) + ' 后端服务 <b>' + escapeHtml(h.service || 'backend-go') + '</b>：ok=' + escapeHtml(h.ok) + '</span>' +
          '<span>' + dot(h.dbOk) + ' 数据库：dbOk=' + escapeHtml(h.dbOk) + '</span>' +
          extra +
          '<span class="text-neutral-400">' + escapeHtml(h.db || '') + '</span>';
      }
    } catch (e) {
      if (pill) { pill.textContent = '后端不可达'; pill.style.background = '#991b1b'; }
      if (detail) detail.innerHTML = '<span class="text-red-600">❌ ' + escapeHtml(e.message) + '</span>';
    }
  }

  /* ==================== 采集规则 ==================== */

  var rulesCache = [];

  function ruleName(ruleId) {
    if (ruleId === null || ruleId === undefined || ruleId === '') return '';
    var id = Number(ruleId);
    for (var i = 0; i < rulesCache.length; i++) {
      if (Number(rulesCache[i].id) === id) return rulesCache[i].name || ('规则#' + id);
    }
    return '规则#' + id;
  }

  function renderRules(rows) {
    var tbody = $('#adm-rules-tbody');
    if (!tbody) return;
    $('#adm-rule-count').textContent = rows.length;
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="11" class="adm-empty">暂无规则，点击「新建规则」创建</td></tr>';
      return;
    }
    tbody.innerHTML = rows.map(function (r) {
      return '<tr>' +
        '<td class="tabular-nums text-neutral-500">' + escapeHtml(r.id) + '</td>' +
        '<td class="font-medium">' + escapeHtml(r.name) + '</td>' +
        '<td class="adm-cell-url" title="' + escapeHtml(r.siteUrl) + '">' + escapeHtml(r.siteUrl) + '</td>' +
        '<td>' + (r.enabled ? '<span class="text-emerald-600">✓</span>' : '<span class="text-neutral-400">✗</span>') + '</td>' +
        '<td>' + ruleHealthCell(r.health) + '</td>' +
        '<td>' + escapeHtml(r.charset) + '</td>' +
        '<td class="adm-cell-url">' + (r.proxy ? escapeHtml(r.proxy) : '<span class="text-neutral-300">—</span>') + (r.mirrorHosts ? ' <span class="adm-badge adm-badge-outline" title="镜像：' + escapeHtml(r.mirrorHosts) + '">镜+' + escapeHtml(String(r.mirrorHosts).split(',').length) + '</span>' : '') + '</td>' +
        '<td>' + (r.insecureTLS ? '<span class="text-amber-600">✓</span>' : '<span class="text-neutral-300">—</span>') + '</td>' +
        '<td>' + (r.cookies ? '<span class="text-amber-600" title="已配置静态 cookie 底座">✓</span>' : '<span class="text-neutral-300">—</span>') + errPageBadge(r.errPage) + '</td>' +
        '<td class="adm-cell-note" title="' + escapeHtml(r.notes) + '">' + escapeHtml(r.notes) + '</td>' +
        '<td class="whitespace-nowrap text-right">' +
          '<button type="button" class="adm-btn-xs" data-act="rule-mirror-check" data-id="' + escapeHtml(r.id) + '" title="镜像域名内容一致性检测（P3-2）">镜像</button> ' +
          '<button type="button" class="adm-btn-xs" data-act="rule-edit" data-id="' + escapeHtml(r.id) + '">编辑</button> ' +
          '<button type="button" class="adm-btn-xs adm-danger" data-act="rule-del" data-id="' + escapeHtml(r.id) + '" data-name="' + escapeHtml(r.name) + '">删除</button>' +
        '</td></tr>';
    }).join('');
  }

  // R199: errPage 错误页特征条数（对象形态 {list/info/chapter:[正则...]}，空={})
  function errPageCount(ep) {
    if (!ep || typeof ep !== 'object') return 0;
    var n = 0;
    ['list', 'info', 'chapter'].forEach(function (k) { if (Array.isArray(ep[k])) n += ep[k].length; });
    return n;
  }

  // R199: 规则表错误页特征徽章（对齐「镜+N」先例：错+N，悬浮列出三阶段分布）
  function errPageBadge(ep) {
    var n = errPageCount(ep);
    if (!n) return '';
    var dist = ['list', 'info', 'chapter'].map(function (k) {
      return k + ' ' + (Array.isArray(ep[k]) ? ep[k].length : 0);
    }).join(' / ');
    return ' <span class="adm-badge adm-badge-outline" title="已配错误页特征 ' + n + ' 条（' + dist + '）：命中即该阶段按失败处理，不产出数据">错+' + n + '</span>';
  }

  // E19（61-R4）: 规则健康单元格（health 为 nil=未巡检；lastOK=健康连击；否则红连败+备注悬浮）
  function ruleHealthCell(h) {
    if (!h) return '<span class="text-neutral-300">未巡检</span>';
    if (h.lastOK) {
      return '<span class="text-emerald-600" title="最近巡检 ' + fmtTs(h.lastCheckAt) + '，延迟 ' + (h.lastLatencyMs || 0) + 'ms">✓ 连续 ' + escapeHtml(h.okStreak) + ' 轮</span>';
    }
    var note = (h.lastNote || '不健康');
    return '<span class="text-red-600" title="' + escapeHtml(note) + '（最近巡检 ' + fmtTs(h.lastCheckAt) + '）">✗ 连败 ' + escapeHtml(h.failStreak) + '</span>';
  }

  async function refreshRules(silent) {
    try {
      rulesCache = await api('GET', '/api/scrape-rules') || [];
      renderRules(rulesCache);
      rebuildRuleSelects();
      refreshProxyPool(true); // R103: 代理池统计与规则健康同源刷新
    } catch (e) { if (!silent) handleErr(e); }
  }

  // R103: 全局代理池观测（GET /api/proxypool）+ 手动收割（POST /api/proxypool/harvest）
  async function refreshProxyPool(silent) {
    try {
      var st = await api('GET', '/api/proxypool');
      if (!st) return;
      $('#adm-pool-total').textContent = st.total || 0;
      $('#adm-pool-alive').textContent = st.alive || 0;
      $('#adm-pool-dead').textContent = st.dead || 0;
      $('#adm-pool-waiting').textContent = st.rulesWaiting || 0;
      $('#adm-pool-last').textContent = st.lastHarvestAt ? fmtTs(st.lastHarvestAt) : '尚未收割';
      var top = st.top || [];
      $('#adm-pool-top').innerHTML = top.length
        ? top.map(function (t) {
            return '<span class="mr-4 inline-block">[' + escapeHtml(t.ms) + 'ms·✓' + escapeHtml(t.okN) + '] ' + escapeHtml(t.proxy) + '</span>';
          }).join('')
        : '<span class="text-neutral-300">暂无可用快口（等待收割轮询，可点「手动收割一轮」）</span>';
    } catch (e) { if (!silent) handleErr(e); }
  }

  async function harvestProxyPool(btn) {
    await api('POST', '/api/proxypool/harvest');
    toast('收割已启动：拉候选→连通性测试→筛选补种约需 1-3 分钟，稍后自动刷新');
    setTimeout(function () { refreshProxyPool(true); }, 120000);
  }

  function rebuildRuleSelects() {
    var sel = $('#adm-new-rule');
    if (sel) {
      var cur = sel.value;
      sel.innerHTML = '<option value="">不使用规则</option>' + rulesCache.map(function (r) {
        return '<option value="' + escapeHtml(r.id) + '">' + escapeHtml(r.name) + '</option>';
      }).join('');
      sel.value = cur;
      if (sel.value !== cur) sel.value = '';
    }
  }

  function showRuleForm(initial) {
    var card = $('#adm-rule-form-card');
    $('#adm-rule-form-title').textContent = initial ? ('编辑采集规则 #' + initial.id) : '新建采集规则';
    $('#adm-rule-id').value = initial ? initial.id : '';
    $('#adm-rule-name').value = initial ? (initial.name || '') : '';
    $('#adm-rule-url').value = initial ? (initial.siteUrl || '') : '';
    $('#adm-rule-charset').value = initial ? (initial.charset || 'utf-8') : 'utf-8';
    $('#adm-rule-proxy').value = initial ? (initial.proxy || '') : '';
    $('#adm-rule-cookies').value = initial ? (initial.cookies || '') : '';
    $('#adm-rule-mirror').value = initial ? (initial.mirrorHosts || '') : '';
    $('#adm-rule-enabled').checked = initial ? initial.enabled !== false : true;
    $('#adm-rule-insecure').checked = initial ? initial.insecureTLS === true : false;
    $('#adm-rule-notes').value = initial ? (initial.notes || '') : '';
    // R199: 错误页特征装载（对象形态拆回每行一条正则；新建时三框清空）
    var ep = (initial && initial.errPage && typeof initial.errPage === 'object') ? initial.errPage : {};
    function epToText(arr) { return Array.isArray(arr) ? arr.join('\n') : ''; }
    $('#adm-rule-err-list').value = epToText(ep.list);
    $('#adm-rule-err-info').value = epToText(ep.info);
    $('#adm-rule-err-chapter').value = epToText(ep.chapter);
    $('#adm-rule-list').value = initial ? JSON.stringify(initial.listRule || {}, null, 2) : '{}';
    $('#adm-rule-book').value = initial ? JSON.stringify(initial.bookRule || {}, null, 2) : '{}';
    $('#adm-rule-chapter').value = initial ? JSON.stringify(initial.chapterRule || {}, null, 2) : '{}';
    card.classList.remove('hidden');
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function hideRuleForm() { $('#adm-rule-form-card').classList.add('hidden'); }

  async function saveRuleForm() {
    var idVal = $('#adm-rule-id').value;
    var name = $('#adm-rule-name').value.trim();
    var siteUrl = $('#adm-rule-url').value.trim();
    if (!name) return toast('规则名称必填', 'err');
    if (!siteUrl) return toast('站点 URL 必填', 'err');
    try { var u = new URL(siteUrl); if (u.protocol !== 'http:' && u.protocol !== 'https:') throw 0; }
    catch (e) { return toast('站点 URL 格式不正确（仅支持 http/https）', 'err'); }
    var proxy = $('#adm-rule-proxy').value.trim();

    function parseRule(taId) {
      var raw = $('#' + taId).value.trim();
      if (!raw) return {};
      var v = JSON.parse(raw); // 语法错误向上抛
      if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error(taId + ' 的内容必须是 JSON 对象');
      return v;
    }
    var listRule, bookRule, chapterRule;
    try {
      listRule = parseRule('adm-rule-list');
      bookRule = parseRule('adm-rule-book');
      chapterRule = parseRule('adm-rule-chapter');
    } catch (e) {
      return toast('规则 JSON 无效：' + (e && e.message ? e.message : '请检查语法'), 'err');
    }

    // R199: 错误页特征收集（每行一条，trim+去空行；前端仅做条数/长度确定性校验，
    // 正则语法由后端保存端把关——RE2 与 JS RegExp 方言有差异，前端不重复编译）
    function parseErrPageField(taId, label) {
      var lines = $('#' + taId).value.split('\n').map(function (s) { return s.trim(); }).filter(function (s) { return s.length > 0; });
      if (lines.length > 16) throw new Error(label + ' 至多 16 条（当前 ' + lines.length + ' 条）');
      for (var i = 0; i < lines.length; i++) {
        if (lines[i].length > 256) throw new Error(label + ' 第 ' + (i + 1) + ' 条超过 256 字符');
      }
      return lines;
    }
    var errPage;
    try {
      var epList = parseErrPageField('adm-rule-err-list', '错误页特征·列表页');
      var epInfo = parseErrPageField('adm-rule-err-info', '错误页特征·书籍页');
      var epChapter = parseErrPageField('adm-rule-err-chapter', '错误页特征·正文页');
      errPage = {};
      if (epList.length) errPage.list = epList;
      if (epInfo.length) errPage.info = epInfo;
      if (epChapter.length) errPage.chapter = epChapter;
    } catch (e) {
      return toast(e && e.message ? e.message : '错误页特征填写无效', 'err');
    }

    var body = {
      name: name, siteUrl: siteUrl, enabled: $('#adm-rule-enabled').checked,
      charset: $('#adm-rule-charset').value, proxy: proxy,
      cookies: $('#adm-rule-cookies').value.trim(),
      mirrorHosts: $('#adm-rule-mirror').value.trim(),
      insecureTLS: $('#adm-rule-insecure').checked, notes: $('#adm-rule-notes').value,
      listRule: listRule, bookRule: bookRule, chapterRule: chapterRule,
      errPage: errPage // 总是提供（空对象=清空全部特征，表单所见即所得）
    };
    if (idVal) body.id = Number(idVal); // PUT 传完整对象含 id
    try {
      await api(idVal ? 'PUT' : 'POST', '/api/scrape-rules', body);
      toast(idVal ? '规则已保存' : '规则已创建', 'ok');
      hideRuleForm();
      refreshRules();
    } catch (e) { handleErr(e); }
  }

  /* ==================== 采集任务 ==================== */

  var TASK_PAGE_SIZE = 20;
  var tasksPage = 1;
  var tasksTotalPages = 1;
  var tasksTotal = 0;
  var busy = {}; // 防重复提交：{ "act:id": true }

  function taskRowHtml(t) {
    var ruleIdAttr = (t.ruleId === null || t.ruleId === undefined) ? '' : String(t.ruleId);
    var st = t.status;
    var btns = '<button type="button" class="adm-btn-xs" data-act="task-log" data-id="' + t.id + '" title="查看日志">日志</button>';
    if (st === 'running') {
      btns += '<button type="button" class="adm-btn-xs" disabled title="执行中不可编辑，请先暂停">编辑</button>';
      btns += '<button type="button" class="adm-btn-xs" data-act="task-pause" data-id="' + t.id + '" title="暂停（进度保留）">暂停</button>';
    } else if (inArr(EDITABLE, st)) {
      btns += '<button type="button" class="adm-btn-xs" data-act="task-edit" data-id="' + t.id + '" title="编辑参数（终态改完可重启重采）">编辑</button>';
    }
    if (st === 'paused') {
      btns += '<button type="button" class="adm-btn-xs" data-act="task-resume" data-id="' + t.id + '" title="恢复（重新入队续采）">恢复</button>';
    }
    if (inArr(CANCELABLE, st)) {
      btns += '<button type="button" class="adm-btn-xs adm-warn" data-act="task-cancel" data-id="' + t.id + '" title="停止/取消任务">停止</button>';
    }
    if (inArr(RESTARTABLE, st)) {
      btns += '<button type="button" class="adm-btn-xs adm-ok" data-act="task-restart" data-id="' + t.id + '" title="重启（进度清零重新入队）">重启</button>';
    }
    btns += '<button type="button" class="adm-btn-xs adm-danger" data-act="task-del" data-id="' + t.id + '" title="删除任务">删除</button>';

    var name = t.ruleId ? escapeHtml(ruleName(t.ruleId)) : '<span class="text-neutral-400">无规则</span>';
    // Task 32-b: 存储模式徽章（db 默认不显，txt/both 才标出，与存储面可见性一致）
    var storageBadge = '';
    if (t.storageMode === 'txt') storageBadge = ' <span class="adm-badge adm-badge-outline" title="正文存为一章一 TXT 文件">TXT</span>';
    else if (t.storageMode === 'both') storageBadge = ' <span class="adm-badge adm-badge-neutral" title="数据库+TXT 文件双写">双写</span>';
    // R200: ID 遍历区间徽章（idrange 任务标出 ID 区间）
    var idRangeBadge = '';
    if (t.mode === 'idrange') {
      var idf = (t.idFrom && t.idFrom > 0) ? t.idFrom : '?';
      var idt = (t.idTo && t.idTo > 0) ? t.idTo : '?';
      idRangeBadge = ' <span class="adm-badge adm-badge-outline" title="ID 遍历区间（关关 GetIds 同类）：' + idf + '-' + idt + '">' + idf + '-' + idt + '</span>';
    }
    // R104: 范围采集起止页徽章（占位符或显式起止页时标出页区间）
    var rangeBadge = '';
    if (t.mode === 'list') {
      var hasRange = (t.pageFrom && t.pageFrom > 0) || (t.pageTo && t.pageTo > 0) || /\{page\}|%7bpage%7d/i.test(t.targetUrl || '');
      if (hasRange) {
        var pf = (t.pageFrom && t.pageFrom > 0) ? t.pageFrom : 1;
        var pt = (t.pageTo && t.pageTo > 0) ? t.pageTo : ((t.pages && t.pages > 0) ? t.pages : pf);
        rangeBadge = ' <span class="adm-badge adm-badge-outline" title="范围采集起止页（R104）">第' + pf + '-' + pt + '页</span>';
      }
    }
    return '<tr data-task-id="' + t.id + '" data-mode="' + escapeHtml(t.mode) + '" data-url="' + escapeHtml(t.targetUrl) + '" data-pages="' + escapeHtml(t.pages) + '" data-rule-id="' + escapeHtml(ruleIdAttr) + '" data-page-from="' + escapeHtml(t.pageFrom || 0) + '" data-page-to="' + escapeHtml(t.pageTo || 0) + '">' +
      '<td class="tabular-nums text-neutral-500">' + t.id + '</td>' +
      '<td>' + (t.mode === 'list' ? '<span class="adm-badge adm-badge-neutral">范围</span>' : (t.mode === 'idrange' ? '<span class="adm-badge adm-badge-neutral">ID遍</span>' : '<span class="adm-badge adm-badge-outline">单本</span>')) + storageBadge + rangeBadge + idRangeBadge + '</td>' +
      '<td>' + name + '</td>' +
      '<td class="adm-cell-url"><span title="' + escapeHtml(t.targetUrl) + '">' + escapeHtml(t.targetUrl) + '</span>' +
        (t.message ? '<span class="block truncate text-[11px] text-neutral-400" title="' + escapeHtml(t.message) + '">' + escapeHtml(t.message) + '</span>' : '') + '</td>' +
      '<td>' + badgeHtml(st) + '</td>' +
      '<td class="whitespace-nowrap tabular-nums">' + t.done + '/' + t.total + '</td>' +
      '<td class="whitespace-nowrap text-[11px] text-neutral-500">新建 ' + fmtTs(t.created) + ' · 章节 <span class="tabular-nums">' + t.chapters + '</span></td>' +
      '<td class="whitespace-nowrap text-[11px] text-neutral-400">' + fmtTs(t.updatedAt) + '</td>' +
      '<td class="whitespace-nowrap text-right">' + btns + '</td></tr>';
  }

  function renderOverviewTasks(rows) {
    var tbody = $('#adm-overview-tbody');
    if (!tbody) return;
    if (!rows.length) { tbody.innerHTML = '<tr><td colspan="7" class="adm-empty">暂无任务</td></tr>'; return; }
    tbody.innerHTML = rows.slice(0, 10).map(function (t) {
      var name = t.ruleId ? escapeHtml(ruleName(t.ruleId)) : '<span class="text-neutral-400">无规则</span>';
      return '<tr><td class="tabular-nums text-neutral-500">' + t.id + '</td><td>' + name + '</td>' +
        '<td>' + escapeHtml(t.mode) + '</td><td>' + badgeHtml(t.status) + '</td>' +
        '<td class="tabular-nums">' + t.done + '/' + t.total + '</td>' +
        '<td class="tabular-nums">' + t.chapters + '</td>' +
        '<td class="whitespace-nowrap text-neutral-400">' + fmtTs(t.updatedAt) + '</td></tr>';
    }).join('');
  }

  function renderTasksPage(res) {
    var list = (res && res.list) || [];
    tasksTotal = (res && res.total) || 0;
    tasksPage = (res && res.page) || tasksPage;
    tasksTotalPages = Math.max(1, Math.ceil(tasksTotal / TASK_PAGE_SIZE));
    if (tasksPage > tasksTotalPages) tasksPage = tasksTotalPages;
    var el = $('#adm-task-total'); if (el) el.textContent = tasksTotal;
    var pg = $('#adm-task-page'); if (pg) pg.textContent = tasksPage + ' / ' + tasksTotalPages;
    var tbody = $('#adm-tasks-tbody');
    tbody.innerHTML = list.length
      ? list.map(taskRowHtml).join('')
      : '<tr><td colspan="9" class="adm-empty">暂无任务，请在上方创建</td></tr>';
    renderOverviewTasks(list);
  }

  async function refreshTasks(silent) {
    try {
      var res = await api('GET', '/api/scrape-tasks?page=' + tasksPage + '&pageSize=' + TASK_PAGE_SIZE);
      renderTasksPage(res);
    } catch (e) { if (!silent) handleErr(e); }
  }

  /** 行展开容器：同一时刻只保留一个展开行 */
  function toggleExpansion(tr, key, colspan, html) {
    var tbody = tr.parentElement;
    var existing = tbody.querySelector('tr.adm-expand-row[data-key="' + key + '"]');
    $all('tr.adm-expand-row', tbody).forEach(function (r) { r.remove(); });
    if (existing) return null; // 再点一次 = 收起
    var er = document.createElement('tr');
    er.className = 'adm-expand-row';
    er.dataset.key = key;
    er.innerHTML = '<td colspan="' + colspan + '">' + html + '</td>';
    tr.after(er);
    return er;
  }

  var logTimer = null;

  function showTaskLog(id, tr) {
    var er = toggleExpansion(tr, 'log-' + id, 9, '<pre class="adm-log">日志加载中…</pre>');
    if (!er) return;
    var pre = er.querySelector('pre');
    var load = async function () {
      try {
        var d = await api('GET', '/api/scrape-tasks/' + id);
        var t = (d && d.task) || {};
        pre.textContent = t.log ? t.log : '暂无日志';
        pre.scrollTop = pre.scrollHeight;
        // 执行中任务自动跟随刷新，结束后停止
        if (logTimer) { clearInterval(logTimer); logTimer = null; }
        if (t.status === 'pending' || t.status === 'running') {
          logTimer = setInterval(function () {
            if (!document.body.contains(pre) || document.hidden) return;
            load();
          }, 3000);
        }
      } catch (e) { pre.textContent = '日志加载失败：' + e.message; }
    };
    load();
  }

  function showTaskEdit(id, tr) {
    var er = toggleExpansion(tr, 'edit-' + id, 9,
      '<div class="grid gap-2 md:grid-cols-[auto_1fr_auto_auto_auto] md:items-end" data-edit="' + id + '">' +
      '<label class="adm-field">模式<select class="adm-input adm-edit-mode"><option value="single">单本</option><option value="list">范围</option></select></label>' +
      '<label class="adm-field">目标 URL<input class="adm-input adm-edit-url" placeholder="https://…（可含 {page} 占位符）"></label>' +
      '<label class="adm-field">采集规则<select class="adm-input adm-edit-rule"><option value="">不使用规则</option></select></label>' +
      '<label class="adm-field adm-edit-pages-wrap hidden">页数（1-999）<input type="number" min="1" max="999" class="adm-input adm-edit-pages" value="1"></label>' +
      '<span class="flex gap-1.5 adm-edit-range-wrap hidden"><label class="adm-field">起始页<input type="number" min="1" max="9999" class="adm-input adm-edit-pf w-20" placeholder="留空"></label>' +
      '<label class="adm-field">结束页<input type="number" min="1" max="9999" class="adm-input adm-edit-pt w-20" placeholder="留空"></label></span>' +
      '<span class="flex gap-1.5"><button type="button" class="adm-btn adm-btn-primary" data-act="task-edit-save" data-id="' + id + '">保存</button>' +
      '<button type="button" class="adm-btn" data-act="task-edit-cancel">取消</button></span></div>');
    if (!er) return;
    er.querySelector('.adm-edit-rule').innerHTML = '<option value="">不使用规则</option>' + rulesCache.map(function (r) {
      return '<option value="' + escapeHtml(r.id) + '">' + escapeHtml(r.name) + '</option>';
    }).join('');
    // 回填：行内 data-* 数据（任务列表行由模板/JS 渲染时写入）
    var mode = tr.dataset.mode || 'single';
    var url = tr.dataset.url || '';
    var pages = tr.dataset.pages || '1';
    var rid = tr.dataset.ruleId || '';
    var pf = tr.dataset.pageFrom || '0';
    var pt = tr.dataset.pageTo || '0';
    er.querySelector('.adm-edit-mode').value = mode;
    er.querySelector('.adm-edit-url').value = url;
    er.querySelector('.adm-edit-pages').value = pages;
    er.querySelector('.adm-edit-rule').value = rid;
    er.querySelector('.adm-edit-pf').value = (pf && pf !== '0') ? pf : '';
    er.querySelector('.adm-edit-pt').value = (pt && pt !== '0') ? pt : '';
    er.querySelector('.adm-edit-pages-wrap').classList.toggle('hidden', mode !== 'list');
    er.querySelector('.adm-edit-range-wrap').classList.toggle('hidden', mode !== 'list');
    var modeSel = er.querySelector('.adm-edit-mode');
    modeSel.addEventListener('change', function () {
      er.querySelector('.adm-edit-pages-wrap').classList.toggle('hidden', modeSel.value !== 'list');
      er.querySelector('.adm-edit-range-wrap').classList.toggle('hidden', modeSel.value !== 'list');
    });
  }

  async function saveTaskEdit(id, btn) {
    var box = btn.closest('[data-edit]');
    var mode = box.querySelector('.adm-edit-mode').value;
    var url = box.querySelector('.adm-edit-url').value.trim();
    if (!url) return toast('请输入目标 URL', 'err');
    var body = { mode: mode, targetUrl: url };
    var rid = box.querySelector('.adm-edit-rule').value;
    body.ruleId = rid ? Number(rid) : null; // null = 不使用规则（后端清空 ruleId）
    if (mode === 'list') {
      var p = Math.floor(Number(box.querySelector('.adm-edit-pages').value) || 0);
      if (p < 1 || p > 999) return toast('列表页数需为 1-999 的整数', 'err');
      body.pages = p;
      // R104: 起止页可选，填了才传（后端 null/不传 = 不写，绝不静默清零）
      var pf = Math.floor(Number(box.querySelector('.adm-edit-pf').value) || 0);
      var pt = Math.floor(Number(box.querySelector('.adm-edit-pt').value) || 0);
      if (pf > 0) body.pageFrom = pf;
      if (pt > 0) body.pageTo = pt;
      if (pf > 0 && pt > 0 && pf > pt) return toast('起始页不能大于结束页', 'err');
    }
    try {
      await api('PUT', '/api/scrape-tasks/' + id, body); // PUT 传 mode/targetUrl/pages/ruleId
      toast('任务 #' + id + ' 已更新', 'ok');
      refreshTasks();
    } catch (e) { handleErr(e); }
  }

  async function taskAction(act, id, okMsg) {
    var key = busyKey(act, id);
    if (busy[key]) return;
    busy[key] = true;
    try {
      await api('PATCH', '/api/scrape-tasks/' + id, { action: act });
      if (okMsg) toast(okMsg, 'ok');
      refreshTasks();
    } catch (e) { handleErr(e); }
    finally { delete busy[key]; }
  }

  function initTasks() {
    var modeSel = $('#adm-new-mode');
    modeSel.addEventListener('change', function () {
      var isList = modeSel.value === 'list';
      var isIdRange = modeSel.value === 'idrange'; // R200
      $('#adm-new-pages-wrap').classList.toggle('hidden', !isList);
      $('#adm-new-pf-wrap').classList.toggle('hidden', !isList);   // R104
      $('#adm-new-pt-wrap').classList.toggle('hidden', !isList);   // R104
      $('#adm-new-range-hint').classList.toggle('hidden', !isList); // R104
      $('#adm-new-idf-wrap').classList.toggle('hidden', !isIdRange); // R200
      $('#adm-new-idt-wrap').classList.toggle('hidden', !isIdRange); // R200
      $('#adm-new-idrange-hint').classList.toggle('hidden', !isIdRange); // R200
    });
    var createTaskBtn = $('#adm-new-submit');
    createTaskBtn.addEventListener('click', withBusy(createTaskBtn, async function () {
      var url = $('#adm-new-url').value.trim();
      if (!url) return toast('请输入目标 URL', 'err');
      var mode = modeSel.value;
      var pages = 1;
      if (mode === 'list') {
        pages = Math.floor(Number($('#adm-new-pages').value) || 0);
        if (pages < 1 || pages > 999) return toast('列表页数需为 1-999 的整数', 'err');
      }
      var body = { mode: mode, targetUrl: url, pages: pages };
      // R200: ID 遍历模式（{id} 占位符 + 必填区间；前端仅做确定性校验，区间/占位符
      // 后端保存端同口径把关，连续死链中止在 worker 层）
      if (mode === 'idrange') {
        if (url.indexOf('{id}') < 0) return toast('ID 遍历模式的目标 URL 必须含 {id} 占位符（如 /book/{id}.html）', 'err');
        var idf = Math.floor(Number($('#adm-new-idf').value) || 0);
        var idt = Math.floor(Number($('#adm-new-idt').value) || 0);
        if (idf < 1 || idt < 1) return toast('ID 遍历模式必须填写起始 ID 与结束 ID', 'err');
        if (idf > idt) return toast('起始 ID 不能大于结束 ID', 'err');
        if (idt - idf + 1 > 20000) return toast('ID 区间过大（上限 20000 个）：杰奇系站点 ID 空洞率高，请分批建任务', 'err');
        body.idFrom = idf;
        body.idTo = idt;
      }
      // R104: 起止页可选（留空 = 旧语义从第 1 页采到页数上限）
      if (mode === 'list') {
        var pf = Math.floor(Number($('#adm-new-pf').value) || 0);
        var pt = Math.floor(Number($('#adm-new-pt').value) || 0);
        if (pf > 9999 || pt > 9999) return toast('起止页需为 1-9999 的整数', 'err');
        if (pf > 0 && pt > 0 && pf > pt) return toast('起始页不能大于结束页', 'err');
        if (pf > 0) body.pageFrom = pf;
        if (pt > 0) body.pageTo = pt;
      }
      var rid = $('#adm-new-rule').value;
      if (rid) body.ruleId = Number(rid);
      var storage = $('#adm-new-storage').value; // Task 32-b: 存储模式 db|txt|both
      if (storage && storage !== 'db') body.storageMode = storage;
      try {
        await api('POST', '/api/scrape-tasks', body);
        toast('采集任务已创建，等待 runner 领取执行', 'ok');
        $('#adm-new-url').value = '';
        tasksPage = 1;
        refreshTasks();
      } catch (e) { handleErr(e); }
    }));
    $('#adm-task-prev').addEventListener('click', function () { if (tasksPage > 1) { tasksPage--; refreshTasks(); } });
    $('#adm-task-next').addEventListener('click', function () { if (tasksPage < tasksTotalPages) { tasksPage++; refreshTasks(); } });
    $('#adm-task-refresh').addEventListener('click', function () { refreshTasks(); });

    // 自动轮询：10s，仅页面可见时（避免后台标签页空转）
    setInterval(function () {
      if (document.hidden) return;
      refreshTasks(true);
    }, 10000);
  }

  /* ==================== 书籍管理 ==================== */

  var novelsQ = '';
  var novelsPage = 1;
  var novelsTotalPages = 1;
  var novelsTotal = 0;
  var novelsPageSize = 20;
  var novelsCat = '';
  var novelsStatus = '';
  var novelsSort = 'latest';
  var novelsLoaded = false;
  var catsLoaded = false;
  var tasksLoaded = false;
  var rulesLoaded = false;
  var novelCatOptionsLoaded = false;

  function novelRowHtml(n) {
    return '<tr>' +
      '<td class="tabular-nums text-neutral-500">' + escapeHtml(n.id) + '</td>' +
      '<td class="font-medium"><a class="hover:underline" href="/book/' + escapeHtml(n.id) + '" target="_blank" rel="noopener">' + escapeHtml(n.title) + '</a></td>' +
      '<td>' + escapeHtml(n.author) + '</td>' +
      '<td>' + escapeHtml(n.categoryName || '—') + '</td>' +
      '<td class="whitespace-nowrap tabular-nums">' + escapeHtml(fmtWords(n.wordCount)) + '</td>' +
      '<td class="tabular-nums">' + escapeHtml(n.chapterCount) + '</td>' +
      '<td class="whitespace-nowrap text-neutral-400">' + fmtTs(n.updatedAt) + '</td>' +
      '<td class="text-right whitespace-nowrap">' +
      '<button type="button" class="adm-btn-xs" data-act="novel-edit" data-id="' + escapeHtml(n.id) + '">编辑</button> ' +
      '<button type="button" class="adm-btn-xs" data-act="novel-chapters" data-id="' + escapeHtml(n.id) + '" data-title="' + escapeHtml(n.title) + '">章节</button> ' +
      '<button type="button" class="adm-btn-xs" data-act="novel-chtools" data-id="' + escapeHtml(n.id) + '" data-title="' + escapeHtml(n.title) + '">章节工具</button> ' +
      '<button type="button" class="adm-btn-xs" data-act="novel-export-txt" data-id="' + escapeHtml(n.id) + '" data-title="' + escapeHtml(n.title) + '">导出TXT</button> ' +
      '<button type="button" class="adm-btn-xs adm-danger" data-act="novel-del" data-id="' + escapeHtml(n.id) + '" data-title="' + escapeHtml(n.title) + '">删除</button></td></tr>';
  }

  async function refreshNovels() {
    try {
      var q = encodeURIComponent(novelsQ);
      var url = '/api/novels?q=' + q + '&page=' + novelsPage + '&pageSize=' + novelsPageSize;
      if (novelsCat) url += '&categoryId=' + encodeURIComponent(novelsCat);
      if (novelsStatus) url += '&status=' + encodeURIComponent(novelsStatus);
      if (novelsSort) url += '&sort=' + encodeURIComponent(novelsSort);
      var res = await api('GET', url);
      var list = (res && res.list) || [];
      novelsTotalPages = (res && res.totalPages) || 1;
      novelsTotal = (res && res.total) || 0;
      if (novelsPage > novelsTotalPages) { novelsPage = novelsTotalPages; }
      $('#adm-novel-page').textContent = novelsPage + ' / ' + novelsTotalPages;
      $('#adm-novel-total').textContent = '共 ' + novelsTotal + ' 本';
      $('#adm-novels-tbody').innerHTML = list.length
        ? list.map(novelRowHtml).join('')
        : '<tr><td colspan="8" class="adm-empty">' + (novelsQ ? '没有匹配「' + escapeHtml(novelsQ) + '」的书籍' : '暂无书籍') + '</td></tr>';
    } catch (e) { handleErr(e); }
  }

  // R111: 分类筛选下拉选项（首次打开书籍页签时拉一次）
  async function loadNovelCatOptions() {
    if (novelCatOptionsLoaded) return;
    novelCatOptionsLoaded = true;
    try {
      var cats = await api('GET', '/api/categories');
      var sel = $('#adm-novel-cat');
      if (!sel || !cats || !cats.length) return;
      var cur = novelsCat;
      sel.innerHTML = '<option value="">全部分类</option>' + cats.map(function (c) {
        return '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.name) + '（' + escapeHtml(c.novelCount || 0) + '）</option>';
      }).join('');
      if (cur) sel.value = cur;
    } catch (e) { /* 静默：筛选下拉缺失不影响列表 */ }
  }

  function initNovels() {
    $('#adm-novel-search').addEventListener('click', function () {
      novelsQ = $('#adm-novel-q').value.trim();
      novelsPage = 1;
      refreshNovels();
    });
    $('#adm-novel-q').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') $('#adm-novel-search').click();
    });
    // Task 33: 全库智能补全——先体检（GET 报告）确认后执行修复（POST 有界批次）
    $('#adm-novel-smartfill').addEventListener('click', async function () {
      var btn = this;
      btn.disabled = true;
      try {
        var rep = await api('GET', '/api/novels/smart-fill'); // Task 36-b: 改走 api() 封装——原裸 fetch 非 2xx 时 rep.report 为空 → 误报「体检通过」静默失败
        var r = rep && rep.report ? rep.report : {};
        var total = (r.junkAuthor || 0) + (r.emptyDescription || 0) + (r.fallbackCategory || 0) + (r.serialWithFinishedEnding || 0);
        if (!total) { toast('体检通过：没有需要补全的书籍', 'ok'); return; }
        if (!confirm('智能补全体检：占位作者 ' + (r.junkAuthor || 0) + ' 本、空简介 ' + (r.emptyDescription || 0) + ' 本、「其他」分类滞留 ' + (r.fallbackCategory || 0) + ' 本、疑似完结未标 ' + (r.serialWithFinishedEnding || 0) + ' 本。\n\n将按相关信息智能填充（简介取首章预览/LLM 生成、作者 LLM 推断、分类关键词+LLM 归类、完结按末章标题判定），单批至多 50 本。是否执行？')) return;
        var res = await api('POST', '/api/novels/smart-fill', { limit: 50 }); // Task 36-b: 同上，非 2xx 由 api() 抛错 toast
        if (res && res.ok) {
          toast('智能补全完成：简介 +' + res.descFilled + '、作者 +' + res.authorFilled + '、分类迁移 +' + res.categoryMoved + '、完结标记 +' + res.statusFixed + '（扫描 ' + res.scanned + ' 本）', 'ok');
          refreshNovels();
        } else {
          toast('智能补全失败：' + ((res && res.error) || '未知错误'), 'err');
        }
      } catch (e) { handleErr(e); }
      finally { btn.disabled = false; }
    });
    // R108: 全库目录乱序体检——GET 审计（不写库）→ 有候选时确认 → POST 卷感知重排
    // （与任务终态自动体检 autoResortNovels 同源语义：resortOneBook 阈值 DISORDER_RATIO）
    $('#adm-novel-resort').addEventListener('click', async function () {
      var btn = this;
      btn.disabled = true;
      try {
        var rep = await api('GET', '/api/novels/resort-chapters');
        var cands = (rep && rep.candidates) || [];
        if (!cands.length) { toast('目录体检通过：' + ((rep && rep.books) || 0) + ' 本全部有序，无需重排', 'ok'); return; }
        var top = cands.slice(0, 5).map(function (c) {
          return '#' + c.id + '《' + (c.title || '').slice(0, 18) + '》' + c.chapters + '章 乱序' + Math.round((c.disorder || 0) * 100) + '%';
        }).join('；');
        if (!confirm('目录体检：' + ((rep && rep.books) || 0) + ' 本中 ' + cands.length + ' 本乱序超阈值。\n\n最严重：' + top + '\n\n将对这 ' + cands.length + ' 本执行卷感知重排（只调章节顺序不动内容，两阶段事务）。是否执行？')) return;
        var res = await api('POST', '/api/novels/resort-chapters', {});
        if (res && typeof res.reordered === 'number') {
          toast('目录重排完成：' + res.reordered + '/' + res.scanned + ' 本已重排' + (res.activeTasks ? ('（在途任务 ' + res.activeTasks + ' 个，重排与其并发安全）') : ''), 'ok');
        } else {
          toast('目录重排失败：' + ((res && res.error) || '未知错误'), 'err');
        }
      } catch (e) { handleErr(e); }
      finally { btn.disabled = false; }
    });
    // R113: 孤儿骨架审计+清理——GET 审计（零填充且 0 行=坏扫描产物 / 骨架停滞 24h+=目录
    // 匹配失败或规则死亡）→ 确认 → POST 逐本复验删除（30min 内有行活动自动跳过防误删在途填充）
    $('#adm-novel-orphan').addEventListener('click', async function () {
      var btn = this;
      btn.disabled = true;
      try {
        var rep = await api('GET', '/api/novels/orphan-skeletons');
        var cands = (rep && rep.candidates) || [];
        var bk = (rep && rep.buckets) || {};
        if (!cands.length) {
          toast('孤儿审计通过：零填充 ' + ((rep && rep.zeroFilled) || 0) + ' 本中无可清理孤儿（填充中 ' + ((rep && rep.active) || 0) + ' 本）', 'ok');
          return;
        }
        var top = cands.slice(0, 5).map(function (c) {
          return '#' + c.id + '《' + (c.title || '').slice(0, 16) + '》(' + c.bucket + ')';
        }).join('；');
        if (!confirm('孤儿骨架审计：零填充 ' + rep.zeroFilled + ' 本，其中可清理 ' + cands.length + ' 本'
          + '（从未建骨架 ' + (bk.noRows || 0) + ' 本、骨架停滞 ' + (bk.staleSkeleton || 0) + ' 本），填充中 ' + rep.active + ' 本不动。'
          + '\n\n样例：' + top
          + '\n\n将删除这些书的全部数据（章节经外键级联、TXT 文件同步清理）。是否执行？')) return;
        var res = await api('POST', '/api/novels/orphan-skeletons', { ids: cands.map(function (c) { return c.id; }) });
        if (res && typeof res.deleted === 'number') {
          var skipped = (res.skipped || []);
          toast('孤儿清理完成：删除 ' + res.deleted + '/' + res.requested + ' 本' + (skipped.length ? ('，跳过 ' + skipped.length + ' 本（复验时已有内容/在途填充）') : ''), 'ok');
          refreshNovels();
        } else {
          toast('孤儿清理失败：' + ((res && res.error) || '未知错误'), 'err');
        }
      } catch (e) { handleErr(e); }
      finally { btn.disabled = false; }
    });
    $('#adm-novel-prev').addEventListener('click', function () { if (novelsPage > 1) { novelsPage--; refreshNovels(); } });
    $('#adm-novel-next').addEventListener('click', function () { if (novelsPage < novelsTotalPages) { novelsPage++; refreshNovels(); } });
    // R111: 页码跳转（Enter 或失焦触发）
    var jumpGo = function () {
      var n = Math.floor(Number($('#adm-novel-jump').value) || 0);
      if (n >= 1 && n <= novelsTotalPages && n !== novelsPage) { novelsPage = n; refreshNovels(); }
      $('#adm-novel-jump').value = '';
    };
    $('#adm-novel-jump').addEventListener('keydown', function (e) { if (e.key === 'Enter') jumpGo(); });
    $('#adm-novel-jump').addEventListener('blur', jumpGo);
    // R111: 筛选/排序/每页条数——变更即重查回第一页
    $('#adm-novel-cat').addEventListener('change', function () { novelsCat = this.value; novelsPage = 1; refreshNovels(); });
    $('#adm-novel-status').addEventListener('change', function () { novelsStatus = this.value; novelsPage = 1; refreshNovels(); });
    $('#adm-novel-sort').addEventListener('change', function () { novelsSort = this.value; novelsPage = 1; refreshNovels(); });
    $('#adm-novel-pagesize').addEventListener('change', function () { novelsPageSize = Number(this.value) || 20; novelsPage = 1; refreshNovels(); });
    // Task 30 主线：书籍编辑/章节管理弹层（Task 36-b: 保存按钮防连点）
    var novelSaveBtn = $('#adm-novel-edit-save');
    novelSaveBtn.addEventListener('click', withBusy(novelSaveBtn, saveNovelEdit));
    var chapterSaveBtn = $('#adm-chapter-edit-save');
    chapterSaveBtn.addEventListener('click', withBusy(chapterSaveBtn, function () { saveChapterEdit(this); }));
    $('#adm-chapters-q').addEventListener('input', function () {
      chaptersQ = this.value.trim();
      chaptersPage = 1;
      renderChapters();
    });
    $('#adm-chapters-prev').addEventListener('click', function () { if (chaptersPage > 1) { chaptersPage--; renderChapters(); } });
    $('#adm-chapters-next').addEventListener('click', function () {
      var totalPages = Math.max(1, Math.ceil((chaptersQ ? chaptersAll.filter(function (c) { return (c.title || '').indexOf(chaptersQ) >= 0; }) : chaptersAll).length / CHAPTERS_PAGE_SIZE));
      if (chaptersPage < totalPages) { chaptersPage++; renderChapters(); }
    });
    // ESC 关闭最上层弹层
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      ['adm-modal-chapter-edit', 'adm-modal-chapters', 'adm-modal-novel'].some(function (id) {
        var m = $('#' + id);
        if (m && !m.classList.contains('hidden')) { closeModal(id); return true; }
        return false;
      });
    });
  }

  /* ==================== 弹层与书籍/章节编辑（Task 30 主线） ==================== */

  function openModal(id) {
    var m = $('#' + id);
    if (!m) return;
    m.classList.remove('hidden');
    m.classList.add('flex');
  }
  function closeModal(id) {
    var m = $('#' + id);
    if (!m) return;
    m.classList.add('hidden');
    m.classList.remove('flex');
  }

  var novelEditId = 0;

  function fillCategorySelect(sel, selectedId) {
    sel.innerHTML = '<option value="">— 未分类 —</option>' + categoriesCache.map(function (c) {
      return '<option value="' + escapeHtml(c.id) + '"' + (Number(c.id) === Number(selectedId) ? ' selected' : '') + '>' + escapeHtml(c.name) + '</option>';
    }).join('');
  }

  async function openNovelEdit(id) {
    novelEditId = Number(id);
    try {
      var n = await api('GET', '/api/novels/' + id);
      $('#adm-novel-edit-id').textContent = '#' + id;
      $('#adm-novel-f-title').value = n.title || '';
      $('#adm-novel-f-author').value = n.author || '';
      $('#adm-novel-f-desc').value = n.description || '';
      $('#adm-novel-f-status').value = (n.status === 'finished') ? 'finished' : 'serial';
      $('#adm-novel-f-featured').checked = !!n.isFeatured;
      if (!categoriesCache.length) {
        try { categoriesCache = await api('GET', '/api/categories') || []; } catch (e2) { /* 下拉留空 */ }
      }
      fillCategorySelect($('#adm-novel-f-category'), n.categoryId);
      openModal('adm-modal-novel');
    } catch (e) { handleErr(e); }
  }

  async function saveNovelEdit() {
    var title = $('#adm-novel-f-title').value.trim();
    if (!title) return toast('书名不能为空', 'err');
    var body = {
      title: title,
      author: $('#adm-novel-f-author').value.trim(),
      description: $('#adm-novel-f-desc').value,
      status: $('#adm-novel-f-status').value,
      isFeatured: $('#adm-novel-f-featured').checked
    };
    var cid = $('#adm-novel-f-category').value;
    if (cid) body.categoryId = Number(cid);
    try {
      await api('PUT', '/api/novels/' + novelEditId, body);
      toast('书籍已保存', 'ok');
      closeModal('adm-modal-novel');
      refreshNovels();
    } catch (e) { handleErr(e); }
  }

  /* ---- 章节管理（列表/搜索/分页/编辑正文） ---- */

  var chaptersNovelId = 0;
  var chaptersAll = [];
  var chaptersQ = '';
  var chaptersPage = 1;
  var CHAPTERS_PAGE_SIZE = 20;

  async function openChapters(novelId, title) {
    chaptersNovelId = Number(novelId);
    chaptersQ = '';
    chaptersPage = 1;
    $('#adm-chapters-q').value = '';
    $('#adm-chapters-title').textContent = title ? '《' + title + '》' : '';
    $('#adm-chapters-tbody').innerHTML = '<tr><td colspan="4" class="adm-empty">加载中…</td></tr>';
    openModal('adm-modal-chapters');
    try {
      chaptersAll = (await api('GET', '/api/novels/' + novelId + '/chapters')) || [];
      renderChapters();
    } catch (e) {
      handleErr(e);
      $('#adm-chapters-tbody').innerHTML = '<tr><td colspan="4" class="adm-empty">加载失败</td></tr>';
    }
  }

  function renderChapters() {
    var list = chaptersQ ? chaptersAll.filter(function (c) { return (c.title || '').indexOf(chaptersQ) >= 0; }) : chaptersAll;
    var totalPages = Math.max(1, Math.ceil(list.length / CHAPTERS_PAGE_SIZE));
    if (chaptersPage > totalPages) chaptersPage = totalPages;
    var start = (chaptersPage - 1) * CHAPTERS_PAGE_SIZE;
    var pageList = list.slice(start, start + CHAPTERS_PAGE_SIZE);
    $('#adm-chapters-count').textContent = '共 ' + list.length + ' 章' + (chaptersQ ? '（过滤自 ' + chaptersAll.length + ' 章）' : '');
    $('#adm-chapters-page').textContent = chaptersPage + ' / ' + totalPages;
    $('#adm-chapters-tbody').innerHTML = pageList.length ? pageList.map(function (c) {
      return '<tr>' +
        '<td class="tabular-nums text-neutral-500">' + escapeHtml(c.idx) + '</td>' +
        '<td class="max-w-0 truncate font-medium" title="' + escapeHtml(c.title) + '">' + escapeHtml(c.title) + '</td>' +
        '<td class="tabular-nums whitespace-nowrap">' + escapeHtml(fmtWords(c.wordCount)) + '</td>' +
        '<td class="text-right"><button type="button" class="adm-btn-xs" data-act="chapter-edit" data-id="' + escapeHtml(c.id) + '">编辑</button></td></tr>';
    }).join('') : '<tr><td colspan="4" class="adm-empty">无匹配章节</td></tr>';
  }

  async function openChapterEdit(chapterId) {
    try {
      var c = await api('GET', '/api/chapters/' + chapterId);
      $('#adm-chapter-f-title').value = c.title || '';
      $('#adm-chapter-f-content').value = c.content || '';
      $('#adm-chapter-edit-save').dataset.id = chapterId;
      openModal('adm-modal-chapter-edit');
    } catch (e) { handleErr(e); }
  }

  async function saveChapterEdit(btn) {
    var title = $('#adm-chapter-f-title').value.trim();
    if (!title) return toast('章节标题不能为空', 'err');
    try {
      await api('PUT', '/api/chapters/' + btn.dataset.id, { title: title, content: $('#adm-chapter-f-content').value });
      toast('章节已保存（字数已重算）', 'ok');
      closeModal('adm-modal-chapter-edit');
      if (chaptersNovelId) {
        try {
          chaptersAll = (await api('GET', '/api/novels/' + chaptersNovelId + '/chapters')) || [];
          renderChapters();
        } catch (e2) { /* 列表刷新失败不阻断 */ }
      }
    } catch (e) { handleErr(e); }
  }

  /* ==================== 分类管理 ==================== */

  function catRowHtml(c) {
    return '<tr>' +
      '<td class="tabular-nums text-neutral-500">' + escapeHtml(c.id) + '</td>' +
      '<td class="font-medium">' + escapeHtml(c.name) + '</td>' +
      '<td class="tabular-nums">' + escapeHtml(c.sort) + '</td>' +
      '<td class="tabular-nums">' + escapeHtml(c.novelCount) + '</td>' +
      '<td class="whitespace-nowrap text-right">' +
        '<button type="button" class="adm-btn-xs" data-act="cat-edit" data-id="' + escapeHtml(c.id) + '">改名/排序</button> ' +
        '<button type="button" class="adm-btn-xs adm-danger" data-act="cat-del" data-id="' + escapeHtml(c.id) + '" data-name="' + escapeHtml(c.name) + '">删除</button>' +
      '</td></tr>';
  }

  async function refreshCats() {
    try {
      var rows = await api('GET', '/api/categories');
      categoriesCache = rows || [];
      $('#adm-cats-tbody').innerHTML = categoriesCache.length
        ? categoriesCache.map(catRowHtml).join('')
        : '<tr><td colspan="5" class="adm-empty">暂无分类</td></tr>';
    } catch (e) { handleErr(e); }
  }

  function showCatEdit(id, tr) {
    var c = null;
    for (var i = 0; i < categoriesCache.length; i++) {
      if (Number(categoriesCache[i].id) === Number(id)) { c = categoriesCache[i]; break; }
    }
    if (!c) return;
    var er = toggleExpansion(tr, 'catedit-' + id, 5,
      '<div class="flex flex-wrap items-end gap-2" data-catedit="' + id + '">' +
      '<label class="adm-field">分类名称<input class="adm-input adm-cat-name" value="' + escapeHtml(c.name) + '"></label>' +
      '<label class="adm-field">排序（小的靠前）<input type="number" class="adm-input adm-cat-sort w-24" value="' + escapeHtml(c.sort) + '"></label>' +
      '<button type="button" class="adm-btn adm-btn-primary" data-act="cat-save" data-id="' + id + '">保存</button>' +
      '<button type="button" class="adm-btn" data-act="cat-edit-cancel">取消</button>' +
      '</div>');
    if (er) er.querySelector('.adm-cat-name').focus();
  }

  async function saveCatEdit(id, btn) {
    var box = btn.closest('[data-catedit]');
    var name = box.querySelector('.adm-cat-name').value.trim();
    var sortV = Math.floor(Number(box.querySelector('.adm-cat-sort').value) || 0);
    if (!name) return toast('分类名不能为空', 'err');
    try {
      await api('PUT', '/api/categories/' + id, { name: name, sort: sortV });
      toast('分类已保存', 'ok');
      refreshCats();
    } catch (e) { handleErr(e); }
  }

  async function loadMergeSuggestions() {
    var card = $('#adm-cat-merge-card');
    var list = $('#adm-cat-merge-list');
    try {
      var rows = await api('GET', '/api/categories/merge');
      card.classList.remove('hidden');
      if (!rows.length) {
        list.innerHTML = '<p class="text-[11px] text-neutral-400">当前分类全部为规范名，暂无归并建议。</p>';
        return;
      }
      list.innerHTML = rows.map(function (s, i) {
        var target = s.targetId ? ('「' + escapeHtml(s.target) + '」(id=' + s.targetId + ')') : ('「' + escapeHtml(s.target) + '」(将自动创建)');
        return '<div class="adm-merge-item">' +
          '<span class="font-medium">「' + escapeHtml(s.source) + '」</span>' +
          '<span class="text-neutral-400">' + escapeHtml(s.bookCount) + ' 本</span>' +
          '<span>→</span><span>' + target + '</span>' +
          '<span class="flex-1 text-[11px] text-neutral-400">' + escapeHtml(s.reason || '') + '</span>' +
          '<button type="button" class="adm-btn-xs adm-ok" data-act="cat-merge" data-idx="' + i + '">一键合并</button>' +
          '</div>';
      }).join('');
      mergeCache = rows;
    } catch (e) {
      card.classList.remove('hidden');
      list.innerHTML = '<p class="text-[11px] text-red-600">' + escapeHtml(e.message) + '</p>';
    }
  }

  var mergeCache = [];

  /* ==================== PSEO ==================== */

  function pseoRowHtml(r) {
    var badge;
    if (r.status === 'generated') badge = '<span class="adm-badge adm-badge-ok">已生成</span>';
    else if (r.status === 'pending') badge = '<span class="adm-badge adm-badge-warn">待生成</span>';
    else if (r.status === 'error') badge = '<span class="adm-badge adm-badge-bad">失败</span>';
    else badge = '<span class="adm-badge adm-badge-neutral">' + escapeHtml(r.status) + '</span>';
    var when = r.updatedAt ? fmtIso(r.updatedAt) : fmtTs(r.createdAt);
    return '<tr>' +
      '<td class="tabular-nums text-neutral-500">' + escapeHtml(r.id) + '</td>' +
      '<td class="font-medium"><a class="hover:underline" href="/pseo/' + encodeURIComponent(r.keyword || '') + '" target="_blank" rel="noopener">' + escapeHtml(r.keyword) + '</a></td>' +
      '<td>' + escapeHtml(r.source) + '</td>' +
      '<td>' + badge + '</td>' +
      '<td class="whitespace-nowrap text-neutral-400">' + when + '</td>' +
      '<td class="text-right"><button type="button" class="adm-btn-xs adm-danger" data-act="pseo-del" data-id="' + escapeHtml(r.id) + '" data-kw="' + escapeHtml(r.keyword) + '">删除</button></td></tr>';
  }

  async function refreshPseo() {
    try {
      var rows = await api('GET', '/api/pseo');
      $('#adm-pseo-tbody').innerHTML = (rows && rows.length)
        ? rows.map(pseoRowHtml).join('')
        : '<tr><td colspan="6" class="adm-empty">暂无关键词</td></tr>';
    } catch (e) { handleErr(e); }
  }

  /* ==================== 站点设置 ==================== */

  var categoriesCache = [];
  var homeBlocks = [];

  async function loadSettingsData() {
    settingsLoaded = true;
    try {
      var results = await Promise.all([api('GET', '/api/settings'), api('GET', '/api/categories')]);
      var s = results[0] || {};
      categoriesCache = results[1] || [];
      $('#adm-set-name').value = s.siteName || '';
      $('#adm-set-notice').value = s.notice || '';
      if (s.activeTheme) $('#adm-set-theme').value = s.activeTheme;
      // R148: 阅读页分页模式回显（auto/scroll/page，GET 已归一化）
      if (s.readerMode) $('#adm-set-readermode').value = s.readerMode;
      // R163: 前台语种模式回显（GET 已归一 auto/off/force:*）
      $('#adm-set-langmode').value = s.langMode || 'auto';
      // R162: 伪静态方案号回显（存量库 0 → 归一方案 1）
      $('#adm-set-urlstyle').value = String(s.urlStyle && s.urlStyle >= 1 && s.urlStyle <= 18 ? s.urlStyle : 1);
      // R97: 采集存储与代理池回显
      $('#adm-set-txtdir').value = s.txtDir || '';
      $('#adm-set-coversdir').value = s.coversDir || '';
      $('#adm-set-proxypool').value = s.proxyPool || '';
      renderFooterForm(s.footer || {}); // Task 30 主线：表单化（告别 JSON）
      renderSeoForm(s.seo || {});
      homeBlocks = (s.home && s.home.blocks) || [];
      renderHomeBlocks();
    } catch (e) {
      settingsLoaded = false;
      handleErr(e);
    }
  }

  function homeSourceOptions(selected) {
    var opts = [
      ['latest', '最新更新 latest'], ['hot', '热门点击 hot'], ['featured', '特色推荐 featured']
    ];
    categoriesCache.forEach(function (c) {
      opts.push(['cat:' + c.id, '分类：' + c.name]);
    });
    return opts.map(function (o) {
      return '<option value="' + escapeHtml(o[0]) + '"' + (o[0] === selected ? ' selected' : '') + '>' + escapeHtml(o[1]) + '</option>';
    }).join('');
  }

  function renderHomeBlocks() {
    var box = $('#adm-home-blocks');
    if (!homeBlocks.length) {
      box.innerHTML = '<p class="text-[11px] text-neutral-400">暂无区块，前台首页保持主题默认布局。点击「添加区块」自定义图文推荐。</p>';
      return;
    }
    box.innerHTML = homeBlocks.map(function (b, i) {
      return '<div class="adm-home-row" data-id="' + escapeHtml(b.id || '') + '">' +
        '<span class="adm-home-idx">' + (i + 1) + '</span>' +
        '<input class="adm-input adm-home-title" placeholder="区块标题（≤30 字）" value="' + escapeHtml(b.title || '') + '">' +
        '<select class="adm-input adm-home-source">' + homeSourceOptions(b.source || 'latest') + '</select>' +
        '<input type="number" min="4" max="24" class="adm-input adm-home-count" value="' + escapeHtml(b.count || 8) + '" title="数量 4-24">' +
        '<button type="button" class="adm-btn-xs" data-act="home-up" data-idx="' + i + '"' + (i === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" class="adm-btn-xs" data-act="home-down" data-idx="' + i + '"' + (i === homeBlocks.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button type="button" class="adm-btn-xs adm-danger" data-act="home-del" data-idx="' + i + '">删除</button>' +
        '</div>';
    }).join('');
  }

  function readHomeBlocksFromDom() {
    var rows = $all('#adm-home-blocks .adm-home-row');
    var out = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var title = r.querySelector('.adm-home-title').value.trim();
      var source = r.querySelector('.adm-home-source').value;
      var count = Math.floor(Number(r.querySelector('.adm-home-count').value) || 0);
      if (!title) return { err: '第 ' + (i + 1) + ' 块标题不能为空' };
      if (count < 4 || count > 24) return { err: '第 ' + (i + 1) + ' 块数量需为 4-24 的整数' };
      var prev = homeBlocks[i];
      var id = (prev && prev.id) ? prev.id : ('blk' + Date.now().toString(36) + i);
      out.push({ id: id, title: title, source: source, count: count });
    }
    return { blocks: out };
  }

  /* parseJsonTextarea 已删（Task 30 主线）：页脚/SEO 改表单化后无引用 */

  /* ==================== 页脚/SEO 表单化（Task 30 主线：用户无需写 JSON） ==================== */

  // 与后端 seoStringKeys 一致（api_settings.go），新增键需同步
  var SEO_KEYS = ['homeTitle', 'homeDescription', 'homeKeywords',
    'categoryTitle', 'categoryDescription',
    'bookTitle', 'bookDescription', 'bookKeywords',
    'tocTitle', 'tocDescription',
    'chapterTitle', 'chapterDescription', 'chapterKeywords',
    'searchTitle', 'searchDescription',
    'pseoTitle', 'pseoDescription', 'pseoKeywords'];
  var seoLoaded = {};

  function renderFooterForm(f) {
    $('#adm-footer-text').value = f.text || '';
    $('#adm-footer-extra').value = f.extra || '';
    var box = $('#adm-footer-links');
    box.innerHTML = (f.links || []).map(function (l) {
      return footerLinkRowHtml(l.label || '', l.href || '');
    }).join('');
    renderFriendLinks(f.friendLinks || []); // Task 32-a: 友情链接动态行
  }

  function footerLinkRowHtml(label, href) {
    return '<div class="adm-footer-link flex items-center gap-1.5">' +
      '<input class="adm-input adm-fl-label w-32" placeholder="文字" maxlength="20" value="' + escapeHtml(label) + '">' +
      '<input class="adm-input adm-fl-href flex-1" placeholder="https://…" value="' + escapeHtml(href) + '">' +
      '<button type="button" class="adm-btn-xs adm-danger" data-act="footer-link-del">删除</button></div>';
  }

  function readFooterForm() {
    var obj = {
      text: $('#adm-footer-text').value.trim(),
      extra: $('#adm-footer-extra').value.trim(),
      links: []
    };
    var rows = $all('#adm-footer-links .adm-footer-link');
    for (var i = 0; i < rows.length && obj.links.length < 10; i++) { // 后端 footerLinkCount=10
      var row = rows[i];
      var label = row.querySelector('.adm-fl-label').value.trim();
      var href = row.querySelector('.adm-fl-href').value.trim();
      if (label && href) obj.links.push({ label: label, href: href });
    }
    obj.friendLinks = readFriendLinks(); // Task 32-a: 友情链接随页脚表单一并提交
    return obj;
  }

  /* Task 32-a: 友情链接动态行（对照 footerLinkRowHtml 同款交互；上限 30 = 后端 footerFriendLinkCount） */
  function renderFriendLinks(list) {
    var box = $('#adm-footer-friends');
    box.innerHTML = (list || []).map(function (l) {
      return friendLinkRowHtml(l.name || '', l.url || '');
    }).join('');
  }

  function friendLinkRowHtml(name, url) {
    return '<div class="adm-footer-friend flex items-center gap-1.5">' +
      '<input class="adm-input adm-fr-name w-32" placeholder="名称" maxlength="20" value="' + escapeHtml(name) + '">' +
      '<input class="adm-input adm-fr-url flex-1" placeholder="https://…" value="' + escapeHtml(url) + '">' +
      '<button type="button" class="adm-btn-xs adm-danger" data-act="footer-friend-del">删除</button></div>';
  }

  function readFriendLinks() {
    var out = [];
    var rows = $all('#adm-footer-friends .adm-footer-friend');
    for (var i = 0; i < rows.length && out.length < 30; i++) {
      var name = rows[i].querySelector('.adm-fr-name').value.trim();
      var url = rows[i].querySelector('.adm-fr-url').value.trim();
      if (name && url) out.push({ name: name, url: url });
    }
    return out;
  }

  function renderSeoForm(seo) {
    seoLoaded = seo || {};
    SEO_KEYS.forEach(function (k) {
      var el = $('#adm-seo-' + k);
      if (el) el.value = seoLoaded[k] || '';
    });
    $('#adm-seo-auto').checked = seoLoaded.autoFromContent !== false; // 后端默认 true
  }

  function readSeoForm() {
    var obj = {};
    SEO_KEYS.forEach(function (k) {
      var el = $('#adm-seo-' + k);
      if (el) obj[k] = el.value.trim(); // 空串也显式提交：后端 sanitize 落空串，applyWebTDK 空模板自动回落内置默认
    });
    obj.autoFromContent = $('#adm-seo-auto').checked;
    if (seoLoaded && seoLoaded.pseo) obj.pseo = seoLoaded.pseo; // pseo 子对象表单不展示，原样保留防丢
    return obj;
  }

  /* ---- Task 31: TDK 预设 18 套 + 随机刷新组合 ----
   * 18 套风格化 TDK 预设；「随机换一套」每键从 18 套对应候选中独立抽取组合成一套新配置。
   * 变量占位符 {siteName}/{categoryName}/{novelTitle}/{author}/{statusText}/{descShort}
   * /{chapterTitle}/{idx}/{query}/{keyword}/{count} 与后端 renderTpl 语义一致，保存后前台渲染时替换。 */
  var TDK_PRESETS = [
    {
      label: '标准官方',
      homeTitle: '{siteName} - 免费小说在线阅读_原创小说网站',
      homeDescription: '{siteName}是领先的免费原创小说在线阅读网站，提供玄幻、仙侠、都市、历史、科幻等全品类小说，每日更新，畅享极致阅读体验。',
      homeKeywords: '小说,免费小说,在线阅读,{siteName},玄幻小说,都市小说',
      categoryTitle: '{categoryName}小说大全_最新{categoryName}小说排行榜 - {siteName}',
      categoryDescription: '{siteName}{categoryName}频道为您提供海量精品{categoryName}小说在线阅读，{categoryName}小说每日更新，尽在{siteName}。',
      bookTitle: '{novelTitle}最新章节列表_{author}小说 - {siteName}',
      bookDescription: '{novelTitle}连载于{siteName}，作者{author}，{statusText}。{descShort}',
      bookKeywords: '{novelTitle},{novelTitle}最新章节,{author},{categoryName}小说',
      tocTitle: '{novelTitle}目录_全部章节列表 - {siteName}',
      tocDescription: '{novelTitle}全部章节目录一览，按顺序阅读《{novelTitle}》最新章节，尽在{siteName}。',
      chapterTitle: '{chapterTitle}_《{novelTitle}》第{idx}章 - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}在线阅读，作者{author}，精彩章节尽在{siteName}。',
      chapterKeywords: '{novelTitle},{chapterTitle},{author}',
      searchTitle: '"{query}"的搜索结果 - {siteName}',
      searchDescription: '在{siteName}搜索"{query}"找到的相关小说列表。',
      pseoTitle: '{keyword}小说推荐_关于{keyword}的小说 - {siteName}',
      pseoDescription: '{siteName}为您精选与"{keyword}"相关的小说合集，包含 {count} 本热门作品，在线免费阅读。',
      pseoKeywords: '{keyword},{keyword}小说,{keyword}推荐'
    },
    {
      label: '简洁直达',
      homeTitle: '{siteName}｜免费小说全本阅读',
      homeDescription: '{siteName}提供全品类免费小说在线阅读，玄幻言情都市历史一站直达，无需注册即点即读。',
      homeKeywords: '免费小说,小说全本,{siteName},在线阅读,无广告小说',
      categoryTitle: '{categoryName}小说_免费{categoryName}小说推荐 - {siteName}',
      categoryDescription: '{siteName}精选{categoryName}小说免费在线阅读，热门{categoryName}作品持续更新中。',
      bookTitle: '{novelTitle}_{author}作品全集 - {siteName}',
      bookDescription: '{author}著作《{novelTitle}》{statusText}，{descShort}就在{siteName}免费阅读。',
      bookKeywords: '{novelTitle},{author},{novelTitle}全本阅读',
      tocTitle: '《{novelTitle}》章节目录 - {siteName}',
      tocDescription: '《{novelTitle}》完整章节目录，一键直达任意章节开始阅读。',
      chapterTitle: '{novelTitle} 第{idx}章 {chapterTitle} - {siteName}',
      chapterDescription: '{novelTitle}第{idx}章{chapterTitle}全文在线阅读，更新及时无删减。',
      chapterKeywords: '{novelTitle}第{idx}章,{chapterTitle}',
      searchTitle: '搜索：{query} - {siteName}',
      searchDescription: '{siteName}内"{query}"相关小说搜索结果。',
      pseoTitle: '{keyword}相关小说_小说推荐 - {siteName}',
      pseoDescription: '与"{keyword}"相关的 {count} 本精选小说，{siteName}在线免费读。',
      pseoKeywords: '{keyword},{keyword}小说推荐'
    },
    {
      label: '全品类书城',
      homeTitle: '{siteName} - 海量全品类小说免费阅读平台',
      homeDescription: '{siteName}汇聚玄幻、武侠、都市、历史、科幻、游戏、悬疑、轻小说等全品类海量小说，千万书友的共同选择。',
      homeKeywords: '小说网站,全品类小说,免费书城,{siteName},小说大全',
      categoryTitle: '{categoryName}小说频道_海量{categoryName}作品 - {siteName}',
      categoryDescription: '{siteName}{categoryName}频道收录海量{categoryName}小说，分类精准查找，免费畅读不断更。',
      bookTitle: '《{novelTitle}》小说全文免费阅读_{author} - {siteName}',
      bookDescription: '《{novelTitle}》{statusText}，作者{author}。{descShort}全文在{siteName}免费畅读。',
      bookKeywords: '{novelTitle}全文阅读,{novelTitle},{author}小说',
      tocTitle: '{novelTitle}章节目录大全 - {siteName}',
      tocDescription: '《{novelTitle}》章节目录大全，全部章节按序排列，追更补章两相宜。',
      chapterTitle: '{chapterTitle} - {novelTitle}正文 - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}正文阅读，文字纯净排版舒适，尽在{siteName}。',
      chapterKeywords: '{novelTitle}正文,{chapterTitle},{author}',
      searchTitle: '"{query}"相关书籍 - {siteName}搜索',
      searchDescription: '在{siteName}书城中查找"{query}"的相关小说作品。',
      pseoTitle: '{keyword}主题小说合集（共{count}本） - {siteName}',
      pseoDescription: '{siteName}整理"{keyword}"主题小说合集 {count} 本，题材相近口味一致，免费在线阅读。',
      pseoKeywords: '{keyword},主题小说,小说合集,{siteName}'
    },
    {
      label: '每日更新',
      homeTitle: '{siteName} - 每日更新的免费小说阅读网',
      homeDescription: '{siteName}每日更新数千章节，玄幻、都市、言情、悬疑热门连载追更不停，最新章节第一时间呈现。',
      homeKeywords: '每日更新小说,最新章节,连载小说,{siteName},追更',
      categoryTitle: '{categoryName}小说每日更新_最新{categoryName}连载 - {siteName}',
      categoryDescription: '{siteName}{categoryName}区每日更新最新{categoryName}小说章节，追更党收藏这一站就够了。',
      bookTitle: '{novelTitle}最新章节（今日更新）_{author} - {siteName}',
      bookDescription: '《{novelTitle}》{statusText}，{author}最新力作，{siteName}同步更新最新章节。{descShort}',
      bookKeywords: '{novelTitle}最新章节,{novelTitle}更新,{author}',
      tocTitle: '{novelTitle}最新章节目录_持续更新 - {siteName}',
      tocDescription: '《{novelTitle}》章节目录持续更新中，{statusText}，收藏页面追更不迷路。',
      chapterTitle: '{novelTitle}第{idx}章 {chapterTitle}（最新） - {siteName}',
      chapterDescription: '《{novelTitle}》最新章节{chapterTitle}已更新，{author}作品同步连载中。',
      chapterKeywords: '{novelTitle}最新,{chapterTitle},{author}连载',
      searchTitle: '{query}的小说_搜索结果 - {siteName}',
      searchDescription: '{siteName}为您找到"{query}"相关小说，全部可免费在线阅读。',
      pseoTitle: '{keyword}小说每日推荐_连载更新 - {siteName}',
      pseoDescription: '"{keyword}"相关小说 {count} 本持续更新，{siteName}每日刷新推荐书单。',
      pseoKeywords: '{keyword},每日更新小说,连载推荐'
    },
    {
      label: '正版免费',
      homeTitle: '{siteName} - 正版体验级免费小说阅读',
      homeDescription: '{siteName}坚持免费阅读理念，全部小说免费开放，界面清爽无打扰，支持正版体验从{siteName}开始。',
      homeKeywords: '免费阅读,正版小说,免费看书,{siteName},免费小说网站',
      categoryTitle: '免费{categoryName}小说_全本免费阅读 - {siteName}',
      categoryDescription: '{siteName}{categoryName}分类全部小说免费阅读，无需付费开通会员，畅快阅读零门槛。',
      bookTitle: '{novelTitle}免费阅读全文_作者{author} - {siteName}',
      bookDescription: '《{novelTitle}》全文免费阅读，作者{author}，{statusText}。{descShort}',
      bookKeywords: '{novelTitle}免费阅读,免费小说,{author}作品',
      tocTitle: '{novelTitle}全本章节免费读 - {siteName}',
      tocDescription: '《{novelTitle}》全部章节免费开放，点击目录任意章节即刻免费阅读。',
      chapterTitle: '免费阅读 {novelTitle} {chapterTitle} - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}免费在线阅读，全程免费无付费章节。',
      chapterKeywords: '{novelTitle}免费,{chapterTitle},免费章节',
      searchTitle: '免费读"{query}" - {siteName}',
      searchDescription: '"{query}"相关免费小说，{siteName}全部免费开放阅读。',
      pseoTitle: '{keyword}免费小说推荐（{count}本） - {siteName}',
      pseoDescription: '"{keyword}"相关 {count} 本小说全部免费阅读，{siteName}免费书库持续扩充。',
      pseoKeywords: '{keyword},免费小说,免费阅读'
    },
    {
      label: '经典必读',
      homeTitle: '{siteName} - 经典小说必读书库',
      homeDescription: '{siteName}精选历年经典小说必读佳作，经得起时间检验的好故事，资深书友口碑之选。',
      homeKeywords: '经典小说,必读小说,口碑好书,{siteName},经典书库',
      categoryTitle: '经典{categoryName}小说_必读{categoryName}书单 - {siteName}',
      categoryDescription: '{siteName}严选经典{categoryName}小说，本本经过书友检验，入坑不后悔的{categoryName}必读书单。',
      bookTitle: '经典小说《{novelTitle}》_{author}代表作 - {siteName}',
      bookDescription: '《{novelTitle}》{author}代表作，{statusText}，书友口碑之作。{descShort}',
      bookKeywords: '{novelTitle},经典小说,{author}代表作',
      tocTitle: '《{novelTitle}》完整目录_经典重温 - {siteName}',
      tocDescription: '《{novelTitle}》完整章节目录，经典小说重温，每一章都值得细品。',
      chapterTitle: '《{novelTitle}》{chapterTitle}经典章节 - {siteName}',
      chapterDescription: '重温经典《{novelTitle}》{chapterTitle}，{author}笔下的精彩篇章。',
      chapterKeywords: '{novelTitle},{chapterTitle},经典章节',
      searchTitle: '经典小说搜索：{query} - {siteName}',
      searchDescription: '在{siteName}经典书库中查找"{query}"相关作品。',
      pseoTitle: '{keyword}经典小说书单（{count}本必读） - {siteName}',
      pseoDescription: '与"{keyword}"相关的 {count} 本经典小说，本本口碑之作，{siteName}经典书库呈现。',
      pseoKeywords: '{keyword},经典小说,必读书单'
    },
    {
      label: '排行榜向',
      homeTitle: '{siteName} - 热门小说排行榜TOP阅读站',
      homeDescription: '{siteName}实时更新热门小说排行榜，人气爆款一网打尽，看看大家都在追什么书。',
      homeKeywords: '小说排行榜,热门小说,人气小说,{siteName},小说TOP',
      categoryTitle: '{categoryName}小说排行榜_最热{categoryName}推荐 - {siteName}',
      categoryDescription: '{siteName}{categoryName}排行榜，按人气热度排序的{categoryName}小说，跟着榜单读书不踩坑。',
      bookTitle: '上榜小说《{novelTitle}》_{author} - {siteName}',
      bookDescription: '《{novelTitle}》人气上榜作品，{author}所著，{statusText}。{descShort}',
      bookKeywords: '{novelTitle},{novelTitle}排行,热门{categoryName}小说',
      tocTitle: '{novelTitle}章节列表_人气作品 - {siteName}',
      tocDescription: '人气小说《{novelTitle}》章节列表，全站书友正在追的{statusText}作品。',
      chapterTitle: '{novelTitle} {chapterTitle} 人气连载 - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}，人气作品精彩继续，{author}最新章节。',
      chapterKeywords: '{novelTitle},{chapterTitle},人气小说',
      searchTitle: '"{query}"人气作品搜索 - {siteName}',
      searchDescription: '{siteName}找到"{query}"相关人气小说，按热度排序呈现。',
      pseoTitle: '{keyword}热门小说榜（{count}本） - {siteName}',
      pseoDescription: '"{keyword}"相关热门小说 {count} 本按人气排序，{siteName}榜单实时更新。',
      pseoKeywords: '{keyword},热门榜,人气小说'
    },
    {
      label: '完结好书',
      homeTitle: '{siteName} - 完结小说大全_一次性读到爽',
      homeDescription: '{siteName}海量完结小说一次读个痛快，不用追更不用等更新，完结好书一步到位。',
      homeKeywords: '完结小说,全本小说,完本小说,{siteName},一次读完',
      categoryTitle: '完结{categoryName}小说_全本{categoryName}大全 - {siteName}',
      categoryDescription: '{siteName}完结{categoryName}小说专区，全部{statusText}作品放心入坑，告别追更等待。',
      bookTitle: '《{novelTitle}》全本阅读_{author}完本 - {siteName}',
      bookDescription: '《{novelTitle}》{statusText}，{author}完本作品，入坑即读到大结局。{descShort}',
      bookKeywords: '{novelTitle}全本,{novelTitle}完结,{author}完本',
      tocTitle: '{novelTitle}全本目录_完整章节 - {siteName}',
      tocDescription: '《{novelTitle}》全本章节目录，正文完结一次性读完，无断更烦恼。',
      chapterTitle: '{novelTitle}全本 第{idx}章 {chapterTitle} - {siteName}',
      chapterDescription: '《{novelTitle}》（{statusText}）第{idx}章{chapterTitle}，畅快阅读到大结局。',
      chapterKeywords: '{novelTitle}全本,{chapterTitle},大结局',
      searchTitle: '完结小说"{query}" - {siteName}',
      searchDescription: '"{query}"相关完结小说搜索结果，全本无忧阅读。',
      pseoTitle: '{keyword}完结小说精选（{count}本全本） - {siteName}',
      pseoDescription: '"{keyword}"相关完结小说 {count} 本，本本全本，{siteName}一次读到爽。',
      pseoKeywords: '{keyword},完结小说,全本推荐'
    },
    {
      label: '新书首发',
      homeTitle: '{siteName} - 新书首发_最新上架小说抢先读',
      homeDescription: '{siteName}新书首发专区，最新上架小说抢先阅读，做第一批读到好书的读者。',
      homeKeywords: '新书首发,最新小说,新书上架,{siteName},抢先读',
      categoryTitle: '最新{categoryName}小说_新书首发 - {siteName}',
      categoryDescription: '{siteName}{categoryName}新书区，最新上架{categoryName}小说抢先看，潜力新书别错过。',
      bookTitle: '新书《{novelTitle}》_{author}新作 - {siteName}',
      bookDescription: '《{novelTitle}》{author}最新作品，{statusText}。{descShort}新书首发就在{siteName}。',
      bookKeywords: '{novelTitle},新书,{author}新作',
      tocTitle: '{novelTitle}新章节目录_持续连载 - {siteName}',
      tocDescription: '新书《{novelTitle}》章节目录，{statusText}，从第一章开始追新。',
      chapterTitle: '{novelTitle} 第{idx}章 {chapterTitle} 新书连载 - {siteName}',
      chapterDescription: '新书《{novelTitle}》{chapterTitle}连载中，{author}全新故事开更。',
      chapterKeywords: '{novelTitle},新书连载,{author}',
      searchTitle: '新书搜索"{query}" - {siteName}',
      searchDescription: '"{query}"相关新书上架信息，{siteName}首发专区呈现。',
      pseoTitle: '{keyword}新书推荐（{count}本上新） - {siteName}',
      pseoDescription: '"{keyword}"相关新书 {count} 本已上架，{siteName}新书区抢先阅读。',
      pseoKeywords: '{keyword},新书推荐,上新'
    },
    {
      label: '文艺书香',
      homeTitle: '{siteName}｜一卷在手，书香满屋',
      homeDescription: '{siteName}愿做您的线上书房，网络文学与经典并存，安静阅读，享受文字之美。',
      homeKeywords: '网络文学,在线书房,{siteName},小说阅读,书香',
      categoryTitle: '{categoryName}文集_静品{categoryName}佳作 - {siteName}',
      categoryDescription: '{siteName}{categoryName}文集，静心甄选{categoryName}佳作，一杯茶一本书，慢慢读。',
      bookTitle: '《{novelTitle}》_{author}著 - {siteName}',
      bookDescription: '《{novelTitle}》，{author}著，{statusText}。{descShort}',
      bookKeywords: '{novelTitle},{author},文学作品',
      tocTitle: '《{novelTitle}》卷目_章节一览 - {siteName}',
      tocDescription: '《{novelTitle}》卷目章节一览，按序展卷，渐入佳境。',
      chapterTitle: '《{novelTitle}》· {chapterTitle} - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}，{author}文字之美，与您共赏。',
      chapterKeywords: '{novelTitle},{chapterTitle},{author}',
      searchTitle: '书海寻径：{query} - {siteName}',
      searchDescription: '于{siteName}书海中为您寻得"{query}"相关作品。',
      pseoTitle: '以"{keyword}"为题的文学书单 - {siteName}',
      pseoDescription: '{siteName}甄选"{keyword}"主题作品 {count} 部，主题阅读，一次看全。',
      pseoKeywords: '{keyword},主题书单,文学'
    },
    {
      label: '轻快活泼',
      homeTitle: '{siteName} - 追文达人都在用的小说站',
      homeDescription: '{siteName}在手，好书不愁！玄幻脑洞、甜宠日常、悬疑反转，总有一款戳中你的爽点！',
      homeKeywords: '好看的小说,小说推荐,追文,{siteName},爽文',
      categoryTitle: '{categoryName}小说哪家强？来{siteName}看看',
      categoryDescription: '{siteName}{categoryName}书友力荐！好看不腻的{categoryName}小说都在这里，快来挑本下饭的！',
      bookTitle: '《{novelTitle}》超好看！{author}出品 - {siteName}',
      bookDescription: '《{novelTitle}》{statusText}！{author}用心之作，{descShort}不看后悔系列！',
      bookKeywords: '{novelTitle}好看吗,{novelTitle},{author}',
      tocTitle: '《{novelTitle}》章节速递 - {siteName}',
      tocDescription: '《{novelTitle}》章节速递，一键追更，精彩不断档！',
      chapterTitle: '{novelTitle}：{chapterTitle} - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}来啦！{author}又一精彩更新！',
      chapterKeywords: '{novelTitle},{chapterTitle},追更',
      searchTitle: '搜"{query}"找到好书啦 - {siteName}',
      searchDescription: '"{query}"的相关小说都帮你找齐了，挑一本开读吧！',
      pseoTitle: '{keyword}控必看！{count}本高分小说 - {siteName}',
      pseoDescription: '喜欢"{keyword}"的书友看过来，{count} 本同款好文一次收藏！',
      pseoKeywords: '{keyword},{keyword}小说,高分推荐'
    },
    {
      label: '专业书评',
      homeTitle: '{siteName} - 深度小说阅读与评价平台',
      homeDescription: '{siteName}注重阅读质量，从文笔、节奏、世界观多维度收录优质小说，帮读者高效选书。',
      homeKeywords: '小说点评,优质小说,选书,{siteName},深度阅读',
      categoryTitle: '{categoryName}小说精选_按质量收录 - {siteName}',
      categoryDescription: '{siteName}{categoryName}精选区，从设定、文笔、剧情多维度筛选{categoryName}作品，选书不再靠运气。',
      bookTitle: '《{novelTitle}》小说详情_作者{author} - {siteName}',
      bookDescription: '《{novelTitle}》{statusText}，{author}作品。{descShort}阅读前先了解，选书更高效。',
      bookKeywords: '{novelTitle},小说详情,{author}作品',
      tocTitle: '《{novelTitle}》章节索引 - {siteName}',
      tocDescription: '《{novelTitle}》章节索引完整收录，支持按序连续阅读。',
      chapterTitle: '{novelTitle} 第{idx}章：{chapterTitle} - {siteName}',
      chapterDescription: '《{novelTitle}》第{idx}章{chapterTitle}全文，{author}作品连续阅读。',
      chapterKeywords: '{novelTitle} 第{idx}章,{chapterTitle}',
      searchTitle: '"{query}"作品检索 - {siteName}',
      searchDescription: '在{siteName}作品库中检索"{query}"，附作品信息一览。',
      pseoTitle: '{keyword}题材小说分析（{count}部） - {siteName}',
      pseoDescription: '{siteName}收录"{keyword}"题材作品 {count} 部，题材横向对比，按需选读。',
      pseoKeywords: '{keyword},题材小说,作品分析'
    },
    {
      label: '极简白描',
      homeTitle: '{siteName}',
      homeDescription: '{siteName}，在线小说阅读。分类清晰，检索快捷，即点即读。',
      homeKeywords: '{siteName},小说,在线阅读',
      categoryTitle: '{categoryName} - {siteName}',
      categoryDescription: '{siteName}{categoryName}分类小说列表。',
      bookTitle: '{novelTitle} - {author} - {siteName}',
      bookDescription: '《{novelTitle}》，{author}著，{statusText}。{descShort}',
      bookKeywords: '{novelTitle},{author}',
      tocTitle: '{novelTitle} 目录 - {siteName}',
      tocDescription: '《{novelTitle}》章节目录。',
      chapterTitle: '{novelTitle} · {chapterTitle} - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}正文。',
      chapterKeywords: '{novelTitle},{chapterTitle}',
      searchTitle: '{query} - 搜索 - {siteName}',
      searchDescription: '"{query}"搜索结果。',
      pseoTitle: '{keyword} · 小说合集 - {siteName}',
      pseoDescription: '"{keyword}"相关小说 {count} 本。',
      pseoKeywords: '{keyword},小说'
    },
    {
      label: '清爽无广',
      homeTitle: '{siteName} - 无弹窗清爽小说阅读体验',
      homeDescription: '{siteName}拒绝弹窗骚扰，页面清爽加载快，专心看书不受打扰的纯净阅读站。',
      homeKeywords: '无弹窗小说,清爽阅读,纯净阅读,{siteName},无广告',
      categoryTitle: '{categoryName}小说_清爽阅读版 - {siteName}',
      categoryDescription: '{siteName}{categoryName}分类页无弹窗无浮层，{categoryName}小说安心挑选静心阅读。',
      bookTitle: '《{novelTitle}》纯净阅读页_{author} - {siteName}',
      bookDescription: '《{novelTitle}》{statusText}，{author}作品，{siteName}纯净页面无打扰阅读。{descShort}',
      bookKeywords: '{novelTitle},无弹窗阅读,{author}',
      tocTitle: '{novelTitle}目录页_无打扰追更 - {siteName}',
      tocDescription: '《{novelTitle}》目录页清爽直达，无弹窗干扰，安心追更。',
      chapterTitle: '{novelTitle} {chapterTitle} 纯净版 - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}纯净阅读页，无弹窗无浮层专心看书。',
      chapterKeywords: '{novelTitle},{chapterTitle},纯净阅读',
      searchTitle: '{query}搜索_清爽版 - {siteName}',
      searchDescription: '"{query}"搜索结果页，无广告干扰快速直达。',
      pseoTitle: '{keyword}小说推荐_纯净阅读（{count}本） - {siteName}',
      pseoDescription: '"{keyword}"相关 {count} 本小说，{siteName}纯净页面无打扰阅读。',
      pseoKeywords: '{keyword},无弹窗小说,清爽阅读'
    },
    {
      label: '移动畅读',
      homeTitle: '{siteName} - 手机小说阅读神器',
      homeDescription: '{siteName}手机端流畅适配，流量省加载快，通勤路上碎片时间畅读海量小说。',
      homeKeywords: '手机小说,移动阅读,手机看书,{siteName},碎片阅读',
      categoryTitle: '手机看{categoryName}小说 - {siteName}',
      categoryDescription: '{siteName}{categoryName}分类手机端完美适配，通勤路上随时刷{categoryName}好书。',
      bookTitle: '手机追《{novelTitle}》_{author} - {siteName}',
      bookDescription: '《{novelTitle}》{statusText}，{author}作品，手机打开{siteName}随时随地追更。{descShort}',
      bookKeywords: '{novelTitle}手机阅读,{novelTitle},{author}',
      tocTitle: '{novelTitle}手机版目录 - {siteName}',
      tocDescription: '《{novelTitle}》手机版章节目录，单手滑动轻松追章。',
      chapterTitle: '{novelTitle} 第{idx}章 {chapterTitle}（手机版） - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}手机阅读页，字号适中省眼省流量。',
      chapterKeywords: '{novelTitle}手机版,{chapterTitle}',
      searchTitle: '手机搜"{query}" - {siteName}',
      searchDescription: '"{query}"手机端搜索结果，即搜即读。',
      pseoTitle: '{keyword}手机小说推荐（{count}本） - {siteName}',
      pseoDescription: '"{keyword}"相关 {count} 本小说手机畅读，{siteName}移动端优化体验。',
      pseoKeywords: '{keyword},手机小说,移动阅读'
    },
    {
      label: '书友社区',
      homeTitle: '{siteName} - 千万书友的阅读社区',
      homeDescription: '{siteName}千万书友共同挑选，大家读什么、追什么、赞什么一目了然，和书友一起淘好书。',
      homeKeywords: '书友推荐,读者社区,书友交流,{siteName},大家都在读',
      categoryTitle: '书友都在追的{categoryName}小说 - {siteName}',
      categoryDescription: '{siteName}{categoryName}区书友热读中，跟着书友选{categoryName}小说，口碑有保障。',
      bookTitle: '书友热读《{novelTitle}》_{author} - {siteName}',
      bookDescription: '《{novelTitle}》{statusText}，{author}作品，书友口碑热读中。{descShort}',
      bookKeywords: '{novelTitle},书友推荐,{author}',
      tocTitle: '《{novelTitle}》书友共读目录 - {siteName}',
      tocDescription: '《{novelTitle}》章节目录，与书友同追共读，聊书不孤单。',
      chapterTitle: '{novelTitle} {chapterTitle} 书友共读 - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}，{author}作品书友共读中。',
      chapterKeywords: '{novelTitle},{chapterTitle},书友',
      searchTitle: '书友都在搜"{query}" - {siteName}',
      searchDescription: '"{query}"的书友搜索热度结果，看看大家都在找什么。',
      pseoTitle: '{keyword}书友推荐榜（{count}本） - {siteName}',
      pseoDescription: '"{keyword}"相关书友推荐 {count} 本，真人书友口碑筛选，{siteName}呈现。',
      pseoKeywords: '{keyword},书友推荐,口碑小说'
    },
    {
      label: '编辑精选',
      homeTitle: '{siteName} - 编辑精选小说推荐站',
      homeDescription: '{siteName}编辑团队每日精读筛选，从海量新书中挑出值得读的好作品，把时间花在好故事上。',
      homeKeywords: '编辑推荐,精选小说,好书推荐,{siteName},编辑选书',
      categoryTitle: '编辑精选{categoryName}小说 - {siteName}',
      categoryDescription: '{siteName}编辑精选{categoryName}小说，人工严选弃坑率低，每一本都值得开始。',
      bookTitle: '编辑推荐《{novelTitle}》_{author} - {siteName}',
      bookDescription: '《{novelTitle}》编辑推荐作品，{author}所著，{statusText}。{descShort}',
      bookKeywords: '{novelTitle},编辑推荐,{author}小说',
      tocTitle: '《{novelTitle}》精选章节目录 - {siteName}',
      tocDescription: '编辑推荐《{novelTitle}》章节目录，{statusText}，值得从头读到尾。',
      chapterTitle: '{novelTitle} {chapterTitle} 编辑推荐 - {siteName}',
      chapterDescription: '《{novelTitle}》{chapterTitle}，编辑推荐作品的精彩一章。',
      chapterKeywords: '{novelTitle},{chapterTitle},编辑精选',
      searchTitle: '"{query}"编辑检索结果 - {siteName}',
      searchDescription: '{siteName}编辑库中"{query}"相关作品检索结果。',
      pseoTitle: '{keyword}编辑精选书单（{count}本） - {siteName}',
      pseoDescription: '{siteName}编辑严选"{keyword}"主题 {count} 本佳作，本本经过试读把关。',
      pseoKeywords: '{keyword},编辑精选,严选书单'
    }
  ];

  /** Task 31: 随机换一套——每个键独立从 18 套预设对应候选中抽取（含空候选过滤），组合成一套新 TDK 填入表单 */
  function shuffleSeoForm() {
    if (!TDK_PRESETS.length) return;
    SEO_KEYS.forEach(function (k) {
      var el = $('#adm-seo-' + k);
      if (!el) return;
      var pool = TDK_PRESETS.map(function (p) { return p[k] || ''; }).filter(function (v) { return v; });
      if (pool.length) el.value = pool[Math.floor(Math.random() * pool.length)];
    });
    toast('已从 ' + TDK_PRESETS.length + ' 套预设随机组合一套 TDK（保存后生效）', 'ok');
  }

  function initSettings() {
    $('#adm-set-basic-save').addEventListener('click', async function () {
      var siteName = $('#adm-set-name').value.trim();
      if (!siteName) return toast('站点名称不能为空（全站页头/TDK 根变量）', 'err');
      try {
        await api('PATCH', '/api/settings', {
          siteName: siteName,
          notice: $('#adm-set-notice').value,
          activeTheme: $('#adm-set-theme').value,
          readerMode: $('#adm-set-readermode').value,
          langMode: $('#adm-set-langmode').value || 'auto',
          urlStyle: parseInt($('#adm-set-urlstyle').value, 10) || 1,
        });
        toast('基础设置已保存（主题切换后刷新前台生效；阅读页模式刷新章节页生效；语种模式即刻生效）', 'ok');
      } catch (e) { handleErr(e); }
    });

    /* ==================== R97: 采集存储与代理池 ==================== */

    $('#adm-set-scrape-save').addEventListener('click', async function () {
      try {
        await api('PATCH', '/api/settings', {
          txtDir: $('#adm-set-txtdir').value.trim(),
          coversDir: $('#adm-set-coversdir').value.trim(),
          proxyPool: $('#adm-set-proxypool').value.trim()
        });
        toast('采集设置已保存（全局代理池 10s 内生效，无需重启）', 'ok');
      } catch (e) { handleErr(e); }
    });

    $('#adm-set-proxypool-test').addEventListener('click', async function () {
      var pool = $('#adm-set-proxypool').value.trim();
      var box = $('#adm-set-proxypool-results');
      var rows = $('#adm-set-proxypool-rows');
      var btn = this;
      try {
        btn.disabled = true;
        var old = btn.textContent;
        btn.textContent = '探测中…（单口最长 8s）';
        var res = await api('POST', '/api/scrape/proxy-pool/test', pool ? { pool: pool } : {});
        btn.disabled = false;
        btn.textContent = old;
        var items = res.results || [];
        if (!items.length) {
          box.classList.add('hidden');
          return toast(res.message || '代理池为空', 'err');
        }
        rows.innerHTML = items.map(function (r) {
          return '<tr>' +
            '<td class="adm-cell-url">' + escapeHtml(r.proxy || '—') + '</td>' +
            '<td>' + (r.ok ? '<span class="text-emerald-600">可达</span>' : '<span class="adm-danger">死口</span>') + '</td>' +
            '<td>' + (r.ok ? (r.ms + 'ms') : '—') + '</td>' +
            '<td class="adm-cell-url">' + escapeHtml(r.error || '') + '</td>' +
            '</tr>';
        }).join('');
        box.classList.remove('hidden');
        toast('探测完成：' + (res.alive || 0) + '/' + (res.total || items.length) + ' 口可达', (res.alive || 0) > 0 ? 'ok' : 'err');
      } catch (e) {
        btn.disabled = false;
        handleErr(e);
      }
    });

    $('#adm-set-footer-save').addEventListener('click', async function () {
      try {
        await api('PATCH', '/api/settings', { footer: readFooterForm() });
        toast('页脚配置已保存', 'ok');
      } catch (e) { handleErr(e); }
    });

    $('#adm-footer-link-add').addEventListener('click', function () {
      var box = $('#adm-footer-links');
      if (box.children.length >= 10) return toast('页脚链接最多 10 个', 'err');
      box.insertAdjacentHTML('beforeend', footerLinkRowHtml('', ''));
    });

    // Task 32-a: 友情链接添加（上限 30 = 后端 footerFriendLinkCount）
    $('#adm-footer-friend-add').addEventListener('click', function () {
      var box = $('#adm-footer-friends');
      if (box.children.length >= 30) return toast('友情链接最多 30 个', 'err');
      box.insertAdjacentHTML('beforeend', friendLinkRowHtml('', ''));
    });

    $('#adm-set-seo-save').addEventListener('click', async function () {
      try {
        await api('PATCH', '/api/settings', { seo: readSeoForm() });
        toast('SEO 配置已保存', 'ok');
      } catch (e) { handleErr(e); }
    });

    $('#adm-set-home-save').addEventListener('click', async function () {
      var parsed = readHomeBlocksFromDom();
      if (parsed.err) return toast(parsed.err, 'err');
      try {
        await api('PATCH', '/api/settings', { home: { blocks: parsed.blocks } });
        homeBlocks = parsed.blocks;
        renderHomeBlocks();
        toast('首页图文区块已保存（共 ' + parsed.blocks.length + ' 块）', 'ok');
      } catch (e) { handleErr(e); }
    });

    $('#adm-home-add').addEventListener('click', function () {
      if (!settingsLoaded) { loadSettingsData(); return toast('配置加载中，请稍候再添加', 'err'); }
      if (homeBlocks.length >= 8) return toast('最多 8 个区块', 'err');
      homeBlocks.push({ title: '', source: 'latest', count: 8 });
      renderHomeBlocks();
    });

    // 区块行内按钮（上移/下移/删除）+ JSON 格式化按钮走统一委托
    $('#adm-home-blocks').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-act]');
      if (!btn) return;
      var i = Number(btn.dataset.idx);
      var act = btn.dataset.act;
      if (act === 'home-up' && i > 0) {
        var tmp = homeBlocks[i - 1]; homeBlocks[i - 1] = homeBlocks[i]; homeBlocks[i] = tmp;
        homeBlocks = readBackHomeRows(); // 保留未保存的输入内容
        renderHomeBlocks();
      } else if (act === 'home-down' && i < homeBlocks.length - 1) {
        var t2 = homeBlocks[i + 1]; homeBlocks[i + 1] = homeBlocks[i]; homeBlocks[i] = t2;
        homeBlocks = readBackHomeRows();
        renderHomeBlocks();
      } else if (act === 'home-del') {
        homeBlocks = readBackHomeRows();
        homeBlocks.splice(i, 1);
        renderHomeBlocks();
      }
    });
  }

  /** 上移/下移/删除前把 DOM 当前输入读回内存，避免丢用户未保存的编辑 */
  function readBackHomeRows() {
    var rows = $all('#adm-home-blocks .adm-home-row');
    var out = [];
    rows.forEach(function (r) {
      out.push({
        id: r.dataset.id || '',
        title: r.querySelector('.adm-home-title').value,
        source: r.querySelector('.adm-home-source').value,
        count: Number(r.querySelector('.adm-home-count').value) || 8
      });
    });
    // 行 DOM 未带 id 时回落 homeBlocks 对应位
    for (var i = 0; i < out.length; i++) {
      if (!out[i].id && homeBlocks[i]) out[i].id = homeBlocks[i].id;
    }
    return out;
  }

  /* ==================== 统一事件委托（data-act） ==================== */

  function initActions() {
    document.addEventListener('click', async function (e) {
      // Task 31: 弹层关闭按钮双保险——模板只写 data-modal-close（漏 data-act）也能关闭
      var mc = e.target.closest('[data-modal-close]');
      if (mc && !mc.disabled) { closeModal(mc.dataset.modalClose); return; }
      var btn = e.target.closest('[data-act]');
      if (!btn || btn.disabled) return;
      var act = btn.dataset.act;
      var id = btn.dataset.id;

      // ---- 规则 ----
      if (act === 'rule-edit') {
        try {
          var rows = rulesCache.length ? rulesCache : (await api('GET', '/api/scrape-rules'));
          rulesCache = rows;
          var hit = null;
          for (var i = 0; i < rows.length; i++) { if (Number(rows[i].id) === Number(id)) { hit = rows[i]; break; } }
          if (!hit) return toast('规则不存在或已被删除', 'err');
          showRuleForm(hit);
        } catch (err) { handleErr(err); }
      } else if (act === 'rule-del') {
        if (!window.confirm('确认删除采集规则「' + btn.dataset.name + '」？该操作不可恢复。')) return;
        try {
          await api('DELETE', '/api/scrape-rules?id=' + encodeURIComponent(id));
          toast('规则已删除', 'ok');
          refreshRules();
        } catch (err) { handleErr(err); }
      } else if (act === 'rule-fmt') {
        formatJsonTextarea(btn.dataset.target);
      } else if (act === 'rule-mirror-check') {
        // P3-2: 镜像域名内容一致性检测（引擎参战，最坏 ~1 分钟）
        var mkey = 'mirror-check:' + id;
        if (busy[mkey]) return toast('镜像检测进行中，请稍候', 'err');
        busy[mkey] = true;
        btn.disabled = true;
        btn.textContent = '检测中';
        toast('镜像检测已启动：主域与各镜像并发探测（约 10-60 秒）');
        try {
          var res = await api('POST', '/api/scrape-rules/mirror-check', { id: Number(id) });
          $('#adm-mirror-probe').textContent = '探针（' + (res.probeKind === 'list' ? '列表页' : '首页') + '）：' + res.probe + ' — ' + (res.summary || '');
          var vb = { ok: '<span class="text-emerald-600">✓ ok</span>', diff: '<span class="text-amber-600">△ diff</span>', dead: '<span class="text-red-600">✗ dead</span>' };
          $('#adm-mirror-tbody').innerHTML = (res.results || []).map(function (m) {
            return '<tr><td class="adm-cell-url">' + escapeHtml(m.mirror) + '</td><td>' + (vb[m.verdict] || escapeHtml(m.verdict)) + '</td><td class="adm-cell-note">' + escapeHtml(m.detail || '') + '</td></tr>';
          }).join('') || '<tr><td colspan="3" class="adm-empty">无结果</td></tr>';
          openModal('adm-modal-mirror');
        } catch (err) { handleErr(err); }
        finally { busy[mkey] = false; btn.disabled = false; btn.textContent = '镜像'; }

      // ---- 任务 ----
      } else if (act === 'task-log') {
        showTaskLog(id, btn.closest('tr'));
      } else if (act === 'task-edit') {
        showTaskEdit(id, btn.closest('tr'));
      } else if (act === 'task-edit-save') {
        saveTaskEdit(id, btn);
      } else if (act === 'task-edit-cancel') {
        var tr = btn.closest('tr.adm-expand-row');
        if (tr) tr.remove();
      } else if (act === 'task-pause') {
        taskAction('pause', id, '已发送暂停指令（任务 #' + id + '），执行中任务会在数秒内安全停手');
      } else if (act === 'task-resume') {
        taskAction('resume', id, '任务 #' + id + ' 已恢复，等待 runner 领取继续采集');
      } else if (act === 'task-cancel') {
        if (!window.confirm('确认停止/取消任务 #' + id + '？')) return;
        taskAction('cancel', id, '已发送取消指令（任务 #' + id + '）');
      } else if (act === 'task-restart') {
        taskAction('restart', id, '任务 #' + id + ' 已重启，进度清零等待 runner 领取重新采集');
      } else if (act === 'task-del') {
        if (!window.confirm('确认删除任务 #' + id + '？日志将一并删除。')) return;
        try {
          await api('DELETE', '/api/scrape-tasks/' + id);
          toast('任务已删除', 'ok');
          refreshTasks();
        } catch (err) { handleErr(err); }

      // ---- 书籍 ----
      } else if (act === 'novel-edit') {
        openNovelEdit(id);
      } else if (act === 'novel-chapters') {
        openChapters(id, btn.dataset.title || '');
      } else if (act === 'novel-chtools') { // Task 45-b: 书籍管理 → 章节工具页签联动
        switchTab('chapters');
        $('#adm-chtool-novel-id').value = id;
        loadChTools(id);
      } else if (act === 'novel-export-txt') { // R108: TXT 全书导出接 UI（api_export.go 原有通道）
        btn.disabled = true;
        try {
          var ex = await api('POST', '/api/novels/' + id + '/export-txt');
          toast('《' + (btn.dataset.title || '') + '》导出完成：' + ex.chapters + ' 章（正文 ' + ex.filled + ' 章，' + Math.round((ex.bytes || 0) / 1024) + ' KB）→ ' + ex.file, 'ok');
        } catch (err) { handleErr(err); }
        finally { btn.disabled = false; }
      } else if (act === 'chapter-edit') {
        openChapterEdit(id);
      } else if (act === 'modal-close') {
        closeModal(btn.dataset.modalClose);
      } else if (act === 'seo-shuffle') { // Task 31: 18 套 TDK 预设随机组合填表
        shuffleSeoForm();
      } else if (act === 'footer-link-del') {
        var fl = btn.closest('.adm-footer-link');
        if (fl) fl.remove();
      } else if (act === 'footer-friend-del') { // Task 32-a: 友情链接行删除
        var ff = btn.closest('.adm-footer-friend');
        if (ff) ff.remove();
      } else if (act === 'novel-del') {
        if (!window.confirm('确认删除书籍「' + btn.dataset.title + '」？其章节将一并删除，不可恢复。')) return;
        try {
          await api('DELETE', '/api/novels/' + id);
          toast('书籍已删除', 'ok');
          refreshNovels();
        } catch (err) { handleErr(err); }

      // ---- 分类 ----
      } else if (act === 'cat-edit') {
        showCatEdit(id, btn.closest('tr'));
      } else if (act === 'cat-save') {
        saveCatEdit(id, btn);
      } else if (act === 'cat-edit-cancel') {
        var cer = btn.closest('tr.adm-expand-row');
        if (cer) cer.remove();
      } else if (act === 'cat-del') {
        if (!window.confirm('确认删除分类「' + btn.dataset.name + '」？分类下有书籍时后端会拒绝。')) return;
        try {
          await api('DELETE', '/api/categories/' + id);
          toast('分类已删除', 'ok');
          refreshCats();
        } catch (err) { handleErr(err); } // 有书时后端报错 → 如实 toast
      } else if (act === 'cat-merge') {
        var sug = mergeCache[Number(btn.dataset.idx)];
        if (!sug) return;
        if (!window.confirm('确认把「' + sug.source + '」（' + sug.bookCount + ' 本）合并到「' + sug.target + '」？源分类将被删除。')) return;
        var body = { fromId: sug.sourceId };
        if (sug.targetId) body.toId = sug.targetId; else body.toName = sug.target;
        try {
          await api('POST', '/api/categories/merge', body);
          toast('已合并「' + sug.source + '」→「' + sug.target + '」', 'ok');
          refreshCats();
          loadMergeSuggestions();
        } catch (err) { handleErr(err); }

      // ---- PSEO ----
      } else if (act === 'pseo-del') {
        if (!window.confirm('确认删除关键词「' + btn.dataset.kw + '」？对应聚合页将失效。')) return;
        try {
          await api('DELETE', '/api/pseo?id=' + encodeURIComponent(id));
          toast('关键词已删除', 'ok');
          refreshPseo();
        } catch (err) { handleErr(err); }

      // ---- 设置 ----
      } else if (act === 'json-fmt') {
        formatJsonTextarea(btn.dataset.target);
      }
    });
  }

  /**
   * Task 36-b: 接线此前从未绑定的静态按钮（回归修复——新建/保存规则、添加分类、
   * 智能归并建议、PSEO 搜索生成/刷新列表这些 id 在 admin.html 中存在但 admin.js 无任何
   * 事件绑定，点击无响应；API 契约：POST /api/scrape-rules、POST /api/categories、
   * GET /api/categories/merge、POST /api/pseo/generate）。
   */
  function initStaticButtons() {
    var ruleNew = $('#adm-rule-new');
    if (ruleNew) ruleNew.addEventListener('click', function () { showRuleForm(null); });
    var ruleSave = $('#adm-rule-save');
    if (ruleSave) ruleSave.addEventListener('click', withBusy(ruleSave, saveRuleForm));
    var ruleCancel = $('#adm-rule-cancel');
    if (ruleCancel) ruleCancel.addEventListener('click', hideRuleForm);

    // E19（61-R4）: 规则健康巡检（立即巡检 → 202 后延时刷新两拍，观察 health 字段落位；
    // 409=已有巡检在途，提示即可）。巡检一轮最长 ~规则数×60s，此处只做乐观刷新。
    var ruleHealth = $('#adm-rule-healthcheck');
    if (ruleHealth) ruleHealth.addEventListener('click', withBusy(ruleHealth, async function () {
      try {
        var res = await api('POST', '/api/scrape-rules/health-check', {});
        toast(res && res.message ? res.message : '巡检已启动', 'ok');
        setTimeout(refreshRules, 5000);
        setTimeout(refreshRules, 20000);
      } catch (e) { handleErr(e); }
    }));

    // E21（61-R5）: 批量复活全部暂停任务（重启后惯例恢复动作的一键化）
    var taskResumeAll = $('#adm-task-resume-all');
    if (taskResumeAll) taskResumeAll.addEventListener('click', withBusy(taskResumeAll, async function () {
      try {
        var res = await api('POST', '/api/scrape-tasks/resume-paused', {});
        toast(res && res.message ? res.message : '已批量恢复暂停任务', 'ok');
        refreshTasks();
      } catch (e) { handleErr(e); }
    }));

    // R103: 全局代理池手动收割
    var poolHarvest = $('#adm-pool-harvest');
    if (poolHarvest) poolHarvest.addEventListener('click', withBusy(poolHarvest, async function () {
      try { await harvestProxyPool(poolHarvest); } catch (e) { handleErr(e); }
    }));

    var catAdd = $('#adm-cat-add');
    if (catAdd) catAdd.addEventListener('click', withBusy(catAdd, async function () {
      var name = $('#adm-cat-name').value.trim();
      if (!name) return toast('分类名不能为空', 'err');
      try {
        await api('POST', '/api/categories', { name: name });
        toast('分类已添加', 'ok');
        $('#adm-cat-name').value = '';
        refreshCats();
      } catch (e) { handleErr(e); }
    }));

    var catMergeBtn = $('#adm-cat-merge-btn');
    if (catMergeBtn) catMergeBtn.addEventListener('click', loadMergeSuggestions);

    var pseoGen = $('#adm-pseo-gen');
    if (pseoGen) pseoGen.addEventListener('click', withBusy(pseoGen, async function () {
      var kw = $('#adm-pseo-kw').value.trim();
      if (!kw) return toast('请输入关键词', 'err');
      try {
        var res = await api('POST', '/api/pseo/generate', { keyword: kw, limit: 20 });
        toast('PSEO 生成完成：关键词 +' + ((res && res.added) || 0) + '，聚合页 +' + ((res && res.generated) || 0), 'ok');
        refreshPseo();
      } catch (e) { handleErr(e); }
    }));
    var pseoRefresh = $('#adm-pseo-refresh');
    if (pseoRefresh) pseoRefresh.addEventListener('click', refreshPseo);
  }

  function formatJsonTextarea(taId) {
    var ta = $('#' + taId);
    if (!ta) return;
    try {
      var v = JSON.parse(ta.value.trim() || '{}');
      ta.value = JSON.stringify(v, null, 2);
      toast('JSON 已格式化', 'ok');
    } catch (e) {
      toast('JSON 无法解析：' + e.message, 'err');
    }
  }

  /* ==================== 章节工具（Task 45-b：分卷结构 / 目录体检 / 乱序重排 / 字数重算） ==================== */

  var chToolsNovelId = 0;

  function chToolStatCard(label, val, warn) {
    return '<div class="adm-card !mb-0"><p class="text-[11px] text-neutral-500">' + escapeHtml(label) + '</p>' +
      '<p class="text-lg font-bold tabular-nums' + (warn ? ' text-amber-600' : '') + '">' + escapeHtml(val) + '</p></div>';
  }

  function renderChToolVolumes(v) {
    var tbody = $('#adm-chtool-volumes-tbody');
    if (!tbody) return;
    var rows = (v && v.volumes) || [];
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="adm-empty">该书暂无分卷（全部章节未识别到「第X卷」前缀）</td></tr>';
    } else {
      tbody.innerHTML = rows.map(function (g) {
        return '<tr>' +
          '<td class="font-medium">' + (g.name ? escapeHtml(g.name) : '<span class="text-neutral-400">未分卷</span>') + '</td>' +
          '<td class="tabular-nums">' + escapeHtml(g.chapters) + '</td>' +
          '<td class="tabular-nums text-neutral-500">' + escapeHtml(g.firstIdx) + '</td>' +
          '<td class="tabular-nums text-neutral-500">' + escapeHtml(g.lastIdx) + '</td></tr>';
      }).join('');
    }
    var summary = $('#adm-chtool-vol-summary');
    if (summary) summary.textContent = '共 ' + ((v && v.total) || 0) + ' 章 · ' + ((v && v.volumeCount) || 0) + ' 卷 · 未分卷 ' + ((v && v.ungrouped) || 0) + ' 章';
  }

  function renderChToolAudit(item) {
    var box = $('#adm-chtool-audit');
    if (!box) return;
    if (!item) { box.innerHTML = ''; return; }
    box.innerHTML =
      chToolStatCard('章节总数', item.chapters) +
      chToolStatCard('重复标题组', item.dupGroups, item.dupGroups > 0) +
      chToolStatCard('重复行', item.dupRows, item.dupRows > 0) +
      chToolStatCard('idx 断档', item.idxGaps, (item.idxGaps || 0) > 0) +
      chToolStatCard('空骨架', item.emptyRows, item.emptyRows > 0) +
      chToolStatCard('编号乱序', item.disordered ? '是' : '否', item.disordered);
    var samples = item.disorderSamples || [];
    var sampleBox = $('#adm-chtool-audit-samples');
    if (sampleBox) sampleBox.textContent = samples.length ? ('乱序样例：' + samples.join('；')) : '';
  }

  async function runChToolAudit() {
    var res = await api('GET', '/api/chapters/audit?novelId=' + chToolsNovelId);
    renderChToolAudit(res && res.item);
  }

  /** 加载单书分卷结构 + 目录体检（体检失败不阻断分卷展示；错误 message 原样 toast） */
  async function loadChTools(novelId) {
    chToolsNovelId = novelId;
    var body = $('#adm-chtool-body');
    if (body) body.classList.remove('hidden');
    var label = $('#adm-chtool-novel');
    if (label) label.textContent = '加载中…';
    $('#adm-chtool-volumes-tbody').innerHTML = '<tr><td colspan="4" class="adm-empty">加载中…</td></tr>';
    renderChToolAudit(null);
    try {
      var v = await api('GET', '/api/chapters/volumes?novelId=' + novelId);
      if (label) label.textContent = '#' + novelId + '《' + (v.title || '') + '》';
      renderChToolVolumes(v);
    } catch (e) {
      if (label) label.textContent = '';
      $('#adm-chtool-volumes-tbody').innerHTML = '<tr><td colspan="4" class="adm-empty">加载失败</td></tr>';
      handleErr(e);
      return;
    }
    try { await runChToolAudit(); } catch (e) { handleErr(e); }
  }

  function initChTools() {
    var loadBtn = $('#adm-chtool-load');
    if (loadBtn) loadBtn.addEventListener('click', withBusy(loadBtn, async function () {
      var id = parseInt($('#adm-chtool-novel-id').value, 10);
      if (!id || id <= 0) { toast('请输入书籍 ID（正整数）', 'err'); return; }
      await loadChTools(id);
    }));

    var auditRun = $('#adm-chtool-audit-run');
    if (auditRun) auditRun.addEventListener('click', withBusy(auditRun, async function () {
      if (!chToolsNovelId) return toast('请先加载书籍', 'err');
      await runChToolAudit();
      toast('目录体检完成', 'ok');
    }));

    var dedupeBtn = $('#adm-chtool-dedupe');
    if (dedupeBtn) dedupeBtn.addEventListener('click', withBusy(dedupeBtn, async function () {
      if (!chToolsNovelId) return toast('请先加载书籍', 'err');
      if (!window.confirm('确认对本书执行同名去重？每名保留字数最大的行（并列取 idx 小），删除行不可恢复。')) return;
      var res = await api('POST', '/api/chapters/audit', { action: 'dedupe', novelId: chToolsNovelId });
      toast('去重完成：删除 ' + res.removed + ' 行、压实 ' + res.moved + ' 行', 'ok');
      renderChToolAudit(res.audit);
    }));

    var reindexBtn = $('#adm-chtool-reindex');
    if (reindexBtn) reindexBtn.addEventListener('click', withBusy(reindexBtn, async function () {
      if (!chToolsNovelId) return toast('请先加载书籍', 'err');
      if (!window.confirm('确认按「第N章」编号重排并压实 idx 1..n？未编号章节将置后（原相对顺序）。')) return;
      var res = await api('POST', '/api/chapters/audit', { action: 'reindex', novelId: chToolsNovelId });
      toast('重排完成：压实 ' + res.moved + ' 行（两阶段事务）', 'ok');
      renderChToolAudit(res.audit);
      // 重排改写 idx → 分卷结构表随之刷新
      try { renderChToolVolumes(await api('GET', '/api/chapters/volumes?novelId=' + chToolsNovelId)); } catch (e2) { /* 刷新失败不阻断 */ }
    }));

    var resortBtn = $('#adm-chtool-resort');
    if (resortBtn) resortBtn.addEventListener('click', withBusy(resortBtn, async function () {
      if (!chToolsNovelId) return toast('请先加载书籍', 'err');
      var msgBox = $('#adm-chtool-resort-msg');
      var forceBox = $('#adm-chtool-resort-force');
      if (msgBox) msgBox.textContent = '执行中…';
      try {
        // R101：resort 与采集并发安全（同书骨架分片锁），不再需要先停采集任务；
        // force=忽略 20% 错乱阈值（追加式补全残留的 1-2% 错位只有强制能命中）
        var res = await api('POST', '/api/novels/resort-chapters', { novelId: chToolsNovelId, force: !!(forceBox && forceBox.checked) });
        var rows = (res && res.results) || [];
        var line = rows.length
          ? ('《' + (rows[0].title || '') + '》已重排，移动 ' + rows[0].moved + ' 章' + (rows[0].note ? '（' + rows[0].note + '）' : ''))
          : ((res && res.message) || '本书未被判定为乱序（序号齐全或编号章节不足 8 章），无需重排');
        if (msgBox) msgBox.textContent = line + (typeof res.activeTasks === 'number' && res.activeTasks > 0 ? ' · 采集任务在途 ' + res.activeTasks + ' 个（锁保护下已安全处理）' : '');
        toast('乱序重排完成', 'ok');
        // 重排改写 idx → 分卷结构表随之刷新
        try { renderChToolVolumes(await api('GET', '/api/chapters/volumes?novelId=' + chToolsNovelId)); } catch (e2) { /* 刷新失败不阻断 */ }
      } catch (e) {
        if (msgBox) msgBox.textContent = e.message;
        handleErr(e);
      }
    }));

    var recalcBtn = $('#adm-chtool-recalc');
    if (recalcBtn) recalcBtn.addEventListener('click', withBusy(recalcBtn, async function () {
      var msgBox = $('#adm-chtool-recalc-msg');
      try {
        var res = await api('POST', '/api/novels/recalc-words');
        if (msgBox) msgBox.textContent = '全站 ' + res.books + ' 本 · 不符 ' + res.mismatched + ' 本 · 已修正 ' + res.fixed + ' 本';
        toast('字数重算完成', 'ok');
      } catch (e) {
        if (msgBox) msgBox.textContent = e.message;
        handleErr(e);
      }
    }));
  }

  /* ==================== 启动 ==================== */

  function init() {
    initTabs();
    initTasks();
    initNovels();
    initSettings();
    initActions();
    initStaticButtons(); // Task 36-b: 死按钮接线（规则表单/添加分类/归并建议/PSEO 生成）
    initChTools(); // Task 45-b: 章节工具页签（分卷结构/目录体检/乱序重排/字数重算）

    checkHealth();
    setInterval(checkHealth, 30000);

    refreshRules(true); // 规则名映射 + 新建任务下拉（失败静默，SSR 数据仍在）
    refreshTasks(true); // 任务表首屏立即加载（旧版只靠 10s 轮询：首访 tasks 页签最长空 10s，
                        // document.hidden 期永久空表——与 refreshRules 同款静默首拉）
    // R108+R111 合流：书籍表首屏即拉（与 switchTab 懒载同口径）——置位 novelsLoaded 防
    // 首次切页签二次拉取；旧版 init 只绑事件不拉数据，书籍表停在 SSR 前 50 本（页码恒 1/1）
    novelsLoaded = true; refreshNovels(); loadNovelCatOptions();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
/* ==================== 翻译缓存（R139） ==================== */

// 字节数人性化（KB/MB 一位小数；负值/异常显示 —）
function trHumanBytes(n) {
  if (!n || n <= 0) return '0';
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}

async function refreshTranslateCache() {
  var statsEl = $('#tr-stats'), targetsEl = $('#tr-targets'), novelsEl = $('#tr-novels');
  if (!statsEl) return;
  try {
    var d = await api('GET', '/api/admin/translate-cache/stats');
    // 总览卡片
    var up = d.upstream || {};
    var upTxt = up.ok
      ? '侧车正常 · opencc:' + (up.opencc ? '✓' : '✗') + ' llm:' + (up.llm ? '✓' : '✗') + '（targets: ' + (up.targets || []).join(',') + '）'
      : '⚠️ 翻译侧车不可达（读者按需翻译暂不可用；已缓存内容不受影响）';
    statsEl.innerHTML =
      '<span class="adm-badge adm-badge-neutral">总条目 <b>' + escapeHtml(d.total) + '</b></span>' +
      '<span class="adm-badge adm-badge-neutral">占用 ≈ ' + escapeHtml(trHumanBytes(d.approxBytes)) + '</span>' +
      '<span class="adm-badge adm-badge-neutral">最新写入 ' + (d.newest ? new Date(d.newest).toLocaleString() : '—') + '</span>' +
      '<span class="' + (up.ok ? 'adm-badge adm-badge-ok' : 'adm-badge adm-badge-warn') + '">' + upTxt + '</span>';
    // 语种分布
    var bt = d.byTarget || [];
    targetsEl.innerHTML = bt.length
      ? bt.map(function (t) { return '<span class="adm-badge adm-badge-neutral">' + escapeHtml(t.target) + ': <b>' + escapeHtml(t.rows) + '</b></span>'; }).join('')
      : '<span class="text-neutral-400">暂无缓存</span>';
    // 按书 Top 20
    var bn = d.byNovel || [];
    novelsEl.innerHTML = bn.length
      ? '<table class="w-full text-left"><thead><tr class="text-neutral-400"><th>novelId</th><th>书名</th><th>条目数</th><th></th></tr></thead><tbody>' +
        bn.map(function (r) {
          return '<tr class="border-t border-neutral-100"><td class="py-1 tabular-nums">' + escapeHtml(r.novelId) + '</td>' +
            '<td class="py-1 max-w-[280px] truncate">' + escapeHtml(r.novelTitle) + '</td>' +
            '<td class="py-1 tabular-nums">' + escapeHtml(r.rows) + '</td>' +
            '<td class="py-1"><button type="button" data-tr-clear-novel="' + escapeHtml(r.novelId) + '" class="adm-btn !py-0.5 !text-[11px]">清该书缓存</button></td></tr>';
        }).join('') + '</tbody></table>'
      : '<span class="text-neutral-400">暂无归属数据（R139 起 novelId 随翻译请求自动归属）</span>';
  } catch (e) {
    if (statsEl) statsEl.textContent = '加载失败：' + (e && e.message ? e.message : '未知错误');
  }
}

async function translateCacheClear(novelId, target) {
  var body = {};
  if (novelId !== null && novelId !== undefined && novelId >= 0) body.novelId = Number(novelId);
  if (target) body.target = target;
  var d = await api('POST', '/api/admin/translate-cache/clear', body);
  return d;
}

  /* ==================== 广告管理（R203） ==================== */

  var adsLoaded = false;
  var adsCurrentSlot = null;
  var adsEditingId = null;

  function adsP2(n) { return (n < 10 ? '0' : '') + n; }
  function adsFmtTime(ms) {
    if (!ms || ms <= 0) return '—';
    var d = new Date(ms);
    return d.getFullYear() + '-' + adsP2(d.getMonth() + 1) + '-' + adsP2(d.getDate()) + ' ' + adsP2(d.getHours()) + ':' + adsP2(d.getMinutes());
  }
  function adsToLocalInput(ms) {
    if (!ms || ms <= 0) return '';
    var d = new Date(ms);
    return d.getFullYear() + '-' + adsP2(d.getMonth() + 1) + '-' + adsP2(d.getDate()) + 'T' + adsP2(d.getHours()) + ':' + adsP2(d.getMinutes());
  }
  function adsInputToMs(v) { return v ? (new Date(v).getTime() || 0) : 0; }

  async function refreshAdsOverview() {
    var wrap = $('#adm-ads-slots');
    if (!wrap) return;
    try {
      var d = await api('GET', '/api/ads/overview');
      var html = '';
      d.slots.forEach(function (s) {
        var wired = s.wired ? '' : ' <span class="adm-badge adm-badge-warn">未接线</span>';
        html += '<div class="flex items-center justify-between gap-2 rounded border border-neutral-200 px-3 py-2">' +
          '<div class="min-w-0"><div class="flex flex-wrap items-center gap-2"><b class="text-[13px]">' + escapeHtml(s.name) + '</b>' +
          '<code class="text-[11px] text-neutral-500">' + escapeHtml(s.key) + '</code>' +
          (s.enabled ? '' : '<span class="adm-badge adm-badge-neutral">已停用</span>') + wired + '</div>' +
          '<div class="text-[11px] text-neutral-500">' + escapeHtml(s.description || '') + '</div></div>' +
          '<div class="flex items-center gap-1.5 whitespace-nowrap">' +
          '<span class="text-[11px] text-neutral-500">条目 <b class="tabular-nums">' + s.itemCount + '</b> · 启用 <b class="tabular-nums">' + s.enabledItemCount + '</b></span>' +
          '<button type="button" class="adm-btn-xs" data-ads-act="slot-toggle" data-key="' + escapeHtml(s.key) + '" data-on="' + (s.enabled ? '1' : '0') + '">' + (s.enabled ? '停用' : '启用') + '</button>' +
          '<button type="button" class="adm-btn-xs" data-ads-act="slot-open" data-key="' + escapeHtml(s.key) + '" data-name="' + escapeHtml(s.name) + '">管理条目</button>' +
          '</div></div>';
      });
      wrap.innerHTML = html || '<p class="text-xs text-neutral-400">无槽位</p>';
    } catch (err) { handleErr(err); }
  }

  async function refreshAdsItems() {
    var tbody = $('#adm-ads-tbody');
    if (!tbody || !adsCurrentSlot) return;
    try {
      var d = await api('GET', '/api/ads/slots/' + encodeURIComponent(adsCurrentSlot) + '/items');
      var typeNames = { html: 'html/js', image: '图片', text: '文字链' };
      var devNames = { all: '全部', pc: 'PC', mobile: '移动' };
      var rows = '';
      d.items.forEach(function (it) {
        var sched = (it.startAt > 0 || it.endAt > 0) ? adsFmtTime(it.startAt) + ' ~ ' + adsFmtTime(it.endAt) : '长期有效';
        var preview;
        if (it.type === 'html') {
          var src = it.content || '';
          preview = '<code class="text-[11px]">' + escapeHtml(src.slice(0, 60)) + (src.length > 60 ? '…' : '') + '</code>';
        } else {
          preview = escapeHtml(it.title || it.content || '');
        }
        rows += '<tr>' +
          '<td class="tabular-nums text-neutral-500">' + it.id + '</td>' +
          '<td><span class="adm-badge adm-badge-neutral">' + (typeNames[it.type] || escapeHtml(it.type)) + '</span></td>' +
          '<td class="max-w-[240px] truncate">' + preview + '</td>' +
          '<td class="text-[11px]">' + (devNames[it.device] || escapeHtml(it.device)) + '</td>' +
          '<td class="tabular-nums">' + it.weight + '</td>' +
          '<td class="text-[11px] whitespace-nowrap">' + sched + '</td>' +
          '<td>' + (it.enabled ? '<span class="adm-badge adm-badge-ok">启用</span>' : '<span class="adm-badge adm-badge-neutral">停用</span>') + '</td>' +
          '<td class="whitespace-nowrap text-right"><button type="button" class="adm-btn-xs" data-ads-act="item-edit" data-id="' + it.id + '">编辑</button> ' +
          '<button type="button" class="adm-btn-xs adm-danger" data-ads-act="item-del" data-id="' + it.id + '">删除</button></td></tr>';
      });
      tbody.innerHTML = rows || '<tr><td colspan="8" class="text-center text-xs text-neutral-400">暂无条目，点击右上「+ 新建条目」</td></tr>';
    } catch (err) { handleErr(err); }
  }

  function adsOpenEditor(it, slotKey) {
    adsEditingId = it ? it.id : null;
    var label = document.getElementById('adm-ads-editor-slot');
    if (label) label.textContent = (it ? '编辑 #' + it.id : '新建') + ' · ' + slotKey;
    var g = function (id) { return document.getElementById(id); };
    g('adm-ads-f-type').value = it ? it.type : 'html';
    g('adm-ads-f-device').value = it ? it.device : 'all';
    g('adm-ads-f-weight').value = it ? it.weight : 0;
    g('adm-ads-f-enabled').checked = it ? !!it.enabled : true;
    g('adm-ads-f-start').value = it ? adsToLocalInput(it.startAt) : '';
    g('adm-ads-f-end').value = it ? adsToLocalInput(it.endAt) : '';
    g('adm-ads-f-content').value = it ? (it.content || '') : '';
    g('adm-ads-f-link').value = it ? (it.linkUrl || '') : '';
    g('adm-ads-f-title').value = it ? (it.title || '') : '';
    var card = g('adm-ads-editor-card');
    if (card) { card.classList.remove('hidden'); card.scrollIntoView({ block: 'nearest' }); }
  }

  function adsCloseEditor() {
    adsEditingId = null;
    var c = document.getElementById('adm-ads-editor-card');
    if (c) c.classList.add('hidden');
  }

  var adsForm = $('#adm-ads-form');
  if (adsForm) adsForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (!adsCurrentSlot) { toast('请先选择槽位', 'err'); return; }
    var payload = {
      slotKey: adsCurrentSlot,
      type: $('#adm-ads-f-type').value,
      device: $('#adm-ads-f-device').value,
      weight: Number($('#adm-ads-f-weight').value) || 0,
      enabled: $('#adm-ads-f-enabled').checked,
      startAt: adsInputToMs($('#adm-ads-f-start').value),
      endAt: adsInputToMs($('#adm-ads-f-end').value),
      content: $('#adm-ads-f-content').value,
      linkUrl: $('#adm-ads-f-link').value.trim(),
      title: $('#adm-ads-f-title').value
    };
    if (payload.weight < 0 || payload.weight > 99) { toast('权重需在 0-99', 'err'); return; }
    if (payload.startAt > 0 && payload.endAt > 0 && payload.endAt <= payload.startAt) { toast('结束时间必须晚于开始时间', 'err'); return; }
    try {
      if (adsEditingId) await api('PATCH', '/api/ads/items/' + adsEditingId, payload);
      else await api('POST', '/api/ads/items', payload);
      toast('广告条目已保存', 'ok');
      adsCloseEditor();
      refreshAdsItems();
      refreshAdsOverview();
    } catch (err) { handleErr(err); }
  });
  var adsCancelBtn = $('#adm-ads-cancel');
  if (adsCancelBtn) adsCancelBtn.addEventListener('click', adsCloseEditor);
  var adsNewBtn = $('#adm-ads-new');
  if (adsNewBtn) adsNewBtn.addEventListener('click', function () {
    if (adsCurrentSlot) adsOpenEditor(null, adsCurrentSlot);
  });

  document.addEventListener('click', async function (e) {
    var t = e.target.closest('[data-ads-act]');
    if (!t) return;
    var act = t.dataset.adsAct;
    if (act === 'slot-toggle') {
      try {
        await api('PATCH', '/api/ads/slots/' + encodeURIComponent(t.dataset.key), { enabled: t.dataset.on !== '1' });
        toast('槽位已更新', 'ok');
        refreshAdsOverview();
      } catch (err) { handleErr(err); }
      return;
    }
    if (act === 'slot-open') {
      adsCurrentSlot = t.dataset.key;
      var label = document.getElementById('adm-ads-items-slot');
      if (label) label.textContent = (t.dataset.name || '') + '（' + t.dataset.key + '）';
      var card = document.getElementById('adm-ads-items-card');
      if (card) card.classList.remove('hidden');
      adsCloseEditor();
      refreshAdsItems();
      return;
    }
    if (act === 'item-edit') {
      if (!adsCurrentSlot) return;
      try {
        var d = await api('GET', '/api/ads/slots/' + encodeURIComponent(adsCurrentSlot) + '/items');
        var it = null;
        (d.items || []).forEach(function (x) { if (x.id === Number(t.dataset.id)) it = x; });
        if (it) adsOpenEditor(it, adsCurrentSlot);
        else toast('条目不存在', 'err');
      } catch (err) { handleErr(err); }
      return;
    }
    if (act === 'item-del') {
      if (!confirm('确认删除该广告条目？')) return;
      try {
        await api('DELETE', '/api/ads/items/' + t.dataset.id);
        toast('已删除', 'ok');
        refreshAdsItems();
        refreshAdsOverview();
      } catch (err) { handleErr(err); }
    }
  });

// 事件绑定（IIFE 内一次性；面板隐藏时按钮也存在，直接绑）
(function initTranslateTab() {
  document.addEventListener('click', async function (e) {
    var t = e.target.closest('#tr-refresh');
    if (t) { refreshTranslateCache(); return; }

    var clearRow = e.target.closest('[data-tr-clear-novel]');
    if (clearRow) {
      var nid = clearRow.getAttribute('data-tr-clear-novel');
      if (!confirm('确认清理 novelId=' + nid + ' 的全部翻译缓存？')) return;
      try {
        var d = await translateCacheClear(nid, '');
        alert('已删除 ' + d.deleted + ' 条');
        refreshTranslateCache();
      } catch (err) { alert('清理失败：' + (err && err.message ? err.message : '未知错误')); }
      return;
    }

    var cb = e.target.closest('#tr-clear-btn');
    if (cb) {
      var msgEl = $('#tr-clear-msg');
      var nid2 = Number($('#tr-clear-novel').value);
      var tg = $('#tr-clear-target').value;
      if ((!nid2 && nid2 !== 0) || (nid2 <= 0 && !tg)) {
        if (msgEl) msgEl.textContent = '请至少填写书籍 ID（或选择语种）';
        return;
      }
      try {
        var d2 = await translateCacheClear(nid2, tg);
        if (msgEl) msgEl.textContent = '已删除 ' + d2.deleted + ' 条';
        refreshTranslateCache();
      } catch (err) { if (msgEl) msgEl.textContent = '清理失败：' + (err && err.message ? err.message : '未知错误'); }
      return;
    }

    var wb = e.target.closest('#tr-warm-btn');
    if (wb) {
      var wmsg = $('#tr-warm-msg');
      var wid = Number($('#tr-warm-novel').value);
      if (!wid || wid <= 0) { if (wmsg) wmsg.textContent = '请填写有效书籍 ID'; return; }
      if (wmsg) wmsg.textContent = '入队中…';
      try {
        var d3 = await api('POST', '/api/admin/translate-cache/enqueue', { novelId: wid });
        if (wmsg) wmsg.textContent = '已入队 ' + d3.enqueued + ' 项（' + d3.chapters + ' 章 × 语种），后台逐章预热中';
      } catch (err) { if (wmsg) wmsg.textContent = '入队失败：' + (err && err.message ? err.message : '未知错误'); }
      return;
    }
  });

})();
})();
