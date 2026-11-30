// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// 相容性測試:模擬 NullTube 與其他擴充功能同時包裝 window.fetch
// 驗證重點:NullTube 不能吃掉 Response 的 body,否則會害到別人


global.window = globalThis;
globalThis.addEventListener = function () {};
globalThis.dispatchEvent = function () { return true; };
globalThis.CustomEvent = class { constructor(t) { this.type = t; } };
globalThis.location = { href: 'https://www.youtube.com/' };
class FakeXHR { open() {} send() {} addEventListener() {} }
globalThis.XMLHttpRequest = FakeXHR;

const PAYLOAD = JSON.stringify({
  contents: { richGridRenderer: { contents: [
    { richItemRenderer: { content: { videoRenderer: {
      videoId: 'aaaaaaaaaaa',
      title: { runs: [{ text: '測試影片' }] },
      ownerText: { runs: [{ text: '測試頻道', navigationEndpoint: { browseEndpoint: { browseId: 'UCtesttesttesttesttest' } } }] },
      viewCountText: { simpleText: '1.2萬次觀看' }
    } } } }
  ] } }
});

// --- 第 0 層:模擬 YouTube 伺服器 ---
globalThis.fetch = async function () {
  return new Response(PAYLOAD, { status: 200, headers: { 'content-type': 'application/json' } });
};

// --- 第 1 層:模擬「返回倒讚」,在 NullTube 之前就裝好了 ---
const fetchNative = globalThis.fetch;
let extAResult = null, extAError = null;
globalThis.fetch = async function () {
  const res = await fetchNative.apply(this, arguments);
  try { extAResult = await res.clone().json(); }
  catch (e) { extAError = e.message; }
  return res;
};

// --- 第 2 層:載入 NullTube ---
require(P('src/core/extract.js'));
require(P('src/inject/interceptor.js'));
const CT = globalThis.__nulltube;

// --- 第 3 層:模擬廣告阻擋器,在 NullTube 之後才裝 ---
const fetchAfterCT = globalThis.fetch;
let extBResult = null, extBError = null;
globalThis.fetch = async function () {
  const res = await fetchAfterCT.apply(this, arguments);
  try { extBResult = await res.clone().json(); }
  catch (e) { extBError = e.message; }
  return res;
};

(async function () {
  const url = 'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false';
  const res = await globalThis.fetch(url, { method: 'POST' });

  const results = [];
  const check = (name, pass, detail) => { results.push({ name, pass, detail }); };

  // YouTube 自己必須還能讀到完整 body
  check('YouTube 拿到的 body 未被消耗', res.bodyUsed === false, 'bodyUsed=' + res.bodyUsed);
  let ytData = null, ytErr = null;
  try { ytData = await res.json(); } catch (e) { ytErr = e.message; }
  check('YouTube 能正常讀取 body', ytData !== null, ytErr || 'OK');

  // 等 NullTube 的背景解析跑完
  await new Promise(r => setTimeout(r, 50));

  check('前面的擴充功能(返回倒讚)仍讀得到', extAResult !== null, extAError || 'OK');
  check('後面的擴充功能(廣告阻擋器)仍讀得到', extBResult !== null, extBError || 'OK');
  check('NullTube 有攔到並解析', CT.state.stats.fetch === 1, 'fetch 次數=' + CT.state.stats.fetch);
  check('NullTube 有抓到影片', CT.state.stats.items === 1, '影片數=' + CT.state.stats.items);
  check('NullTube 解析零失敗', CT.state.stats.parseErrors === 0, '失敗數=' + CT.state.stats.parseErrors);
  check('偵測到安裝前 fetch 已被包裝', CT.state.compat.fetchWasWrapped === true, String(CT.state.compat.fetchWasWrapped));

  CT.state.compat.fetchTakenOver = (globalThis.fetch !== undefined && CT.state.compat.fetchTakenOver);
  check('欄位健康度有累計', CT.state.health.total === 1, '總數=' + CT.state.health.total);
  check('channelId 有抓到', CT.state.health.missing.channelId === 0, '缺=' + CT.state.health.missing.channelId);

  console.log('=== 相容性測試 ===');
  let bad = 0;
  results.forEach(r => { if (!r.pass) bad++; console.log((r.pass ? 'OK  ' : 'FAIL') + '  ' + r.name + '  (' + r.detail + ')'); });
  console.log(bad ? '\n' + bad + ' 項失敗' : '\n全部通過');
  process.exit(bad ? 1 : 0);
})();
