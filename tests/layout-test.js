// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);
const fs = require('fs');
const vm = require('vm');

// 設定頁的排版一致性測試
//
//   1. 純說明文件一律用 <details class="card"> 摺疊;使用說明三張預設 open
//   2. 開關與狀態卡片用一句話 + 「?」滑鼠/鍵盤提示
//   3. 「?」徽章絕對不可以包在 <label> 裡(否則想看說明會誤切開關)

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

const html = fs.readFileSync(P('src/options/options.html'), 'utf8');

function blockAt(src, start) {
  const re = /<\/?div\b/g;
  re.lastIndex = start + 1;
  let depth = 1, m;
  while ((m = re.exec(src))) {
    depth += m[0][1] === '/' ? -1 : 1;
    if (depth === 0) return src.slice(start, re.lastIndex + 1);
  }
  return src.slice(start);
}

console.log('=== ① 靜態 HTML:純說明卡一律要摺疊 ===');

{
  const cards = [];
  const re = /<div class="card"[^>]*>/g;
  let m;
  while ((m = re.exec(html))) cards.push(blockAt(html, m.index));

  const wrong = cards.filter(function (c) { return !/<button|<input/.test(c); });
  check('★ 沒有按鈕的靜態卡片一律要用 <details class="card"> 摺疊',
    wrong.length === 0,
    wrong.length ? wrong[0].slice(0, 90).replace(/\s+/g, ' ') : '');

  {
    const guide = html.slice(html.indexOf('id="tab-guide"'));
    const opens = (guide.match(/<details class="card" open>/g) || []).length;
    const all = (guide.match(/<details class="card"[^>]*>/g) || []).length;
    check('★ 使用說明的三張說明卡預設全部攤開', all === 3 && opens === 3,
      '共 ' + all + ' 張,攤開 ' + opens + ' 張');
  }

  const details = html.match(/<details class="card"[^>]*>/g) || [];
  // 過濾設定頁 1 張關鍵字說明 + 使用說明頁 3 張 = 共 4 張
  check('過濾設定頁與使用說明頁的說明卡都摺疊了(共 4 張)', details.length === 4,
    '找到 ' + details.length + ' 張');
  check('★ 每張摺疊卡都有 <summary>',
    (html.match(/<summary[ >]/g) || []).length === details.length);
  check('每張摺疊卡的內文都包在 .body 裡',
    (html.match(/<div class="body"/g) || []).length === details.length);
}

console.log('\n=== ② 每個「?」徽章樣式與鍵盤可及性 ===');

