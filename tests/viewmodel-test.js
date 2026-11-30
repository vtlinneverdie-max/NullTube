// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// 新版 viewModel 卡片萃取測試
//
// 背景:2026-08-27 使用者實測回報,31 支影片全是 lockupViewModel,
// 而 channelId 與 viewCount 100% 抓不到。舊的寫死路徑對新版卡片完全無效。
// 現在改成「快路徑失敗就啟動有限度深度搜尋」,這支測試就是守住這個行為。
//
// 重點:測試刻意用「不同的巢狀位置」放同樣的資料,
// 確認萃取不依賴特定路徑 —— YouTube 改版時才不會又整個失效。

global.window = {};
require(P('src/core/extract.js'));
const Core = global.window.NullTubeCore;

const cases = [];

// --- 情境 A:頻道連結掛在標題列的 commandRuns 裡 ---
cases.push({
  name: 'lockupViewModel — 頻道連結在 metadataRows 的 commandRuns',
  key: 'lockupViewModel',
  raw: {
    contentId: 'eu_z6-oURyg',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: {
      lockupMetadataViewModel: {
        title: { content: '【#博音】EP239' },
        metadata: {
          contentMetadataViewModel: {
            metadataRows: [
              { metadataParts: [{ text: {
                content: '曾博恩',
                commandRuns: [{ onTap: { innertubeCommand: {
                  browseEndpoint: { browseId: 'UCabcabcabcabcabcabcabc', canonicalBaseUrl: '/@bozon' }
                } } }]
              } }] },
              { metadataParts: [
                { text: { content: '15萬次觀看' } },
                { text: { content: '3 天前' } }
              ] }
            ]
          }
        }
      }
    }
  },
  expect: {
    videoId: 'eu_z6-oURyg', channelName: '曾博恩',
    channelId: 'UCabcabcabcabcabcabcabc', channelHandle: '@bozon',
    viewCount: 150000, publishedText: '3 天前'
  }
});

// --- 情境 B:頻道連結只掛在頭像的 rendererContext,而且沒有 UC ID ---
cases.push({
  name: 'lockupViewModel — 只有 @handle 沒有 UC ID(頻道連結在頭像上)',
  key: 'lockupViewModel',
  raw: {
    contentId: 'KGBGXZTQ_KI',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: {
      lockupMetadataViewModel: {
        title: { content: 'Minecraft, But Its Actually One Block' },
        image: { decoratedAvatarViewModel: { rendererContext: { commandContext: {
          onTap: { innertubeCommand: { commandMetadata: { webCommandMetadata: { url: '/@Beppo' } } } }
        } } } },
        metadata: { contentMetadataViewModel: { metadataRows: [
          { metadataParts: [{ text: { content: 'Beppo' } }] },
          { metadataParts: [{ text: { content: '1.2M views' } }, { text: { content: '2 weeks ago' } }] }
        ] } }
      }
    }
  },
  expect: {
    videoId: 'KGBGXZTQ_KI', channelName: 'Beppo',
    channelId: null, channelHandle: '@Beppo',
    viewCount: 1200000, publishedText: '2 weeks ago'
  }
});

// --- 情境 C:Shorts 新版卡片 ---
cases.push({
  name: 'shortsLockupViewModel — 觀看數在 overlayMetadata',
  key: 'shortsLockupViewModel',
  raw: {
    entityId: 'shorts-shelf-item-bbbbbbbbbbb',
    contentType: 'LOCKUP_CONTENT_TYPE_SHORTS',
    onTap: { innertubeCommand: { reelWatchEndpoint: { videoId: 'bbbbbbbbbbb' } } },
    overlayMetadata: {
      primaryText: { content: 'Is this level of accuracy acceptable? #rivals #流量' },
      secondaryText: { content: '3.4M views' }
    }
  },
  expect: { videoId: 'bbbbbbbbbbb', viewCount: 3400000, isShort: true }
});

// --- 情境 D:舊版 videoRenderer 不能因為改動而壞掉 ---
cases.push({
  name: 'videoRenderer — 舊版格式仍正常(回歸測試)',
  key: 'videoRenderer',
  raw: {
    videoId: 'aaaaaaaaaaa',
    title: { runs: [{ text: '正常影片' }] },
    ownerText: { runs: [{ text: '好頻道', navigationEndpoint: { browseEndpoint: {
      browseId: 'UCgoodgoodgoodgoodgood', canonicalBaseUrl: '/@good'
    } } }] },
    viewCountText: { simpleText: '1.2萬次觀看' },
    publishedTimeText: { simpleText: '3 天前' }
  },
  expect: {
    videoId: 'aaaaaaaaaaa', channelName: '好頻道',
    channelId: 'UCgoodgoodgoodgoodgood', viewCount: 12000, publishedText: '3 天前'
  }
});

