// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// ★ Phase 5 Step 0 —— Shorts 端點偵察的自我驗證
//
// === 為什麼一定要有這支測試 ===
//
// Step 0 要回答的問題是:「滑 Shorts 的時候,有沒有一個**不是 player** 的端點
// 會提前送來頻道/標題/讚數?」而判讀方式是看診斷報告裡「含有頻道 N 份」那一格。
//
// 問題跟讚數普查一模一樣:**偵察程式自己寫壞了,結果也會是 0。**
// 那樣我們會拿一個假的 0 去下「提前擋 Shorts 做不到」的結論,砍掉一條其實可行的路。
//
// 所以這支測試證明的是:**餵它一份含頻道的 reel 回應,它一定要抓到。**
// 有了這個保證,實測拿到的 0 才是真的 0。
//
// 同時守住三條不可以違反的紅線:
//   1. **絕不讀 /youtubei/v1/player 的內容**(2026-08-27 弄壞 uBlock Origin 的地方)
//   2. 不在 Shorts 頁面上時不做內容偵察(不白花成本)
//   3. 偵察是唯讀的,原始回應必須原封不動交還

global.window = globalThis;
globalThis.addEventListener = function () {};
globalThis.dispatchEvent = function () { return true; };
globalThis.CustomEvent = class { constructor(t) { this.type = t; } };
globalThis.location = {
  href: 'https://www.youtube.com/shorts/abcdefghijk',
  pathname: '/shorts/abcdefghijk'
};
class FakeXHR {
  open(method, url) { this.__url = url; this.readyState = 1; }
  send() {}
  addEventListener(type, fn) { (this.__h = this.__h || []).push(fn); }
  /** 測試用:模擬回應到齊 */
  finish(text) {
    this.readyState = 4; this.responseType = ''; this.responseText = text;
    (this.__h || []).forEach(function (f) { f(); });
  }
}
globalThis.XMLHttpRequest = FakeXHR;

// 每個端點回不同內容,才驗得出「哪個端點有料」
// 這一份講的是「別支」影片(videoId 跟網址上的不一樣)= YouTube 提前抓的
const REEL_ITEM = JSON.stringify({
  videoId: 'zzzzzzzzzzz',
  overlay: { reelPlayerOverlayRenderer: {
    reelPlayerHeaderRenderer: {
      channelTitleText: { runs: [{ text: '某頻道',
        navigationEndpoint: { browseEndpoint: { browseId: 'UCVXOYxfzfniFyOtk0f9gqRA' } } }] },
      reelTitleText: { runs: [{ text: '某支 Shorts' }] }
    },
    likeButton: { likeButtonRenderer: { likeCountEntity: { likeCountIfLiked: { content: '1.2萬' } } } }
  } }
});
// 這一份講的就是「當下這支」(videoId 與網址相同)= 播到才抓
const REEL_SAME = JSON.stringify({ videoId: 'abcdefghijk', overlay: { reelPlayerHeaderRenderer: {} } });
const PLAYER = JSON.stringify({ adPlacements: [{ 廣告: 1 }], streamingData: {} });
const BROWSE = JSON.stringify({ contents: {} });

globalThis.fetch = async function (url) {
  const u = String(url);
  const body = u.indexOf('player') !== -1 ? PLAYER
    : (u.indexOf('same=1') !== -1 ? REEL_SAME
      : (u.indexOf('reel/') !== -1 ? REEL_ITEM : BROWSE));
  const r = new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
  Object.defineProperty(r, 'url', { value: u, configurable: true });
  return r;
};

require(P('src/core/extract.js'));
require(P('src/inject/interceptor.js'));

const CT = globalThis.__nulltube;
const B = 'https://www.youtube.com/youtubei/v1/';

