// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);
const fs = require('fs');
const vm = require('vm');

// 語言(i18n)完整性與雙語無殘留測試

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

const CJK = /[一-鿿぀-ヿ]/;

global.window = globalThis;
require(P('src/core/i18n.js'));
require(P('src/core/rules.js'));
const I18n = globalThis.NullTubeI18n;
const Rules = globalThis.NullTubeRules;
const M = I18n.MESSAGES;

console.log('=== ① 字典本身 ===');

{
  const keys = Object.keys(M);
  check('字典有內容', keys.length > 50, keys.length + ' 個 key');

  const shape = keys.filter(function (k) {
    return !Array.isArray(M[k]) || M[k].length !== 2;
  });
  check('★ 每個 key 都是 [中文, English] 一組', shape.length === 0, shape.join(', '));

  const empty = keys.filter(function (k) {
    return !(typeof M[k][0] === 'string' && M[k][0].trim())
      || !(typeof M[k][1] === 'string' && M[k][1].trim());
  });
  check('★ 兩種語言都不是空的(漏翻)', empty.length === 0, empty.join(', '));

  const vars = function (s) {
    return (s.match(/\{[a-zA-Z]+\}/g) || []).sort().join(',');
  };
  const mismatch = keys.filter(function (k) { return vars(M[k][0]) !== vars(M[k][1]); });
  check('★★ 兩種語言的 {變數} 完全一致',
    mismatch.length === 0,
    mismatch.map(function (k) { return k + ': 中[' + vars(M[k][0]) + '] 英[' + vars(M[k][1]) + ']'; }).join(' / '));

  const FULLWIDTH = /[，。「」、（）：；？！]/;
  const zhInEn = keys.filter(function (k) {
    return k !== 'lang.done' && (CJK.test(M[k][1]) || FULLWIDTH.test(M[k][1]));
  });
  check('★ 英文那一邊沒有中文字或全形標點', zhInEn.length === 0, zhInEn.join(', '));
}

console.log('\n=== ② 程式用到的 key vs 字典 ===');

const SRC = [
  'src/options/options.js', 'src/options/options.html',
  'src/popup/popup.js', 'src/popup/popup.html',
  'src/background/service-worker.js', 'src/content/bridge.js'
];

{
  const used = new Set();
  function collect(src, re) {
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(src))) {
      for (let i = 1; i < m.length; i++) if (m[i]) used.add(m[i]);
    }
  }
  SRC.forEach(function (f) {
    const src = fs.readFileSync(P(f), 'utf8');
    collect(src, /\bt\(\s*'([\w.]+)'/g);
    collect(src, /\bt\(\s*[^)]*?\?\s*'([\w.]+)'\s*:\s*'([\w.]+)'/g);
    collect(src, /data-i18n(?:-html|-ph)?="([^"]+)"/g);
    collect(src, /errorKey:\s*'([\w.]+)'/g);
    collect(src, /errorKey:[^,}]*\?\s*'([\w.]+)'\s*:\s*'([\w.]+)'/g);
  });

  const missing = Array.from(used).filter(function (k) { return !M[k]; });
  check('★ 程式用到的 key 字典裡都有', missing.length === 0, missing.join(', '));

  used.add('toast.retry');
  SRC.forEach(function (f) {
    const src = fs.readFileSync(P(f), 'utf8');
    (src.match(/[?:]\s*'([\w.]+)'/g) || []).forEach(function (m) {
      const k = m.replace(/^[?:]\s*'/, '').replace(/'$/, '');
      if (M[k]) used.add(k);
    });
  });
  const unused = Object.keys(M).filter(function (k) { return !used.has(k); });
  check('★ 字典裡沒有沒人用的 key', unused.length === 0, unused.join(', '));
  console.log('      (共 ' + used.size + ' 個 key 有人用)');
}

console.log('\n=== ③ 靜態 HTML 沒有沒標記的中文 ===');

