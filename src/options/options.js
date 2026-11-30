/**
 * NullTube — 設定頁
 *
 * 三個精簡分頁:過濾設定(含開關與標題關鍵字)、頻道黑名單、使用說明。
 * 直接讀寫 chrome.storage.local,由每個 YouTube 分頁的 bridge.js 即時同步套用。
 */
(function () {
  'use strict';

  const SHOW_PAGES_UI = false;
  const REPO_URL = 'https://github.com/vtlinneverdie-max/nulltube';
  const ISSUES_URL = REPO_URL + '/issues';

  const Rules = window.NullTubeRules;
  const I18n = window.NullTubeI18n;
  function t(k, v) { return I18n.t(k, v); }

  let rules = null;
  const picked = new Set();

  function viewing() { return (rules && typeof rules.activePage === 'number') ? rules.activePage : 0; }

  function pageName(i) {
    if (i === 0) return t('pg.mine');
    const p = (rules.pages || [])[i - 1];
    return p ? p.name : '';
  }

  function pageAt(i) {
    const p = i >= 1 ? (rules.pages || [])[i - 1] : null;
    return p || { name: '', origin: null, source: null, updatedAt: 0 };
  }

  function originLabel(o) { return o === 'url' ? t('pg.badge.url') : t('pg.badge.file'); }

  function $(id) { return document.getElementById(id); }

  function tip(html, align) {
    return '<span class="q' + (align === 'r' ? ' r' : '') + '" tabindex="0" aria-label="?">'
      + '?<span class="tip">' + html + '</span></span>';
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function say(el, text, needReload) {
    el.className = 'said' + (needReload ? ' warn' : '');
    el.textContent = needReload ? text + t('said.reload') : text;
    clearTimeout(el.__t);
    el.__t = setTimeout(function () { el.textContent = ''; }, needReload ? 12000 : 4000);
  }

  // ---------------------------------------------------------------
  // 讀寫
  // ---------------------------------------------------------------

  function load(done) {
    chrome.storage.local.get({ rules: null }, function (cfg) {
      rules = (cfg.rules && typeof cfg.rules === 'object')
        ? cfg.rules : { enabled: true, blockLive: false, minViewCount: null, keywords: [], channels: [] };
      if (done) done();
    });
  }

  function save(extra, done) {
    const next = Rules.carrySettings(rules, extra);
    chrome.storage.local.set({ rules: next }, function () {
      load(function () { if (done) done(); });
    });
  }

  // ---------------------------------------------------------------
  // 分頁切換
  // ---------------------------------------------------------------

  function showTab(name) {
    if (name === 'keywords') {
      showTab('rules');
      const kw = $('kwText');
      if (kw && typeof kw.focus === 'function') kw.focus();
      return;
    }
    const btns = document.querySelectorAll('nav button');
    let found = false;
    Array.prototype.forEach.call(btns, function (b) {
      if (b.getAttribute('data-tab') === name) found = true;
    });
    if (!found) return;
    Array.prototype.forEach.call(btns, function (b) {
      b.className = b.getAttribute('data-tab') === name ? 'on' : '';
    });
    Array.prototype.forEach.call(document.querySelectorAll('section'), function (s) {
      s.className = (s.id === 'tab-' + name) ? 'on' : '';
    });
  }

  Array.prototype.forEach.call(document.querySelectorAll('nav button'), function (btn) {
    btn.onclick = function () { showTab(btn.getAttribute('data-tab')); };
  });

  // ---------------------------------------------------------------
  // 過濾設定(開關 + 標題關鍵字)
  // ---------------------------------------------------------------

  function renderRules() {
    const vt = typeof rules.minViewCount === 'number' ? rules.minViewCount : null;
    // ★ 「?」徽章必須在 <label> 外面,避免點說明誤切開關
    $('rulesBox').innerHTML =
      '<div class="sw"><input type="checkbox" class="toggle" id="oEnabled"'
      + (rules.enabled !== false ? ' checked' : '') + '>'
      + '<label for="oEnabled">' + t('sw.enabled') + '</label>'
      + tip(t('sw.enabled.tip'))
      + '</div>'

      + '<div class="sw"><input type="checkbox" class="toggle" id="oLive"'
      + (rules.blockLive === true ? ' checked' : '') + '>'
      + '<label for="oLive">' + t('sw.live') + '</label>'
      + tip(t('sw.live.tip'))
      + '</div>'

      + '<div class="sw"><input type="checkbox" class="toggle" id="oViews"'
      + (vt != null ? ' checked' : '') + '>'
      + '<label for="oViews">' + t('sw.views.a') + ' '
      + '<input type="number" id="oMinViews" min="1" step="1" value="' + (vt != null ? vt : 500) + '"'
      + (vt != null ? '' : ' disabled') + '> ' + t('sw.views.b') + '</label>'
      + tip(t('sw.views.tip'))
      + '</div>';

    const said = $('rulesSaid');

    $('oEnabled').onchange = function () {
      const on = this.checked;
      save({ enabled: on }, function () {
        say(said, t(on ? 'said.enabled.on' : 'said.enabled.off'), !on);
      });
    };

    $('oLive').onchange = function () {
      const on = this.checked;
      save({ blockLive: on }, function () {
        say(said, t(on ? 'said.live.on' : 'said.live.off'), !on);
      });
    };

    const num = $('oMinViews');
    $('oViews').onchange = function () {
      const on = this.checked;
      num.disabled = !on;
      const before = typeof rules.minViewCount === 'number' ? rules.minViewCount : null;
      const value = on ? readThreshold(num) : null;
      save({ minViewCount: value }, function () {
        const stricter = value != null && (before == null || value > before);
        say(said, on ? t('said.views.set', { n: value }) : t('said.views.off'), !stricter);
      });
    };
    num.onchange = function () {
      if (!$('oViews').checked) return;
      const before = typeof rules.minViewCount === 'number' ? rules.minViewCount : null;
      const value = readThreshold(num);
      num.value = value;
      save({ minViewCount: value }, function () {
        say(said, t('said.views.set', { n: value }), !(before == null || value > before));
      });
    };
  }

  function readThreshold(el) {
    const n = Math.floor(Number(el && el.value));
    return isFinite(n) && n > 0 ? n : 500;
  }

  function parseKeywords(text) {
    return String(text || '').split(/[\n\r,，、;；]+/)
      .map(function (w) { return w.trim(); })
      .filter(function (w) { return w.length > 0; });
  }

  let kwShown = '';

  function renderKeywords() {
    kwShown = (rules.keywords || []).join('\n');
    $('kwText').value = kwShown;
    $('kwPageNote').innerHTML = (rules.pages || []).length
      ? '<div class="card"><p>' + t('kw.note') + tip(t('kw.note.tip')) + '</p></div>'
      : '';
  }

  function keywordsDirty() { return $('kwText').value !== kwShown; }

  $('kwSave').onclick = function () {
    const before = (rules.keywords || []).map(function (w) { return String(w).toLowerCase(); });
    const words = Rules.normKeywords(parseKeywords($('kwText').value));
    save({ keywords: words }, function () {
      renderKeywords();
      const stricter = before.every(function (w) { return words.indexOf(w) !== -1; });
      say($('kwSaid'),
        words.length ? t('kw.said.saved', { n: words.length }) : t('kw.said.cleared'),
        !stricter);
    });
  };

  // ---------------------------------------------------------------
  // 頻道黑名單
  // ---------------------------------------------------------------

  function keyOf(c) { return c.id || c.handle || ''; }

  function currentChannels() { return Rules.pageChannels(rules, viewing()); }

  function visibleChannels() {
    const q = ($('chSearch').value || '').trim().toLowerCase();
    let list = currentChannels();
    if (q) {
      list = list.filter(function (c) {
        return (c.name || '').toLowerCase().indexOf(q) !== -1
          || (c.id || '').toLowerCase().indexOf(q) !== -1
          || (c.handle || '').toLowerCase().indexOf(q) !== -1;
      });
    }
    const mode = $('chSort').value;
    list.sort(function (a, b) {
      if (mode === 'name') {
        const an = a.name || '\ufffd', bn = b.name || '\ufffd';
        return an.localeCompare(bn, 'zh-Hant');
      }
      const at = a.addedAt || 0, bt = b.addedAt || 0;
      return mode === 'oldest' ? at - bt : bt - at;
    });
    return list;
  }

  function renderPages() {
    const pages = rules.pages || [];
    const cur = viewing();
    let html = '';

    if (pages.length) {
      html += '<button class="p' + (cur === 0 ? ' on' : '') + '" data-i="0">' + esc(t('pg.mine'))
        + '<span class="c">' + (rules.channels || []).length + '</span></button>';
      pages.forEach(function (p, i) {
        html += '<button class="p' + (cur === i + 1 ? ' on' : '') + '" data-i="' + (i + 1) + '">'
          + esc(p.name) + '<span class="c">' + Rules.pageChannels(rules, i + 1).length + '</span>'
          + (p.origin ? '<span class="sub">' + originLabel(p.origin) + '</span>' : '')
          + '</button>';
      });
    }
    html += '<button class="p add" id="pgAdd"' + (SHOW_PAGES_UI ? '' : ' hidden') + '>'
      + t('pg.add') + '</button>';
    if (cur >= 1) {
      html += '<span class="sp"></span>'
        + '<button class="p" id="pgRename">' + t('pg.rename') + '</button>'
        + '<button class="p" id="pgDel">' + t('pg.del') + '</button>';
      if (Rules.isExternal(rules, cur)) {
        const rmN = Rules.pageRemovedCount(rules, cur);
        if (rmN) html += '<button class="p" id="pgRestore">' + t('pg.restore', { n: rmN }) + '</button>';
      }
    }
    $('chPages').innerHTML = html;
    $('chPages').hidden = !SHOW_PAGES_UI && pages.length === 0;

    Array.prototype.forEach.call($('chPages').querySelectorAll('button.p[data-i]'), function (b) {
      b.onclick = function () { switchPage(Number(b.getAttribute('data-i'))); };
    });
    $('pgAdd').onclick = onAddPage;
    if ($('pgRename')) $('pgRename').onclick = onRenamePage;
    if ($('pgDel')) $('pgDel').onclick = onDeletePage;
    if ($('pgRestore')) $('pgRestore').onclick = onRestoreRemoved;

    $('chBanner').innerHTML = cur === 0 ? ''
      : '<div class="banner"><span>' + t('pg.banner', { name: esc(pageName(cur)) })
        + (Rules.isExternal(rules, cur)
          ? t('pg.banner.external')
            + tip(t('pg.banner.external.tip', { kind: originLabel(pageAt(cur).origin) }), 'r')
          : '')
        + '</span><button class="act" id="pgBack">' + t('pg.banner.back') + '</button></div>';
    if ($('pgBack')) $('pgBack').onclick = function () { switchPage(0); };
  }

  function switchPage(i) {
    if (i === viewing()) return;
    picked.clear();
    const next = Rules.setActivePage(rules, i);
    chrome.storage.local.set({ rules: next }, function () {
      load(function () {
        renderChannels();
        say($('chSaid'), i === 0
          ? t('pg.said.switched.mine')
          : t('pg.said.switched', { name: pageName(i) }), i !== 0);
      });
    });
  }

  function onAddPage() {
    const name = (window.prompt(t('pg.prompt.new')) || '').trim();
    if (!name) return;
    const next = Rules.addPage(rules, name);
    if (!next) { say($('chSaid'), t('pg.said.badname')); return; }
    chrome.storage.local.set({ rules: next }, function () {
      load(function () {
        renderChannels();
        say($('chSaid'), t('pg.said.added', { name: name }));
      });
    });
  }

  function onRenamePage() {
    const i = viewing();
    const name = (window.prompt(t('pg.prompt.rename'), pageName(i)) || '').trim();
    if (!name || name === pageName(i)) return;
    const next = Rules.renamePage(rules, i, name);
    if (!next) { say($('chSaid'), t('pg.said.badname')); return; }
    chrome.storage.local.set({ rules: next }, function () {
      load(function () { renderChannels(); say($('chSaid'), t('pg.said.renamed', { name: name })); });
    });
  }

  function onDeletePage() {
    const i = viewing();
    const n = Rules.pageChannels(rules, i).length;
    const name = pageName(i);
    if (!window.confirm(t('pg.confirm.del', { name: name, n: n }))) return;
    const next = Rules.deletePage(rules, i);
    if (!next) return;
    picked.clear();
    chrome.storage.local.set({ rules: next }, function () {
      load(function () {
        renderChannels();
        say($('chSaid'), t('pg.said.deleted', { name: name, n: n }), n > 0);
      });
    });
  }

  function onRestoreRemoved() {
    const i = viewing();
    const list = Rules.pageRemoved(rules, i);
    if (!list.length) return;
    const names = list.slice(0, 5).map(function (c) {
      return t('pg.restore.bullet') + (c.name || c.id || c.handle || t('ui.none'));
    }).join('\n');
    if (!window.confirm(t('pg.confirm.restore', {
      name: pageName(i), n: list.length,
      list: names + (list.length > 5 ? t('pg.confirm.restore.more', { n: list.length }) : '')
    }))) return;
    const next = Rules.restoreRemoved(rules, i, null);
    chrome.storage.local.set({ rules: next }, function () {
      load(function () {
        renderChannels();
        say($('chSaid'), t('pg.said.restored', { n: list.length }));
      });
    });
  }

  function renderChannels() {
    renderPages();
    const all = currentChannels();
    const list = visibleChannels();
    const cur = viewing();

    $('chCount').textContent = '· ' + (cur === 0 && !(rules.pages || []).length
      ? t('ch.count.all', { n: all.length })
      : t('ch.count.page', { name: pageName(cur), n: all.length }))
      + (list.length !== all.length ? t('ch.count.found', { n: list.length }) : '');

    const half = all.filter(function (c) { return !c.id; }).length;
    $('chWarn').innerHTML = half
      ? '<div class="card"><h3>' + t('ch.warn.handle', { n: half })
        + tip(t('ch.warn.handle.tip'))
        + '</h3><p>' + t('ch.warn.handle.line') + '</p></div>'
      : '';

    if (!all.length) {
      $('chRows').innerHTML = cur === 0
        ? '<div class="empty">' + t('ch.empty.mine') + '</div>'
        : '<div class="empty">' + t('ch.empty.page', { name: esc(pageName(cur)) }) + '<br>'
          + '<i style="font-style:normal;color:#a0a0a0;font-size:12px">'
          + t('ch.empty.page.note') + '</i></div>';
    } else if (!list.length) {
      $('chRows').innerHTML = '<div class="empty">'
        + t('ch.none.found', { q: esc($('chSearch').value) }) + '</div>';
    } else {
      $('chRows').innerHTML = list.map(function (c) {
        const k = keyOf(c);
        return '<div class="r">'
          + '<input type="checkbox" data-k="' + esc(k) + '"'
          + (picked.has(k) ? ' checked' : '') + '>'
          + '<span class="who">'
          + '<span class="nm">' + esc(c.name || t('ui.none'))
          + (c.id ? '' : '<span class="flag">' + t('ch.flag.handle') + '</span>') + '</span>'
          + '<span class="id">' + esc(c.id || '—') + ' · ' + esc(c.handle || '—') + '</span>'
          + '</span>'
          + '<button class="x" data-k="' + esc(k) + '">' + t('ch.unblock') + '</button>'
          + '</div>';
      }).join('');
    }

    renderMoveBar();

    Array.prototype.forEach.call($('chRows').querySelectorAll('input[type="checkbox"]'), function (box) {
      box.onchange = function () {
        const k = box.getAttribute('data-k');
        if (box.checked) picked.add(k); else picked.delete(k);
        refreshDelBtn();
      };
    });
    Array.prototype.forEach.call($('chRows').querySelectorAll('button.x'), function (btn) {
      btn.onclick = function () { removeKeys([btn.getAttribute('data-k')]); };
    });
    refreshDelBtn();
  }

  function refreshDelBtn() {
    const btn = $('chDel');
    btn.disabled = picked.size === 0;
    btn.textContent = picked.size ? t('ch.del.n', { n: picked.size }) : t('ch.del');
    const mv = $('chMove');
    if (!mv.hidden) {
      mv.disabled = picked.size === 0;
      const copy = Rules.isExternal(rules, viewing());
      mv.textContent = picked.size
        ? t(copy ? 'ch.copy.n' : 'ch.move.n', { n: picked.size })
        : t(copy ? 'ch.copy' : 'ch.move');
    }
  }

  function removeKeys(keys) {
    if (!keys.length) return;
    const i = viewing();
    const next = Rules.removeChannelsAt(rules, keys, i);
    chrome.storage.local.set({ rules: next }, function () {
      keys.forEach(function (k) { picked.delete(k); });
      load(function () {
        renderChannels();
        say($('chSaid'), t('ch.said.removed', { name: pageName(i), n: keys.length }), true);
      });
    });
  }

  function moveKeys(keys, to) {
    if (!keys.length) return;
    const from = viewing();
    const copy = Rules.isExternal(rules, from);
    const next = Rules.moveChannels(rules, keys, from, to);
    chrome.storage.local.set({ rules: next }, function () {
      picked.clear();
      load(function () {
        renderChannels();
        say($('chSaid'), t(copy ? 'ch.said.copied' : 'ch.said.moved',
          { n: keys.length, name: pageName(to) }), from !== 0);
      });
    });
  }

  function renderMoveBar() {
    const pages = rules.pages || [];
    const sel = $('chMoveTo');
    const btn = $('chMove');
    const show = pages.length > 0;
    sel.hidden = !show;
    btn.hidden = !show;
    if (!show) return;
    const cur = viewing();
    let html = '';
    if (cur !== 0) html += '<option value="0">' + esc(t('pg.mine')) + '</option>';
    pages.forEach(function (p, i) {
      if (i + 1 === cur) return;
      html += '<option value="' + (i + 1) + '">' + esc(p.name) + '</option>';
    });
    sel.innerHTML = html;
    btn.textContent = t(Rules.isExternal(rules, cur) ? 'ch.copy' : 'ch.move');
  }

  $('chSearch').oninput = renderChannels;
  $('chSort').onchange = renderChannels;
  $('chAll').onclick = function () {
    visibleChannels().forEach(function (c) { picked.add(keyOf(c)); });
    renderChannels();
  };
  $('chNone').onclick = function () { picked.clear(); renderChannels(); };
  $('chDel').onclick = function () { removeKeys(Array.from(picked)); };
  $('chMove').onclick = function () {
    const to = Number($('chMoveTo').value);
    if (!isFinite(to)) return;
    moveKeys(Array.from(picked), to);
  };

  // ---------------------------------------------------------------
  // 使用說明與語言(一鍵切換中 / EN)
  // ---------------------------------------------------------------

  function renderGuide() {
    if (!$('guide3')) return;
    $('guide3').innerHTML = t('guide.3.body', { issues: esc(ISSUES_URL) });
  }

  function markLangPill() {
    const isEn = I18n.lang() === 'en';
    if ($('lblZh')) $('lblZh').className = isEn ? '' : 'on';
    if ($('lblEn')) $('lblEn').className = isEn ? 'on' : '';
  }

  function applyLang() {
    const id = I18n.lang();
    document.documentElement.setAttribute('lang', id);
    document.documentElement.setAttribute('data-lang', id);
    I18n.apply(document);
    markLangPill();
    if (rules) {
      renderRules();
      renderChannels();
      renderKeywords();
    }
    renderGuide();
  }

  function toggleLang() {
    const next = I18n.lang() === 'zh-Hant' ? 'en' : 'zh-Hant';
    I18n.setLang(next);
    chrome.storage.local.set({ lang: I18n.lang() }, function () {
      applyLang();
      say($('rulesSaid'), t('lang.done'));
    });
  }

  $('langBtn').onclick = toggleLang;

  // ---------------------------------------------------------------
  // 啟動
  // ---------------------------------------------------------------

  const mf = chrome.runtime.getManifest();
  $('ver').textContent = 'v' + mf.version;

  chrome.storage.local.get({ lang: null }, function (cfg) {
    const hasLang = typeof cfg.lang === 'string' && !!cfg.lang;
    const initial = hasLang ? cfg.lang : I18n.detectLang();
    I18n.setLang(initial);
    if (!hasLang) chrome.storage.local.set({ lang: I18n.lang() });
    load(function () {
      applyLang();
      const h = (typeof location !== 'undefined' && location.hash) ? location.hash.slice(1) : '';
      if (h) showTab(h);
      else if (!hasLang) showTab('guide');
    });
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    if (changes.lang) {
      I18n.setLang(changes.lang.newValue);
      applyLang();
    }
    if (!changes.rules) return;
    const typing = document.activeElement;
    const keepKw = keywordsDirty();
    const keepNum = typing && typing.id === 'oMinViews';
    load(function () {
      if (!keepNum) renderRules();
      renderChannels();
      if (!keepKw) renderKeywords();
    });
  });
})();
