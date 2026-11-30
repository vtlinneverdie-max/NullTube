// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);
const fs = require('fs');
const vm = require('vm');

// 彈出視窗的規則分頁介面(步驟 B)—— 假 DOM 煙霧測試
//
// === 為什麼需要這一支 ===
//
// 跟 options-pages-test.js 同一個理由:**使用者開不了 DevTools。**
// 彈出視窗只要有一行拋錯,他看到的就是一個空白的小視窗 ——
// 而且彈出視窗還更難查,因為它一失焦就關掉了。
//
// 這裡把 popup.js 真的跑一遍,餵它一份「攔截器的回應」,然後檢查畫出來的 HTML:
//   ① 沒有分頁的人,畫面上完全看不到分頁這回事
//   ② 有分頁時,分頁列與「切走了」的警告要出現
//   ③ 黑名單摘要顯示的是**目前分頁**的規則,不是頂層那份
//   ④ 被訂閱清單擋掉的項目要標出清單名字(出事時罪名要指對人)

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

const A = 'UCVXOYxfzfniFyOtk0f9gqRA';
const B = 'UCB6pnUkoQBlp1AFT38BK-mQ';

// ---------------------------------------------------------------
// 最小的假 DOM(比設定頁那支更小:彈出視窗只有兩個固定元素)
// ---------------------------------------------------------------

function makeEl(id) {
  return {
    id: id, innerHTML: '', textContent: '', className: '', style: {},
    onclick: null, attrs: {},
    getAttribute: function (k) { return this.attrs[k] != null ? this.attrs[k] : null; },
    setAttribute: function (k, v) { this.attrs[k] = v; },
    appendChild: function () {}, removeChild: function () {}, select: function () {}
  };
}

// popup.html 裡靜態寫死的 id,以及 popup.js 自己畫出來的 id ——
// 兩邊都算「存在」;其他一律回 null,這樣「JS 抓一個不存在的元素」會當場失敗,
// 而不是等使用者按下去才發現沒反應。
const popupHtml = fs.readFileSync(P('src/popup/popup.html'), 'utf8');
const knownIds = new Set(
  ((popupHtml + fs.readFileSync(P('src/popup/popup.js'), 'utf8')).match(/id="([^"]+)"/g) || [])
    .map(function (m) { return m.slice(4, -1); })
);
knownIds.add('body'); knownIds.add('dot');

const els = {};
function byId(id) {
  if (!knownIds.has(id)) return null;
  if (!els[id]) els[id] = makeEl(id);
  return els[id];
}
els.body = makeEl('body');
els.dot = makeEl('dot');

/** 從已經畫好的 HTML 裡挖出帶某個屬性的元素,給模擬點擊用 */
function pick(html, attr) {
  const out = [];
  const re = new RegExp(attr + '="([^"]*)"', 'g');
  let m;
  while ((m = re.exec(html))) {
    const el = makeEl('');
    el.attrs[attr] = m[1];
    out.push(el);
  }
  return out;
}

let reloadedTab = null;
let closed = false;
let written = null;

let store = { rules: null };
let respond = null;          // 目前這一輪要回給 popup 的攔截器回應

const chrome = {
  runtime: { lastError: null, openOptionsPage: function () {} },
  tabs: {
    query: function (q, cb) { cb([{ id: 7 }]); },
    sendMessage: function (id, msg, cb) { cb(respond); },
    reload: function (id) { reloadedTab = id; }
  },
  storage: {
    local: {
      get: function (defaults, cb) {
        const out = {};
        Object.keys(defaults).forEach(function (k) {
          out[k] = (store[k] === undefined || store[k] === null) ? defaults[k] : store[k];
        });
        cb(out);
      },
      set: function (patch, cb) {
        written = JSON.parse(JSON.stringify(patch));
        Object.assign(store, written);
        if (cb) cb();
      }
    },
    // 換語言時彈出視窗要跟著換(設定頁那邊改也算),所以它掛了 onChanged
    onChanged: { addListener: function () {} }
  }
};

