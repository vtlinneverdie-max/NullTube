// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// 廣告阻擋衝突測試
// 模擬廣告阻擋器在 ytInitialData / ytInitialPlayerResponse 上裝攔截器移除 adPlacements,
// 驗證 NullTube 載入後「絕對不能」讓它失效。
//
// 用法:node adblock-test.js before   (廣告阻擋器先裝,NullTube 後裝)
//       node adblock-test.js after    (NullTube 先裝,廣告阻擋器後裝)


const ORDER = process.argv[2] || 'before';

global.window = globalThis;
globalThis.addEventListener = function () {};
globalThis.dispatchEvent = function () { return true; };
globalThis.CustomEvent = class { constructor(t) { this.type = t; } };
globalThis.location = { href: 'https://www.youtube.com/' };
class FakeXHR { open() {} send() {} addEventListener() {} }
globalThis.XMLHttpRequest = FakeXHR;
globalThis.fetch = async function () { return new Response('{}', { status: 200 }); };

const adblock = { ranOn: {} };

/** 模擬廣告阻擋器:在指定的全域變數上攔截,把 adPlacements 拿掉 */
function installAdblock(key) {
  let v;
  const d = Object.getOwnPropertyDescriptor(window, key);
  const prevSet = d && d.set, prevGet = d && d.get;
  Object.defineProperty(window, key, {
    configurable: true, enumerable: true,
    get: function () { return prevGet ? prevGet.call(this) : v; },
    set: function (val) {
      adblock.ranOn[key] = true;
      if (val && val.adPlacements) delete val.adPlacements;   // 拔掉廣告
      if (prevSet) prevSet.call(this, val); else v = val;
    }
  });
}

const KEYS = ['ytInitialData', 'ytInitialPlayerResponse'];

function loadNullTube() {
  require(P('src/core/extract.js'));
  require(P('src/inject/interceptor.js'));
}

if (ORDER === 'before') { KEYS.forEach(installAdblock); loadNullTube(); }
else { loadNullTube(); KEYS.forEach(installAdblock); }

const CT = globalThis.__nulltube;

// --- YouTube 開始寫入初始資料 ---
window.ytInitialData = {
  adPlacements: [{ 廣告: 1 }],
  contents: { richGridRenderer: { contents: [
    { richItemRenderer: { content: { videoRenderer: {
      videoId: 'aaaaaaaaaaa', title: { runs: [{ text: '影片' }] }
    } } } }
  ] } }
};
window.ytInitialPlayerResponse = { adPlacements: [{ 廣告: 2 }], videoDetails: { videoId: 'zzz' } };

setTimeout(function () {
  const results = [];
  const check = (n, p, d) => results.push({ n, p, d });

  check('廣告阻擋器在 ytInitialData 上仍有作用',
    adblock.ranOn.ytInitialData === true, String(!!adblock.ranOn.ytInitialData));
  check('ytInitialData 的 adPlacements 已被移除',
    window.ytInitialData.adPlacements === undefined, String(window.ytInitialData.adPlacements));
  check('廣告阻擋器在 ytInitialPlayerResponse 上仍有作用',
    adblock.ranOn.ytInitialPlayerResponse === true, String(!!adblock.ranOn.ytInitialPlayerResponse));
  check('ytInitialPlayerResponse 的 adPlacements 已被移除',
    window.ytInitialPlayerResponse.adPlacements === undefined, String(window.ytInitialPlayerResponse.adPlacements));
  check('NullTube 沒有掛鉤 ytInitialPlayerResponse',
    !('ytInitialPlayerResponse' in CT.state.compat.initialKeys),
    Object.keys(CT.state.compat.initialKeys).join(',') || '(無)');
  check('NullTube 不攔 /youtubei/v1/player 端點',
    CT.state.stats.fetch === 0, 'fetch=' + CT.state.stats.fetch);

  // NullTube 自己的功能還在不在?(先裝的情況下會被廣告阻擋器接手,這是可接受的)
  if (ORDER === 'before') {
    check('NullTube 仍看得到 ytInitialData(串接成功)',
      CT.state.stats.initial === 1, 'initial=' + CT.state.stats.initial);
  }

  console.log('=== 廣告阻擋衝突測試(順序:' + (ORDER === 'before' ? '廣告阻擋器先裝' : 'NullTube 先裝') + ') ===');
  let bad = 0;
  results.forEach(r => { if (!r.p) bad++; console.log((r.p ? 'OK  ' : 'FAIL') + '  ' + r.n + '  (' + r.d + ')'); });
  console.log(bad ? bad + ' 項失敗\n' : '全部通過\n');
  process.exit(bad ? 1 : 0);
}, 30);
