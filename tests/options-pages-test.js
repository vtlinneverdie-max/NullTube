// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);
const fs = require('fs');
const vm = require('vm');

// 設定頁的規則分頁介面(步驟 A)—— 假 DOM 煙霧測試
//
// === 為什麼需要這一支(這是這個專案特有的理由)===
//
// **使用者的環境開不了 DevTools(F12 沒反應)。**
// 設定頁只要有一行拋錯,他看到的就是一片空白 —— 沒有錯誤訊息、沒有堆疊,
// 連「哪一行壞了」都問不出來。離線測試是唯一能在他點下去之前發現的機會。
//
// 所以這裡用最小的假 DOM 把 options.js **真的跑一遍**,並且模擬點擊:
//   新增分頁 → 搬規則過去 → 切換分頁 → 改名 → 刪除
// 不驗畫面長得漂不漂亮(那要人看),只驗:
//   ① 不會拋錯  ② HTML 裡出現該出現的字  ③ 寫回 storage 的資料是對的
//
// ★ 另外守一件事:**HTML 裡沒有的 id,getElementById 回 null**。
//   這樣「JS 抓一個 HTML 忘了加的元素」會當場失敗,而不是等使用者踩到。

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

const A = 'UCVXOYxfzfniFyOtk0f9gqRA';
const B = 'UCB6pnUkoQBlp1AFT38BK-mQ';
const C = 'UCQUSST9r0lPIpX05O6y_dwg';

// ---------------------------------------------------------------
// 最小的假 DOM
// ---------------------------------------------------------------

const optionsHtml = fs.readFileSync(P('src/options/options.html'), 'utf8');
/** options.html 裡靜態寫死的 id */
const staticIds = new Set(
  (optionsHtml.match(/id="([^"]+)"/g) || []).map(function (m) { return m.slice(4, -1); })
);

function makeEl(id) {
  const el = {
    id: id, _html: '', textContent: '', className: '', value: '',
    hidden: false, disabled: false, checked: false,
    onclick: null, onchange: null, oninput: null,
    style: {},
    attrs: {},
    // ★ 跟真實 DOM 一樣:傳的是**完整屬性名**(getAttribute('data-i')),
    //   不是去掉 data- 的短名。這裡寫錯的話,測試會「點得到按鈕但參數是 NaN」,
    //   看起來全綠、實際上什麼都沒驗到 —— 第一版就踩到這個坑。
    getAttribute: function (k) { return this.attrs[k] != null ? this.attrs[k] : null; },
    setAttribute: function (k, v) { this.attrs[k] = v; },
    querySelectorAll: function (sel) { return childrenOf(el, sel); }
  };
  Object.defineProperty(el, 'innerHTML', {
    get: function () { return el._html; },
    set: function (v) {
      el._html = String(v);
      // 動態寫進去的 id 也算「存在」,之後 getElementById 找得到
      (el._html.match(/id="([^"]+)"/g) || []).forEach(function (m) {
        dynamicIds.add(m.slice(4, -1));
      });
    }
  });
  return el;
}

const els = new Map();
const dynamicIds = new Set();

/**
 * 從某個容器的 innerHTML 裡挖出「帶 data-i / data-k 的元素」,給模擬點擊用。
 *
 * ★ 必須**快取**:options.js 是在 render 當下把 onclick 綁在它自己抓到的元素上,
 *   每次都回新物件的話,那些 onclick 就綁在拋棄式物件上,測試永遠點不到 ——
 *   會變成「測試通過但真的按下去沒反應」,那比沒測還糟。
 */
const kidCache = new Map();
function childrenOf(el, sel) {
  const attr = /data-i/.test(sel) ? 'data-i' : (/data-k|checkbox|button/.test(sel) ? 'data-k' : null);
  if (!attr) return [];
  const ck = el.id + '|' + attr + '|' + el._html;
  if (kidCache.has(ck)) return kidCache.get(ck);
  const out = [];
  const re = new RegExp(attr + '="([^"]*)"', 'g');
  let m;
  while ((m = re.exec(el._html))) {
    const kid = makeEl('');
    kid.attrs[attr] = m[1];
    out.push(kid);
  }
  kidCache.set(ck, out);
  return out;
}

function byId(id) {
  if (!staticIds.has(id) && !dynamicIds.has(id)) return null;   // ★ 抓不到就是 null,不要好心生一個出來
  if (!els.has(id)) els.set(id, makeEl(id));
  return els.get(id);
}

// chrome.storage.local 的最小替身
let store = { rules: null };
const chrome = {
  runtime: {
    id: 'test-extension-id',
    getManifest: function () { return { version: '0.0.0-test' }; },
    lastError: null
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
        Object.assign(store, JSON.parse(JSON.stringify(patch)));
        if (cb) cb();
      }
    },
    onChanged: { addListener: function () {} }
  }
};