{
  let html = fs.readFileSync(P('src/options/options.html'), 'utf8');
  html = html.replace(/<style[\s\S]*?<\/style>/g, '');
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  // header 的「中文 / EN」切換鈕刻意中英並列
  html = html.replace(/<header[\s\S]*?<\/header>/, '');
  const left = (html.match(/[一-鿿]+/g) || []);
  check('★ 靜態 HTML 裡沒有漏標記的中文', left.length === 0, left.join(' / ').slice(0, 160));

  const style = (fs.readFileSync(P('src/options/options.html'), 'utf8')
    .match(/<style[\s\S]*?<\/style>/) || [''])[0]
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const contents = (style.match(/content:\s*'[^']*'/g) || [])
    .filter(function (c) { return CJK.test(c); });
  const enRules = (style.match(/html\[data-lang="en"\][^{]*\{[^}]*\}/g) || []).length;
  check('★ CSS 的 content: 中文都有對應的英文規則',
    contents.length > 0 && enRules >= contents.length,
    '中文 ' + contents.length + ' 條、英文 ' + enRules + ' 條');
}

console.log('\n=== ④ 語言不可以混進規則 ===');

{
  check('storage 的鍵名是頂層的 lang', I18n.STORAGE_KEY === 'lang');

  const st = Rules.sanitize({ channels: [], lang: 'en', keywords: [] });
  check('★ sanitize() 不會把 lang 留在規則裡', st.lang === undefined);

  const carried = Rules.carrySettings({ channels: [], keywords: [], lang: 'en' }, {});
  check('★ carrySettings() 不會把 lang 混進規則裡', carried.lang === undefined);

  const allText = Object.keys(M).map(function (k) { return M[k].join(' '); }).join('\n');
  check('★ 字典裡不殘留 gmail.com 或 Claude 字樣',
    !/gmail\.com|claude/i.test(allText));
}

console.log('\n=== ⑤ 設定頁:一鍵切換中英且兩種語言都完整繪製 ===');

const optionsHtml = fs.readFileSync(P('src/options/options.html'), 'utf8');
const staticIds = new Set(
  (optionsHtml.match(/id="([^"]+)"/g) || []).map(function (m) { return m.slice(4, -1); })
);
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
    channels: [{ id: null, handle: '@onlyhandle', name: 'Handle Only', addedAt: 1 }],
    pages: [{
      name: 'Amin list', origin: 'file', source: 'a.json',
      channels: [{ id: 'UCVXOYxfzfniFyOtk0f9gqRA', handle: null, name: 'Farm A', addedAt: 2 }],
      keywords: [], removed: []
    }],
    activePage: 0
  }
};

