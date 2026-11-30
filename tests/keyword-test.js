// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// Phase 5.5 —— 標題關鍵字過濾
//
// === 這支測試在守什麼 ===
//
// 使用者的原始需求(2026-08-30):「有些內容我就是真的非常討厭,例如 game。
// 這類影片還是有觀看量,提高觀看數門檻很容易誤殺優質影片,所以我要能認關鍵字。」
//
// 他同時明確講了 YTBlock 的兩個缺點,那兩點就是這支測試的重點:
//   ① 「把該部影片用封鎖介面貼起來,看起來醜醜的」
//      → 我們在資料層整筆刪掉,所以要驗**零殘留**(陣列不留洞、外殼整個消失)
//   ② 「別人影片下方的留言提到那個字,也被一起處理掉」
//      → 留言在結構上就進不來(extract.js 的 ITEM_KEYS 白名單沒有 commentRenderer),
//        這裡要把「留言不會被碰」釘死成一條測試,以後有人手滑加進白名單就會紅
//
// 還有一個他自己提出來的誤殺情境,一定要守住:
//   ③ 「有人封鎖 apple,那他想查鳳梨的英文 pineapple 不是炸了嗎」
//      → 英數關鍵字要認詞界;中文沒有詞界,不能加,不然永遠擋不到
//
// 誤殺防護一如往例比擋得到更重要。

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
function item(title, over) {
  return Object.assign({
    kind: 'videoRenderer', itemType: 'video', videoId: 'aaaaaaaaaaa',
    title: title, channelName: '某頻道', channelId: null, channelHandle: null,
    viewCount: 100000, liveState: null
  }, over);
}

/** 這個標題有沒有被關鍵字擋掉 */
function hit(title, over) {
  const r = Rules.match(item(title, over));
  return !!r && r.reason === 'keyword';
}