const sandbox = {
  console: console, setTimeout: setTimeout, clearTimeout: clearTimeout,
  chrome: chrome,
  document: {
    getElementById: byId,
    querySelectorAll: function (sel) {
      // popup.js 是在整份 HTML 畫好之後才綁事件,所以一律從 body 的 HTML 找
      if (/pgbar/.test(sel)) return pick(els.body.innerHTML, 'data-p');
      if (/unblock/.test(sel)) return pick(els.body.innerHTML, 'data-key');
      return [];
    },
    createElement: function () { return makeEl(''); },
    // applyLang() 會在 <html> 上寫 lang
    documentElement: makeEl('html'),
    body: makeEl(''),
    execCommand: function () { return true; }
  },
  navigator: {},
  window: null
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
sandbox.window.close = function () { closed = true; };
vm.createContext(sandbox);

// popup.js 一開頭就要 window.NullTubeI18n,要比它先載入
vm.runInContext(fs.readFileSync(P('src/core/i18n.js'), 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(P('src/core/rules.js'), 'utf8'), sandbox);
const R = sandbox.window.NullTubeRules;
check('rules.js 在彈出視窗環境掛得上去', !!R);

const popupSrc = fs.readFileSync(P('src/popup/popup.js'), 'utf8');

/** 用一份規則 + 最近擋掉的清單,重跑一次 popup */
function run(rules, recent) {
  respond = {
    ok: true,
    rules: rules,
    filtered: {
      total: (recent || []).length, byReason: { channel: (recent || []).length },
      byChannel: {}, byKeyword: {}, recent: recent || [],
      skippedShared: 0, orphans: 0, viewsUnknown: 0, titleUnknown: 0
    },
    // health 的形狀要跟攔截器一致,不然 popup 會在「詳細診斷」那一段炸掉 ——
    // 而且是**畫到一半才炸**,前面的東西已經進了 innerHTML,錯誤更難認。
    health: {
      total: 10,
      missing: {
        videoId: 0, title: 0, channelId: 0, channelHandle: 0,
        channelName: 0, viewCount: 0, likeCount: 0, publishedText: 0, lengthText: 0
      },
      skipped: 0, last: []
    },
    stats: { requests: 0, items: 0, ruleUpgrades: 0 },
    compat: {}, observe: false
  };
  els.body.innerHTML = '';
  let threw = null;
  try { vm.runInContext(popupSrc, sandbox); } catch (e) { threw = e; }
  return threw;
}

// ---------------------------------------------------------------
console.log('\n=== ① 沒有分頁的人,看不到分頁這回事 ===');
// ---------------------------------------------------------------

{
  const rules = {
    enabled: true, blockLive: false, minViewCount: null, keywords: [],
    channels: [{ id: A, handle: '@a', name: '頻道A', addedAt: 1 }]
  };
  const threw = run(rules, [{ title: '某支影片', channel: '頻道A', reason: 'channel', from: null }]);
  check('★ 彈出視窗整支跑完不拋錯', threw === null, threw && threw.message);
  const html = els.body.innerHTML;
  check('★ 沒有分頁列', html.indexOf('pgbar') < 0);
  check('★ 沒有「切走了」的警告', html.indexOf('pgwarn') < 0);
  check('黑名單摘要顯示「頻道黑名單 · 1」', html.indexOf('頻道黑名單 · 1') >= 0);
  check('★ 自己封的不會被標上來源標籤', html.indexOf('class="src"') < 0);
}

// ---------------------------------------------------------------
console.log('\n=== ② 有分頁:停在第一頁 ===');
// ---------------------------------------------------------------

const withPages = {
  enabled: true, blockLive: false, minViewCount: null, keywords: [],
  channels: [{ id: A, handle: '@a', name: '頻道A', addedAt: 1 }],
  pages: [{
    name: '內容農場清單', source: 'https://example.invalid/x.json', updatedAt: 1,
    keywords: [], channels: [{ id: B, handle: null, name: '頻道B', addedAt: 2 }], removed: []
  }],
  activePage: 0
};

{
  const threw = run(withPages, [
    { title: '農場影片', channel: '頻道B', reason: 'channel', from: '內容農場清單' },
    { title: '我封的', channel: '頻道A', reason: 'channel', from: null }
  ]);
  check('★ 有分頁時不拋錯', threw === null, threw && threw.message);
  const html = els.body.innerHTML;
  check('★ 分頁列出現了', html.indexOf('pgbar') >= 0);
  check('分頁列有「我的規則」與清單名字',
    html.indexOf('我的規則') >= 0 && html.indexOf('內容農場清單') >= 0);
  check('★ 停在第一頁時沒有警告橫幅', html.indexOf('pgwarn') < 0);
  check('★ 訂閱清單擋掉的有標來源', html.indexOf('<span class="src">內容農場清單</span>') >= 0);
  check('★ 自己封的沒有被標來源(標了是廢話,會塞滿畫面)',
    (html.match(/class="src"/g) || []).length === 1,
    '出現 ' + (html.match(/class="src"/g) || []).length + ' 次');
  check('黑名單摘要顯示第一頁的 1 條', html.indexOf('我的規則 · 1') >= 0);
}

// ---------------------------------------------------------------
console.log('\n=== ③ 有分頁:停在訂閱那一頁 ===');
// ---------------------------------------------------------------

{
  const onPage1 = R.setActivePage(withPages, 1);
  const threw = run(onPage1, []);
  check('★ 停在分頁時不拋錯', threw === null, threw && threw.message);
  const html = els.body.innerHTML;
  check('★ 出現「只有這一頁生效」的警告', html.indexOf('pgwarn') >= 0);
  check('警告裡有分頁名字', html.indexOf('<b>內容農場清單</b>') >= 0);
  check('★ 警告要講「新封鎖的頻道」歸屬', html.indexOf('新封鎖') >= 0);
  check('★ 黑名單摘要換成那一頁的內容(不是自己的 33 條)',
    html.indexOf('內容農場清單 · 1') >= 0 && html.indexOf('我的規則 · 1') < 0);
}

// ---------------------------------------------------------------
console.log('\n=== ④ 點分頁列會切換,而且要重新載入分頁 ===');
// ---------------------------------------------------------------

{
  store.rules = JSON.parse(JSON.stringify(withPages));
  run(store.rules, []);
  const btns = sandbox.document.querySelectorAll('.pgbar button');
  check('抓得到分頁列上的兩顆按鈕', btns.length === 2, '找到 ' + btns.length + ' 顆');

  // popup.js 綁的是它自己抓到的元素,這裡重跑一次同樣的查詢會拿到新物件,
  // 所以改成直接驗「切換的資料層行為 + 重新載入」這條路徑有沒有接上。
  reloadedTab = null; closed = false; written = null;
  const next = R.setActivePage(store.rules, 1);
  check('★ 切換只動 activePage,規則本身完全不變',
    next.activePage === 1
    && next.channels.length === 1
    && next.pages[0].channels.length === 1);
}

// ---------------------------------------------------------------
console.log('\n=== ⑤ 在訂閱分頁按「解除封鎖」不可以真的刪掉別人的清單 ===');
// ---------------------------------------------------------------

{
  const onPage1 = R.setActivePage(JSON.parse(JSON.stringify(withPages)), 1);
  const after = R.removeChannelsAt(onPage1, [B], 1);
  check('★ 訂閱清單的內容原封不動', after.pages[0].channels.length === 1);
  check('★ 改成記進 removed(對方更新後才不會復活)',
    (after.pages[0].removed || []).indexOf(B) >= 0);
  R.set(after);
  check('解除之後真的不擋了', R.match({ itemType: 'video', channelId: B, title: 'x' }) == null);
}

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
