// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// uBlock Origin 真實機制相容性測試
//
// 依照 uBO 2026.805.73.0 的實際原始碼建模,不是憑印象猜的:
//   js/resources/scriptlets.js
//     trustedReplaceXhrResponse  → self.XMLHttpRequest = class extends self.XMLHttpRequest
//                                   { open(){} get response(){} get responseText(){} }
//     replaceFetchResponseFn      → self.fetch = new Proxy(self.fetch, { apply })
//
// uBO 對 www.youtube.com 的實際規則:
//   www.youtube.com##+js(trusted-replace-xhr-response, /"adPlacements.*?.../)
//   www.youtube.com##+js(trusted-replace-fetch-response, '"adPlacements"', '"no_ads"', player?)
//
// 用法:node ubo-test.js <攔截器路徑> <ubo-first|ct-first>


const TARGET = process.argv[2] || require('path').join(__dirname, '..', 'src/inject/interceptor.js');
const ORDER = process.argv[3] || 'ct-first';

const PAYLOAD = JSON.stringify({
  adPlacements: [{ 廣告: 1 }],
  contents: { richGridRenderer: { contents: [
    { richItemRenderer: { content: { videoRenderer: {
      videoId: 'aaaaaaaaaaa', title: { runs: [{ text: '影片' }] }
    } } } }
  ] } }
});

global.window = globalThis;
globalThis.addEventListener = function () {};
globalThis.dispatchEvent = function () { return true; };
globalThis.CustomEvent = class { constructor(t) { this.type = t; } };
globalThis.location = { href: 'https://www.youtube.com/watch?v=x' };

// --- 模擬瀏覽器原生 XMLHttpRequest ---
class BaseXHR extends EventTarget {
  constructor() { super(); this.readyState = 0; this.responseType = ''; this._text = ''; this.status = 0; }
  open(method, url) { this._url = url; this.readyState = 1; }
  send() {
    this._text = PAYLOAD; this.status = 200; this.readyState = 4;
    setTimeout(() => { this.dispatchEvent(new Event('load')); }, 0);
  }
  get responseText() { return this._text; }
  get response() { return this.responseType === 'json' ? JSON.parse(this._text) : this._text; }
}
globalThis.XMLHttpRequest = BaseXHR;
globalThis.fetch = async function (url) {
  const r = new Response(PAYLOAD, { status: 200, headers: { 'content-type': 'application/json' } });
  // 真實瀏覽器的 Response 會帶 url,這裡補上才能檢驗有沒有被弄丟
  Object.defineProperty(r, 'url', { value: String(url), configurable: true });
  return r;
};

// --- 模擬 uBO 的兩個 scriptlet ---
function installUbo() {
  // trusted-replace-xhr-response
  const Base = globalThis.XMLHttpRequest;
  const tracked = new WeakMap();
  globalThis.XMLHttpRequest = class extends Base {
    open(method, url, ...a) { tracked.set(this, { url }); return super.open(method, url, ...a); }
    get responseText() {
      const inner = super.responseText;
      if (!tracked.has(this) || typeof inner !== 'string') return inner;
      return inner.replace(/"adPlacements"/g, '"no_ads"');
    }
    get response() {
      const inner = super.response;
      if (!tracked.has(this) || typeof inner !== 'string') return inner;
      return inner.replace(/"adPlacements"/g, '"no_ads"');
    }
  };
  // trusted-replace-fetch-response
  globalThis.fetch = new Proxy(globalThis.fetch, {
    apply: function (target, thisArg, args) {
      return Reflect.apply(target, thisArg, args).then(function (before) {
        return before.clone().text().then(function (textBefore) {
          const textAfter = textBefore.replace(/"adPlacements"/g, '"no_ads"');
          if (textAfter === textBefore) return before;
          const after = new Response(textAfter, { status: before.status, headers: before.headers });
          Object.defineProperties(after, { url: { value: before.url }, ok: { value: before.ok } });
          return after;
        });
      });
    }
  });
}

function loadNullTube() {
  require(P('src/core/extract.js'));
  require(TARGET);
}

if (ORDER === 'ubo-first') { installUbo(); loadNullTube(); }
else { loadNullTube(); installUbo(); }

// --- 模擬 YouTube 自己發請求 ---
(async function () {
  const results = [];
  const check = (n, p, d) => results.push({ n, p, d });

  // XHR 路徑(uBO 的 xhr 規則對 www.youtube.com 全站生效)
  const x = new XMLHttpRequest();
  x.open('POST', 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false');
  await new Promise(function (resolve) {
    x.addEventListener('load', function () { setTimeout(resolve, 5); });
    x.send();
  });
  const xhrText = x.responseText;
  check('XHR:uBO 的廣告替換仍生效',
    xhrText.indexOf('"adPlacements"') === -1, xhrText.indexOf('"adPlacements"') === -1 ? '已替換' : '★ adPlacements 還在,廣告會出現');
  check('XHR:替換成 no_ads', xhrText.indexOf('"no_ads"') !== -1, xhrText.indexOf('"no_ads"') !== -1 ? 'OK' : '沒有 no_ads');

  // fetch 路徑
  const res = await globalThis.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', { method: 'POST' });
  const fetchText = await res.text();
  check('fetch:uBO 的廣告替換仍生效',
    fetchText.indexOf('"adPlacements"') === -1, fetchText.indexOf('"adPlacements"') === -1 ? '已替換' : '★ adPlacements 還在,廣告會出現');
  check('fetch:res.url 未遺失', res.url !== '', res.url || '(空字串)');

  console.log('=== uBO 相容性測試 | ' + TARGET.split(/[\/]/).pop() + ' | 順序:' + (ORDER === 'ubo-first' ? 'uBO 先載入' : 'NullTube 先載入') + ' ===');
  let bad = 0;
  results.forEach(r => { if (!r.p) bad++; console.log((r.p ? 'OK  ' : 'FAIL') + '  ' + r.n + '  (' + r.d + ')'); });
  console.log(bad ? '→ ' + bad + ' 項失敗\n' : '→ 全部通過\n');
  process.exit(bad ? 1 : 0);
})();