(async function () {
  let bad = 0;
  function check(name, pass, detail) {
    if (!pass) bad++;
    console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
  }

  console.log('=== Shorts 端點偵察(Phase 5 Step 0)自我驗證 ===');

  // ① 在 Shorts 頁面上打 reel_item_watch —— ★ 一定要偵察到
  const res1 = await window.fetch(B + 'reel/reel_item_watch?key=x');
  const text1 = await res1.text();

  // ② player —— ★ 絕對不可以讀它的內容
  await window.fetch(B + 'player?key=x');

  // ③ 已經走正常攔截路徑的 sequence,不重複偵察內容
  await window.fetch(B + 'reel/reel_watch_sequence?key=x');

  // ④ XHR 也走得到同一條偵察路徑
  const x = new FakeXHR();
  x.open('POST', B + 'reel/reel_item_watch?key=x&via=xhr');
  window.XMLHttpRequest.prototype.send.call(x);
  x.finish(REEL_ITEM);

  // ⑤ 一份「講的就是當下這支」的回應,用來確認時序比對分得出兩種情況
  await window.fetch(B + 'reel/reel_item_watch?key=x&same=1');

  // clone().text() 是非同步的,等一輪 microtask + timer
  await new Promise(function (r) { setTimeout(r, 20); });

  const pr = CT.state.endpointProbe;

  // --- 端點清單:三個都要被記到名字 ---
  check('記得下有哪些端點被呼叫',
    !!pr.seen['reel/reel_item_watch'] && !!pr.seen['player'] && !!pr.seen['reel/reel_watch_sequence'],
    Object.keys(pr.seen).join('、'));
  check('分得出「在 Shorts 頁面上」被呼叫幾次',
    pr.seen['reel/reel_item_watch'].onShorts === 3,
    '記到 ' + pr.seen['reel/reel_item_watch'].onShorts + ' 次');

  // --- ★ 最重要的一條:證明偵察真的抓得到 ---
  check('★ 餵它含頻道的 reel 回應,一定要抓到頻道',
    pr.hits.channel === 2, '抓到 ' + pr.hits.channel + ' 份(fetch 與 XHR 各一)');
  check('★ 標題也要抓到', pr.hits.title === 2, '抓到 ' + pr.hits.title + ' 份');
  check('★ 讚數也要抓到', pr.hits.like === 2, '抓到 ' + pr.hits.like + ' 份');

  // --- ★ 學習真的被接上了嗎(不能只是「偵察到」而沒學進去)---
  check('★ reel_item_watch 的內容有被拿去學(不是只數了次數)',
    CT.state.shorts.seen === 3, '解析了 ' + CT.state.shorts.seen + ' 支');
  check('★ 學到頻道(UC ID 與 @handle 都有)',
    CT.state.shorts.learned === 2 && CT.state.shorts.noChannel === 1,
    '認出 ' + CT.state.shorts.learned + ' 支,認不出 ' + CT.state.shorts.noChannel + ' 支');
  check('★ 學到的東西進得了索引(右鍵封鎖才查得到這支 Shorts 的頻道)',
    CT.state.channelIndex.has('zzzzzzzzzzz'), '索引 ' + CT.state.channelIndex.size + ' 筆');
  check('★ 讚數學得到(Shorts 讚數門檻的前提)',
    CT.state.shorts.withLike === 2, '抓到 ' + CT.state.shorts.withLike + ' 支');

  // --- ★ 決定 Phase 5 設計的那一題:分得出「提前抓」與「播到才抓」---
  check('★ 回的不是當下這支 → 算成「提前」(①fetch ②XHR 兩份)',
    pr.timing.ahead === 2, '算到 ' + pr.timing.ahead + ' 份');
  check('★ 回的就是當下這支 → 算成「同一支」,不可以誤報成提前',
    pr.timing.same === 1, '算到 ' + pr.timing.same + ' 份');
  check('比對明細留得下來,實測時才複核得了',
    pr.timing.pairs.length === 3, pr.timing.pairs.join(' | '));

  // --- ★ 紅線:player 的內容一個位元都不可以讀 ---
  check('★ 只讀了 reel 的三份,player 與 sequence 都沒被讀內容',
    pr.bodies === 3, '讀了 ' + pr.bodies + ' 份');
  const sawAd = pr.samples.some(function (s) { return s.indexOf('adPlacements') !== -1; });
  check('★ 樣本裡絕不可以出現 player 的內容(adPlacements)', !sawAd);
  const sawPlayerSrc = pr.samples.some(function (s) { return s.indexOf(':player') !== -1; });
  check('★ 樣本來源絕不可以是 player', !sawPlayerSrc);

  // --- 唯讀:原始回應必須原封不動 ---
  check('★ 偵察是唯讀的,原始回應內容沒被動過', text1 === REEL_ITEM);
  check('★ 原始回應的 url 沒被弄丟(重建 Response 的老毛病)',
    res1.url === B + 'reel/reel_item_watch?key=x', res1.url);

  // --- 不在 Shorts 頁面就不偵察內容 ---
  const beforeBodies = pr.bodies;
  globalThis.location.pathname = '/';
  globalThis.location.href = 'https://www.youtube.com/';
  await window.fetch(B + 'reel/reel_item_watch?key=x&off=1');
  await new Promise(function (r) { setTimeout(r, 20); });
  check('不在 Shorts 頁面時不讀內容(不白花成本)',
    pr.bodies === beforeBodies, '變成 ' + pr.bodies + ' 份');
  check('但端點次數還是照記', pr.seen['reel/reel_item_watch'].total === 4,
    '記到 ' + pr.seen['reel/reel_item_watch'].total + ' 次');

  // --- 報告要印得出結論 ---
  const rep = CT.report();
  check('診斷報告裡有「Shorts 端點偵察」這一段', rep.indexOf('[Shorts 端點偵察]') !== -1);
  check('報告列得出端點清單', rep.indexOf('reel/reel_item_watch') !== -1);
  check('★ 報告裡絕不可以出現 player 的內容', rep.indexOf('adPlacements') === -1);

  console.log('');
  console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
  process.exit(bad ? 1 : 0);
})();