// ---------------------------------------------------------------
console.log('=== 基本比對 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, keywords: ['game'], channels: [] });

check('有關鍵字時 active() 要是 true(否則攔截器根本不會進修改路徑)',
  Rules.active() === true);
check('keywordList() 回得出清單',
  Rules.keywordList().join(',') === 'game', Rules.keywordList().join(','));

check('標題含 game → 擋', hit('game 新地圖攻略'));
check('大小寫不分:GAME → 擋', hit('GAME 新地圖攻略'));
check('大小寫不分:GaMe → 擋', hit('玩 GaMe 玩到哭'));
check('關鍵字在標題中間 → 擋', hit('我把 game 刪了'));
check('關鍵字在標題結尾 → 擋', hit('今天來玩 game'));
check('完全無關的標題 → 不擋', hit('貓咪日常紀錄') === false);

// 存進去的關鍵字一律轉小寫,面板顯示與統計才對得起來
Rules.set({ enabled: true, keywords: ['GaMe', '  原神  '], channels: [] });
check('關鍵字存進去會轉小寫、去頭尾空白',
  Rules.keywordList().join('|') === 'game|原神', Rules.keywordList().join('|'));

// ---------------------------------------------------------------
console.log('\n=== ★ 誤殺防護:英數要認詞界(使用者親自提的 apple / pineapple)===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, keywords: ['apple', 'ai', 'game'], channels: [] });

check('★ 封鎖 apple,pineapple 不可以被擋(使用者原話的情境)',
  hit('pineapple 鳳梨的英文怎麼唸') === false);
check('★ 封鎖 apple,applesauce 不可以被擋', hit('applesauce 食譜') === false);
check('封鎖 apple,單獨的 apple 要擋', hit('apple 發表會重點'));
check('封鎖 apple,Apple Watch 要擋(空白就是詞界)', hit('Apple Watch 開箱'));
check('★ 封鎖 ai,main 不可以被擋', hit('main 函式是什麼') === false);
check('★ 封鎖 ai,said / rain 不可以被擋',
  hit('he said it would rain') === false);
check('封鎖 ai,單獨的 AI 要擋', hit('AI 會取代工程師嗎'));
check('★ 封鎖 game,Metagame 不可以被擋', hit('Metagame 是什麼') === false);
check('★ 封鎖 game,gamer 不可以被擋', hit('gamer 的意思') === false);
check('封鎖 game,game: 後面接標點要擋(標點不是英數)', hit('game:全新改版'));
check('封鎖 game,「玩game」中文緊貼也要擋(中文不是英數)', hit('我今天玩game了'));

// ---------------------------------------------------------------
console.log('\n=== 中文關鍵字:沒有詞界,直接比對包含 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, keywords: ['原神'], channels: [] });
check('中文關鍵字緊貼其他中文也要擋(硬加詞界就會永遠擋不到)', hit('原神啟動'));
check('中文關鍵字在中間也要擋', hit('我玩原神三年了'));
check('沒提到的中文標題不擋', hit('崩壞星穹鐵道心得') === false);

// 中英混合的關鍵字:逐邊判斷,不是逐條判斷
Rules.set({ enabled: true, keywords: ['game遊戲'], channels: [] });
check('中英混合關鍵字:開頭是英數所以左邊認詞界', hit('推薦 game遊戲 五選') === true);
check('中英混合關鍵字:結尾是中文所以右邊不認詞界', hit('game遊戲大全'));
check('中英混合關鍵字:左邊被英數黏住就不擋', hit('metagame遊戲大全') === false);

// ---------------------------------------------------------------
console.log('\n=== ★ 只對影片類卡片生效(留言絕不可被碰)===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, keywords: ['game'], channels: [] });

check('影片卡片 → 擋', hit('game 攻略', { itemType: 'video' }));
check('Shorts 卡片 → 擋', hit('game 短片', { itemType: 'shorts' }));
check('播放清單/合輯 → 擋', hit('game 合輯', { itemType: 'playlist' }));
check('★ 頻道卡片 → 不擋(那個「標題」其實是頻道名稱,要封鎖頻道請用黑名單)',
  hit('game 官方頻道', { itemType: 'channel' }) === false);
check('★ 社群貼文 → 不擋(貼文內文是自由文字,拿關鍵字掃會擋掉一堆意料外的東西)',
  hit('我剛玩了 game', { itemType: 'post' }) === false);

// ★ 這一條守的是使用者最在意的 YTBlock 缺點:留言被一起處理掉。
// 留言之所以安全,是因為 extract.js 的 ITEM_KEYS 白名單根本沒有留言的 renderer ——
// 也就是說它連被 normalize()、被 match() 的機會都沒有。
// 有人以後手滑把留言加進白名單,這條就會紅。
check('★ ITEM_KEYS 白名單裡不可以有任何留言 renderer(留言結構上就進不來)',
  !Array.from(Core.ITEM_KEYS).some(function (k) { return /comment/i.test(k); }),
  Array.from(Core.ITEM_KEYS).join(','));

// ---------------------------------------------------------------
console.log('\n=== ★ 抓不到標題就放行,絕不猜 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, keywords: ['game'], channels: [] });
check('★ 標題是空字串 → 放行', hit('') === false);
check('★ 標題是 null → 放行', hit(null) === false);
check('★ 標題是 undefined → 放行', hit(undefined) === false);
check('★ 標題是數字之類的怪東西 → 放行(絕不可以丟例外)', hit(12345) === false);

// ---------------------------------------------------------------
console.log('\n=== 壞掉的關鍵字清單一律當成沒設 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, keywords: 'game', channels: [] });
check('keywords 不是陣列 → 當成沒設', Rules.keywordList().length === 0);
check('keywords 不是陣列時 active() 為 false', Rules.active() === false);

Rules.set({ enabled: true, keywords: ['', '   ', null, 123, {}], channels: [] });
check('空字串/空白/null/數字/物件一律丟掉', Rules.keywordList().length === 0,
  JSON.stringify(Rules.keywordList()));

Rules.set({ enabled: true, keywords: ['game', 'GAME', ' game '], channels: [] });
check('重複的關鍵字只留一條(大小寫與空白正規化後才比)',
  Rules.keywordList().length === 1, JSON.stringify(Rules.keywordList()));

// 使用者手打的字裡什麼符號都可能有,不跳脫的話一個 ( 就會讓整條規則丟例外
Rules.set({ enabled: true, keywords: ['c++', 'a(b)c', '100%', 'x.y', '[測試]'], channels: [] });
check('★ 正規表示式特殊符號要跳脫,不可以丟例外',
  Rules.keywordList().length === 5, JSON.stringify(Rules.keywordList()));
check('c++ 要當成字面字串比對', hit('learn c++ now'));
check('c++ 不會誤中 c 開頭的別的字', hit('learn c# now') === false);
check('a(b)c 要當成字面字串比對', hit('關於 a(b)c 的說明'));
check('100% 要當成字面字串比對', hit('100% 純天然'));
check('x.y 的點不可以變成「任意字元」', hit('x.y 版本') && hit('xzy 版本') === false);
check('[測試] 要當成字面字串比對', hit('這是 [測試] 影片'));

// ---------------------------------------------------------------
console.log('\n=== 總開關與規則優先順序 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: false, keywords: ['game'], channels: [] });
check('★ 總開關關掉時,關鍵字一律失效', hit('game 攻略') === false);
check('總開關關掉時 keywordList() 回空陣列', Rules.keywordList().length === 0);
check('總開關關掉時 active() 為 false', Rules.active() === false);

// 同一張卡片多個條件都中時,回報的原因要挑「最貼近使用者認知」的那個。
// 頻道黑名單是使用者一個一個手動封的,比關鍵字更精確,所以排更前面。
const BAD_ID = 'UCbadbadbadbadbadbadbadb';
Rules.set({
  enabled: true, keywords: ['game'], minViewCount: 500, blockLive: true,
  channels: [{ id: BAD_ID, name: '爛頻道' }]
});
check('頻道 + 關鍵字都中 → 回報「頻道」(那是使用者親手封的,更精確)',
  (Rules.match(item('game 攻略', { channelId: BAD_ID })) || {}).reason === 'channel');
check('關鍵字 + 直播都中 → 回報「關鍵字」(使用者親手打的字比整類開關更貼近他的認知)',
  (Rules.match(item('game 直播中', { liveState: 'live' })) || {}).reason === 'keyword');
check('關鍵字 + 觀看數都中 → 回報「關鍵字」',
  (Rules.match(item('game 攻略', { viewCount: 3 })) || {}).reason === 'keyword');
check('只中觀看數 → 還是回報「觀看數」(關鍵字沒有搶走別人的案子)',
  (Rules.match(item('貓咪日常', { viewCount: 3 })) || {}).reason === 'views');

// ---------------------------------------------------------------
console.log('\n=== ★ 零殘留:擋掉之後資料結構不可以留洞 ===');
// ---------------------------------------------------------------

/** 產生一張一般影片卡片(含 richItemRenderer 外殼) */
function videoCard(videoId, title) {
  return { richItemRenderer: { content: { videoRenderer: {
    videoId: videoId,
    title: { runs: [{ text: title }] },
    ownerText: { runs: [{ text: '某頻道',
      navigationEndpoint: { browseEndpoint: { browseId: 'UCgoodgoodgoodgoodgood12' } } }] },
    viewCountText: { simpleText: '1萬次觀看' }
  } } } };
}

Rules.set({ enabled: true, keywords: ['game'], channels: [] });
{
  const data = { contents: { richGridRenderer: { contents: [
    videoCard('aaaaaaaaaaa', '貓咪日常紀錄'),
    videoCard('bbbbbbbbbbb', 'game 新地圖攻略'),
    videoCard('ccccccccccc', '木工入門'),
    videoCard('ddddddddddd', '玩 GAME 玩到哭'),
    videoCard('eeeeeeeeeee', 'pineapple 鳳梨的英文')
  ] } } };
  // decide 回傳 true/false 就好,但攔截器會順手把命中結果掛回 item.blockedBy
  // (interceptor.js 的 `item.blockedBy = hit`),面板的每條關鍵字統計就靠它。
  // 這裡照著同一套做,才驗得到那份統計拿不拿得到「是哪一條關鍵字」。
  const res = Core.filterOut(data, function (it) {
    const h = Rules.match(it);
    if (!h) return false;
    it.blockedBy = h;
    return true;
  });
  const left = data.contents.richGridRenderer.contents;

  check('擋掉 2 支 game', res.removed.length === 2, '移除 ' + res.removed.length);
  check('★ 陣列剩 3 格,沒有留下空洞',
    left.length === 3 && left.every(function (x) { return x && x.richItemRenderer; }),
    '剩 ' + left.length);
  check('★ 刪掉的是整個外殼,不是只挖掉裡面的 videoRenderer',
    left.every(function (x) {
      return x.richItemRenderer.content && x.richItemRenderer.content.videoRenderer;
    }));
  check('活下來的是對的三支(含 pineapple,它不該被誤殺)',
    left.map(function (x) { return x.richItemRenderer.content.videoRenderer.videoId; })
      .join(',') === 'aaaaaaaaaaa,ccccccccccc,eeeeeeeeeee');
  check('擋掉的項目帶得出是「哪一條關鍵字」擋的(面板要用它做每條統計)',
    res.removed.every(function (it) {
      return it.blockedBy && it.blockedBy.reason === 'keyword' && it.blockedBy.label === 'game';
    }),
    JSON.stringify(res.removed.map(function (it) { return it.blockedBy; })));
}

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
