// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// Phase 3 第二項 —— 觀看數門檻開關
//
// === 這支測試在守什麼 ===
//
// 門檻是**唯一一個「一個數字就能擋掉整頁」的東西**,所以誤殺防護比擋得到更重要。
// 守四件事:
//   1. 門檻本身要準:低於就擋、等於不擋(邊界不可含糊)
//   2. ★ 沒有觀看數的卡片(播放清單、合輯、頻道、貼文)**絕不可以**被擋
//      —— 那是「一次擋掉整批」等級的誤殺
//   3. ★ 抓不到觀看數就放行,絕不猜
//   4. 壞掉的門檻值(NaN / 負數 / 字串 / Infinity)一律當成「沒開」,
//      不可以讓它進到比較式裡

global.window = {};
require(P('src/core/extract.js'));
require(P('src/core/rules.js'));
const Core = global.window.NullTubeCore;
const Rules = global.window.NullTubeRules;

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

/** 直接組一個 normalize() 格式的項目,專心測規則,不繞經萃取 */
function item(over) {
  return Object.assign({
    kind: 'videoRenderer', itemType: 'video', videoId: 'aaaaaaaaaaa',
    title: '影片', channelName: '某頻道', channelId: null, channelHandle: null,
    viewCount: 1000, liveState: null
  }, over);
}

