/**
 * app.js —— 全 Go 页面公共交互（ vanilla JS，零依赖）。
 * 1) 阅读器字号调节 / 夜间模式（localStorage 持久化）
 * 2) 继续阅读记录：chapter 页写入，book 页显示"继续阅读"按钮
 * 3) 返回顶部
 */
(function () {
  'use strict';

  var LS_FONT = 'reader.fontScale';
  var LS_NIGHT = 'reader.night';
  var LS_HISTORY = 'reader.history'; // {bookId: {chapterId, chapterIdx, title, bookTitle, ts}}

  function lsGet(k, d) {
    try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ }
  }

  /* ---------- 阅读器：字号 ---------- */
  var content = document.getElementById('fb-chapter-content');
  if (content) {
    var scale = parseFloat(lsGet(LS_FONT, '1')) || 1;
    scale = Math.min(1.6, Math.max(0.8, scale));

    function applyScale() {
      content.style.fontSize = (17 * scale) + 'px';
      content.style.lineHeight = '1.9';
    }
    applyScale();

    var dec = document.getElementById('fb-font-dec');
    var inc = document.getElementById('fb-font-inc');
    if (dec) dec.addEventListener('click', function () { scale = Math.max(0.8, scale - 0.1); applyScale(); lsSet(LS_FONT, scale); });
    if (inc) inc.addEventListener('click', function () { scale = Math.min(1.6, scale + 0.1); applyScale(); lsSet(LS_FONT, scale); });

    /* ---------- 夜间模式 ---------- */
    function applyNight(on) {
      if (on) {
        document.documentElement.style.background = '#111';
        content.style.background = '#111';
        content.style.color = '#b8b8b8';
      } else {
        document.documentElement.style.background = '';
        content.style.background = '';
        content.style.color = '';
      }
      var btn = document.getElementById('fb-night');
      if (btn) btn.textContent = on ? '日间模式' : '夜间模式';
    }
    var night = lsGet(LS_NIGHT, false) === true;
    applyNight(night);
    var nightBtn = document.getElementById('fb-night');
    if (nightBtn) nightBtn.addEventListener('click', function () {
      night = !night;
      lsSet(LS_NIGHT, night);
      applyNight(night);
    });

    /* ---------- 继续阅读记录 ---------- */
    var novelId = content.getAttribute('data-novel-id');
    var chapterIdx = content.getAttribute('data-chapter-idx');
    var chapterTitle = content.getAttribute('data-chapter-title');
    if (novelId && chapterIdx) {
      var h = lsGet(LS_HISTORY, {});
      h[String(novelId)] = {
        chapterId: location.pathname.replace('/chapter/', ''),
        chapterIdx: parseInt(chapterIdx, 10) || 0,
        title: chapterTitle || '',
        bookTitle: (document.title || '').split(' ')[0],
        ts: Date.now()
      };
      lsSet(LS_HISTORY, h);
    }
  }

  /* ---------- book 页：继续阅读按钮 ---------- */
  var resumeBox = document.getElementById('fb-resume');
  if (resumeBox) {
    var bid = resumeBox.getAttribute('data-book-id');
    var h2 = lsGet(LS_HISTORY, {});
    var rec = h2[String(bid)];
    if (rec && rec.chapterId) {
      var a = document.createElement('a');
      a.href = '/chapter/' + rec.chapterId;
      a.className = resumeBox.getAttribute('data-btn-class') || 'fb-pager-btn';
      a.textContent = '继续阅读：' + (rec.title || '上次章节');
      resumeBox.appendChild(a);
    }
  }

  /* ---------- 返回顶部 ---------- */
  var toTop = document.getElementById('fb-totop');
  if (!toTop) {
    toTop = document.createElement('button');
    toTop.id = 'fb-totop';
    toTop.textContent = '↑ 顶部';
    toTop.setAttribute('aria-label', '返回顶部');
    toTop.style.cssText = 'position:fixed;right:16px;bottom:20px;padding:8px 14px;border-radius:999px;border:1px solid #d4d4d4;background:#fff;color:#404040;cursor:pointer;display:none;z-index:50;box-shadow:0 2px 8px rgba(0,0,0,.08)';
    document.body.appendChild(toTop);
  }
  window.addEventListener('scroll', function () {
    toTop.style.display = window.scrollY > 400 ? 'block' : 'none';
  }, { passive: true });
  toTop.addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });

  /* ---------- R190 客户端动态文字 i18n（服务端渲染出口 sweep 的 JS 注入面闭环） ----------
   * 服务端 i18nDictScript(lang) 非 zh-CN 页注入 window.__WEB_I18N（与 Go i18nDict 同源）；
   * 主题 JS（trxsw/shipsay/x2552…）运行时注入的 UI 文字（书架按钮/夜间模式/提示条）
   * 绕过服务端 sweep——此处 MutationObserver + 初始全量扫对动态文本节点做同口径替换。
   * 幂等：译文（无汉字或字典 miss）不命中查表即终止；zh-CN 无字典零开销。 */
  var WEB_I18N = window.__WEB_I18N || null;
  var WEB_I18N_HAN = /[\u4e00-\u9fff]/;
  function wtNode(node) {
    if (!WEB_I18N || !node || node.nodeType !== 3) return;
    var raw = node.nodeValue || '';
    var at = raw.search(/[\u4e00-\u9fff]/);
    if (at < 0) return;
    var core = raw.trim();
    if (core.length < 1) return;
    var t = WEB_I18N[core];
    if (!t || typeof t !== 'string' || t === core) return;
    var start = raw.indexOf(core);
    node.nodeValue = raw.slice(0, start) + t + raw.slice(start + core.length);
  }
  if (WEB_I18N) {
    var wtWalk = function (root) {
      if (!root) return;
      var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      var n;
      while ((n = walker.nextNode())) wtNode(n);
    };
    // 初始全量扫：本 IIFE 早前注入的「↑ 顶部/继续阅读」等 + 主题 JS 解析期注入串
    wtWalk(document.body);
    var mo = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'characterData') { wtNode(m.target); continue; }
        for (var j = 0; j < m.addedNodes.length; j++) {
          var a = m.addedNodes[j];
          if (a.nodeType === 3) { wtNode(a); continue; }
          if (a.nodeType === 1) wtWalk(a);
        }
      }
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  }
})();

