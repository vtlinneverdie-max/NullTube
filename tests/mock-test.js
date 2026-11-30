// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// 離線煙霧測試:用模擬的 YouTube 資料結構驗證 extract.js 抓不抓得到、splice 會不會留空
global.window = {};
require(P('src/core/extract.js'));
const Core = global.window.NullTubeCore;


const mock = {
  contents: {
    twoColumnBrowseResultsRenderer: {
      tabs: [{ tabRenderer: { content: { richGridRenderer: { contents: [
        { richItemRenderer: { content: { videoRenderer: {
          videoId: 'aaaaaaaaaaa',
          title: { runs: [{ text: '正常影片' }] },
          ownerText: { runs: [{ text: '好頻道', navigationEndpoint: { browseEndpoint: { browseId: 'UCgoodgoodgoodgoodgood' } } }] },
          viewCountText: { simpleText: '1.2萬次觀看' },
          publishedTimeText: { simpleText: '3 天前' },
          lengthText: { simpleText: '12:34' }
        } } } },
        { richItemRenderer: { content: { shortsLockupViewModel: {
          entityId: 'shorts-shelf-item-bbbbbbbbbbb',
          contentType: 'LOCKUP_CONTENT_TYPE_SHORTS',
          accessibilityText: 'Is this level of accuracy acceptable? #rivals #流量',
          overlayMetadata: {
            primaryText: { content: 'Is this level of accuracy acceptable? #rivals #流量' },
            secondaryText: { content: '3.4M views' }
          },
          onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: 'bbbbbbbbbbb' } } }
        } } } },
        { richItemRenderer: { content: { videoRenderer: {
          videoId: 'ccccccccccc',
          title: { runs: [{ text: '第三支影片' }] },
          shortViewCountText: { simpleText: '532' },
          longBylineText: { runs: [{ text: '農場頻道', navigationEndpoint: { browseEndpoint: { browseId: 'UCfarmfarmfarmfarmfarm' } } }] }
        } } } },
        { continuationItemRenderer: { trigger: 'CONTINUATION_TRIGGER_ON_ITEM_SHOWN' } }
      ] } } } }]
    }
  }
};

console.log('--- 萃取結果 ---');
console.log(JSON.stringify(Core.collect(mock), null, 2));

// 驗證 Phase 2 會用到的移除路徑:由後往前 splice,不留空元素
const hits = [];
Core.walk(mock, (key, r, arr, idx) => { hits.push({ key, arr, idx, id: Core.normalize(key, r).videoId }); });
const noArr = hits.filter(h => !h.arr); if (noArr.length) console.log("警告:有", noArr.length, "筆拿不到 parentArr:", noArr.map(h=>h.key).join(","));
const target = hits.filter(h => h.id === 'bbbbbbbbbbb');
target.sort((a, b) => b.idx - a.idx).forEach(h => h.arr.splice(h.idx, 1));

const rest = mock.contents.twoColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents;
console.log('--- 移除 Shorts 後剩下 ---');
console.log('元素數:', rest.length, '| 有無空洞:', rest.some(x => x == null) ? '有(壞掉)' : '無(正確)');
console.log('剩下的:', rest.map(x => Object.keys(x)[0]).join(', '));