const sandbox = {
  console: { log: function () {} },
  setTimeout: setTimeout, clearTimeout: clearTimeout,
  chrome: {
    runtime: {
      id: 'test-extension-id',
      getManifest: function () { return { version: '0.4.0' }; },
      lastError: null,
      getURL: function (p) { return 'chrome-extension://x/' + p; }
    },
    storage: {
      local: {
        get: function (d, cb) {
          const o = {};
          Object.keys(d).forEach(function (k) { o[k] = store[k] === undefined ? d[k] : store[k]; });
          cb(o);
        },
        set: function (patch, cb) { Object.assign(store, JSON.parse(JSON.stringify(patch))); if (cb) cb(); }
      },
      onChanged: { addListener: function (fn) { sandbox.__onChanged = fn; } }
    },
    tabs: { create: function () {} }
  },
  document: {
    getElementById: byId,
    querySelectorAll: function () { return []; },
    createElement: function () { return makeEl(''); },
    documentElement: makeEl('html'),
    body: makeEl(''), execCommand: function () { return true; }
  },
  navigator: { language: 'zh-TW' }, window: null,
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

function painted() {
  return ['rulesBox', 'chPages', 'chBanner', 'chWarn', 'chRows', 'chCount',
    'kwPageNote', 'chSaid', 'rulesSaid', 'guide3']
    .map(function (id) {
      const el = byId(id);
      return el ? (el.innerHTML || '') + ' ' + (el.textContent || '') : '';
    }).join('\n');
}

check('★ 依瀏覽器語言自動預設為繁體中文', store.lang === 'zh-Hant');
check('中文標籤亮起', byId('lblZh').className === 'on' && byId('lblEn').className === '');
check('畫面確實是中文的', CJK.test(painted()));

// 一鍵切換成英文
byId('langBtn').onclick();

check('★ 一鍵切換為英文並寫入頂層 lang', store.lang === 'en');
check('★★ 語言沒有被寫進 rules', store.rules.lang === undefined);
check('EN 標籤亮起', byId('lblEn').className === 'on' && byId('lblZh').className === '');
check('<html> 的 lang 與 data-lang 皆更新為 en',
  sandbox.document.documentElement.attrs.lang === 'en'
  && sandbox.document.documentElement.attrs['data-lang'] === 'en');

{
  const en = painted();
  const zh = (en.match(/[一-鿿]+/g) || []);
  check('★★ 英文模式下,畫面上一個中文字都沒有', zh.length === 0, zh.join(' / ').slice(0, 200));
  check('★ 沒有查不到的 key', !/\[[a-z]+\.[a-z]/.test(en));
  check('英文的開關名稱畫出來了', en.indexOf('Enable NullTube') >= 0);
  check('英文的分頁列畫出來了', en.indexOf('My rules') >= 0);
  check('使用者自己的資料不會被翻譯', en.indexOf('Amin list') >= 0 && en.indexOf('Handle Only') >= 0);

  const g3 = byId('guide3');
  check('★ 使用說明第三張卡有畫出來', !!g3 && (g3.innerHTML || '').length > 100);
  check('★ 引導至 GitHub Issues 且不含 gmail.com',
    !!g3 && String(g3.innerHTML).indexOf('github.com') >= 0
    && String(g3.innerHTML).indexOf('gmail.com') < 0);
  check('★ 沒有沒代換掉的 {issues}', !!g3 && String(g3.innerHTML).indexOf('{issues}') < 0);
}

// 再按一下切回中文
byId('langBtn').onclick();
check('再按一下即切回繁體中文', store.lang === 'zh-Hant' && byId('lblZh').className === 'on');
check('畫面也跟著變回中文', CJK.test(painted()));
check('★ 換語言不會動到規則',
  store.rules.channels.length === 1 && store.rules.pages.length === 1
  && store.rules.minViewCount === 500);

console.log('\n=== ⑥ 彈出視窗:英文模式下不可以出現中文 ===');

{
  const popupHtml = fs.readFileSync(P('src/popup/popup.html'), 'utf8');
  const pIds = new Set((popupHtml.match(/id="([^"]+)"/g) || []).map(function (m) { return m.slice(4, -1); }));
  const pEls = new Map();
  function pEl(id) {
    if (!pEls.has(id)) pEls.set(id, makeEl(id));
    return pEls.get(id);
  }

  let pStore = { lang: 'en' };
  const answer = {
    ok: true,
    rules: {
      enabled: true, blockLive: true, minViewCount: 500, keywords: ['game'],
      channels: [{ id: 'UCVXOYxfzfniFyOtk0f9gqRA', handle: '@a', name: 'Farm A', addedAt: 1 }],
      pages: [{ name: 'Amin list', origin: 'file', source: 'a.json', channels: [], keywords: [], removed: [] }],
      activePage: 1
    },
    filtered: {
      total: 3, byReason: { channel: 3 }, byChannel: {}, byKeyword: { game: 2 },
      recent: [{ title: 'Some video', channel: 'Farm A', reason: 'keyword' }],
      skippedShared: 1, orphans: 1, viewsUnknown: 9, titleUnknown: 9
    },
    health: {
      total: 10,
      missing: { videoId: 0, title: 0, channelId: 1, channelHandle: 2, channelName: 0, viewCount: 0, channelUnknown: 0 },
      nonVideo: 2, live: 1, upcoming: 1, liveMissed: 0,
      byKind: { richItem: { total: 5, videoId: 0, channelId: 0, channelHandle: 1, viewCount: 0, nonVideo: 1 } },
      skipped: 0, last: []
    },
    stats: { fetch: 2, xhr: 0, initial: 1, items: 10, parseErrors: 0, totalParseMs: 4, ruleUpgrades: 0 },
    compat: {
      fetchWasWrapped: true, fetchTakenOver: false, jsonParsePatched: true, responseJsonPatched: false,
      initialKeys: { ytInitialData: '正常' },
      notes: ['JSON.parse 或 Response.prototype.json 已被改寫(廣告阻擋器常見行為)']
    },
    observe: true,
    items: [{ title: 'A video', kind: 'richItem', videoId: 'abc', channelName: '', channelId: '', viewCountText: '' }],
    samples: {}
  };

  const pSandbox = {
    console: { log: function () {} },
    setTimeout: function () {}, clearTimeout: clearTimeout,
    chrome: {
      runtime: { id: 'x', lastError: null, getManifest: function () { return { version: '0.4.0' }; }, openOptionsPage: function () {} },
      tabs: {
        query: function (q, cb) { cb([{ id: 1 }]); },
        sendMessage: function (id, m, cb) { cb(answer); },
        reload: function () {},
        create: function () {}
      },
      storage: {
        local: {
          get: function (d, cb) {
            const o = {};
            Object.keys(d).forEach(function (k) { o[k] = pStore[k] === undefined ? d[k] : pStore[k]; });
            cb(o);
          },
          set: function (patch, cb) { Object.assign(pStore, patch); if (cb) cb(); }
        },
        onChanged: { addListener: function () {} }
      }
    },
    document: {
      getElementById: function (id) {
        return (pIds.has(id) || dynamicIds.has(id)) ? pEl(id) : null;
      },
      querySelectorAll: function () { return []; },
      createElement: function () { return makeEl(''); },
      documentElement: makeEl('html'),
      body: makeEl(''), execCommand: function () { return true; }
    },
    navigator: { language: 'en-US' }, window: null
  };
  pSandbox.window = pSandbox;
  pSandbox.globalThis = pSandbox;
  vm.createContext(pSandbox);
  vm.runInContext(fs.readFileSync(P('src/core/i18n.js'), 'utf8'), pSandbox);
  vm.runInContext(fs.readFileSync(P('src/core/rules.js'), 'utf8'), pSandbox);

  let pThrew = null;
  try {
    vm.runInContext(fs.readFileSync(P('src/popup/popup.js'), 'utf8'), pSandbox);
  } catch (e) { pThrew = e; }
  check('★ 彈出視窗整支跑完不拋錯', pThrew === null, pThrew && pThrew.message);

  const out = pEl('body').innerHTML;
  check('彈出視窗真的畫出東西了', out.length > 500, out.length + ' 字元');
  {
    const zh = (out.match(/[一-鿿]+/g) || []);
    check('★★ 英文模式下,彈出視窗一個中文字都沒有(含「詳細診斷」裡面)',
      zh.length === 0, zh.join(' / ').slice(0, 200));
  }
  check('★ 沒有查不到的 key', (out.match(/\[[a-z][\w.]*\]/g) || []).length === 0);
  check('EN 標籤亮起', pEl('lblEn').className === 'on');
  check('頂部總開關顯示且處於啟用狀態', pEl('popEnabled').hidden === false && pEl('popEnabled').checked === true);
  check('★ 攔截器產生的中文狀態被換成英文了', out.indexOf('normal') >= 0 && out.indexOf('patched') >= 0);

  const icept = fs.readFileSync(P('src/inject/interceptor.js'), 'utf8');
  const pj = fs.readFileSync(P('src/popup/popup.js'), 'utf8');
  const table = (pj.match(/const FROM_INTERCEPTOR = \{[\s\S]*?\n  \};/) || [''])[0];
  const zhKeys = (table.match(/'([^']*[一-鿿][^']*)'/g) || []).map(function (s) { return s.slice(1, -1); });
  check('對照表裡有東西', zhKeys.length >= 5, zhKeys.length + ' 條');
  const gone = zhKeys.filter(function (s) { return icept.indexOf(s) < 0; });
  check('★★ 對照表裡的每一句在 interceptor.js 裡都還在', gone.length === 0, gone.join(' / '));

  // 一鍵切換語言測試
  pEl('langBtn').onclick();
  check('★ 彈出視窗一鍵切換寫入頂層 lang', pStore.lang === 'zh-Hant');
  check('★★ 沒有寫進 rules', pStore.rules === undefined);
}

console.log('\n=== ⑦ 認不得的語言不可以讓畫面變空白 ===');

{
  check('認不得的語言代碼退回預設', I18n.normLang('de') === I18n.DEFAULT);
  I18n.setLang('de');
  check('setLang 之後也是預設', I18n.lang() === I18n.DEFAULT);
  I18n.setLang('en');
  check('查不到的 key 回 [key]', I18n.t('no.such.key') === '[no.such.key]');
  check('{變數} 換得掉', I18n.t('said.views.set', { n: 500 }).indexOf('500') >= 0);
}

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