// --- 情境 E:標題含有 "views" 不可被誤判成觀看數 ---
cases.push({
  name: '標題含 views 不可被誤判成觀看數',
  key: 'lockupViewModel',
  raw: {
    contentId: 'ccccccccccc',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: {
      title: { content: 'My 10 hottest takes and views on modern web dev' },
      metadata: { contentMetadataViewModel: { metadataRows: [
        { metadataParts: [{ text: { content: '某頻道' } }] }
      ] } }
    } }
  },
  expect: { videoId: 'ccccccccccc', viewCount: null }
});

// --- 情境 F:頻道頁(/@xxx/videos)的卡片,第 0 列不是頻道名稱 ---
// 結構取自 2026-08-29 使用者在 /@TeamPokeLab/videos 的真實診斷報告。
// 頻道頁上 YouTube 省略了「頻道名稱」那一列(整頁都是同一個頻道),
// 於是 metadataRows[0] 直接變成「觀看次數 • 發布時間」。
// 修正前 channelName 會被抓成「觀看次數:3904次」,而健康度的
// `channelName 缺` 卻顯示 0 —— 統計說謊比抓不到更糟。
cases.push({
  name: 'lockupViewModel — 頻道頁版面:觀看數不可被當成頻道名稱',
  key: 'lockupViewModel',
  raw: {
    contentId: 'aAVX2MFagtY',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: {
      title: { content: 'How to make a Pokemon 3D card with just 3 cards' },
      metadata: { contentMetadataViewModel: { metadataRows: [
        { metadataParts: [
          { text: { content: '觀看次數：3904次' } },
          { text: { content: '2 個月前' }, accessibilityLabel: '2 個月前' }
        ] }
      ] } }
    } }
  },
  expect: {
    videoId: 'aAVX2MFagtY',
    channelName: '',          // 寧可空著,也不可以填觀看數
    viewCount: 3904,          // 觀看數本身仍要抓得到
    publishedText: '2 個月前'
  }
});

// --- 情境 G:防止修正過頭 —— 名字裡有數字的正常頻道不可被誤刪 ---
// 擋掉的條件是「含數字」且「帶觀看數或時間特徵字」,兩個都要成立。
cases.push({
  name: 'lockupViewModel — 頻道名稱含數字但不是中繼資料列,要保留',
  key: 'lockupViewModel',
  raw: {
    contentId: 'bbbbbbbbbbb',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: {
      title: { content: '某影片' },
      metadata: { contentMetadataViewModel: { metadataRows: [
        { metadataParts: [{ text: { content: '宇宙人 2 號' } }] }
      ] } }
    } }
  },
  expect: { videoId: 'bbbbbbbbbbb', channelName: '宇宙人 2 號' }
});

// --- 情境 H:非 ASCII 的 @handle(2026-08-29 使用者實測回報)---
// 舊寫法是 /^\/(@[\w.\-]+)/,而 JS 的 `\w` 只等於 [A-Za-z0-9_] —— 不含中文。
// 於是中文 handle 的頻道在資料層永遠抓不到 channelHandle:
//   - 診斷報告的 channelHandle 缺漏數會偏高
//   - 只用 @handle 存的黑名單規則擋不到這些頻道
//   - @handle ↔ UC ID 對照表也永遠學不到它們
// 這一條和 shorts-target-test.js 的「★ 中文 @handle」是同一個 bug 的兩端。
cases.push({
  name: '★ 中文 @handle 要抓得到(舊版在這裡是 null)',
  key: 'lockupViewModel',
  raw: {
    contentId: 'ccccccccccc',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    rendererContext: { commandContext: { onTap: { innertubeCommand: {
      commandMetadata: { webCommandMetadata: { url: '/@菜园一只猪-x6f' } }
    } } } },
    metadata: { lockupMetadataViewModel: { title: { content: '世界上最厉害的鸟' } } }
  },
  expect: { videoId: 'ccccccccccc', channelHandle: '@菜园一只猪-x6f' }
});

// --- 情境 I:handle 後面還接路徑時,只取 handle 本身 ---
// canonicalBaseUrl 有時是 `/@某某/videos` 這種形式,不可以把 `/videos` 也吃進去。
cases.push({
  name: '★ /@中文/videos 只取到 handle 本身',
  key: 'lockupViewModel',
  raw: {
    contentId: 'ddddddddddd',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    rendererContext: { commandContext: { onTap: { innertubeCommand: {
      commandMetadata: { webCommandMetadata: { url: '/@夢鳩思Nuntius/videos' } }
    } } } },
    metadata: { lockupMetadataViewModel: { title: { content: '某影片' } } }
  },
  expect: { videoId: 'ddddddddddd', channelHandle: '@夢鳩思Nuntius' }
});