// ---------------------------------------------------------------
console.log('=== 門檻本身 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, minViewCount: 500, channels: [] });

check('門檻開著時 active() 要是 true(否則攔截器根本不會進修改路徑)',
  Rules.active() === true);
check('viewThreshold() 回得出門檻', Rules.viewThreshold() === 500);

check('觀看數 81 < 500 → 擋',
  (Rules.match(item({ viewCount: 81 })) || {}).reason === 'views');
check('觀看數 499 → 擋',
  (Rules.match(item({ viewCount: 499 })) || {}).reason === 'views');
check('★ 觀看數剛好等於 500 → 不擋(門檻是「低於」才擋)',
  Rules.match(item({ viewCount: 500 })) === null);
check('觀看數 501 → 不擋',
  Rules.match(item({ viewCount: 501 })) === null);
check('觀看數 0 → 擋',
  (Rules.match(item({ viewCount: 0 })) || {}).reason === 'views');
check('Shorts 也套用門檻',
  (Rules.match(item({ itemType: 'shorts', viewCount: 3 })) || {}).reason === 'views');

// ---------------------------------------------------------------
console.log('');
console.log('=== ★ 誤殺防護(這一段比擋得到更重要)===');
// ---------------------------------------------------------------

// 播放清單/合輯本來就沒有觀看數。如果門檻不看 itemType,
// 這些卡片會因為 viewCount 是 null 或 0 而被整批擋掉 —— 使用者會看到整區消失。
check('★ 播放清單卡片不可被擋(沒有觀看數)',
  Rules.match(item({ itemType: 'playlist', viewCount: null })) === null);
check('★ 合輯卡片就算帶了小數字也不可被擋',
  Rules.match(item({ itemType: 'playlist', viewCount: 3 })) === null);
check('★ 頻道卡片不可被擋',
  Rules.match(item({ itemType: 'channel', viewCount: null })) === null);
check('★ 貼文卡片不可被擋',
  Rules.match(item({ itemType: 'post', viewCount: null })) === null);

// 抓不到觀看數就放行 —— 寧可漏擋不可誤殺。
// 漏了幾支由攔截器的 viewsUnknown 稽核指標盯著,不會默默發生。
check('★ viewCount 是 null → 放行',
  Rules.match(item({ viewCount: null })) === null);
check('★ viewCount 是 undefined → 放行',
  Rules.match(item({ viewCount: undefined })) === null);
check('★ viewCount 是 NaN → 放行(絕不可以拿 NaN 去比大小)',
  Rules.match(item({ viewCount: NaN })) === null);

// ---------------------------------------------------------------
console.log('');
console.log('=== 壞掉的門檻值一律當成「沒開」===');
// ---------------------------------------------------------------

const BAD_THRESHOLDS = [
  ['負數', -100], ['0', 0], ['字串', '500'], ['NaN', NaN],
  ['Infinity', Infinity], ['null', null], ['布林', true], ['物件', {}]
];
BAD_THRESHOLDS.forEach(function (pair) {
  Rules.set({ enabled: true, minViewCount: pair[1], channels: [] });
  const off = Rules.viewThreshold() === null
    && Rules.active() === false
    && Rules.match(item({ viewCount: 1 })) === null;
  check('門檻是「' + pair[0] + '」→ 當成沒開,一支都不擋', off,
    '得到 ' + JSON.stringify(Rules.viewThreshold()));
});

// 小數要無條件捨去成整數,不可以留著小數去比大小
Rules.set({ enabled: true, minViewCount: 500.9, channels: [] });
check('小數門檻捨去成整數', Rules.viewThreshold() === 500, '得到 ' + Rules.viewThreshold());

// ---------------------------------------------------------------
console.log('');
console.log('=== 與其他規則的互動 ===');
// ---------------------------------------------------------------

const BAD_ID = 'UCbadbadbadbadbadbadbadb';   // UC + 剛好 22 字元,少一碼規則就會被丟掉

// 同一張卡片兩個條件都中時,理由要是「頻道黑名單」——
// 「這個頻道被你封鎖了」比「觀看數不夠」更貼近使用者對「為什麼不見了」的認知。
Rules.set({
  enabled: true, minViewCount: 500,
  channels: [{ id: BAD_ID, name: '爛頻道' }]
});
check('頻道黑名單與觀看數同時命中 → 理由是 channel',
  (Rules.match(item({ channelId: BAD_ID, viewCount: 3 })) || {}).reason === 'channel');

// 直播是整類開關,不該被觀看數門檻影響:
// 直播顯示的是「N 人正在觀看」的瞬間值,跟累計觀看數不可比。
Rules.set({ enabled: true, blockLive: true, minViewCount: 500, channels: [] });
check('直播與觀看數同時命中 → 理由是 live',
  (Rules.match(item({ liveState: 'live', viewCount: 3 })) || {}).reason === 'live');

// 總開關關掉時,門檻也必須一起失效
Rules.set({ enabled: false, minViewCount: 500, channels: [] });
check('總開關關掉 → 門檻不生效', Rules.match(item({ viewCount: 1 })) === null);
check('總開關關掉 → viewThreshold() 回 null', Rules.viewThreshold() === null);
check('總開關關掉 → active() 是 false', Rules.active() === false);

// 門檻沒開、也沒有別的規則時,攔截器要維持零副作用
Rules.set({ enabled: true, channels: [] });
check('什麼都沒開 → active() 是 false(零副作用)', Rules.active() === false);

// ---------------------------------------------------------------
console.log('');
console.log('=== 開關按下的當下,畫面上已經畫好的卡片也要清掉 ===');
// ---------------------------------------------------------------
//
// 攔截器的 channelIndex 存的是**精簡過**的資料,不是完整的 normalize() 輸出。
// bridge.js 的 sweepBlocked 靠它決定「畫面上哪幾張要移除」。
// 少存 itemType 或 viewCount 的話,Rules.match() 對這份精簡資料永遠回 null ——
// 使用者按下開關會看到畫面**完全沒變化**,以為門檻壞了。
// 這裡就是照抄 indexChannel 存進去的欄位,驗它仍然判斷得出來。

Rules.set({ enabled: true, minViewCount: 500, channels: [] });

/** 完全照 interceptor.js 的 indexChannel() 存進去的形狀 */
function indexed(over) {
  return Object.assign({
    channelId: null, channelHandle: null, liveState: null,
    channelName: '某頻道', title: '影片',
    itemType: 'video', viewCount: 1000
  }, over);
}

check('★ 索引裡的精簡資料也要判斷得出「觀看數不足」',
  (Rules.match(indexed({ viewCount: 81 })) || {}).reason === 'views');
check('索引裡的正常影片不會被誤清',
  Rules.match(indexed({ viewCount: 9000 })) === null);
check('★ 索引裡的播放清單不會被誤清',
  Rules.match(indexed({ itemType: 'playlist', viewCount: 3 })) === null);

// ---------------------------------------------------------------
console.log('');
console.log('=== 零殘留:被擋掉的卡片要整個消失,不留空殼 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, minViewCount: 500, channels: [] });

const data = { contents: { richGridRenderer: { contents: [
  { richItemRenderer: { content: { videoRenderer: {
    videoId: 'aaaaaaaaaaa', title: { runs: [{ text: '冷門片' }] },
    viewCountText: { simpleText: '81 次觀看' }
  } } } },
  { richItemRenderer: { content: { videoRenderer: {
    videoId: 'bbbbbbbbbbb', title: { runs: [{ text: '正常片' }] },
    viewCountText: { simpleText: '1.2萬次觀看' }
  } } } }
] } } };

// 這個 callback 要跟攔截器裡的那個一模一樣 —— 尤其是 `it.blockedBy = hit`,
// 少了它,統計就分不出「因為什麼被擋」,報告上的「依原因」會全部算成頻道。
const res = Core.filterOut(data, function (it) {
  const hit = Rules.match(it);
  if (!hit) return false;
  it.blockedBy = hit;
  return true;
});
const left = data.contents.richGridRenderer.contents;

check('低觀看數的那支被移除', res.removed.length === 1, '移除 ' + res.removed.length + ' 支');
check('正常的那支留著', left.length === 1);
check('★ 陣列不留洞(沒有 undefined 空位)',
  left.every(function (x) { return x && x.richItemRenderer; }));
check('留下來的是正常那支',
  left[0].richItemRenderer.content.videoRenderer.videoId === 'bbbbbbbbbbb');
check('移除理由是 views',
  res.removed[0].blockedBy && res.removed[0].blockedBy.reason === 'views');

// 門檻關掉時,資料一個位元都不可以被碰到
Rules.set({ enabled: true, channels: [] });
const clean = { contents: { richGridRenderer: { contents: [
  { richItemRenderer: { content: { videoRenderer: {
    videoId: 'aaaaaaaaaaa', title: { runs: [{ text: '冷門片' }] },
    viewCountText: { simpleText: '1 次觀看' }
  } } } }
] } } };
const before = JSON.stringify(clean);
Core.filterOut(clean, function (it) { return !!Rules.match(it); });
check('★ 門檻關掉時資料完全沒被改到', JSON.stringify(clean) === before);

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