const prompts = [];      // 依序回答 window.prompt
let confirmAnswer = true;

const sandbox = {
  console: console,
  setTimeout: setTimeout, clearTimeout: clearTimeout,
  chrome: chrome,
  document: {
    getElementById: byId,
    querySelectorAll: function () { return []; },     // nav 的分頁切換不影響這支測試
    createElement: function () { return makeEl(''); },
    // applyLang() 會在 <html> 上寫 lang / data-lang(CSS 的展開/收起靠它)
    documentElement: makeEl('html'),
    body: makeEl(''),
    execCommand: function () { return true; }
  },
  navigator: {},
  window: null,
  prompt: function () { return prompts.length ? prompts.shift() : null; },
  confirm: function () { return confirmAnswer; },
  URL: { createObjectURL: function () { return 'blob:x'; }, revokeObjectURL: function () {} }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

/** 目前 storage 裡的規則 */
function cur() { return store.rules; }
/** 真的點一下分頁列上第 i 頁的按鈕 */
function clickPage(i) {
  const kids = byId('chPages').querySelectorAll('button.p[data-i]');
  const hit = kids.filter(function (k) { return k.getAttribute('data-i') === String(i); })[0];
  if (!hit) throw new Error('分頁列上找不到第 ' + i + ' 頁的按鈕');
  if (typeof hit.onclick !== 'function') throw new Error('第 ' + i + ' 頁的按鈕沒有綁 onclick');
  hit.onclick();
}

// ---------------------------------------------------------------
console.log('=== ① 一開始:舊資料、沒有分頁,介面不可以出現分頁列 ===');
// ---------------------------------------------------------------

store.rules = {
  enabled: true, blockLive: false, minViewCount: 500,
  keywords: ['game'],
  channels: [
    { id: A, handle: '@a', name: '頻道A', addedAt: 3 },
    { id: B, handle: null, name: '頻道B', addedAt: 2 },
    { id: C, handle: '@c', name: '頻道C', addedAt: 1 }
  ]
};

// rules.js 要先載入(options.js 靠 window.NullTubeRules)
vm.runInContext(fs.readFileSync(P('src/core/i18n.js'), 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(P('src/core/rules.js'), 'utf8'), sandbox);
check('rules.js 掛得上去', !!sandbox.window.NullTubeRules);

let threw = null;
try {
  vm.runInContext(fs.readFileSync(P('src/options/options.js'), 'utf8'), sandbox);
} catch (e) { threw = e; }
check('★ 設定頁整支跑完不拋錯', threw === null, threw && threw.message);

// load() 是非同步的(假的 storage 用同步 callback,所以這時已經跑完了)
const pgs = byId('chPages');
check('★ 只有一頁時,分頁列只有「+ 新增分頁」',
  pgs && pgs.innerHTML.indexOf('新增分頁') >= 0 && pgs.innerHTML.indexOf('我的規則') < 0,
  pgs ? pgs.innerHTML.slice(0, 80) : 'chPages 不存在');
check('沒有切頁橫幅', byId('chBanner').innerHTML === '');
check('黑名單畫出 3 條', (byId('chRows').innerHTML.match(/class="r"/g) || []).length === 3);
check('★「搬過去」在沒有第二頁時不出現', byId('chMove').hidden === true);

// ---------------------------------------------------------------
console.log('\n=== ② 新增分頁 ===');
// ---------------------------------------------------------------

prompts.push('賽車');
byId('pgAdd').onclick();
check('★ 分頁存進 storage', (cur().pages || []).length === 1 && cur().pages[0].name === '賽車');
check('★ 新增分頁不會動到你自己的規則', cur().channels.length === 3);
check('分頁列現在有「我的規則」與「賽車」',
  pgs.innerHTML.indexOf('我的規則') >= 0 && pgs.innerHTML.indexOf('賽車') >= 0);
check('★「搬過去」出現了', byId('chMove').hidden === false);
check('搬移的目標選單列出「賽車」', byId('chMoveTo').innerHTML.indexOf('賽車') >= 0);

prompts.push('賽車');
byId('pgAdd').onclick();
check('★ 名字重複不會新增,而且要講出原因',
  (cur().pages || []).length === 1 && byId('chSaid').textContent.indexOf('重複') >= 0,
  byId('chSaid').textContent);

// ---------------------------------------------------------------
console.log('\n=== ③ 把規則搬到分頁 ===');
// ---------------------------------------------------------------

{
  // 一列有兩個帶 data-k 的元素:勾選框 + 「解除」按鈕,所以 3 列 = 6 個
  const boxes = byId('chRows').querySelectorAll('input[type="checkbox"]');
  check('抓得到畫面上每一列的勾選框與解除鈕', boxes.length === 6, '找到 ' + boxes.length + ' 個');
}

// 走公開路徑:全選 → 搬過去
byId('chAll').onclick();
byId('chMoveTo').value = '1';
byId('chMove').onclick();
check('★ 搬完之後「我的規則」空了', cur().channels.length === 0, '剩 ' + cur().channels.length);
check('★ 三條都在「賽車」裡', cur().pages[0].channels.length === 3);
check('提示講清楚搬到哪一頁', byId('chSaid').textContent.indexOf('賽車') >= 0,
  byId('chSaid').textContent);
check('搬完之後勾選狀態清掉了', byId('chDel').disabled === true);

// ---------------------------------------------------------------
console.log('\n=== ④ 切換分頁 = 切換生效範圍(要有橫幅)===');
// ---------------------------------------------------------------

clickPage(1);
check('★ 按下分頁按鈕會把 activePage 寫進 storage', cur().activePage === 1, String(cur().activePage));
check('★ 切走之後有一直看得見的橫幅',
  byId('chBanner').innerHTML.indexOf('只有') >= 0
  && byId('chBanner').innerHTML.indexOf('賽車') >= 0,
  byId('chBanner').innerHTML.slice(0, 60));
check('★ 切走的提示要說「要重新整理」(規則變寬鬆了)',
  byId('chSaid').className.indexOf('warn') >= 0, byId('chSaid').className);
check('切到分頁後,清單顯示的是那一頁的 3 條',
  (byId('chRows').innerHTML.match(/class="r"/g) || []).length === 3);
check('★ 這時才出現「改名」與「刪除這個分頁」', byId('pgRename') !== null && byId('pgDel') !== null);

// 橫幅上的「回到我的規則」
byId('pgBack').onclick();
check('★ 按「回到我的規則」會切回第一頁', cur().activePage === 0);
check('回到第一頁後橫幅消失', byId('chBanner').innerHTML === '');
check('回到第一頁的提示不是警告(規則變嚴格,不必重新整理)',
  byId('chSaid').className.indexOf('warn') < 0, byId('chSaid').className);

// 改名(要先切回那一頁)
clickPage(1);
prompts.push('賽車與重機');
byId('pgRename').onclick();
check('★ 改名寫進 storage', cur().pages[0].name === '賽車與重機', cur().pages[0].name);
check('改名後清單裡的規則沒有跟著不見', cur().pages[0].channels.length === 3);

// ---------------------------------------------------------------
console.log('\n=== ⑤ 刪除分頁 ===');
// ---------------------------------------------------------------

{
  confirmAnswer = false;               // 使用者按「取消」
  byId('pgDel').onclick();
  check('★ 在確認視窗按取消,分頁不可以被刪掉', (cur().pages || []).length === 1);

  confirmAnswer = true;                // 這次真的刪
  byId('pgDel').onclick();
  check('★ 分頁刪掉了', (cur().pages || []).length === 0);
  check('★ 刪掉正停著的那一頁 → 自動回到第一頁', cur().activePage === 0);
  check('★ 刪除的提示要說「要重新整理」(那 3 條規則沒了 = 變寬鬆)',
    byId('chSaid').className.indexOf('warn') >= 0);
  check('刪完之後分頁列又收回去,只剩「+ 新增分頁」',
    byId('chPages').innerHTML.indexOf('我的規則') < 0);
  check('刪完之後「搬過去」也收回去了', byId('chMove').hidden === true);
}

// ---------------------------------------------------------------
console.log('\n=== ⑥ 頂部版本號與 GitHub 連結 ===');
// ---------------------------------------------------------------

{
  check('★ 頂部顯示版本號', byId('ver') !== null && byId('ver').textContent === 'v0.0.0-test');
  check('★ 頂部有 GitHub 連結', staticIds.has('ghLink'));
}

// ---------------------------------------------------------------
console.log('\n=== ⑦ 每個 JS 抓的 id,HTML 裡都要有 ===');
// ---------------------------------------------------------------

{
  const js = fs.readFileSync(P('src/options/options.js'), 'utf8');
  const asked = new Set();
  const re = /\$\('([^']+)'\)/g;
  let m;
  while ((m = re.exec(js))) asked.add(m[1]);
  // JS 自己用樣板字串產生的 id 也算「存在」(例如匯入預覽的按鈕,
  // 那些要走完匯入流程才會出現,這支測試不會跑到)
  (js.match(/id="([^"]+)"/g) || []).forEach(function (m) { dynamicIds.add(m.slice(4, -1)); });
  const missing = Array.from(asked).filter(function (id) {
    return !staticIds.has(id) && !dynamicIds.has(id);
  });
  check('★ 沒有「JS 要抓、HTML 卻沒有」的 id', missing.length === 0, missing.join(', '));
}

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