// --- 情境 J:★ 新版側邊欄 —— 顯示文字裡已經沒有「觀看」兩個字 ---
//
// 2026-08-29 使用者實測回報:開了「觀看數低於 500 就擋」,
// watch 頁右側推薦欄一支 14 觀看的影片照樣出現。
// 診斷報告顯示 viewCount 缺 60/96,而且全部集中在 lockupViewModel。
//
// 下面這段結構是**從使用者的診斷報告原封不動抄下來的**:
// YouTube 把「觀看次數」從顯示文字裡拿掉、改用一個 ▷ 圖示表示,
// 只剩 accessibilityLabel 與 leadingIcon 還看得出這是觀看數。
cases.push({
  name: '★ 新版 metadataPart:文字只有「1.3萬」,靠 accessibilityLabel 認出是觀看數',
  key: 'lockupViewModel',
  raw: {
    contentId: 'DuOawhQBWzw',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: {
      title: { content: '有點變態 但在銹湖卻很合理' },
      metadata: { contentMetadataViewModel: { metadataRows: [
        { metadataParts: [{ text: { content: '老Biu' } }] },
        { metadataParts: [
          {
            text: { content: '1.3萬' },
            accessibilityLabel: '觀看次數：1.3萬次',
            leadingIcon: { name: 'PLAY_ARROW_OUTLINED', height: 12, width: 12 }
          },
          { text: { content: '7 天前' }, accessibilityLabel: '7 天前' }
        ] }
      ] } }
    } }
  },
  expect: { videoId: 'DuOawhQBWzw', viewCount: 13000, channelName: '老Biu', publishedText: '7 天前' }
});

// 就是這一支讓使用者發現問題的:14 觀看,門檻 500 卻沒擋掉
cases.push({
  name: '★ 低觀看數(14)也要抓得到 —— 這支就是漏擋的那一支',
  key: 'lockupViewModel',
  raw: {
    contentId: 'eeeeeeeeeee',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: {
      title: { content: '社群在地的專屬平台來了!微笑聯盟 GoSmile.tw 正式上線' },
      metadata: { contentMetadataViewModel: { metadataRows: [
        { metadataParts: [{ text: { content: '微笑聯盟Gosmile' } }] },
        { metadataParts: [
          { text: { content: '14' }, accessibilityLabel: '觀看次數：14次',
            leadingIcon: { name: 'PLAY_ARROW_OUTLINED' } },
          { text: { content: '5 天前' }, accessibilityLabel: '5 天前' }
        ] }
      ] } }
    } }
  },
  expect: { videoId: 'eeeeeeeeeee', viewCount: 14 }
});

// 只有圖示、沒有 accessibilityLabel 時也要認得(YouTube 哪天把 label 拿掉的退路)
cases.push({
  name: '★ 只靠 leadingIcon = PLAY_ARROW_OUTLINED 也要認得出觀看數',
  key: 'lockupViewModel',
  raw: {
    contentId: 'fffffffffff',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: {
      title: { content: '某影片' },
      metadata: { contentMetadataViewModel: { metadataRows: [
        { metadataParts: [
          { text: { content: '327' }, leadingIcon: { name: 'PLAY_ARROW_OUTLINED' } }
        ] }
      ] } }
    } }
  },
  expect: { videoId: 'fffffffffff', viewCount: 327 }
});

// --- 情境 K:★ 防止修正過頭 ---
// 新的認法只要「有 accessibilityLabel 或 ▷ 圖示」就採信,
// 所以一定要確認**時間那一段不會被當成觀看數**(它也有 accessibilityLabel)。
cases.push({
  name: '★ 只有時間那一段時,不可以把「5」當成觀看數',
  key: 'lockupViewModel',
  raw: {
    contentId: 'ggggggggggg',
    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: {
      title: { content: '沒有觀看數的影片' },
      metadata: { contentMetadataViewModel: { metadataRows: [
        { metadataParts: [{ text: { content: '某頻道' } }] },
        { metadataParts: [
          { text: { content: '5 天前' }, accessibilityLabel: '5 天前' }
        ] }
      ] } }
    } }
  },
  expect: { videoId: 'ggggggggggg', viewCount: null, publishedText: '5 天前' }
});

let bad = 0;
console.log('=== 新版 viewModel 卡片萃取 ===');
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
