// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// Phase 2 — 過濾規則與「零殘留」移除測試
//
// 這支測試守的是核心「零殘留」原則:
//   「過濾必須發生在資料層。絕不在 DOM 上遮蓋、絕不留空格或佔位符。」
//
// 所以除了「有沒有擋掉該擋的」,更重要的是驗證**移除之後的資料結構長什麼樣**:
//   - 陣列不可以留下 undefined 的洞
//   - 外殼(richItemRenderer 那一層)要整個消失,不能只挖掉裡面的 videoRenderer
//   - 整個區塊被清空時,區塊本身也要跟著消失,不能留一個有標題沒內容的空殼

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

const BAD_ID = 'UCbadbadbadbadbadbadbadb';   // UC + 22 字元,長度不對會被規則引擎丟掉
const GOOD_ID = 'UCgoodgoodgoodgoodgood12';

/** 產生一張一般影片卡片(含外殼) */
function videoCard(videoId, channelId, title) {
  return { richItemRenderer: { content: { videoRenderer: {
    videoId: videoId,
    title: { runs: [{ text: title }] },
    ownerText: { runs: [{ text: channelId === BAD_ID ? '爛頻道' : '好頻道',
      navigationEndpoint: { browseEndpoint: { browseId: channelId } } }] },
    viewCountText: { simpleText: '1萬次觀看' }
  } } } };
}

