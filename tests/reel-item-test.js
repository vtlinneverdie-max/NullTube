// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// ★ Phase 5 —— Shorts 播放器單支資料(reel/reel_item_watch)的萃取
//
// 2026-08-30 實測定案:這個端點**不是 player**(碰它不會踩到廣告阻擋器的地盤),
// 而且頻道 / 標題 / 觀看數 / 讚數四種全都有,7 份裡有 5 份是「使用者滑到之前」就送來的。
//
// 它同時解掉兩個長年死角,所以萃取錯了代價很大:
//   ① Shorts 卡片只給 UC ID、播放器 DOM 只給 @handle —— 這裡兩個都有,
//      「只有 @handle 的規則擋不到 Shorts」靠它自動補完整
//   ② 在 Shorts 播放器上按右鍵封鎖,以前常常「查不到這支 Shorts 的頻道」
//
// 舊版(reelPlayerHeaderRenderer)與新版(viewModel)兩種結構都要認得,
// YouTube 換掉其中一種,另一種還撐得住。

global.window = globalThis;
require(P('src/core/extract.js'));
const Core = globalThis.NullTubeCore;

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

console.log('=== Shorts 播放器單支資料萃取 ===');

// --- ① 舊版結構:reelPlayerHeaderRenderer ---
const OLD = {
  videoId: 'aaaaaaaaaaa',
  overlay: { reelPlayerOverlayRenderer: {
    reelPlayerHeaderRenderer: {
      reelTitleText: { runs: [{ text: '一支舊版 Shorts' }] },
      channelTitleText: { runs: [{ text: '舊版頻道',
        navigationEndpoint: { browseEndpoint: {
          browseId: 'UCVXOYxfzfniFyOtk0f9gqRA', canonicalBaseUrl: '/@oldchan' } } }] },
      viewCountText: { simpleText: '3.4萬次觀看' }
    },
    likeButton: { likeButtonRenderer: { likeCountText: { simpleText: '1.2萬' } } }
  } }
};
const a = Core.extractReelItem(OLD);
check('舊版 — videoId', a.videoId === 'aaaaaaaaaaa', a.videoId);
check('舊版 — UC ID', a.channelId === 'UCVXOYxfzfniFyOtk0f9gqRA', a.channelId);
check('★ 舊版 — @handle(卡片那邊拿不到,全靠這裡)', a.channelHandle === '@oldchan', a.channelHandle);
check('舊版 — 頻道名稱', a.channelName === '舊版頻道', a.channelName);
check('舊版 — 標題', a.title === '一支舊版 Shorts', a.title);
check('舊版 — 觀看數', a.viewCount === 34000, a.viewCountText + ' → ' + a.viewCount);
check('★ 舊版 — 讚數(只有這條路拿得到)', a.likeCount === 12000, a.likeCountText + ' → ' + a.likeCount);
check('舊版 — 一律標成 shorts(觀看數門檻才不會誤判成播放清單)',
  a.itemType === 'shorts' && a.isShort === true);

// --- ② 新版結構:viewModel ---
const NEW = {
  overlay: { reelPlayerOverlayViewModel: {
    metapanel: { reelMetapanelViewModel: { metadataItems: [
      { reelChannelBarViewModel: {
        channelName: { content: '新版頻道' },
        rendererContext: { commandContext: { onTap: { innertubeCommand: {
          browseEndpoint: { browseId: 'UCB6pnUkoQBlp1AFT38BK-mQ', canonicalBaseUrl: '/@newchan' } } } } }
      } },
      // 2026-08-29 學到的:新版把「觀看次數」從顯示文字裡拿掉、改用 ▷ 圖示
      { text: { content: '2.1萬' },
        accessibilityLabel: '觀看次數：2.1萬次',
        leadingIcon: { name: 'PLAY_ARROW_OUTLINED' } }
    ] } },
    // ★ 2026-08-30 使用者實測帶回來的真實結構:讚數寫在愛心按鈕的 title 上
    reelActionBarViewModel: { buttonViewModels: [{ likeButtonViewModel: {
      toggleButtonViewModel: { toggleButtonViewModel: {
        defaultButtonViewModel: { buttonViewModel: {
          iconName: 'EMPTY_HEART',
          title: '888',
          accessibilityText: '和另外 888 人都喜歡這部影片'
        } },
        toggledButtonViewModel: { buttonViewModel: {
          iconName: 'FULL_HEART', title: '889', accessibilityText: '889 人喜歡'
        } }
      } }
    } }] },
    reelTitleText: { runs: [{ text: '一支新版 Shorts' }] }
  } },
  currentVideoEndpoint: { watchEndpoint: { videoId: 'bbbbbbbbbbb' } }
};
const b = Core.extractReelItem(NEW);
check('新版 — videoId', b.videoId === 'bbbbbbbbbbb', b.videoId);
check('新版 — UC ID', b.channelId === 'UCB6pnUkoQBlp1AFT38BK-mQ', b.channelId);
check('★ 新版 — @handle', b.channelHandle === '@newchan', b.channelHandle);
check('新版 — 頻道名稱', b.channelName === '新版頻道', b.channelName);
check('新版 — 標題', b.title === '一支新版 Shorts', b.title);
check('新版 — 觀看數(文字裡沒有「觀看」兩個字也要抓到)',
  b.viewCount === 21000, b.viewCountText + ' → ' + b.viewCount);
