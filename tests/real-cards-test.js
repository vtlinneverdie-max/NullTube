// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// 真實卡片結構測試
//
// 這支測試跟其他測試不一樣的地方:**結構不是推測的,是使用者實測抓回來的**。
// 資料來源:2026-08-27 第二次診斷報告(網址 youtube.com/shorts/7B1fsbtwHGI),
// 由攔截器的「原始結構樣本」機制自動附在報告尾端。
//
// 它守住兩件當時發現的事:
//   1. 新版 Shorts 卡片整張 JSON 裡「沒有任何 browseEndpoint」,
//      頻道 ID 只藏在 reelWatchEndpoint.params 的 base64 裡。
//      沒有解出這個,Phase 5 的 Shorts 頻道黑名單就是死的。
//   2. lockupViewModel 裡混著「合輯(Mix)」卡片,它本來就沒有影片 ID、
//      頻道與觀看數,不可以被算成「萃取失敗」。

global.window = {};
require(P('src/core/extract.js'));
const Core = global.window.NullTubeCore;

const cases = [];

// --- 情境 A:真實的新版 Shorts 卡片(頻道 ID 只在 params 裡)---
// 取自實測樣本,只保留與萃取有關的欄位。
cases.push({
  name: 'shortsLockupViewModel(真實結構)— 從 reelWatchEndpoint.params 解出頻道 ID',
  key: 'shortsLockupViewModel',
  raw: {
    entityId: 'shorts-shelf-item-loryDAD_tAE',
    accessibilityText: '每一口都是对味蕾的尊重…, 觀看次數:90萬次 - 播放 Shorts',
    onTap: {
      innertubeCommand: {
        commandMetadata: { webCommandMetadata: { url: '/shorts/loryDAD_tAE', webPageType: 'WEB_PAGE_TYPE_SHORTS' } },
        reelWatchEndpoint: {
          videoId: 'loryDAD_tAE',
          playerParams: '8AEBoAMByAMkuAQFogYVAa3-M48r1a7ZhBA8QvMQdQGysRuHkAcC',
          params: 'CAUwAroBGFVDVlhPWXhmemZuaUZ5T3RrMGY5Z3FSQQ%3D%3D',
          sequenceParams: 'Cgtsb3J5REFEX3RBRSoCGAVQGWgA'
        }
      }
    },
    overlayMetadata: {
      primaryText: { content: '每一口都是对味蕾的尊重' },
      secondaryText: { content: '90萬次觀看' }
    }
  },
  expect: {
    videoId: 'loryDAD_tAE',
    channelId: 'UCVXOYxfzfniFyOtk0f9gqRA',
    itemType: 'shorts',
    isShort: true,
    viewCount: 900000
  }
});

// --- 情境 B:真實的「合輯(Mix)」卡片,不可被當成萃取失敗 ---
cases.push({
  name: 'lockupViewModel(真實結構)— 合輯卡片應辨識為 playlist,不是壞掉的影片',
  key: 'lockupViewModel',
  raw: {
    contentId: 'RDpLBX9vdrtn4',
    contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
    metadata: {
      lockupMetadataViewModel: {
        title: { content: '合輯 - Wanuka - Orgasm Anthem [Official Video]' },
        metadata: { contentMetadataViewModel: { metadataRows: [
          { metadataParts: [{ text: { content: 'Wanuka、natori、亞瑪和其他藝人' } }] }
        ] } }
      }
    },
    itemPlayback: { inlinePlayerData: { onSelect: { innertubeCommand: {
      watchEndpoint: { videoId: 'pLBX9vdrtn4', playlistId: 'RDpLBX9vdrtn4' }
    } } } }
  },
  expect: {
    itemType: 'playlist',
    playlistId: 'RDpLBX9vdrtn4',
    title: '合輯 - Wanuka - Orgasm Anthem [Official Video]',
    isShort: false
  }
});

// --- 情境 C:一般影片卡片不可被誤判成 playlist(回歸)---
cases.push({
  name: 'lockupViewModel — 一般影片仍是 video',
  key: 'lockupViewModel',
  raw: {
    contentId: 'eu_z6-oURyg',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: { title: { content: '一般影片' } } }
  },
  expect: { itemType: 'video', videoId: 'eu_z6-oURyg', playlistId: null, isShort: false }
});

// --- 情境 D:params 裡沒有頻道 ID 時不可亂猜 ---
cases.push({
  name: 'params 解不出頻道 ID 時要回 null,不可硬湊',
  key: 'shortsLockupViewModel',
  raw: {
    entityId: 'shorts-shelf-item-zzzzzzzzzzz',
    onTap: { innertubeCommand: { reelWatchEndpoint: {
      videoId: 'zzzzzzzzzzz',
      params: Buffer.from('這串裡面沒有頻道編號,只是普通內容而已').toString('base64')
    } } },
    overlayMetadata: { primaryText: { content: '無頻道資訊的 Shorts' } }
  },
  expect: { videoId: 'zzzzzzzzzzz', channelId: null, itemType: 'shorts' }
});

// --- 情境 E:舊版 reelItemRenderer 仍正常(回歸)---
cases.push({
  name: 'reelItemRenderer — 舊版 Shorts 不因改動而壞掉',
  key: 'reelItemRenderer',
  raw: {
    videoId: 'oldshorts11',
    headline: { simpleText: '舊版 Shorts' },
    viewCountText: { simpleText: '12萬次觀看' }
  },
  expect: { videoId: 'oldshorts11', itemType: 'shorts', isShort: true, viewCount: 120000 }
});

let bad = 0;
console.log('=== 真實卡片結構(取自實測診斷報告)===');
for (const c of cases) {
  const got = Core.normalize(c.key, c.raw);
  const wrong = [];
  for (const field in c.expect) {
    if (got[field] !== c.expect[field]) {
      wrong.push(field + ': 得到 ' + JSON.stringify(got[field]) + ',預期 ' + JSON.stringify(c.expect[field]));
    }
  }
  if (wrong.length) { bad++; console.log('FAIL  ' + c.name); wrong.forEach(w => console.log('        ' + w)); }
  else console.log('OK    ' + c.name);
}
console.log(bad ? '\n' + bad + ' 項失敗' : '\n全部通過');
process.exit(bad ? 1 : 0);
