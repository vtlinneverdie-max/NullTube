// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// Phase 3 第一項 — 直播偵測與「整類直播開關」
//
// 這支測試守三件事:
//   1. 直播/首播認得出來,而且**認的是結構性的列舉值,不是畫面上的文字**
//      (文字會隨介面語言變,列舉值不會)
//   2. 一般影片、已結束的重播**絕不能**被誤判成直播(寧可漏擋不可誤殺)
//   3. 開關打開後,移除仍然符合「零殘留」——
//      陣列不留洞、外殼整個消失、整區空掉時連區塊一起消失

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

const LIVE_ID = 'UClivelivelivelivelive12';   // UC + 剛好 22 字元,少一個字元規則就會被丟掉

// ---------------------------------------------------------------
console.log('=== 直播偵測(結構性標記)===');
// ---------------------------------------------------------------

// 舊版 videoRenderer:角標在 badges 裡
check('舊版 BADGE_STYLE_TYPE_LIVE_NOW',
  Core.findLiveState({
    videoId: 'a', badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }]
  }) === 'live');

// 舊版:縮圖疊加層的時間狀態
check('舊版 thumbnailOverlayTimeStatusRenderer.style = LIVE',
  Core.findLiveState({
    videoId: 'a', thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'LIVE' } }]
  }) === 'live');

// 新版 lockupViewModel:角標埋在縮圖底下好幾層。
// 通用 scan() 的 SKIP_KEYS 會跳過縮圖子樹,所以直播偵測用自己的走訪 ——
// 這個案例就是守著「不要哪天有人把它改回去用 scan()」。
check('新版 THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE(埋在縮圖疊加層裡)',
  Core.findLiveState({
    contentId: 'a',
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailOverlayBadgeViewModel: {
      thumbnailBadges: [{ thumbnailBadgeViewModel: {
        badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE', text: '直播'
      } }]
    } }] } }
  }) === 'live');

check('平放的 isLiveNow', Core.findLiveState({ videoId: 'a', isLiveNow: true }) === 'live');

// --- 即將開始 / 首播 ---
check('upcomingEventData → upcoming',
  Core.findLiveState({ videoId: 'a', upcomingEventData: { startTime: '1' } }) === 'upcoming');
check('UPCOMING 角標 → upcoming',
  Core.findLiveState({
    videoId: 'a', thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'UPCOMING' } }]
  }) === 'upcoming');
check('同時有直播與即將開始時,直播優先',
  Core.findLiveState({
    videoId: 'a',
    thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'UPCOMING' } }],
    badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }]
  }) === 'live');

// ---------------------------------------------------------------
console.log('');
console.log('=== 絕不可誤判(寧可漏擋不可誤殺)===');
// ---------------------------------------------------------------

check('一般影片(有時長角標)不是直播',
  Core.findLiveState({
    videoId: 'a', lengthText: { simpleText: '12:34' },
    thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'DEFAULT', text: '12:34' } }]
  }) === null);

// 已結束的直播會變回一般影片:角標換成時長、觀看數變成累計值,
// 本來就該走一般影片的規則,不能因為它「曾經是直播」就擋掉。
check('已結束的重播不是直播',
  Core.findLiveState({
    videoId: 'a', title: { runs: [{ text: '直播回放:三小時特別節目' }] },
    viewCountText: { simpleText: '12萬次觀看' },
    thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'DEFAULT' } }]
  }) === null);

// 這個值長得很像,但意思是「直播離線」,不能中
check('LIVE_STREAM_OFFLINE 不算直播中',
  Core.findLiveState({ videoId: 'a', playabilityStatus: { status: 'LIVE_STREAM_OFFLINE' } }) === null);

check('標題寫「直播」但沒有角標,不算直播(不靠文字判斷)',
  Core.findLiveState({ videoId: 'a', title: { runs: [{ text: '如何做直播 LIVE 教學' }] } }) === null);