function badges(src) { return src.match(/<span class="q[^"]*"[^>]*>/g) || []; }

{
  const list = badges(html);
  check('★ 靜態徽章(若有)皆支援鍵盤 Tab 且有 aria-label',
    list.every(function (b) { return /tabindex="0"/.test(b) && /aria-label=/.test(b); }));
  check('★ 樣式裡定義了 .q 與 .q .tip', /\.q\s*\{/.test(html) && /\.q \.tip\s*\{/.test(html));
  check('★ 提示預設是收起來的(display: none)',
    /\.q \.tip\s*\{[^}]*display:\s*none/.test(html));
  check('★ hover 與 focus 都會展開', /\.q:hover \.tip,\s*\.q:focus \.tip\s*\{[^}]*display:\s*block/.test(html));
  check('★ 樣式裡定義了現代膠囊撥桿 .toggle', /input\[type="checkbox"\]\.toggle/.test(html));
}

console.log('\n=== ③ 假 DOM:JS 畫出來的部分也要遵守同一條規則 ===');

const staticIds = new Set((html.match(/id="([^"]+)"/g) || []).map(function (m) { return m.slice(4, -1); }));
const dynamicIds = new Set();
const els = new Map();

function makeEl(id) {
  const el = {
    id: id, _html: '', textContent: '', className: '', value: '',
    hidden: false, disabled: false, checked: false, files: null,
    onclick: null, onchange: null, oninput: null, style: {}, attrs: {},
    getAttribute: function (k) { return this.attrs[k] != null ? this.attrs[k] : null; },
    setAttribute: function (k, v) { this.attrs[k] = v; },
    click: function () { if (typeof this.onclick === 'function') this.onclick(); },
    querySelectorAll: function () { return []; }
  };
  Object.defineProperty(el, 'innerHTML', {
    get: function () { return el._html; },
    set: function (v) {
      el._html = String(v);
      (el._html.match(/id="([^"]+)"/g) || []).forEach(function (m) { dynamicIds.add(m.slice(4, -1)); });
    }
  });
  return el;
}

function byId(id) {
  if (!staticIds.has(id) && !dynamicIds.has(id)) return null;
  if (!els.has(id)) els.set(id, makeEl(id));
  return els.get(id);
}

let store = {
  rules: {
    enabled: true, blockLive: false, minViewCount: 500,
    keywords: ['game'],
    channels: [{ id: null, handle: '@onlyhandle', name: '只有 handle', addedAt: 1 }],
    pages: [{ name: '阿明的清單', origin: 'file', source: 'x.json', channels: [], keywords: [], removed: [] }],
    activePage: 0
  }
};

const sandbox = {
  console: { log: function () {} },
  setTimeout: setTimeout, clearTimeout: clearTimeout,
  chrome: {
    runtime: { id: 'test-extension-id', getManifest: function () { return { version: '0.4.0' }; }, lastError: null },
    storage: {
      local: {
        get: function (d, cb) { const o = {}; Object.keys(d).forEach(function (k) { o[k] = store[k] == null ? d[k] : store[k]; }); cb(o); },
        set: function (patch, cb) { Object.assign(store, JSON.parse(JSON.stringify(patch))); if (cb) cb(); }
      },
      onChanged: { addListener: function () {} }
    }
  },
  document: {
    getElementById: byId,
    querySelectorAll: function () { return []; },
    createElement: function () { return makeEl(''); },
    documentElement: makeEl('html'),
    body: makeEl(''), execCommand: function () { return true; }
  },
  navigator: {}, window: null,
  prompt: function () { return null; }, confirm: function () { return true; }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

vm.runInContext(fs.readFileSync(P('src/core/i18n.js'), 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(P('src/core/rules.js'), 'utf8'), sandbox);
let threw = null;
try {
  vm.runInContext(fs.readFileSync(P('src/options/options.js'), 'utf8'), sandbox);
} catch (e) { threw = e; }
check('★ 設定頁整支跑完不拋錯', threw === null, threw && threw.message);

{
  const box = byId('rulesBox').innerHTML;
  const sw = box.match(/<div class="sw">/g) || [];
  check('三個開關都畫出來了', sw.length === 3, '找到 ' + sw.length + ' 個');
  check('★ 三個開關都套用 .toggle 撥桿樣式',
    (box.match(/class="toggle"/g) || []).length === 3);
  check('★ 每個開關都有一個「?」徽章',
    badges(box).length === 3, '找到 ' + badges(box).length + ' 個');

  const labels = box.match(/<label[^>]*>[\s\S]*?<\/label>/g) || [];
  check('每個開關都有自己的 <label for="…">',
    labels.length === 3 && labels.every(function (l) { return /<label for="o/.test(l); }));
  check('★★ 「?」徽章不可以包在 <label> 裡面',
    labels.every(function (l) { return l.indexOf('class="q"') < 0; }));
  check('★ 開關那一行不再攤開長說明', box.indexOf('<i>') < 0);
}

{
  const warn = byId('chWarn').innerHTML;
  check('⚠ 只有 @handle 的警告有出現', warn.indexOf('@handle') >= 0);
  check('★ 警告是「一句話 + 徽章」,不是摺疊',
    badges(warn).length === 1 && warn.indexOf('<details') < 0);

  const note = byId('kwPageNote').innerHTML;
  check('有分頁時才出現的關鍵字提示也是一句話 + 徽章',
    badges(note).length === 1 && note.indexOf('<details') < 0);
}

console.log('\n=== ④ 徽章只能從 tip() 長出來 ===');

{
  const js = fs.readFileSync(P('src/options/options.js'), 'utf8');
  const rest = js.replace(/function tip\([^)]*\)\s*\{[\s\S]*?\n  \}/, '');
  const hand = rest.match(/<span class="q/g) || [];
  check('★ options.js 裡沒有手刻的徽章,一律走 tip()', hand.length === 0);
  check('tip() 只有一份定義', (js.match(/function tip\(/g) || []).length === 1);
  check('★ tip() 產生的徽章帶 tabindex 與 aria-label',
    /function tip\([\s\S]{0,400}?tabindex="0"/.test(js)
    && /function tip\([\s\S]{0,400}?aria-label=/.test(js));
}

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
