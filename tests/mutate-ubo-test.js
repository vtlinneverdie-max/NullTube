// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// Phase 2 — 「過濾開啟」狀態下的 uBlock Origin 相容性測試
//
// 為什麼要單獨一支:
//   tests/ubo-test.js 測的是 Phase 1 的純觀察模式(只讀 clone,不改任何東西)。
//   Phase 2 開始,NullTube 會**重建 Response** —— 這是完全不同的風險等級,
//   也正是 2026-08-27 那次「YouTube 廣告全部回來」事故的同一塊地盤。
//
// 這支測試同時驗證三件事:
//   1. uBO 對 /player 的廣告替換必須完好無損(NullTube 根本不該碰那個端點)
//   2. NullTube 重建 /browse 的回應之後,res.url / ok / type 不可遺失
//      (uBO 自己重建時也特地補這幾個欄位,弄丟會害到下游)
//   3. 過濾真的有生效,而且結果仍然是合法的 JSON
//
// 用法:node mutate-ubo-test.js <ubo-first|ct-first>

const ORDER = process.argv[2] || 'ct-first';

const BAD_ID = 'UCbadbadbadbadbadbadbadb';
const GOOD_ID = 'UCgoodgoodgoodgoodgood12';

/** /player 的回應:uBO 的地盤,裡面有廣告,沒有影片清單 */
const PLAYER_PAYLOAD = JSON.stringify({
  adPlacements: [{ 廣告: 1 }],
  videoDetails: { videoId: 'aaaaaaaaaaa' }
});

/** /browse 的回應:NullTube 的地盤,一支該擋、一支不該擋 */
function browsePayload() {
  const card = (videoId, channelId, title) => ({ richItemRenderer: { content: { videoRenderer: {
    videoId: videoId,
    title: { runs: [{ text: title }] },
    ownerText: { runs: [{ text: title, navigationEndpoint: { browseEndpoint: { browseId: channelId } } }] }
  } } } });
  return JSON.stringify({
    adPlacements: [{ 廣告: 1 }],   // 故意也放廣告,確認 uBO 在這個端點照樣能替換
    contents: { richGridRenderer: { contents: [
      card('aaaaaaaaaaa', GOOD_ID, '好影片'),
      card('bbbbbbbbbbb', BAD_ID, '爛影片')
    ] } }
  });
}

global.window = globalThis;
globalThis.addEventListener = function () {};
globalThis.dispatchEvent = function () { return true; };
globalThis.CustomEvent = class { constructor(t) { this.type = t; } };
globalThis.location = { href: 'https://www.youtube.com/' };

// 攔截器啟動時會檢查 XHR 有沒有被別人包過,所以環境裡一定要有這個類別。
// 這支測試只走 fetch 路徑,所以給一個最小的殼就夠了。
globalThis.XMLHttpRequest = class {
  open() {}
  send() {}
  addEventListener() {}
};

function payloadFor(url) {
  return String(url).indexOf('/browse') !== -1 ? browsePayload() : PLAYER_PAYLOAD;
}

globalThis.fetch = async function (url) {
  const r = new Response(payloadFor(url), {
    status: 200, headers: { 'content-type': 'application/json' }
  });
  // 真實瀏覽器的 Response 會帶 url / type,這裡補上才檢驗得出有沒有被弄丟
  Object.defineProperty(r, 'url', { value: String(url), configurable: true });
  Object.defineProperty(r, 'type', { value: 'basic', configurable: true });
  return r;
};

// --- 模擬 uBO 的 trusted-replace-fetch-response ---
function installUbo() {
  globalThis.fetch = new Proxy(globalThis.fetch, {
    apply: function (target, thisArg, args) {
      return Reflect.apply(target, thisArg, args).then(function (before) {
        return before.clone().text().then(function (textBefore) {
          const textAfter = textBefore.replace(/"adPlacements"/g, '"no_ads"');
          if (textAfter === textBefore) return before;
          const after = new Response(textAfter, { status: before.status, headers: before.headers });
          Object.defineProperties(after, {
            url: { value: before.url }, ok: { value: before.ok },
            redirected: { value: before.redirected }, type: { value: before.type }
          });
          return after;
        });
      });
    }
  });
}

function loadNullTube() {
  require(P('src/core/extract.js'));
  require(P('src/core/rules.js'));
  require(P('src/inject/interceptor.js'));
  // 打開過濾:實際執行時是由 bridge.js 從 chrome.storage 推規則進來的,
  // 離線測試直接設定,效果一樣。
  globalThis.NullTubeRules.set({ enabled: true, channels: [{ id: BAD_ID, name: '爛頻道' }] });
  globalThis.__nulltube.state.mutate = true;
}

if (ORDER === 'ubo-first') { installUbo(); loadNullTube(); }
else { loadNullTube(); installUbo(); }

(async function () {
  const results = [];
  const check = (n, p, d) => results.push({ n, p, d });

  // --- /player:uBO 的地盤,NullTube 完全不該插手 ---
  const pRes = await globalThis.fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', { method: 'POST' });
  const pText = await pRes.text();
  check('player:uBO 的廣告替換仍生效',
    pText.indexOf('"adPlacements"') === -1,
    pText.indexOf('"adPlacements"') === -1 ? '已替換成 no_ads' : '★ adPlacements 還在,廣告會出現');
  check('player:res.url 未遺失', pRes.url !== '', pRes.url || '(空字串)');

  // --- /browse:NullTube 的地盤,這次真的會改資料 ---
  const bRes = await globalThis.fetch('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', { method: 'POST' });
  const bText = await bRes.text();

  check('browse:uBO 的廣告替換仍生效(NullTube 重建後不可蓋掉)',
    bText.indexOf('"adPlacements"') === -1,
    bText.indexOf('"adPlacements"') === -1 ? '已替換成 no_ads' : '★ adPlacements 還在');

  check('browse:res.url 未遺失(重建 Response 最容易掉的欄位)',
    bRes.url === 'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false',
    bRes.url || '(空字串)');
  check('browse:res.ok 保留', bRes.ok === true, String(bRes.ok));
  check('browse:res.type 保留', bRes.type === 'basic', String(bRes.type));

  let data = null, parseOk = true;
  try { data = JSON.parse(bText); } catch (e) { parseOk = false; }
  check('browse:過濾後仍是合法 JSON', parseOk);

  if (parseOk) {
    const left = (((data.contents || {}).richGridRenderer || {}).contents) || [];
    const ids = left.map(function (x) {
      return x && x.richItemRenderer && x.richItemRenderer.content
        && x.richItemRenderer.content.videoRenderer
        ? x.richItemRenderer.content.videoRenderer.videoId : '(空殼)';
    });
    check('browse:黑名單頻道的影片被移除', ids.indexOf('bbbbbbbbbbb') === -1, ids.join(','));
    check('browse:沒被封鎖的影片還在', ids.indexOf('aaaaaaaaaaa') !== -1, ids.join(','));
    check('browse:沒有留下空殼', ids.indexOf('(空殼)') === -1, ids.join(','));
  }

  console.log('=== Phase 2 過濾模式 × uBO 相容性 | 順序:'
    + (ORDER === 'ubo-first' ? 'uBO 先載入' : 'NullTube 先載入') + ' ===');
  let bad = 0;
  results.forEach(r => { if (!r.p) bad++; console.log((r.p ? 'OK  ' : 'FAIL') + '  ' + r.n + '  (' + r.d + ')'); });
  console.log(bad ? '→ ' + bad + ' 項失敗\n' : '→ 全部通過\n');
  process.exit(bad ? 1 : 0);
})();