/* ---------- R203 AI 朗读（TTS） ----------
 * 契约：#fb-chapter-content 章节正文容器（app.js 既有契约，全部主题一致）。
 * 音频：POST /tts?XTransformPort=3033 → tts-service（mp3，段落级合成 + 服务端磁盘缓存）。
 * 引擎：段落队列 + chunk 切分（≤950 字）+ 预取流水线 + 当前段高亮跟随；
 *       上游限流/失败按段退避重试（2s/6s 后跳段，代际令牌防串音）。
 * 偏好：localStorage reader.tts {voice, speed}，切换音色/语速当前段立即生效。
 * 形态：右下浮动控制条，全 inline 样式隔离（夜间模式/移动端零适配成本）。 */
(function () {
  'use strict';
  if (window.__fbTTS) return;
  window.__fbTTS = true;

  var LS_TTS = 'reader.tts';
  var TTS_API = '/tts?XTransformPort=3033';
  var CHUNK_MAX = 950;              // 服务端单次上限 1024，切分留余量
  var RETRY_DELAYS = [2000, 6000];  // 段失败退避重试间隔，重试耗尽跳段

  var VOICES = [
    ['tongtong', '童童'],
    ['xiaochen', '小陈'],
    ['chuichui', '吹吹'],
    ['kazi', '卡兹'],
    ['douji', '豆几'],
    ['luodo', '洛多'],
    ['jam', 'Jam']
  ];
  var SPEEDS = [
    [0.8, '0.8x'],
    [1.0, '1.0x'],
    [1.25, '1.25x'],
    [1.5, '1.5x'],
    [1.75, '1.75x'],
    [2.0, '2.0x']
  ];

  /* ----- 控制条 UI 微词典（站点四语言对齐；R190 sweep 只译字典命中串，动态注入串不覆盖，故本地化在 JS 侧） ----- */
  var LOCALE = document.documentElement.getAttribute('lang') || 'zh-CN';
  if (LOCALE === 'zh-HK') LOCALE = 'zh-Hant';
  var I18N = {
    'zh-CN': {
      play: '▶ 朗读本章', pause: '⏸ 暂停', resume: '▶ 继续',
      idleMsg: 'AI 朗读 · 全文 {n} 段', playingMsg: '朗读中 · 第 {i}/{n} 段', pausedMsg: '已暂停 · 第 {i}/{n} 段',
      synthesizing: '合成中…', retrying: '重试中…',
      busyRetry: '语音服务繁忙，{s} 秒后重试', segFailRetry: '第 {i} 段失败，{s} 秒后重试', segSkipped: '第 {i} 段合成失败，已跳过',
      stopped: '连续合成失败，已停止——请稍后重试',
      done: '本章朗读完毕', doneNone: '本章暂无法朗读——语音服务暂不可用',
      autoplayBlocked: '浏览器阻止了自动播放，点击「继续」恢复',
      voiceLabel: '朗读音色', speedLabel: '朗读语速', barLabel: 'AI 朗读控制条',
      collapse: '收起控制条', expand: '展开控制条'
    },
    'zh-Hant': {
      play: '▶ 朗讀本章', pause: '⏸ 暫停', resume: '▶ 繼續',
      idleMsg: 'AI 朗讀 · 全文 {n} 段', playingMsg: '朗讀中 · 第 {i}/{n} 段', pausedMsg: '已暫停 · 第 {i}/{n} 段',
      synthesizing: '合成中…', retrying: '重試中…',
      busyRetry: '語音服務繁忙，{s} 秒後重試', segFailRetry: '第 {i} 段失敗，{s} 秒後重試', segSkipped: '第 {i} 段合成失敗，已跳過',
      stopped: '連續合成失敗，已停止——請稍後重試',
      done: '本章朗讀完畢', doneNone: '本章暫無法朗讀——語音服務暫不可用',
      autoplayBlocked: '瀏覽器阻止了自動播放，點擊「繼續」恢復',
      voiceLabel: '朗讀音色', speedLabel: '朗讀語速', barLabel: 'AI 朗讀控制條',
      collapse: '收起控制條', expand: '展開控制條'
    },
    'en': {
      play: '▶ Read aloud', pause: '⏸ Pause', resume: '▶ Resume',
      idleMsg: 'AI narration · {n} paragraphs', playingMsg: 'Reading · paragraph {i}/{n}', pausedMsg: 'Paused · paragraph {i}/{n}',
      synthesizing: 'Synthesizing…', retrying: 'Retrying…',
      busyRetry: 'Voice service busy, retrying in {s}s', segFailRetry: 'Paragraph {i} failed, retrying in {s}s', segSkipped: 'Paragraph {i} failed, skipped',
      stopped: 'Repeated failures — stopped. Please try again later',
      done: 'Chapter narration finished', doneNone: 'Narration unavailable — voice service busy, try later',
      autoplayBlocked: 'Autoplay blocked — press Resume to continue',
      voiceLabel: 'Voice', speedLabel: 'Speed', barLabel: 'AI narration controls',
      collapse: 'Collapse', expand: 'Expand'
    },
    'ja': {
      play: '▶ 読み上げ', pause: '⏸ 一時停止', resume: '▶ 再開',
      idleMsg: 'AI 読み上げ · 全文 {n} 段', playingMsg: '読み上げ中 · {i}/{n} 段目', pausedMsg: '一時停止中 · {i}/{n} 段目',
      synthesizing: '合成中…', retrying: '再試行中…',
      busyRetry: '音声サービスが混み合っています。{s} 秒後に再試行', segFailRetry: '{i} 段目で失敗、{s} 秒後に再試行', segSkipped: '{i} 段目の合成に失敗、スキップしました',
      stopped: '連続して合成に失敗したため停止しました。しばらくしてからお試しください',
      done: '本章の読み上げが完了しました', doneNone: '音声サービスを利用できず、読み上げできませんでした',
      autoplayBlocked: '自動再生がブロックされました。「再開」を押してください',
      voiceLabel: '音声', speedLabel: '速度', barLabel: 'AI 読み上げコントロール',
      collapse: '折りたたむ', expand: '展開'
    },
    'ko': {
      play: '▶ 낭독', pause: '⏸ 일시정지', resume: '▶ 계속',
      idleMsg: 'AI 낭독 · 전체 {n}단락', playingMsg: '낭독 중 · {i}/{n}단락', pausedMsg: '일시정지 · {i}/{n}단락',
      synthesizing: '합성 중…', retrying: '재시도 중…',
      busyRetry: '음성 서비스가 혼잡합니다. {s}초 후 재시도', segFailRetry: '{i}단락 실패, {s}초 후 재시도', segSkipped: '{i}단락 합성 실패, 건너뜀',
      stopped: '연속 합성 실패로 중지했습니다. 잠시 후 다시 시도해 주세요',
      done: '본 낭독이 완료되었습니다', doneNone: '음성 서비스를 사용할 수 없어 낭독하지 못했습니다',
      autoplayBlocked: '자동 재생이 차단되었습니다. 「계속」을 누르세요',
      voiceLabel: '음성', speedLabel: '속도', barLabel: 'AI 낭독 컨트롤',
      collapse: '접기', expand: '펼치기'
    }
  };
  var VOICE_DESC = {
    'zh-CN': { tongtong: '温暖亲切', xiaochen: '沉稳专业', chuichui: '活泼可爱', kazi: '清晰标准', douji: '自然流畅', luodo: '富有感染力', jam: '英音绅士' },
    'zh-Hant': { tongtong: '溫暖親切', xiaochen: '沉穩專業', chuichui: '活潑可愛', kazi: '清晰標準', douji: '自然流暢', luodo: '富有感染力', jam: '英倫紳士' },
    'en': { tongtong: 'Warm', xiaochen: 'Professional', chuichui: 'Lively', kazi: 'Crisp', douji: 'Natural', luodo: 'Expressive', jam: 'British' },
    'ja': { tongtong: 'あたたかい', xiaochen: '落ち着いた', chuichui: '元気', kazi: 'クリア', douji: 'ナチュラル', luodo: '表現豊か', jam: 'イギリス英語' },
    'ko': { tongtong: '따뜻함', xiaochen: '차분함', chuichui: '발랄함', kazi: '선명함', douji: '자연스러움', luodo: '표현력', jam: '영국식' }
  };
  function t(key) {
    var d = I18N[LOCALE] || I18N['zh-CN'];
    return d[key] || I18N['zh-CN'][key] || key;
  }
  function fmt(s, map) {
    return s.replace(/\{(\w+)\}/g, function (m, k) { return map[k] != null ? map[k] : m; });
  }
  function voiceOptions() {
    var desc = VOICE_DESC[LOCALE] || VOICE_DESC['zh-CN'];
    var out = [];
    for (var i = 0; i < VOICES.length; i++) {
      out.push([VOICES[i][0], VOICES[i][1] + ' · ' + (desc[VOICES[i][0]] || VOICES[i][0])]);
    }
    return out;
  }

  /* ----- 占位段识别（五语言：站点 i18n 出口 sweep 会把空章占位文案译成本地语言） ----- */
  var PLACEHOLDER_MARKS = ['本章内容为空', '本章內容為空', 'This chapter is empty', '本章はまだ収集中', '수집 중입니다', '正文正在后台采集', '正文正在後台採集', '본문을 수집'];
  function isPlaceholder(text) {
    for (var i = 0; i < PLACEHOLDER_MARKS.length; i++) {
      if (text.indexOf(PLACEHOLDER_MARKS[i]) >= 0) return true;
    }
    return false;
  }

  var content = document.getElementById('fb-chapter-content');
  if (!content) return;

  function lsGet(k, d) {
    try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ }
  }

  /* ----- 高亮样式（一次性注入，主题无关，夜间模式下同样醒目） ----- */
  var styleEl = document.createElement('style');
  styleEl.textContent = '.fb-tts-on{background:rgba(255,176,32,.30)!important;box-shadow:0 0 0 6px rgba(255,176,32,.16)!important;border-radius:4px}';
  document.head.appendChild(styleEl);

  /* ----- 超长段切分（ES5 兼容，无 lookbehind；断句符优先切） ----- */
  function splitChunks(text) {
    if (text.length <= CHUNK_MAX) return [text];
    var parts = [], buf = '';
    for (var i = 0; i < text.length; i++) {
      var ch = text.charAt(i);
      buf += ch;
      if (buf.length >= CHUNK_MAX || (buf.length >= 420 && '。！？!?；;\n'.indexOf(ch) >= 0)) {
        parts.push(buf); buf = '';
      }
    }
    if (buf) parts.push(buf);
    return parts;
  }

  /* ----- 段落收集：容器内全部 p，排除广告子树与空段/占位段 ----- */
  function collectParas() {
    var out = [];
    var ps = content.querySelectorAll('p');
    for (var i = 0; i < ps.length; i++) {
      var p = ps[i];
      if (p.closest && p.closest('.ad-slot,.ad-item')) continue;
      var t = (p.textContent || '').replace(/\s+/g, ' ').trim();
      if (t.length < 2) continue;
      if (isPlaceholder(t)) continue;
      out.push({ el: p, chunks: splitChunks(t) });
    }
    return out;
  }

  var paras = collectParas();
  if (paras.length < 1) return;

  /* ----- 偏好读取 ----- */
  var prefs = lsGet(LS_TTS, {}) || {};
  var voice = 'tongtong';
  for (var vi = 0; vi < VOICES.length; vi++) { if (VOICES[vi][0] === prefs.voice) { voice = prefs.voice; break; } }
  var speed = 1.0;
  for (var spi = 0; spi < SPEEDS.length; spi++) { if (SPEEDS[spi][0] === Number(prefs.speed)) { speed = Number(prefs.speed); break; } }

  /* ----- 播放状态（gen 代际令牌：任何打断自增，旧回调对不上号即作废） ----- */
  var state = 'idle'; // idle | playing | paused
  var gi = 0, ci = 0;
  var gen = 0;
  var audio = null, audioURL = null, abortCtl = null;
  var failStreak = 0;
  var successCount = 0;

  /* ----- TTS 请求 ----- */
  function ttsFetch(text, signal) {
    return fetch(TTS_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: text, voice: voice, speed: speed }),
      signal: signal
    }).then(function (r) {
      if (!r.ok) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          var err = new Error(j.error || ('HTTP ' + r.status));
          err.rateLimited = !!j.rateLimited || r.status === 429;
          throw err;
        });
      }
      return r.blob();
    }).then(function (b) { return URL.createObjectURL(b); });
  }

  /* ----- 高亮跟随 ----- */
  function clearHi() {
    var on = content.querySelector('p.fb-tts-on');
    if (on) on.classList.remove('fb-tts-on');
  }
  function hiPara(el) {
    clearHi();
    el.classList.add('fb-tts-on');
    try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    catch (e) { try { el.scrollIntoView(); } catch (e2) { /* ignore */ } }
  }

  /* ----- 资源清理 ----- */
  function stopAudioOnly() {
    if (audio) {
      try { audio.pause(); } catch (e) { /* ignore */ }
      audio.onended = null; audio.onerror = null;
      try { audio.src = ''; } catch (e) { /* ignore */ }
      audio = null;
    }
    if (audioURL) { try { URL.revokeObjectURL(audioURL); } catch (e) { /* ignore */ } audioURL = null; }
  }
  var pf = { url: null, ctl: null, key: '' };
  function dropPrefetch() {
    if (pf.ctl) { try { pf.ctl.abort(); } catch (e) { /* ignore */ } }
    if (pf.url) { try { URL.revokeObjectURL(pf.url); } catch (e) { /* ignore */ } }
    pf = { url: null, ctl: null, key: '' };
  }

  /* ----- 预取流水线：当前段播放时提前合成下一段，段间停顿最小化 ----- */
  function prefetchNext(g, i, c) {
    if (g !== gen) return;
    if (i >= paras.length || c >= paras[i].chunks.length) return;
    var key = i + ':' + c;
    if (pf.key === key && pf.url) return;
    dropPrefetch();
    var ctl = new AbortController();
    pf = { url: null, ctl: ctl, key: key };
    ttsFetch(paras[i].chunks[c], ctl.signal).then(function (url) {
      if (g !== gen || pf.key !== key) { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } return; }
      pf.url = url;
    }).catch(function () {
      if (pf.key === key) pf = { url: null, ctl: null, key: '' };
    });
  }

  /* ----- 播放核心 ----- */
  function startAudio(g, i, c, url) {
    if (g !== gen) { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } return; }
    audioURL = url;
    audio = new Audio(url);
    audio.onended = function () {
      if (g !== gen) return;
      failStreak = 0;
      playFrom(g, i, c + 1, 0);
    };
    audio.onerror = function () {
      if (g !== gen) return;
      handleSegFail(g, i, c, 0, new Error('音频播放失败'));
    };
    render(null);
    successCount++;
    var pr = audio.play();
    if (pr && pr.catch) pr.catch(function () {
      if (g !== gen) return;
      state = 'paused';
      render(t('autoplayBlocked'));
    });
    prefetchNext(g, i, c + 1);
  }

  function playFrom(g, i, c, retryIdx) {
    if (g !== gen) return;
    if (i >= paras.length || c >= paras[i].chunks.length) {
      gi = 0; ci = 0;
      clearHi(); stopAudioOnly(); dropPrefetch();
      state = 'idle'; render(successCount > 0 ? t('done') : t('doneNone'));
      return;
    }
    gi = i; ci = c;
    if (c === 0) hiPara(paras[i].el);
    state = 'playing';
    render(retryIdx ? '重试中…' : '合成中…');

    if (abortCtl) { try { abortCtl.abort(); } catch (e) { /* ignore */ } abortCtl = null; }
    stopAudioOnly();

    var key = i + ':' + c;
    var readyURL = (pf.key === key && pf.url) ? pf.url : null;
    if (readyURL) { pf = { url: null, ctl: null, key: '' }; startAudio(g, i, c, readyURL); return; }

    var ctl = new AbortController();
    abortCtl = ctl;
    ttsFetch(paras[i].chunks[c], ctl.signal).then(function (url) {
      if (g !== gen) { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } return; }
      if (abortCtl === ctl) abortCtl = null;
      startAudio(g, i, c, url);
    }).catch(function (e) {
      if (g !== gen || (e && e.name === 'AbortError')) return;
      handleSegFail(g, i, c, retryIdx || 0, e);
    });
  }

  function handleSegFail(g, i, c, retryIdx, e) {
    if (g !== gen) return;
    failStreak++;
    var rl = !!(e && e.rateLimited);
    /* 连续失败护栏：重试风暴止损（成功播放即清零，配额恢复后可继续） */
    if (failStreak >= 10) {
      gi = 0; ci = 0;
      clearHi(); stopAudioOnly(); dropPrefetch();
      state = 'idle';
      render(t('stopped'));
      return;
    }
    if (retryIdx < RETRY_DELAYS.length && failStreak < 6) {
      var delay = RETRY_DELAYS[retryIdx] || 6000;
      render(rl ? fmt(t('busyRetry'), { s: Math.round(delay / 1000) }) : fmt(t('segFailRetry'), { i: i + 1, s: Math.round(delay / 1000) }));
      var myGen = g;
      setTimeout(function () {
        if (myGen !== gen || state !== 'playing') return;
        playFrom(myGen, i, c, retryIdx + 1);
      }, delay);
      return;
    }
    var ni = i, nc = c + 1;
    if (nc >= paras[ni].chunks.length) { ni++; nc = 0; }
    if (ni >= paras.length) {
      gi = 0; ci = 0;
      clearHi(); stopAudioOnly(); dropPrefetch();
      state = 'idle'; render(successCount > 0 ? t('done') : t('doneNone'));
      return;
    }
    render(fmt(t('segSkipped'), { i: i + 1 }));
    playFrom(g, ni, nc, 0);
  }

  /* ----- 控制 ----- */
  function start(from) {
    if (from == null || from >= paras.length) from = 0;
    gen++;
    failStreak = 0;
    successCount = 0;
    state = 'playing';
    render(t('synthesizing'));
    playFrom(gen, from, 0, 0);
  }
  function stopAll() {
    gen++;
    if (abortCtl) { try { abortCtl.abort(); } catch (e) { /* ignore */ } abortCtl = null; }
    dropPrefetch();
    stopAudioOnly();
    clearHi();
    state = 'idle';
    render();
  }
  function toggle() {
    if (state === 'idle') start(gi);
    else if (state === 'playing') pause();
    else resume();
  }
  function pause() {
    if (audio) { try { audio.pause(); } catch (e) { /* ignore */ } }
    if (abortCtl) { try { abortCtl.abort(); } catch (e) { /* ignore */ } abortCtl = null; }
    state = 'paused';
    render();
  }
  function resume() {
    state = 'playing';
    if (audio && audioURL) {
      var pr = audio.play();
      if (pr && pr.catch) pr.catch(function () { /* ignore */ });
      render();
    } else {
      playFrom(gen, gi, ci, 0);
    }
  }
  function jump(delta) {
    var ni = gi + delta;
    if (ni < 0) ni = 0;
    if (ni >= paras.length) ni = paras.length - 1;
    gen++;
    failStreak = 0;
    state = 'playing';
    playFrom(gen, ni, 0, 0);
  }
  function onPrefChange() {
    lsSet(LS_TTS, { voice: voice, speed: speed });
    if (state === 'playing' || state === 'paused') {
      gen++;
      failStreak = 0;
      playFrom(gen, gi, ci, 0);
    }
  }

  /* ----- UI 挂载（全 inline 样式，深色面板，任意主题零适配） ----- */
  function mkBtn(label, title) {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.title = title || label;
    b.setAttribute('aria-label', title || label);
    b.style.cssText = 'min-height:38px;padding:0 14px;border:1px solid rgba(255,255,255,.14);border-radius:9px;background:rgba(255,255,255,.08);color:#e8eaed;cursor:pointer;font:inherit;transition:background .15s';
    b.addEventListener('mouseenter', function () { b.style.background = 'rgba(255,255,255,.16)'; });
    b.addEventListener('mouseleave', function () { b.style.background = 'rgba(255,255,255,.08)'; });
    return b;
  }
  function mkSelect(options, selected, label) {
    var s = document.createElement('select');
    s.setAttribute('aria-label', label);
    s.style.cssText = 'min-height:38px;padding:0 8px;border:1px solid rgba(255,255,255,.14);border-radius:9px;background:rgba(255,255,255,.08);color:#e8eaed;cursor:pointer;font:inherit';
    for (var i = 0; i < options.length; i++) {
      var o = document.createElement('option');
      o.value = String(options[i][0]);
      o.textContent = options[i][1];
      if (String(options[i][0]) === String(selected)) o.selected = true;
      s.appendChild(o);
    }
    return s;
  }

  var bar = document.createElement('div');
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', t('barLabel'));
  bar.style.cssText = 'position:fixed;right:14px;bottom:14px;z-index:9999;display:flex;flex-direction:column;gap:8px;width:min(400px,calc(100vw - 28px));background:rgba(17,22,30,.92);color:#e8eaed;border-radius:14px;padding:10px 12px;box-shadow:0 6px 24px rgba(0,0,0,.30);font:13px/1.4 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)';

  var row1 = document.createElement('div');
  row1.style.cssText = 'display:flex;align-items:center;gap:8px';
  var msg = document.createElement('span');
  msg.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#c3c9d4';
  var foldBtn = mkBtn('—', t('collapse'));
  foldBtn.style.padding = '0 10px';
  row1.appendChild(msg); row1.appendChild(foldBtn);

  var row2 = document.createElement('div');
  row2.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap';
  var playBtn = mkBtn('▶ 朗读本章', '朗读 / 暂停 / 继续');
  playBtn.style.background = '#ffb020';
  playBtn.style.borderColor = '#ffb020';
  playBtn.style.color = '#171615';
  playBtn.style.fontWeight = '600';
  playBtn.style.flex = '1';
  playBtn.addEventListener('mouseenter', function () { playBtn.style.background = '#ffc14d'; });
  playBtn.addEventListener('mouseleave', function () { playBtn.style.background = '#ffb020'; });
  var stopBtn = mkBtn('⏹', '停止朗读');
  var prevBtn = mkBtn('⏮', '上一段');
  var nextBtn = mkBtn('⏭', '下一段');
  row2.appendChild(playBtn); row2.appendChild(stopBtn); row2.appendChild(prevBtn); row2.appendChild(nextBtn);

  var row3 = document.createElement('div');
  row3.style.cssText = 'display:flex;align-items:center;gap:6px';
  var voiceSel = mkSelect(voiceOptions(), voice, t('voiceLabel'));
  voiceSel.style.flex = '1.7';
  var speedSel = mkSelect(SPEEDS, speed, t('speedLabel'));
  speedSel.style.flex = '1';
  row3.appendChild(voiceSel); row3.appendChild(speedSel);

  bar.appendChild(row1); bar.appendChild(row2); bar.appendChild(row3);
  document.body.appendChild(bar);

  /* 「↑ 顶部」避让：移到左下角，避免与右下朗读条重叠 */
  var totop = document.getElementById('fb-totop');
  if (totop) { totop.style.left = '16px'; totop.style.right = 'auto'; }

  /* ----- 渲染 ----- */
  function defaultMsg() {
    if (state === 'idle') return fmt(t('idleMsg'), { n: paras.length });
    if (state === 'playing') return fmt(t('playingMsg'), { i: gi + 1, n: paras.length });
    return fmt(t('pausedMsg'), { i: gi + 1, n: paras.length });
  }
  function render(m) {
    msg.textContent = (m != null) ? m : defaultMsg();
    if (state === 'idle') {
      playBtn.textContent = t('play');
      stopBtn.style.display = 'none';
      prevBtn.style.display = 'none';
      nextBtn.style.display = 'none';
    } else {
      playBtn.textContent = state === 'playing' ? t('pause') : t('resume');
      stopBtn.style.display = '';
      prevBtn.style.display = '';
      nextBtn.style.display = '';
    }
  }

  /* ----- 事件绑定 ----- */
  playBtn.addEventListener('click', toggle);
  stopBtn.addEventListener('click', stopAll);
  prevBtn.addEventListener('click', function () { jump(-1); });
  nextBtn.addEventListener('click', function () { jump(1); });
  voiceSel.addEventListener('change', function () { voice = voiceSel.value; onPrefChange(); });
  speedSel.addEventListener('change', function () { speed = Number(speedSel.value); onPrefChange(); });

  var folded = false;
  foldBtn.addEventListener('click', function () {
    folded = !folded;
    row2.style.display = folded ? 'none' : 'flex';
    row3.style.display = folded ? 'none' : 'flex';
    foldBtn.textContent = folded ? '＋' : '—';
    foldBtn.title = folded ? t('expand') : t('collapse');
    foldBtn.setAttribute('aria-label', foldBtn.title);
  });

  render();
})();
