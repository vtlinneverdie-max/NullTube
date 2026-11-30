/**
 * NullTube — 工具列彈出視窗
 *
 * 頂部提供總開關與一鍵中英切換;主畫面專注於過濾統計、常用開關與快速反悔;
 * 開發診斷與複製診斷報告收合於「詳細診斷」內;底部保留單排「設定 / 使用說明」。
 */
(function () {
  'use strict';

  const bodyEl = document.getElementById('body');
  const dotEl = document.getElementById('dot');
  const popEnabledEl = document.getElementById('popEnabled');
  let lastReport = '';

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function row(label, value, cls) {
    return '<div class="row"><span>' + esc(label) + '</span>'
      + '<span class="' + (cls || '') + '">' + esc(value) + '</span></div>';
  }

  function miss(field) { return t('diag.miss', { f: field }); }

  const FROM_INTERCEPTOR = {
    '正常': 'diag.key.ok',
    '被鎖定': 'diag.key.locked',
    '被接手': 'diag.key.taken',
    'window.fetch 在 NullTube 之前已被其他擴充功能包裝(這是正常的,我們會呼叫下一層)':
      'diag.note.wrapped',
    'JSON.parse 或 Response.prototype.json 已被改寫(廣告阻擋器常見行為)':
      'diag.note.patched'
  };
  function fromInterceptor(s) {
    const key = FROM_INTERCEPTOR[s];
    return key ? t(key) : s;
  }

  function missClass(missing, total) {
    if (!total) return '';
    if (missing === 0) return 'ok';
    if (missing >= total) return 'bad';
    return 'warn';
  }

  const Rules = window.NullTubeRules || null;
  const I18n = window.NullTubeI18n;
  function t(k, v) { return I18n.t(k, v); }

  function pageName(rules, i) {
    if (i === 0) return t('pg.mine');
    const p = (rules.pages || [])[i - 1];
    return p ? p.name : '';
  }

  function pageChannels(rules) {
    if (!Rules) return rules.channels || [];
    try {
      return Rules.pageChannels(rules, typeof rules.activePage === 'number' ? rules.activePage : 0);
    } catch (e) {
      return rules.channels || [];
    }
  }

  function showMessage(title, detail) {
    dotEl.className = 'dot off';
    if (popEnabledEl) popEnabledEl.hidden = true;
    bodyEl.innerHTML = '<div class="msg"><b>' + esc(title) + '</b>' + esc(detail) + '</div>'
      + footerBtnsHtml();
    bindFooterBtns();
  }

  function footerBtnsHtml() {
    return '<div class="btns">'
      + '<button id="opts">' + t('pop.opts') + '</button>'
      + '<button id="guide">' + t('pop.guide') + '</button>'
      + '</div>';
  }

  function openOptionsTab(hash) {
    if (chrome.tabs && chrome.tabs.create && chrome.runtime.getURL) {
      chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html' + (hash || '')) });
    } else if (chrome.runtime.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    }
  }

  function bindFooterBtns() {
    const optsBtn = document.getElementById('opts');
    if (optsBtn) optsBtn.onclick = function () { chrome.runtime.openOptionsPage(); };
    const guideBtn = document.getElementById('guide');
    if (guideBtn) guideBtn.onclick = function () { openOptionsTab('#guide'); };
  }

  // ---------------------------------------------------------------
  // 繪製主畫面
  // ---------------------------------------------------------------

  function renderFilter(d) {
    const f = d.filtered || { total: 0, byChannel: {}, byReason: {}, recent: [], skippedShared: 0, orphans: 0 };
    const rules = d.rules || { enabled: true, blockLive: false, channels: [] };
    const list = pageChannels(rules);
    const byReason = f.byReason || {};

    const vt = rules.minViewCount;
    const kws = rules.keywords || [];

    let html = '<div class="sec">';

    // 過濾數據摘要卡
    if (list.length || rules.blockLive || vt != null || kws.length) {
      html += '<div class="stats-card">'
        + '<div class="big">' + t('pop.removed', { n: f.total }) + '</div>'
        + '<div class="chips">'
        + row(t('pop.by.channel'), byReason.channel || 0)
        + row(t('pop.by.keyword'), byReason.keyword || 0)
        + row(t('pop.by.live'), byReason.live || 0)
        + row(t('pop.by.views'), byReason.views || 0)
        + '</div></div>';
    }

    // 兩個簡潔快速開關(移除冗長段落說明)
    html += '<div class="sw"><input type="checkbox" class="toggle" id="blockLive"'
      + (rules.blockLive ? ' checked' : '') + '>'
      + '<label for="blockLive">' + t('sw.live') + '</label></div>';

    html += '<div class="sw"><input type="checkbox" class="toggle" id="blockLowViews"'
      + (vt != null ? ' checked' : '') + '>'
      + '<label for="blockLowViews">' + t('sw.views.a') + ' '
      + '<input type="number" id="minViews" min="1" step="1" value="' + (vt != null ? vt : 500) + '"'
      + (vt != null ? '' : ' disabled') + '> ' + t('sw.views.b') + '</label></div>';

    // 標題關鍵字跳轉列
    html += '<div class="lk" id="goKw"><span><b>' + t('nav.keywords') + '</b>'
      + '<i>' + (kws.length ? t('pop.kw.count', { n: kws.length }) : t('pop.kw.none')) + '</i></span>'
      + '<span class="go">' + t('pop.edit') + '</span></div>';

    if (!list.length && !rules.blockLive && vt == null && !kws.length) {
      html += '<div class="msg" style="padding:10px 0 4px">'
        + t('pop.empty') + '</div></div>';
      return html;
    }

    // 稽核指標異常警報
    const seen = (d.health && d.health.total) || 0;
    const alarms = [];
    if (vt != null && seen && (f.viewsUnknown || 0) > seen * 0.3) {
      alarms.push(t('pop.alarm.views', { n: f.viewsUnknown, seen: seen }));
    }
    if (kws.length && seen && (f.titleUnknown || 0) > seen * 0.3) {
      alarms.push(t('pop.alarm.title', { n: f.titleUnknown, seen: seen }));
    }
    if (f.skippedShared || f.orphans) {
      alarms.push(t('pop.alarm.skip', { n: f.skippedShared, o: f.orphans }));
    }
    if (alarms.length) {
      html += '<div class="note">★ ' + alarms.map(esc).join('<br>★ ')
        + '<br>' + t('pop.alarm.copy') + '</div>';
    }

    // 規則分頁(僅有舊分頁時顯示)
    const pages = rules.pages || [];
    const cur = typeof rules.activePage === 'number' ? rules.activePage : 0;
    if (pages.length) {
      html += '<h4 style="margin-top:10px">' + t('pop.pages') + '</h4><div class="pgbar">'
        + '<button class="pg' + (cur === 0 ? ' on' : '') + '" data-p="0">'
        + esc(t('pg.mine')) + '</button>';
      pages.forEach(function (p, i) {
        html += '<button class="pg' + (cur === i + 1 ? ' on' : '') + '" data-p="' + (i + 1) + '">'
          + esc(p.name) + '</button>';
      });
      html += '</div>';
      if (cur !== 0) {
        const to = Rules ? Rules.addChannelPage(rules, cur) : cur;
        html += '<div class="pgwarn">' + t('pop.pgwarn', { name: esc(pageName(rules, cur)) })
          + t(to === cur ? 'pop.pgwarn.here' : 'pop.pgwarn.mine') + '</div>';
      }
    }

    // 黑名單摘要(最近 3 筆 + 管理全部入口)
    if (list.length) {
      const recent3 = list.slice().sort(function (a, b) {
        return (b.addedAt || 0) - (a.addedAt || 0);
      }).slice(0, 3);
      html += '<details class="fold">'
        + '<summary>' + t('pop.ch.count', {
          name: esc(pages.length ? pageName(rules, cur) : t('nav.channels')),
          n: list.length
        }) + '</summary>'
        + '<div class="list">';
      recent3.forEach(function (c) {
        const key = c.id || c.handle;
        html += '<div class="item"><div class="item-row"><div class="item-info">'
          + '<div class="t">' + esc(c.name || key) + '</div>'
          + '<div class="m">' + esc(c.id || c.handle || '') + '</div></div>'
          + '<button class="unblock" data-key="' + esc(key) + '">'
          + t('pop.unblock') + '</button></div></div>';
      });
      html += '</div></details>'
        + '<div class="lk" id="goCh"><span><b>' + t('nav.channels') + '</b>'
        + '<i>' + t('pop.ch.all', { n: list.length }) + '</i></span>'
        + '<span class="go">' + t('pop.manage') + '</span></div>';
    }

    if (f.recent && f.recent.length) {
      html += '<h4 style="margin-top:10px">' + t('pop.recent') + '</h4><div class="list">';
      f.recent.slice(0, 5).forEach(function (r) {
        html += '<div class="item"><div class="t">'
          + (r.reason === 'live' ? '<span class="tag l">' + t('pop.tag.live') + '</span>' : '')
          + (r.reason === 'keyword' ? '<span class="tag k">' + t('pop.tag.keyword') + '</span>' : '')
          + (r.from ? '<span class="src">' + esc(r.from) + '</span>' : '')
          + esc(r.title || t('pop.notitle')) + '</div>'
          + '<div class="m">' + esc(r.channel || '') + '</div></div>';
      });
      html += '</div>';
    }

    html += '</div>';
    return html;
  }

  function onToggleEnabled(on) {
    chrome.storage.local.get({ rules: null }, function (cfg) {
      const base = cfg.rules && typeof cfg.rules === 'object'
        ? cfg.rules : { enabled: true, channels: [] };
      const next = Rules
        ? Rules.carrySettings(base, { enabled: !!on })
        : Object.assign({}, base, { enabled: !!on });
      chrome.storage.local.set({ rules: next }, function () {
        if (on) { load(); return; }
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          if (tabs && tabs[0]) chrome.tabs.reload(tabs[0].id);
          window.close();
        });
      });
    });
  }

  function onToggleLive(on) {
    chrome.storage.local.get({ rules: null }, function (cfg) {
      const base = cfg.rules && typeof cfg.rules === 'object'
        ? cfg.rules : { enabled: true, channels: [] };
      const next = Rules
        ? Rules.carrySettings(base, { blockLive: !!on })
        : Object.assign({}, base, {
          enabled: base.enabled !== false,
          blockLive: !!on,
          minViewCount: typeof base.minViewCount === 'number' ? base.minViewCount : null,
          channels: Array.isArray(base.channels) ? base.channels : []
        });
      chrome.storage.local.set({ rules: next }, function () {
        if (on) { load(); return; }
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          if (tabs && tabs[0]) chrome.tabs.reload(tabs[0].id);
          window.close();
        });
      });
    });
  }

  function readThreshold(el) {
    const n = Math.floor(Number(el && el.value));
    return isFinite(n) && n > 0 ? n : 500;
  }

  function onSetViewThreshold(value) {
    chrome.storage.local.get({ rules: null }, function (cfg) {
      const base = cfg.rules && typeof cfg.rules === 'object'
        ? cfg.rules : { enabled: true, channels: [] };
      const before = typeof base.minViewCount === 'number' ? base.minViewCount : null;
      const next = Rules
        ? Rules.carrySettings(base, { minViewCount: value })
        : Object.assign({}, base, {
          enabled: base.enabled !== false,
          blockLive: base.blockLive === true,
          minViewCount: value,
          channels: Array.isArray(base.channels) ? base.channels : []
        });
      const stricter = value != null && (before == null || value > before);
      chrome.storage.local.set({ rules: next }, function () {
        if (stricter) { load(); return; }
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          if (tabs && tabs[0]) chrome.tabs.reload(tabs[0].id);
          window.close();
        });
      });
    });
  }

  function render(d) {
    lastReport = d.report || '';
    const rules = d.rules || { enabled: true };
    const isEnabled = rules.enabled !== false;
    dotEl.className = 'dot ' + (d.observe && isEnabled ? 'on' : 'off');
    if (popEnabledEl) {
      popEnabledEl.hidden = false;
      popEnabledEl.checked = isEnabled;
      popEnabledEl.onchange = function () { onToggleEnabled(popEnabledEl.checked); };
    }

    const s = d.stats, h = d.health;
    let html = '';

    if (!isEnabled) {
      html += '<div class="off-banner">' + t('pop.disabled') + '</div>';
    } else if (!d.observe) {
      html += '<div class="off-banner">' + t('pop.paused') + '</div>';
    }

    html += renderFilter(d);

    // 詳細診斷(含「複製診斷報告」按鈕收合在內)
    html += '<details class="diag"><summary>' + t('diag.title') + '</summary>'
      + '<div class="diag-bar"><button id="copy">' + t('pop.copy') + '</button></div>';

    // 攔截統計
    html += '<div class="sec"><h4>' + t('diag.stats') + '</h4><div class="grid">'
      + row('fetch', s.fetch)
      + row('XHR', s.xhr)
      + row(t('diag.initial'), s.initial)
      + row(t('diag.items'), s.items)
      + row(t('diag.parseErrors'), s.parseErrors, s.parseErrors > 0 ? 'warn' : 'ok')
      + row(t('diag.parseMs'), Math.round(s.totalParseMs) + ' ms')
      + '</div>';
    if (d.memoryMB != null) {
      html += '<div class="grid" style="margin-top:3px">' + row('JS Heap', d.memoryMB + ' MB') + '</div>';
    }
    html += '</div>';

    // 規則稽核
    {
      const fq = d.filtered || {};
      const rl = d.rules || {};
      const kw = rl.keywords || [];
      const vth = rl.minViewCount;
      const seen = h.total || 0;
      if (vth != null || kw.length) {
        html += '<div class="sec"><h4>' + t('diag.audit') + '</h4><div class="grid">';
        if (vth != null) {
          html += row(t('diag.viewsUnknown'), (fq.viewsUnknown || 0) + (seen ? ' / ' + seen : ''),
            (seen && (fq.viewsUnknown || 0) > seen * 0.3) ? 'bad' : ((fq.viewsUnknown || 0) ? 'warn' : 'ok'));
        }
        if (kw.length) {
          html += row(t('diag.titleUnknown'), (fq.titleUnknown || 0) + (seen ? ' / ' + seen : ''),
            (seen && (fq.titleUnknown || 0) > seen * 0.3) ? 'bad' : ((fq.titleUnknown || 0) ? 'warn' : 'ok'));
        }
        html += row(t('diag.skipped'), fq.skippedShared || 0, (fq.skippedShared || 0) ? 'bad' : 'ok')
          + row(t('diag.orphans'), fq.orphans || 0, (fq.orphans || 0) ? 'bad' : 'ok')
          + '</div>';
        if (kw.length) {
          const byKw = fq.byKeyword || {};
          html += '<div class="kind"><div class="name">' + t('diag.perKeyword') + '</div><div class="grid">'
            + kw.map(function (w) { return row(w, byKw[w] || 0, (byKw[w] || 0) ? 'ok' : ''); }).join('')
            + '</div><div class="msg" style="padding:4px 0">'
            + t('diag.perKeyword.note') + '</div></div>';
        }
        html += '</div>';
      }
    }

    // 欄位健康度
    html += '<div class="sec"><h4>' + t('diag.health', { n: h.total }) + '</h4>';
    if (h.nonVideo) {
      html += '<div class="msg" style="padding:2px 0 6px">'
        + t('diag.health.nonvideo', { n: h.nonVideo }) + '</div>';
    }
    if (!h.total) {
      html += '<div class="msg" style="padding:8px 0">' + t('diag.health.empty') + '</div>';
    } else {
      html += '<div class="grid">'
        + row(miss('videoId'), h.missing.videoId, missClass(h.missing.videoId, h.total))
        + row(miss('title'), h.missing.title, missClass(h.missing.title, h.total))
        + row(miss('channelId'), h.missing.channelId, missClass(h.missing.channelId, h.total))
        + row(miss('@handle'), h.missing.channelHandle, missClass(h.missing.channelHandle, h.total))
        + row(miss('channelName'), h.missing.channelName, missClass(h.missing.channelName, h.total))
        + row(t('diag.miss.unknown'), h.missing.channelUnknown, missClass(h.missing.channelUnknown, h.total))
        + row(miss('viewCount'), h.missing.viewCount, missClass(h.missing.viewCount, h.total))
        + '</div>'
        + '<div class="grid" style="margin-top:4px">'
        + row(t('diag.live'), h.live || 0)
        + row(t('diag.upcoming'), h.upcoming || 0)
        + row(t('diag.liveMissed'), h.liveMissed || 0, (h.liveMissed || 0) ? 'bad' : 'ok')
        + '</div>';
      for (const kind in h.byKind) {
        const k = h.byKind[kind];
        html += '<div class="kind"><div class="name">' + esc(kind) + ' × ' + k.total
          + (k.nonVideo ? t('diag.kind.nonvideo', { n: k.nonVideo }) : '') + '</div><div class="grid">'
          + row(miss('videoId'), k.videoId, missClass(k.videoId, k.total))
          + row(miss('channelId'), k.channelId, missClass(k.channelId, k.total))
          + row(miss('@handle'), k.channelHandle, missClass(k.channelHandle, k.total))
          + row(miss('viewCount'), k.viewCount, missClass(k.viewCount, k.total))
          + '</div></div>';
      }
    }
    html += '</div>';

    // 相容性
    const c = d.compat;
    const yn = function (v) { return t(v ? 'ui.yes' : 'ui.no'); };
    html += '<div class="sec"><h4>' + t('diag.compat') + '</h4><div class="grid">'
      + row(t('diag.compat.wrapped'), yn(c.fetchWasWrapped))
      + row(t('diag.compat.taken'), c.fetchTakenOver === null ? t('diag.checking') : yn(c.fetchTakenOver))
      + row(t('diag.compat.jsonparse'), yn(c.jsonParsePatched))
      + row(t('diag.compat.responsejson'), yn(c.responseJsonPatched))
      + '</div>';
    for (const key in c.initialKeys) {
      const v = c.initialKeys[key];
      html += '<div class="row" style="margin-top:4px"><span>' + esc(key) + '</span>'
        + '<span class="' + (v.indexOf('正常') === 0 ? 'ok' : 'warn') + '">'
        + esc(fromInterceptor(v)) + '</span></div>';
    }
    (c.notes || []).forEach(function (n) {
      html += '<div class="note">• ' + esc(fromInterceptor(n)) + '</div>';
    });
    html += '</div>';

    // 最後一批影片
    html += '<div class="sec"><h4>'
      + t('diag.last', { src: esc(d.lastSource || t('diag.none')), n: (d.items || []).length })
      + '</h4><div class="list">';
    if (!d.items || !d.items.length) {
      html += '<div style="color:#9e9e9e">' + t('diag.nodata') + '</div>';
    } else {
      d.items.forEach(function (i) {
        html += '<div class="item"><div class="t">'
          + (i.removed ? '<span class="tag b">' + t('diag.tag.blocked') + '</span>' : '')
          + (i.isShort ? '<span class="tag s">SHORTS</span>' : '')
          + (i.liveState ? '<span class="tag l">'
            + t(i.liveState === 'live' ? 'diag.live' : 'diag.live.soon') + '</span>' : '')
          + (!i.videoId ? '<span class="tag">' + t('diag.tag.noid') + '</span>' : '')
          + esc(i.title || t('pop.notitle')) + '</div>'
          + '<div class="m">' + esc(i.kind) + ' · ' + esc(i.videoId || '—')
          + ' · ' + esc(i.channelName || t('diag.no.channel'))
          + ' · ' + esc(i.channelId || i.channelHandle || t('diag.no.channelid'))
          + ' · ' + esc(i.viewCountText || t('diag.no.views')) + '</div></div>';
      });
    }
    html += '</div></div>';

    const sampleKinds = Object.keys(d.samples || {});
    if (sampleKinds.length) {
      html += '<div class="sec"><h4>' + t('diag.samples') + '</h4>'
        + '<div style="color:#9e9e9e">'
        + t('diag.samples.note', { n: sampleKinds.length }) + '</div>';
      sampleKinds.forEach(function (k) {
        html += '<div class="note">• ' + esc(k) + ' — ' + t('diag.samples.missing')
          + esc((d.samples[k].missing || []).join('、')) + '</div>';
      });
      html += '</div>';
    }

    html += '</details>';

    // 底部單排按鈕列
    html += footerBtnsHtml();

    bodyEl.innerHTML = html;

    const copyBtn = document.getElementById('copy');
    if (copyBtn) copyBtn.onclick = onCopy;
    bindFooterBtns();

    const liveBox = document.getElementById('blockLive');
    if (liveBox) liveBox.onchange = function () { onToggleLive(liveBox.checked); };

    const viewBox = document.getElementById('blockLowViews');
    const viewNum = document.getElementById('minViews');
    if (viewBox) {
      viewBox.onchange = function () {
        onSetViewThreshold(viewBox.checked ? readThreshold(viewNum) : null);
      };
    }
    if (viewNum) {
      viewNum.onclick = function (e) { if (e && e.stopPropagation) e.stopPropagation(); };
      viewNum.onchange = function () {
        if (viewBox && !viewBox.checked) return;
        onSetViewThreshold(readThreshold(viewNum));
      };
    }

    const goKw = document.getElementById('goKw');
    if (goKw) goKw.onclick = function () { openOptionsTab('#keywords'); };
    const goCh = document.getElementById('goCh');
    if (goCh) goCh.onclick = function () { openOptionsTab('#channels'); };

    Array.prototype.forEach.call(document.querySelectorAll('.unblock'), function (btn) {
      btn.onclick = function () { onUnblock(btn.getAttribute('data-key')); };
    });

    Array.prototype.forEach.call(document.querySelectorAll('.pgbar button'), function (btn) {
      btn.onclick = function () { onSwitchPage(Number(btn.getAttribute('data-p'))); };
    });
  }

  function onUnblock(key) {
    chrome.storage.local.get({ rules: null }, function (cfg) {
      const base = cfg.rules && typeof cfg.rules === 'object' ? cfg.rules : { enabled: true, channels: [] };
      const i = typeof base.activePage === 'number' ? base.activePage : 0;
      const next = Rules ? Rules.removeChannelsAt(base, [key], i) : base;
      chrome.storage.local.set({ rules: next }, function () {
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          if (tabs && tabs[0]) chrome.tabs.reload(tabs[0].id);
          window.close();
        });
      });
    });
  }

  function onSwitchPage(i) {
    if (!Rules || !isFinite(i)) return;
    chrome.storage.local.get({ rules: null }, function (cfg) {
      const base = cfg.rules && typeof cfg.rules === 'object' ? cfg.rules : null;
      if (!base) return;
      if ((typeof base.activePage === 'number' ? base.activePage : 0) === i) return;
      chrome.storage.local.set({ rules: Rules.setActivePage(base, i) }, function () {
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          if (tabs && tabs[0]) chrome.tabs.reload(tabs[0].id);
          window.close();
        });
      });
    });
  }

  function onCopy(e) {
    const btn = e.currentTarget;
    const done = function (ok) {
      btn.textContent = t(ok ? 'pop.copied' : 'pop.copyfail');
      setTimeout(function () { btn.textContent = t('pop.copy'); }, 2500);
    };
    try {
      navigator.clipboard.writeText(lastReport).then(function () { done(true); },
        function () { done(fallbackCopy(lastReport)); });
    } catch (err) {
      done(fallbackCopy(lastReport));
    }
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;left:-9999px';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  // ---------------------------------------------------------------
  // 取資料
  // ---------------------------------------------------------------

  function ask(msg, done) {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      const tab = tabs && tabs[0];
      if (!tab) { showMessage(t('msg.notab'), t('msg.notab.d')); return; }
      chrome.tabs.sendMessage(tab.id, msg, function (resp) {
        if (chrome.runtime.lastError || !resp) {
          showMessage(t('msg.nohere'), t('msg.nohere.d'));
          return;
        }
        done(resp);
      });
    });
  }

  function load() {
    ask({ type: 'CT_ASK', kind: 'request' }, function (resp) {
      if (!resp.ok) {
        showMessage(t('msg.nobridge'), t('msg.nobridge.d'));
        return;
      }
      render(resp);
    });
  }

  // ---------------------------------------------------------------
  // 語言(一鍵切換中 / EN)
  // ---------------------------------------------------------------

  const langBtn = document.getElementById('langBtn');

  function markLangPill() {
    const isEn = I18n.lang() === 'en';
    const zh = document.getElementById('lblZh');
    const en = document.getElementById('lblEn');
    if (zh) zh.className = isEn ? '' : 'on';
    if (en) en.className = isEn ? 'on' : '';
  }

  function applyLang() {
    const id = I18n.lang();
    document.documentElement.setAttribute('lang', id);
    I18n.apply(document);
    markLangPill();
  }

  langBtn.onclick = function () {
    const next = I18n.lang() === 'zh-Hant' ? 'en' : 'zh-Hant';
    I18n.setLang(next);
    chrome.storage.local.set({ lang: I18n.lang() }, function () {
      applyLang();
      load();
    });
  };

  chrome.storage.local.get({ lang: null }, function (cfg) {
    const chosen = typeof cfg.lang === 'string' && !!cfg.lang;
    I18n.setLang(chosen ? cfg.lang : I18n.detectLang());
    if (!chosen) chrome.storage.local.set({ lang: I18n.lang() });
    applyLang();
    load();
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local' || !changes.lang) return;
    I18n.setLang(changes.lang.newValue);
    applyLang();
    load();
  });
})();