// ---------------------------------------------------------------
console.log('');
console.log('=== 規則開關 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, channels: [] });
check('blockLive 預設是關的', Rules.get().blockLive === false);
check('開關關著時直播照樣放行', !Rules.match({ liveState: 'live' }));
check('沒規則又沒開關 → 不啟動修改路徑(維持零副作用)', !Rules.active());

Rules.set({ enabled: true, blockLive: true, channels: [] });
check('只開直播開關就要啟動過濾(0 個頻道也算有規則)', Rules.active());
check('直播被擋', (Rules.match({ liveState: 'live' }) || {}).reason === 'live');
check('首播被擋', (Rules.match({ liveState: 'upcoming' }) || {}).reason === 'live');
check('一般影片放行', !Rules.match({ liveState: null }));
check('直播開關狀態查得到', Rules.liveBlocked() === true);

Rules.set({ enabled: false, blockLive: true, channels: [] });
check('總開關關閉時,直播開關也不生效', !Rules.match({ liveState: 'live' }));

// 兩個條件都中時,理由要是「頻道」—— 那比較貼近使用者的認知
Rules.set({ enabled: true, blockLive: true, channels: [{ id: LIVE_ID, name: '爛頻道' }] });
check('頻道 + 直播都中時,理由是頻道',
  (Rules.match({ channelId: LIVE_ID, liveState: 'live' }) || {}).reason === 'channel');

// 這是實際會踩到的坑:右鍵封鎖頻道時如果沒把 blockLive 帶回去,
// 使用者的直播開關會被默默關掉。
const added = Rules.addChannel({ enabled: true, blockLive: true, channels: [] }, { id: LIVE_ID });
check('addChannel 保留 blockLive', added.blockLive === true);
check('removeChannel 保留 blockLive', Rules.removeChannel(added, LIVE_ID).blockLive === true);
check('壞掉的 blockLive 值一律當關閉',
  Rules.set({ enabled: true, blockLive: 'yes', channels: [] }).blockLive === false);

// ---------------------------------------------------------------
console.log('');
console.log('=== 稽核指標:疑似直播但沒認出來 ===');
// ---------------------------------------------------------------

check('「1.2萬人正在觀看」會被算進 liveMissed',
  Core.looksLiveByText({ viewCountText: '1.2萬人正在觀看' }));
check('「1.2萬次觀看」不算',
  !Core.looksLiveByText({ viewCountText: '1.2萬次觀看' }));
check('英文 watching 也算',
  Core.looksLiveByText({ viewCountText: '1.2K watching' }));

// ---------------------------------------------------------------
console.log('');
console.log('=== 零殘留:開關打開後的實際移除 ===');
// ---------------------------------------------------------------

/** 一般影片卡片(含外殼) */
function videoCard(id) {
  return { richItemRenderer: { content: { videoRenderer: {
    videoId: id,
    title: { runs: [{ text: '一般影片 ' + id }] },
    viewCountText: { simpleText: '1萬次觀看' },
    thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { style: 'DEFAULT', text: '10:00' } }]
  } } } };
}

/** 直播卡片(含外殼) */
function liveCard(id) {
  return { richItemRenderer: { content: { videoRenderer: {
    videoId: id,
    title: { runs: [{ text: '直播 ' + id }] },
    viewCountText: { runs: [{ text: '523' }, { text: ' 人正在觀看' }] },
    badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }]
  } } } };
}

Rules.set({ enabled: true, blockLive: true, channels: [] });

const data = { contents: { richGridRenderer: { contents: [
  videoCard('v1'), liveCard('L1'), videoCard('v2'), liveCard('L2'), liveCard('L3'), videoCard('v3')
] } } };

const res = Core.filterOut(data, function (item) {
  const hit = Rules.match(item);
  if (hit) item.blockedBy = hit;
  return !!hit;
});
const left = data.contents.richGridRenderer.contents;

check('三支直播被移除', res.removed.length === 3, '實際 ' + res.removed.length);
check('剩下三張一般影片', left.length === 3, '實際 ' + left.length);
check('陣列沒有留下 undefined 的洞', left.every(function (x) { return x && x.richItemRenderer; }));
check('剩下的都是一般影片',
  left.map(function (x) { return x.richItemRenderer.content.videoRenderer.videoId; }).join(',') === 'v1,v2,v3');
check('被移除的理由都是 live',
  res.removed.every(function (it) { return it.blockedBy && it.blockedBy.reason === 'live'; }));
check('沒有為避免誤殺而放行', res.skippedShared === 0, '實際 ' + res.skippedShared);
check('沒有找不到外殼的項目', res.orphans === 0, '實際 ' + res.orphans);

// 整區都是直播 → 連區塊本身都要消失,不能留「有標題沒內容」的空殼
const shelf = { contents: { richGridRenderer: { contents: [
  videoCard('keep1'),
  { richSectionRenderer: { content: { richShelfRenderer: {
    title: { runs: [{ text: '直播中' }] },
    contents: [liveCard('S1'), liveCard('S2')]
  } } } },
  videoCard('keep2')
] } } };

Core.filterOut(shelf, function (item) { return !!Rules.match(item); });
const rest = shelf.contents.richGridRenderer.contents;
check('整區都是直播時,連區塊一起消失(不留空殼)', rest.length === 2, '剩 ' + rest.length + ' 項');
check('區塊消失後留下的是兩張一般影片',
  rest.every(function (x) { return x && x.richItemRenderer; }));

// 開關關掉之後,同一份資料一支都不該被動到
Rules.set({ enabled: true, blockLive: false, channels: [] });
const data2 = { contents: { richGridRenderer: { contents: [videoCard('v1'), liveCard('L1')] } } };
const res2 = Core.filterOut(data2, function (item) { return !!Rules.match(item); });
check('開關關掉後直播不會被移除', res2.removed.length === 0
  && data2.contents.richGridRenderer.contents.length === 2);

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
