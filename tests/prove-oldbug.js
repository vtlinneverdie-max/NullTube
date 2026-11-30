// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// 證明用:對「舊版攔截器」跑同一個廣告阻擋測試,看是否真的會弄壞廣告阻擋
const TARGET = process.argv[2] || require('path').join(__dirname, '..', 'src/inject/interceptor.js');
global.window = globalThis;
globalThis.addEventListener = function () {};
globalThis.dispatchEvent = function () { return true; };
globalThis.CustomEvent = class { constructor(t) { this.type = t; } };
globalThis.location = { href: 'https://www.youtube.com/' };
class FakeXHR { open() {} send() {} addEventListener() {} }
globalThis.XMLHttpRequest = FakeXHR;
globalThis.fetch = async function () { return new Response('{}', { status: 200 }); };


const ran = {};
function installAdblock(key) {
  let v;
  const d = Object.getOwnPropertyDescriptor(window, key);
  const prevSet = d && d.set, prevGet = d && d.get;
  Object.defineProperty(window, key, {
    configurable: true, enumerable: true,
    get() { return prevGet ? prevGet.call(this) : v; },
    set(val) { ran[key] = true; if (val && val.adPlacements) delete val.adPlacements; if (prevSet) prevSet.call(this, val); else v = val; }
  });
}

// 廣告阻擋器先裝(真實情況通常如此)
['ytInitialData', 'ytInitialPlayerResponse'].forEach(installAdblock);

require(P('src/core/extract.js'));
require(TARGET);

window.ytInitialPlayerResponse = { adPlacements: [{ 廣告: 1 }], videoDetails: {} };

setTimeout(() => {
  const adblockRan = ran.ytInitialPlayerResponse === true;
  const adsRemoved = window.ytInitialPlayerResponse.adPlacements === undefined;
  console.log('檔案:' + TARGET.split(/[\/]/).pop());
  console.log('  廣告阻擋器有沒有被呼叫到:' + (adblockRan ? '有' : '沒有 ← 被 NullTube 蓋掉了'));
  console.log('  廣告資料有沒有被移除    :' + (adsRemoved ? '有(廣告被擋)' : '沒有 ← 廣告會出現'));
  process.exit(0);
}, 30);