// ---------------------------------------------------------------
console.log('=== 規則比對 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, channels: [{ id: BAD_ID, name: '爛頻道' }] });
check('UC ID 命中', !!Rules.match({ channelId: BAD_ID }));
check('UC ID 沒命中的放行', !Rules.match({ channelId: GOOD_ID }));

Rules.set({ enabled: true, channels: [{ handle: '@Spam' }] });
check('@handle 命中(大小寫不同也要中)', !!Rules.match({ channelHandle: '@spam' }));
check('@handle 沒有 @ 前綴也要正規化', !!Rules.match({ channelHandle: 'spam' }));

Rules.set({ enabled: false, channels: [{ id: BAD_ID }] });
check('總開關關閉時一律放行', !Rules.match({ channelId: BAD_ID }));

Rules.set({ enabled: true, channels: [{ id: 'UC太短', name: '壞規則' }, { id: BAD_ID }] });
check('格式錯誤的規則要被丟掉', Rules.count() === 1, '剩 ' + Rules.count() + ' 條');

// 2026-08-27 實測踩到的坑:規則只存了 @handle,但卡片只給 UC ID,
// 兩邊永遠對不起來 —— 結果是「規則 1 個頻道,已移除 0 支」。
// 修法是封鎖時盡量把兩種識別方式都存進去,這兩個案例就是守這件事。
Rules.set({ enabled: true, channels: [{ id: BAD_ID, handle: '@bad', name: '爛頻道' }] });
check('規則同時有 id 與 handle 時,卡片只給 UC ID 也要中',
  !!Rules.match({ channelId: BAD_ID, channelHandle: null }));
check('規則同時有 id 與 handle 時,卡片只給 @handle 也要中',
  !!Rules.match({ channelId: null, channelHandle: '@bad' }));

Rules.set({ enabled: true, channels: [] });
check('沒有規則時 active() 為 false(攔截器才會維持零副作用)', Rules.active() === false);

// ---------------------------------------------------------------
console.log('\n=== 零殘留移除 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, channels: [{ id: BAD_ID, name: '爛頻道' }] });
const decide = (item) => !!Rules.match(item);

// --- 情境 A:一般首頁,擋掉中間一支 ---
{
  const data = { contents: { richGridRenderer: { contents: [
    videoCard('aaaaaaaaaaa', GOOD_ID, '好影片1'),
    videoCard('bbbbbbbbbbb', BAD_ID, '爛影片'),
    videoCard('ccccccccccc', GOOD_ID, '好影片2')
  ] } } };
  const res = Core.filterOut(data, decide);
  const left = data.contents.richGridRenderer.contents;
  check('擋掉 1 支', res.removed.length === 1, '移除 ' + res.removed.length);
  check('陣列剩 2 格', left.length === 2, '剩 ' + left.length);
  check('沒有留下空洞', left.every(x => x && x.richItemRenderer), JSON.stringify(left.map(x => !!x)));
  check('刪掉的是整個外殼,不是只挖內層',
    left.every(x => x.richItemRenderer.content && x.richItemRenderer.content.videoRenderer));
  check('活下來的是對的兩支',
    left.map(x => x.richItemRenderer.content.videoRenderer.videoId).join(',') === 'aaaaaaaaaaa,ccccccccccc');
}

// --- 情境 B:一次擋多支,索引位移不可刪錯 ---
{
  const data = { contents: { richGridRenderer: { contents: [
    videoCard('aaaaaaaaaaa', BAD_ID, '爛1'),
    videoCard('bbbbbbbbbbb', GOOD_ID, '好1'),
    videoCard('ccccccccccc', BAD_ID, '爛2'),
    videoCard('ddddddddddd', BAD_ID, '爛3'),
    videoCard('eeeeeeeeeee', GOOD_ID, '好2')
  ] } } };
  Core.filterOut(data, decide);
  const ids = data.contents.richGridRenderer.contents
    .map(x => x.richItemRenderer.content.videoRenderer.videoId);
  check('一次擋 3 支,剩下的順序與內容都正確',
    ids.join(',') === 'bbbbbbbbbbb,eeeeeeeeeee', ids.join(','));
}

// --- 情境 C:整個 Shorts 區塊被清空,區塊本身也要消失 ---
{
  const data = { contents: { richGridRenderer: { contents: [
    videoCard('aaaaaaaaaaa', GOOD_ID, '好影片'),
    { richSectionRenderer: { content: { richShelfRenderer: {
      title: { runs: [{ text: 'Shorts 短片' }] },
      contents: [
        { richItemRenderer: { content: { shortsLockupViewModel: {
          entityId: 'shorts-shelf-item-s1s1s1s1s1s',
          onTap: { innertubeCommand: { reelWatchEndpoint: {
            videoId: 's1s1s1s1s1s',
            // base64 裡就是 BAD_ID,模擬真實 Shorts 卡片
            params: Buffer.from('' + BAD_ID, 'latin1').toString('base64')
          } } },
          overlayMetadata: { primaryText: { content: '爛短片1' }, secondaryText: { content: '10萬次觀看' } }
        } } } },
        { richItemRenderer: { content: { shortsLockupViewModel: {
          entityId: 'shorts-shelf-item-s2s2s2s2s2s',
          onTap: { innertubeCommand: { reelWatchEndpoint: {
            videoId: 's2s2s2s2s2s',
            params: Buffer.from('' + BAD_ID, 'latin1').toString('base64')
          } } },
          overlayMetadata: { primaryText: { content: '爛短片2' }, secondaryText: { content: '20萬次觀看' } }
        } } } }
      ]
    } } } }
  ] } } };

  const res = Core.filterOut(data, decide);
  const left = data.contents.richGridRenderer.contents;
  check('Shorts 的頻道要從 base64 解出來才擋得到', res.removed.length === 2, '移除 ' + res.removed.length);
  check('★ 空掉的 Shorts 區塊整個消失,沒有留下空殼',
    left.length === 1 && !!left[0].richItemRenderer,
    '剩 ' + left.length + ' 格:' + left.map(x => Object.keys(x)[0]).join(','));
}

// --- 情境 D:區塊裡只有部分被擋,區塊要留著 ---
{
  const data = { contents: { richGridRenderer: { contents: [
    { richSectionRenderer: { content: { richShelfRenderer: {
      title: { runs: [{ text: '推薦' }] },
      contents: [
        videoCard('aaaaaaaaaaa', BAD_ID, '爛的'),
        videoCard('bbbbbbbbbbb', GOOD_ID, '好的')
      ]
    } } } }
  ] } } };
  Core.filterOut(data, decide);
  const shelf = data.contents.richGridRenderer.contents[0]
    .richSectionRenderer.content.richShelfRenderer;
  check('部分被擋時區塊要留著', !!shelf, '區塊還在');
  check('區塊裡剩下沒被擋的那一支',
    shelf.contents.length === 1
    && shelf.contents[0].richItemRenderer.content.videoRenderer.videoId === 'bbbbbbbbbbb',
    '剩 ' + shelf.contents.length + ' 支');
}

// --- 情境 E:多支影片共用同一個外殼時,寧可漏擋也不能誤殺 ---
{
  // 模擬一個外殼裡塞了兩支影片(YouTube 的某些版面會這樣),
  // 其中一支該擋、一支不該擋。整個外殼移除會誤殺無辜的那支,
  // 只挖內層會留空殼 —— 兩個都不行,所以放行並記錄。
  const data = { contents: [
    { 雙人組: {
      左: { videoRenderer: { videoId: 'aaaaaaaaaaa', title: { runs: [{ text: '爛的' }] },
        ownerText: { runs: [{ text: '爛頻道', navigationEndpoint: { browseEndpoint: { browseId: BAD_ID } } }] } } },
      右: { videoRenderer: { videoId: 'bbbbbbbbbbb', title: { runs: [{ text: '好的' }] },
        ownerText: { runs: [{ text: '好頻道', navigationEndpoint: { browseEndpoint: { browseId: GOOD_ID } } }] } } }
    } }
  ] };
  const res = Core.filterOut(data, decide);
  check('共用外殼時不移除(避免誤殺)', data.contents.length === 1 && res.removed.length === 0);
  check('放行的次數要被記錄下來,不能默默漏擋', res.skippedShared === 1, 'skippedShared=' + res.skippedShared);
}

// --- 情境 F:搜尋結果裡的「頻道卡片」本身也要被擋掉 ---
{
  // 2026-08-27 實測回報:封鎖了頻道,搜尋卻還是看得到那個頻道。
  // 原因是 channelRenderer(頻道卡片)當初沒被算成可過濾項目。
  Rules.set({ enabled: true, channels: [{ id: BAD_ID, name: '爛頻道' }] });
  const data = { contents: { twoColumnSearchResultsRenderer: { primaryContents: {
    sectionListRenderer: { contents: [{ itemSectionRenderer: { contents: [
      { channelRenderer: {
        channelId: BAD_ID,
        title: { simpleText: '爛頻道' },
        subscriberCountText: { simpleText: '12.3萬位訂閱者' }
      } },
      videoCard('aaaaaaaaaaa', BAD_ID, '爛頻道的影片'),
      videoCard('bbbbbbbbbbb', GOOD_ID, '別人的影片')
    ] } }] }
  } } } };
  const res = Core.filterOut(data, decide);
  const left = data.contents.twoColumnSearchResultsRenderer.primaryContents
    .sectionListRenderer.contents[0].itemSectionRenderer.contents;
  check('搜尋結果:頻道卡片與該頻道的影片都要被擋掉',
    res.removed.length === 2, '移除 ' + res.removed.length);
  check('搜尋結果:別人的影片要留著',
    left.length === 1 && left[0].richItemRenderer, '剩 ' + left.length + ' 項');
}

// --- 情境 G:沒有規則時完全不動資料 ---
{
  Rules.set({ enabled: true, channels: [] });
  const data = { contents: { richGridRenderer: { contents: [videoCard('aaaaaaaaaaa', BAD_ID, '爛的')] } } };
  const before = JSON.stringify(data);
  const res = Core.filterOut(data, (item) => !!Rules.match(item));
  check('沒有規則 = 資料一個位元都沒被動過',
    JSON.stringify(data) === before && res.removed.length === 0);
}

// --- 情境 H:同一層底下連著好幾個區塊,全部清空 ---
//
// 2026-08-29 使用者截圖回報的真實畫面:搜尋結果頁出現**五排只有「Shorts」
// 四個字、底下一張卡片都沒有**的空殼。
//
// 原因是 pruneEmpty 用「當初記下的索引」去取要清掉的外殼,
// 而前面的兄弟被移除之後索引會位移 —— 取到 undefined 就放棄,
// 於是第二排以後全部留下空殼。主移除迴圈早就有「用元素識別」的保護,
// 往上清的那條路卻沒有。
//
// 這一組守的就是「連續多個區塊同時清空時,一個空殼都不可以留下」。
{
  Rules.set({ enabled: true, channels: [{ id: BAD_ID, name: '爛頻道' }] });

  const shelf = (n) => ({ reelShelfRenderer: {
    title: { simpleText: 'Shorts' },
    items: [
      videoCard('aaaaaaaaa0' + n, BAD_ID, '爛的 A' + n).richItemRenderer.content,
      videoCard('bbbbbbbbb0' + n, BAD_ID, '爛的 B' + n).richItemRenderer.content
    ]
  } });

  const data = { contents: { sectionListRenderer: { contents: [
    { itemSectionRenderer: { contents: [shelf(1), shelf(2), shelf(3), shelf(4), shelf(5)] } }
  ] } } };

  const res = Core.filterOut(data, (item) => !!Rules.match(item));
  const left = data.contents.sectionListRenderer.contents;

  check('連續五個區塊:十支影片全部移除', res.removed.length === 10, '移除 ' + res.removed.length);
  check('★ 五個區塊一個空殼都不留(標題也要跟著消失)',
    JSON.stringify(left) === '[]', JSON.stringify(left).slice(0, 160));
}

// --- 情境 I:同一層底下有的區塊該清、有的要留 ---
//
// 上面那條修法不可以矯枉過正:還有影片活著的區塊絕對不能被順手帶走。
{
  Rules.set({ enabled: true, channels: [{ id: BAD_ID, name: '爛頻道' }] });

  const badShelf = { reelShelfRenderer: { title: { simpleText: '全部都是爛的' }, items: [
    videoCard('aaaaaaaaaaa', BAD_ID, '爛的').richItemRenderer.content
  ] } };
  const mixedShelf = { reelShelfRenderer: { title: { simpleText: '有好有壞' }, items: [
    videoCard('bbbbbbbbbbb', BAD_ID, '爛的').richItemRenderer.content,
    videoCard('ccccccccccc', GOOD_ID, '好的').richItemRenderer.content
  ] } };
  const goodShelf = { reelShelfRenderer: { title: { simpleText: '全部都是好的' }, items: [
    videoCard('ddddddddddd', GOOD_ID, '好的').richItemRenderer.content
  ] } };

  const data = { contents: { sectionListRenderer: { contents: [
    { itemSectionRenderer: { contents: [badShelf, mixedShelf, goodShelf] } }
  ] } } };

  Core.filterOut(data, (item) => !!Rules.match(item));
  const shelves = data.contents.sectionListRenderer.contents[0].itemSectionRenderer.contents;

  check('全空的區塊被移除,還有影片的兩個區塊留著',
    shelves.length === 2, '剩 ' + shelves.length + ' 個區塊');
  check('留下來的區塊裡沒有空的',
    shelves.every(function (sh) { return sh.reelShelfRenderer.items.length > 0; }));
  check('混合區塊裡只剩好的那支',
    shelves[0].reelShelfRenderer.items.length === 1
    && shelves[0].reelShelfRenderer.items[0].videoRenderer.videoId === 'ccccccccccc');
}

console.log(bad ? '\n' + bad + ' 項失敗' : '\n全部通過');
process.exit(bad ? 1 : 0);