check('★ 新版 — 讚數(真實結構:愛心按鈕的 title)',
  b.likeCount === 888, b.likeCountText + ' → ' + b.likeCount);

// --- ②-2 還沒有人按讚時,title 是「喜歡」兩個字,要從無障礙文字撈數字 ---
const NOTITLE = { videoId: 'ddddddddddd', overlay: { reelPlayerOverlayViewModel: {
  reelActionBarViewModel: { buttonViewModels: [{ likeButtonViewModel: {
    toggleButtonViewModel: { toggleButtonViewModel: { defaultButtonViewModel: { buttonViewModel: {
      iconName: 'EMPTY_HEART', title: '喜歡', accessibilityText: '和另外 1.2萬 人都喜歡這部影片'
    } } } }
  } }] }
} } };
const d = Core.extractReelItem(NOTITLE);
check('★ title 不是數字時,從無障礙文字撈得到讚數',
  d.likeCount === 12000, d.likeCountText + ' → ' + d.likeCount);

// --- ②-3 ★ 不可以把別的按鈕(訂閱、分享)的文字當成讚數 ---
const OTHERBTN = { videoId: 'eeeeeeeeeee', overlay: { reelPlayerOverlayViewModel: {
  buttonViewModels: [{ buttonViewModel: { iconName: 'SHARE', title: '1234' } }]
} } };
const e = Core.extractReelItem(OTHERBTN);
check('★ 分享按鈕的數字絕不可以被當成讚數', e.likeCount == null, '抓成 ' + e.likeCountText);

// --- ③ 認不出頻道時,絕不可以亂編 ---
const EMPTY = { overlay: { reelPlayerOverlayRenderer: {} }, videoId: 'ccccccccccc' };
const c = Core.extractReelItem(EMPTY);
check('★ 認不出頻道就回 null,不可以硬湊(寧可漏擋不可誤殺)',
  c.channelId === null && c.channelHandle === null,
  'UC:' + c.channelId + ' @:' + c.channelHandle);
check('抓不到觀看數/讚數時要回 null,不可以變成 0',
  c.viewCount == null && c.likeCount == null,
  '觀看 ' + c.viewCount + ' 讚 ' + c.likeCount);

// --- ④ 唯讀 ---
const before = JSON.stringify(OLD);
Core.extractReelItem(OLD);
check('★ 萃取是唯讀的,資料一個位元都沒被改到', JSON.stringify(OLD) === before);

// --- ⑤ 垃圾輸入不可以爆炸 ---
let threw = false;
try { Core.extractReelItem(null); Core.extractReelItem('x'); Core.extractReelItem({}); }
catch (e) { threw = true; }
check('垃圾輸入不會丟例外(絕不能因此弄壞 YouTube)', !threw);

// ---------------------------------------------------------------
// ★ 觀看數在「說明面板」裡,不在播放器疊層(2026-08-30 第三次實測才找到)
// ---------------------------------------------------------------
//
// 前兩次實測都是 0/32、0/22,因為一直在掃 metapanel。真實位置:
//   viewCountFactoidRenderer.factoid.factoidRenderer.value = { simpleText: "28,419" }

const FACTOID = {
  videoId: 'fffffffffff',
  overlay: { reelPlayerOverlayViewModel: {} },
  engagementPanels: [{ content: { structuredDescriptionContentRenderer: { items: [
    { videoDescriptionHeaderRenderer: {
      title: { runs: [{ text: '日本屋台拉麵' }] },
      views: { simpleText: '觀看次數：28,419次' },
      // ★ 陷阱:同一區還有「讚數」的小方塊,不可以被當成觀看數
      factoid: [{ factoidRenderer: { value: { simpleText: '996' }, label: { simpleText: '喜歡' } } }]
    } },
    { viewCountFactoidRenderer: { factoid: { factoidRenderer: {
      value: { simpleText: '28,419' },
      label: { simpleText: '觀看次數' },
      accessibilityText: '觀看次數：28,419次'
    } } } }
  ] } } }]
};
const f = Core.extractReelItem(FACTOID);
check('★ 觀看數從說明面板的小方塊裡抓得到(含千分位逗號)',
  f.viewCount === 28419, f.viewCountText + ' → ' + f.viewCount);
check('★ 絕不可以把旁邊的「喜歡 996」當成觀看數',
  f.viewCount !== 996, '抓成 ' + f.viewCount);

// 只有說明標題列、沒有小方塊時也要抓得到
const HEADERONLY = {
  videoId: 'ggggggggggg',
  engagementPanels: [{ videoDescriptionHeaderRenderer: { views: { simpleText: '觀看次數：1,234次' } } }]
};
check('退路:只有說明標題列時也抓得到',
  Core.extractReelItem(HEADERONLY).viewCount === 1234);

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
