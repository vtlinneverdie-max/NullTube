/**
 * NullTube — 資料萃取核心 (extract.js)
 *
 * 職責:
 *   把 YouTube 的 InnerTube JSON(browse / next / player / ytInitialData)
 *   走訪一遍,找出「一個影片項目」對應的節點,並抽出後續各 Phase 需要的欄位。
 *
 * 為什麼獨立成一支檔案:
 *   攔截器(inject/interceptor.js)跑在頁面主世界,
 *   background service worker 之後也需要同一套欄位定義。
 *   共用同一份萃取邏輯,才不會兩邊對「什麼是影片」的認知不一致。
 *
 * 注意:此檔案在 MAIN world 執行,會與頁面共用 window,
 *       所以一律掛在 window.NullTubeCore 底下,不污染全域。
 */
(function () {
  'use strict';

  // 已經載入過就不重複定義(YouTube 的 SPA 換頁不會重跑,但保險起見)
  if (window.NullTubeCore) return;

  /**
   * 代表「一個可過濾項目」的 renderer key。
   * YouTube 會隨改版新增,發現漏抓時往這裡加即可。
   */
  const ITEM_KEYS = new Set([
    // 一般影片
    'videoRenderer',            // 搜尋結果、部分首頁
    'gridVideoRenderer',        // 頻道頁、格狀版面
    'compactVideoRenderer',     // 觀看頁側邊推薦
    'playlistVideoRenderer',    // 播放清單內
    'videoWithContextRenderer', // 行動版 m.youtube.com
    'promotedVideoRenderer',    // 廣告影片
    'movieRenderer',            // 電影
    // Shorts
    'reelItemRenderer',         // 舊版 Shorts 項目
    'shortsLockupViewModel',    // 新版 Shorts 項目(2024 後主流)
    // 新版通用卡片(YouTube 正在逐步遷移到 viewModel 架構)
    'lockupViewModel',
    // 頻道卡片本身。搜尋結果會直接列出頻道,不把它算成可過濾項目的話,
    // 使用者封鎖了頻道、搜尋卻還是看得到那個頻道 —— 2026-08-27 實測回報的問題。
    'channelRenderer',
    'gridChannelRenderer'
  ]);

  /**
   * 走訪時要略過的 key,避免鑽進超大又無關的子樹,浪費 CPU。
   */
  const SKIP_KEYS = new Set([
    'thumbnail', 'thumbnails', 'richThumbnail', 'movingThumbnailRenderer',
    'trackingParams', 'clickTrackingParams', 'loggingDirectives',
    'accessibility', 'style', 'icon', 'iconType'
  ]);

  /** 走訪深度上限,防止異常資料造成無窮遞迴或效能爆炸 */
  const MAX_DEPTH = 30;

  // ---------------------------------------------------------------
  // 文字 / 數字工具
  // ---------------------------------------------------------------

  /**
   * 取出 YouTube 各種文字結構的純文字。
   * 支援三種格式:
   *   { simpleText: "..." }              舊格式
   *   { runs: [{text:"..."}, ...] }      舊格式(含連結)
   *   { content: "..." }                 新版 viewModel 格式
   */
  function textOf(node) {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (typeof node.simpleText === 'string') return node.simpleText;
    if (typeof node.content === 'string') return node.content;
    if (Array.isArray(node.runs)) {
      let out = '';
      for (const r of node.runs) if (r && typeof r.text === 'string') out += r.text;
      return out;
    }
    return '';
  }

  /**
   * 把 "1.2萬次觀看" / "1.2M views" / "3,456" 這類文字轉成數字。
   * 轉不出來回傳 null(Phase 3 的門檻比對會把 null 視為「未知,不判定」)。
   */
  function parseCount(text) {
    if (typeof text !== 'string' || !text) return null;
    const s = text.replace(/,/g, '').replace(/\s/g, '');
    // 一次抓「數字 + 緊接的單位字母」,避免被後面的 views / 次觀看 干擾
    const m = s.match(/(\d+(?:\.\d+)?)([KkMmBb])?/);
    if (!m) return null;
    let n = parseFloat(m[1]);
    if (!isFinite(n)) return null;

    // 中日文單位優先(1.2萬次觀看 / 3.4億次觀看)
    if (s.indexOf('億') !== -1) return Math.round(n * 1e8);
    if (s.indexOf('萬') !== -1 || s.indexOf('万') !== -1) return Math.round(n * 1e4);
    if (s.indexOf('千') !== -1) return Math.round(n * 1e3);

    // 英文單位。大寫一律採信(YouTube 用 3.4M / 12K);
    // 小寫只在後面不接字母時才採信,免得把德文 "3 kommentare" 誤判成 3000。
    const suffix = m[2];
    if (suffix) {
      const rest = s.slice(m.index + m[0].length);
      const trusted = suffix === suffix.toUpperCase() || !/^[a-zA-Z]/.test(rest);
      if (trusted) {
        const up = suffix.toUpperCase();
        if (up === 'B') n *= 1e9;
        else if (up === 'M') n *= 1e6;
        else if (up === 'K') n *= 1e3;
      }
    }
    return Math.round(n);
  }

  /** 安全取巢狀屬性,path 用點字串,例如 'a.b.0.c' */
  function dig(obj, path) {
    let cur = obj;
    for (const key of path.split('.')) {
      if (cur == null) return undefined;
      cur = cur[key];
    }
    return cur;
  }

  /**
   * 從 base64 字串裡挖出 UC 開頭的頻道 ID。
   *
   * 為什麼需要這招:
   *   2026-08-27 第二次實測證實,新版 Shorts 卡片(shortsLockupViewModel)
   *   整張卡片的 JSON 裡**沒有任何一個 browseEndpoint**,深度搜尋再深也找不到,
   *   頻道 ID 只存在於 reelWatchEndpoint.params 這串 base64 protobuf 裡。
   *   實例:params = "CAUwAroBGFVDVlhPWXhmemZuaUZ5T3RrMGY5Z3FSQQ%3D%3D"
   *         解碼後 = "\b\x050\x02º\x01\x18UCVXOYxfzfniFyOtk0f9gqRA"
   *   沒有這一段,Phase 5 的 Shorts 頻道黑名單就是死的。
   *
   *   不做完整的 protobuf 解析 —— 那是過度工程,而且 YouTube 一改欄位編號就壞。
   *   直接在解碼後的位元組裡找 UC + 22 字元的樣式即可,成本低又耐改版。
   */
  function ucFromBase64(s) {
    if (typeof s !== 'string' || s.length < 24 || s.length > 512) return undefined;
    let raw;
    try {
      // params 常帶 URL 編碼(%3D 是 '='),而且是 base64url(- _ 取代 + /)
      let b = decodeURIComponent(s).replace(/-/g, '+').replace(/_/g, '/');
      while (b.length % 4) b += '=';
      raw = decodeBase64(b);
    } catch (e) { return undefined; }
    if (!raw) return undefined;
    const m = raw.match(/UC[A-Za-z0-9_-]{22}/);
    return m ? m[0] : undefined;
  }

  /** base64 解碼。瀏覽器用 atob,Node(離線測試)用 Buffer。 */
  function decodeBase64(b) {
    if (typeof atob === 'function') return atob(b);
    if (typeof Buffer !== 'undefined') return Buffer.from(b, 'base64').toString('latin1');
    return '';
  }

  // ---------------------------------------------------------------
  // 欄位萃取
  // ---------------------------------------------------------------

  /** 從各種可能位置找出 videoId */
  function findVideoId(r) {
    return r.videoId
      || dig(r, 'navigationEndpoint.watchEndpoint.videoId')
      || dig(r, 'navigationEndpoint.reelWatchEndpoint.videoId')
      || dig(r, 'onTap.innertubeCommand.reelWatchEndpoint.videoId')
      || dig(r, 'onTap.innertubeCommand.watchEndpoint.videoId')
      || dig(r, 'inlinePlayerData.onVisible.innertubeCommand.reelWatchEndpoint.videoId')
      || (typeof r.contentId === 'string' && /VIDEO|SHORT/.test(String(r.contentType || '')) ? r.contentId : undefined)
      || (typeof r.entityId === 'string' ? (r.entityId.match(/([\w-]{11})$/) || [])[1] : undefined)
      || null;
  }

  /** 標題 */
  function findTitle(r) {
    return textOf(r.title)
      || textOf(r.headline)
      || textOf(dig(r, 'overlayMetadata.primaryText'))                       // shortsLockupViewModel
      || textOf(dig(r, 'metadata.lockupMetadataViewModel.title'))            // lockupViewModel
      || textOf(dig(r, 'accessibility.accessibilityData.label'))
      || (typeof r.accessibilityText === 'string' ? r.accessibilityText : '')
      || '';
  }

  /**
   * 頻道名稱。
   *
   * === 為什麼最後那條路徑要再驗一次 ===
   * `metadataRows.0` 在**首頁/搜尋頁**的卡片上是頻道名稱那一列,
   * 但在**頻道頁**(/@xxx/videos)的卡片上,YouTube 省略了頻道那一列
   * ——反正整頁都是同一個頻道——於是第 0 列直接變成
   * 「觀看次數:3904次 • 2 個月前」。
   *
   * 2026-08-29 實測抓到:頻道頁的兩支影片,channelName 都被抓成
   * 「觀看次數:3904次」,而報告上的 `channelName 缺` 卻是 0。
   * **健康度因此在說謊** —— 這比抓不到還糟,因為它會掩蓋真正的死角。
   *
   * 所以照 `findPublishedText()` 的既有慣例,把「明顯是別的欄位」的候選擋掉:
   * 看起來像觀看數、或像「N 個月前」的,一律不採信,寧可回傳空字串。
   * 誤傷風險極低(得有頻道真的取名叫「觀看次數」之類的)。
   */
  function findChannelName(r) {
    const fast = textOf(r.ownerText) || textOf(r.longBylineText) || textOf(r.shortBylineText);
    if (fast) return fast;
    const row = textOf(dig(r, 'metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows.0.metadataParts.0.text'));
    if (!row) return '';
    // 含數字又帶觀看數/時間特徵字的,是被挪上來的中繼資料列,不是頻道名稱
    if (/\d/.test(row) && (VIEW_RE.test(row) || AGO_RE.test(row))) return '';
    return row;
  }

  /**
   * 在一個項目節點底下做「有限度的深度搜尋」。
   *
   * 為什麼需要這個:
   *   YouTube 正在把舊的 xxxRenderer 換成新的 xxxViewModel,
   *   欄位位置變得又深又不固定。寫死路徑的話 YouTube 一改版就全部失效
   *   —— 2026-08-27 的實測就是這樣:31 支影片的 channelId 與 viewCount
   *   100% 抓不到,因為它們全是新版的 lockupViewModel。
   *
   *   所以策略是:先走「已知的快路徑」(便宜),失敗才啟動這個搜尋(較貴但可靠)。
   *
   * @param {object}   root     項目節點
   * @param {function} test     對每個物件呼叫,回傳非 undefined 就是找到了
   * @param {number}   maxDepth 深度上限,控制成本
   */
  function scan(root, test, maxDepth) {
    if (!root || typeof root !== 'object') return undefined;
    const limit = maxDepth || 10;
    const stack = [[root, 0]];
    while (stack.length) {
      const frame = stack.pop();
      const node = frame[0], depth = frame[1];
      if (!node || typeof node !== 'object' || depth > limit) continue;

      const hit = test(node);
      if (hit !== undefined) return hit;

      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i--) {
          if (node[i] && typeof node[i] === 'object') stack.push([node[i], depth + 1]);
        }
      } else {
        for (const k in node) {
          if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
          if (SKIP_KEYS.has(k)) continue;
          const v = node[k];
          if (v && typeof v === 'object') stack.push([v, depth + 1]);
        }
      }
    }
    return undefined;
  }

  /**
   * 深度搜尋的上限。
   * 實測發現 lockupViewModel 的頻道連結會埋到第 13 層:
   *   metadata → lockupMetadataViewModel → metadata → contentMetadataViewModel
   *   → metadataRows[0] → metadataParts[0] → text → commandRuns[0]
   *   → onTap → innertubeCommand → browseEndpoint
   * 留一點餘裕設 20。SKIP_KEYS 已經把縮圖、追蹤參數那些大子樹擋掉了,
   * 實際要走的節點不多。
   */
  const SCAN_DEPTH = 20;

  /** 觀看數文字的特徵字(涵蓋常見語系,使用者可能切換介面語言) */
  const VIEW_RE = /觀看|观看|次播放|views?|視聴|재생|조회|vues|Aufruf|visualiza|просмотр|مشاهد/i;
  /** 發布時間的特徵字 */
  const AGO_RE = /前|ago|vor\s|hace\s|il y a|전/i;

  /** 頻道 ID(UC 開頭)。Phase 2 的頻道黑名單靠這個,比名稱可靠得多。 */
  function findChannelId(r) {
    // 頻道卡片自己就帶著 channelId,這是最直接的一條
    if (typeof r.channelId === 'string' && r.channelId.indexOf('UC') === 0) return r.channelId;

    // 快路徑:舊版 renderer 的固定位置
    const paths = [
      'ownerText.runs.0.navigationEndpoint.browseEndpoint.browseId',
      'longBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId',
      'shortBylineText.runs.0.navigationEndpoint.browseEndpoint.browseId',
      'channelThumbnailSupportedRenderers.channelThumbnailWithLinkRenderer.navigationEndpoint.browseEndpoint.browseId'
    ];
    for (const p of paths) {
      const v = dig(r, p);
      if (typeof v === 'string' && v.startsWith('UC')) return v;
    }

    // 慢路徑:新版 viewModel。頻道連結可能掛在標題列的 commandRuns、
    // 也可能掛在頭像的 rendererContext,位置不固定,直接找 browseEndpoint。
    const found = scan(r, function (n) {
      const be = n.browseEndpoint;
      if (be && typeof be.browseId === 'string' && be.browseId.indexOf('UC') === 0) return be.browseId;
      if (typeof n.browseId === 'string' && n.browseId.indexOf('UC') === 0) return n.browseId;
      return undefined;
    }, SCAN_DEPTH);
    if (found) return found;

    // 最後一招:新版 Shorts 卡片根本沒有 browseEndpoint,
    // 頻道 ID 只藏在 reelWatchEndpoint.params 的 base64 裡(見 ucFromBase64 的說明)。
    // 只對「確定是導播端點」的 params 解碼,不要見到 params 就亂解 —— 那太貴也容易誤判。
    const fromParams = scan(r, function (n) {
      const rw = n.reelWatchEndpoint || n.watchEndpoint;
      if (rw && typeof rw.params === 'string') {
        const uc = ucFromBase64(rw.params);
        if (uc) return uc;
      }
      // 有些版本把 params 跟 videoId 平放在同一層
      if (typeof n.params === 'string' && typeof n.videoId === 'string') {
        const uc2 = ucFromBase64(n.params);
        if (uc2) return uc2;
      }
      return undefined;
    }, SCAN_DEPTH);
    return fromParams || null;
  }

  /**
   * 觀看數文字。Phase 3 的行為訊號過濾完全靠這個當輸入。
   * Shorts 的觀看數在 overlayMetadata.secondaryText,
   * 新版 lockupViewModel 則散在 contentMetadataViewModel 的某一列裡。
   */
  function findViewCountText(r) {
    const fast = textOf(r.viewCountText)
      || textOf(r.shortViewCountText)
      || textOf(dig(r, 'overlayMetadata.secondaryText'));
    if (fast) return fast;

    // 慢路徑 1:掃 viewModel 的中繼資料列,找「文字裡就有觀看兩個字」的那一段。
    // 三個條件同時成立才採信,避免把標題誤判成觀看數:
    //   1. 含有觀看數的特徵字   2. 解析得出數字   3. 夠短
    const found = scan(r, function (n) {
      const s = n.content;
      if (typeof s !== 'string' || s.length > 32) return undefined;
      if (!VIEW_RE.test(s)) return undefined;
      if (parseCount(s) == null) return undefined;
      return s;
    }, SCAN_DEPTH);
    if (found) return found;

    // ---------------------------------------------------------------
    // 慢路徑 2:新版 metadataPart —— **顯示文字裡已經沒有「觀看」了**
    // ---------------------------------------------------------------
    //
    // 2026-08-29 實測(使用者回報「開了門檻卻沒擋掉 14 觀看的影片」):
    // 觀看數缺 60/96,而且全部集中在 lockupViewModel。真實結構長這樣:
    //
    //   { "text": { "content": "1.3萬" },
    //     "accessibilityLabel": "觀看次數：1.3萬次",
    //     "leadingIcon": { "name": "PLAY_ARROW_OUTLINED" } }
    //
    // YouTube 把「觀看次數」從顯示文字裡拿掉、改用一個 ▷ 圖示表示,
    // 於是慢路徑 1 的「文字必須含觀看」永遠不成立 —— 整批被判定成沒有觀看數。
    //
    // 幸好同一個節點上有兩個獨立的線索,兩個都認(其中一個被 YouTube 改掉還有另一個):
    //   ① accessibilityLabel 仍然寫著「觀看次數」(給螢幕閱讀器用的,不會為了版面而省略)
    //   ② leadingIcon.name 是 PLAY_ARROW_OUTLINED(那個 ▷ 圖示)
    //
    // 仍然要求「解析得出數字」且「夠短」,所以標題、頻道名不會被誤認。
    // 回傳的是**顯示文字**而不是 accessibilityLabel —— 那才是使用者眼睛看到的東西,
    // 診斷報告上比較好對照。兩者解析出來的數字一樣(parseCount 吃得下「萬」)。
    const byLabel = scan(r, function (n) {
      const t = n.text;
      const s = t && typeof t.content === 'string' ? t.content : null;
      if (!s || s.length > 32) return undefined;
      const label = (typeof n.accessibilityLabel === 'string' && n.accessibilityLabel)
        || (t && typeof t.accessibilityLabel === 'string' && t.accessibilityLabel) || '';
      const icon = n.leadingIcon && typeof n.leadingIcon.name === 'string' ? n.leadingIcon.name : '';
      if (!VIEW_RE.test(label) && icon !== 'PLAY_ARROW_OUTLINED') return undefined;
      if (parseCount(s) == null) return undefined;
      return s;
    }, SCAN_DEPTH);
    return byLabel || '';
  }

  /**
   * 頻道代號(@handle)。
   *
   * 有些新版卡片只給 /@someone 這種連結,拿不到 UC 開頭的 ID。
   * Phase 2 的黑名單因此要能接受兩種識別方式:UC ID 或 @handle。
   * 兩個都抓不到才算真的認不出這個頻道。
   *
   * === 為什麼不用 `\w` 列舉合法字元(2026-08-29 實測 bug)===
   *
   * 舊寫法是 `/^\/(@[\w.\-]+)/`。JS 的 `\w` **只等於 [A-Za-z0-9_]**,不含中文。
   * YouTube 的 @handle 允許 Unicode(例如 `@菜园一只猪-x6f`),
   * 這種頻道的 handle 在舊寫法下永遠抓不到 —— 於是:
   *   - 診斷報告的 `channelHandle` 缺漏數會偏高
   *   - 只用 @handle 存的黑名單規則擋不到這些頻道
   *   - @handle ↔ UC ID 對照表也永遠學不到它們
   * 現在反過來寫成「@ 之後一路吃到路徑分隔符為止」,不再列舉合法字元。
   * (bridge.js 的 `handleFromUrl()` 是同一套規則,兩邊要一起改。)
   */
  const HANDLE_PATH_RE = /^\/(@[^\/?#&\s]+)/;

  function handleFromUrl(u) {
    if (typeof u !== 'string') return null;
    const m = u.match(HANDLE_PATH_RE);
    if (!m) return null;
    let h = m[1];
    if (h.indexOf('%') !== -1) {
      // 壞掉的編碼會丟例外,那就用原樣,不要整個放棄
      try { h = decodeURIComponent(h); } catch (e) { /* 用原樣 */ }
    }
    // handle 上限 30 字,留寬一點但仍要有上限
    return (h.length > 1 && h.length <= 64) ? h : null;
  }

  function findChannelHandle(r) {
    const found = scan(r, function (n) {
      let u = n.canonicalBaseUrl;
      if (typeof u !== 'string') {
        const wcm = n.webCommandMetadata;
        u = wcm && typeof wcm.url === 'string' ? wcm.url : undefined;
      }
      if (typeof u !== 'string') return undefined;
      return handleFromUrl(u) || undefined;
    }, SCAN_DEPTH);
    return found || null;
  }

  /** 發布時間文字(例:3 天前)。Phase 3 的「發布頻率」訊號會用到。 */
  function findPublishedText(r) {
    const fast = textOf(r.publishedTimeText);
    if (fast) return fast;
    const found = scan(r, function (n) {
      const s = n.content;
      if (typeof s !== 'string' || s.length > 24) return undefined;
      if (!AGO_RE.test(s) || !/\d/.test(s)) return undefined;
      if (VIEW_RE.test(s)) return undefined;   // 別把觀看數當成時間
      return s;
    }, SCAN_DEPTH);
    return found || '';
  }

  // 直播狀態的結構性標記。
  // **刻意只看 style / badgeStyle 這類列舉字串,不看畫面上的文字** ——
  // 「直播」「現正播放」「LIVE」會隨介面語言變,列舉值不會。
  //
  //   BADGE_STYLE_TYPE_LIVE_NOW              舊版 videoRenderer 的角標
  //   THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE     新版 lockupViewModel 的縮圖角標
  //   LIVE                                   thumbnailOverlayTimeStatusRenderer.style
  //
  // 結尾錨定是必要的:LIVE_STREAM_OFFLINE 這種值**不是**直播中,不能誤中。
  const LIVE_STYLE_RE = /(^|_)LIVE(_NOW)?$/;
  const UPCOMING_STYLE_RE = /(^|_)UPCOMING$/;

  /**
   * 這張卡片是不是直播 / 即將直播(含首播)。
   *
   * @return {'live'|'upcoming'|null}
   *
   * === 為什麼要有這個欄位(Phase 3 的第一個決定)===
   *
   * 直播卡片顯示的是「N 人正在觀看」的**瞬間值**,跟一般影片的**累計觀看數**
   * 根本不是同一種東西:一個優質直播剛開台也可能只有 5 人在線。
   * 加上 YouTube 本身常出錯(已結束的直播還掛在首頁、首播顯示 0、人數不更新),
   * 那些是平台的 bug,不是內容品質訊號。
   *
   * 所以 NullTube **不解析直播的觀看人數**,改成提供「整類直播開關」。
   * 這也讓 PROGRESS.md 裡「直播抓不到 viewCount」那個阻塞問題自動消失 ——
   * 行為訊號從一開始就不把直播當輸入。
   *
   * 已結束、變回一般影片的重播不算直播:角標會變回時長,
   * 累計觀看數也正常,本來就該走一般影片的規則。
   */
  /**
   * 直播偵測專用的走訪。
   *
   * **不能直接用上面那個 scan()** —— 它的 SKIP_KEYS 會跳過 `thumbnail`,
   * 而直播角標偏偏就掛在縮圖的疊加層裡:
   *   contentImage → thumbnailViewModel → overlays[] →
   *   thumbnailOverlayBadgeViewModel → thumbnailBadges[] → badgeStyle
   * 舊版則是 videoRenderer.thumbnailOverlays[].thumbnailOverlayTimeStatusRenderer.style。
   *
   * 這裡改成只跳過「確定跟角標無關又很肥」的子樹(圖片網址、追蹤參數、
   * 中繼資料列),縮圖本身一定要進去。深度上限壓在 12,成本仍然很低。
   */
  const LIVE_SKIP = new Set([
    'thumbnails', 'trackingParams', 'clickTrackingParams', 'loggingDirectives',
    'accessibility', 'metadata', 'lockupMetadataViewModel', 'menu', 'sources'
  ]);

  function scanLive(root, test) {
    if (!root || typeof root !== 'object') return undefined;
    const stack = [[root, 0]];
    while (stack.length) {
      const frame = stack.pop();
      const node = frame[0], depth = frame[1];
      if (!node || typeof node !== 'object' || depth > 12) continue;

      const hit = test(node);
      if (hit !== undefined) return hit;

      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i--) {
          if (node[i] && typeof node[i] === 'object') stack.push([node[i], depth + 1]);
        }
      } else {
        for (const k in node) {
          if (!Object.prototype.hasOwnProperty.call(node, k)) continue;
          if (LIVE_SKIP.has(k)) continue;
          const v = node[k];
          if (v && typeof v === 'object') stack.push([v, depth + 1]);
        }
      }
    }
    return undefined;
  }

  function findLiveState(r) {
    // 最快的路徑:欄位就平放在 renderer 上
    if (r.isLiveNow === true || r.isLive === true) return 'live';
    if (r.upcomingEventData) return 'upcoming';

    let upcoming = false;
    const live = scanLive(r, function (n) {
      if (n.upcomingEventData) { upcoming = true; return undefined; }
      if (n.isLiveNow === true) return true;
      const a = n.style, b = n.badgeStyle;
      if (typeof a === 'string') {
        if (LIVE_STYLE_RE.test(a)) return true;
        if (UPCOMING_STYLE_RE.test(a)) upcoming = true;
      }
      if (typeof b === 'string') {
        if (LIVE_STYLE_RE.test(b)) return true;
        if (UPCOMING_STYLE_RE.test(b)) upcoming = true;
      }
      return undefined;   // 回 undefined 才會繼續往下掃
    });

    if (live) return 'live';      // 直播中優先於即將開始
    return upcoming ? 'upcoming' : null;
  }

  /**
   * 只給診斷報告用的「疑似直播」判斷,**絕不拿來過濾**。
   *
   * 用途是稽核上面那組結構性偵測有沒有漏網:直播卡片的觀看數文字寫的是
   * 「N 人正在觀看」而不是「N 次觀看」。如果某張卡片文字看起來是直播、
   * liveState 卻是 null,就代表 YouTube 換了角標結構,我們沒認出來。
   * 報告會把這個數字印出來,不讓它靜靜地變成漏擋。
   */
  const LIVE_TEXT_RE = /正在觀看|正在观看|watching|시청 중|人在看/i;

  function looksLiveByText(item) {
    return LIVE_TEXT_RE.test(String(item.viewCountText || ''));
  }

  /**
   * 判斷這張卡片到底是「影片」還是別的東西。
   *
   * 為什麼需要:
   *   2026-08-27 第二次實測發現,首頁/觀看頁的 lockupViewModel 裡混著
   *   「合輯(Mix)」與播放清單卡片 —— 它們**本來就沒有** videoId、
   *   頻道 ID 與觀看數,卻被算進「欄位缺失」統計,看起來像萃取壞掉,
   *   實際上是統計把不同種類的卡片混在一起。
   *
   *   分類出來之後:
   *   - 欄位健康度只統計真正的影片/Shorts,數字才有意義
   *   - Phase 2 的規則也要分開處理(播放清單不能用觀看數門檻過濾)
   */
  function findItemType(rendererKey, r) {
    if (rendererKey === 'channelRenderer' || rendererKey === 'gridChannelRenderer') return 'channel';
    const ct = String(r.contentType || '');
    if (/PLAYLIST|ALBUM|PODCAST|EPISODE_LIST|MIX/.test(ct)) return 'playlist';
    if (/CHANNEL/.test(ct)) return 'channel';
    if (/POST/.test(ct)) return 'post';
    if (rendererKey === 'reelItemRenderer' || rendererKey === 'shortsLockupViewModel'
      || /SHORT/.test(ct)) return 'shorts';
    if (/VIDEO|MOVIE/.test(ct)) return 'video';
    // 沒有 contentType 時看 contentId 的字首:
    // RD = Mix、PL/UU/OLAK = 播放清單、UC = 頻道
    const cid = typeof r.contentId === 'string' ? r.contentId : '';
    if (/^(RD|PL|UU|OLAK|LL|FL)/.test(cid)) return 'playlist';
    if (/^UC/.test(cid)) return 'channel';
    return 'video';
  }

  /** 播放清單/合輯卡片的識別碼(影片卡片沒有這個欄位) */
  function findPlaylistId(r) {
    if (typeof r.contentId === 'string' && /^(RD|PL|UU|OLAK|LL|FL)/.test(r.contentId)) return r.contentId;
    const p = dig(r, 'navigationEndpoint.watchEndpoint.playlistId')
      || dig(r, 'onTap.innertubeCommand.watchEndpoint.playlistId');
    return typeof p === 'string' ? p : null;
  }

  /**
   * 把一個 renderer 節點整理成 NullTube 內部統一格式。
   * 這個結構是之後所有 Phase 的規則比對輸入,欄位一旦定下就盡量別改。
   */
  function normalize(rendererKey, r) {
    const viewText = findViewCountText(r);
    const itemType = findItemType(rendererKey, r);
    const liveState = findLiveState(r);
    return {
      kind: rendererKey,
      itemType: itemType,
      playlistId: itemType === 'playlist' ? findPlaylistId(r) : null,
      videoId: findVideoId(r),
      title: findTitle(r),
      channelName: findChannelName(r),
      channelId: findChannelId(r),
      channelHandle: findChannelHandle(r),
      viewCountText: viewText,
      viewCount: parseCount(viewText),
      publishedText: findPublishedText(r),
      lengthText: textOf(r.lengthText) || '',
      isShort: itemType === 'shorts',
      // Phase 3:'live'(直播中)/ 'upcoming'(即將開始、首播)/ null(一般影片)
      liveState: liveState,
      isLive: liveState != null
    };
  }

  // ---------------------------------------------------------------
  // 走訪
  // ---------------------------------------------------------------

  /**
   * 深度走訪 JSON,對每個影片項目節點呼叫
   *   visit(rendererKey, rendererObject, parentArray, index, wrapperObject)
   *
   * 之所以把 parentArray / index 一併傳出去,是為了 Phase 2:
   * 「零殘留」要求我們直接對承載該項目的陣列做 splice,
   * 而不是把節點改成空物件(那會在版面上留下空格)。
   */
  function walk(root, visit) {
    if (!root || typeof root !== 'object') return;

    // 用明確的堆疊取代遞迴,避免深層結構爆 call stack,也比較好控制成本。
    // 子節點一律「反向推入」,這樣 pop 出來才會是原本的文件順序,
    // log 讀起來跟畫面順序一致,Phase 2 的補量判斷也才對得上位置。
    //
    // 每個 frame 都帶著「路徑上最近的那個陣列 + 索引」。
    // 這點很關鍵:YouTube 常把影片包好幾層,例如
    //   contents[3].richItemRenderer.content.videoRenderer
    // 真正要 splice 的是 contents[3](整個外殼),
    // 而不是 videoRenderer 自己 —— 只挖掉內層會留下一個空殼子,
    // 那就是我們絕對不能出現的「空格」。
    // anchor 是一個單向鏈結:{ arr, idx, el, up }
    //   arr/idx = 承載這個項目的外殼在哪個陣列的第幾格
    //   el      = **那個外殼元素本身**。索引會因為兄弟被移除而位移,
    //             元素不會 —— 往上清空殼時一定要用它,不能用 idx 去取。
    //             (2026-08-29 的空殼 bug 就是因為用了 idx,見 pruneEmpty)
    //   up      = 「那個陣列本身」又被誰承載(再上一層的外殼)
    //
    // 為什麼要往上串:
    //   假設首頁的 Shorts 區塊裡 17 支全部被擋掉,把 17 格都 splice 之後,
    //   那個區塊會變成一個「有標題、沒內容」的空殼 —— 畫面上就是一塊空白,
    //   這正是「零殘留」原則明令禁止的東西。
    //   有了 up,就能在子陣列清空之後,把承載它的整個區塊也一併移除。
    const stack = [{ node: root, depth: 0, anchor: null }];

    while (stack.length) {
      const frame = stack.pop();
      const node = frame.node;
      const depth = frame.depth;
      if (!node || typeof node !== 'object' || depth > MAX_DEPTH) continue;

      if (Array.isArray(node)) {
        // 進到陣列:從這裡開始,最近的陣列就是自己。
        // 這個陣列自己的座標(frame.anchor)成為子項目的 up。
        for (let i = node.length - 1; i >= 0; i--) {
          const child = node[i];
          if (child && typeof child === 'object') {
            stack.push({
              node: child,
              depth: depth + 1,
              anchor: { arr: node, idx: i, el: child, up: frame.anchor }
            });
          }
        }
        continue;
      }

      // 物件:看看它底下有沒有掛著一個影片項目
      const pending = [];
      for (const key in node) {
        if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
        if (SKIP_KEYS.has(key)) continue;

        const child = node[key];
        if (!child || typeof child !== 'object') continue;

        if (ITEM_KEYS.has(key)) {
          // anchor.arr[anchor.idx] 就是承載這支影片的整個外殼元素,
          // Phase 2 要移除時 splice(anchor.idx, 1) 即可,不留任何痕跡。
          const a = frame.anchor;
          visit(key, child, a ? a.arr : null, a ? a.idx : -1, node, a);
          // 影片項目內部不會再包另一個影片項目,不用再往下鑽
          continue;
        }

        pending.push(child);
      }
      // 往物件底下鑽時,沿用同一個「最近的陣列」座標
      for (let i = pending.length - 1; i >= 0; i--) {
        stack.push({
          node: pending[i],
          depth: depth + 1,
          anchor: frame.anchor
        });
      }
    }
  }

  /** 這個節點底下還有沒有任何影片項目?(判斷容器是不是已經空了) */
  function hasItems(node) {
    let found = false;
    walk(node, function () { found = true; });
    return found;
  }

  /**
   * 走訪 + 安全移除,一次完成。這是「零殘留」的實作核心。
   *
   * @param  {object}   root    要處理的 InnerTube 資料(會被就地修改)
   * @param  {function} decide  decide(item, key, renderer) 回傳 truthy 表示要擋
   * @return {object}   統計結果
   *
   * 三道安全機制,每一道都是為了避免「擋掉一支影片卻害到別的東西」:
   *
   * 1. **共用外殼保護** —— 如果好幾支影片共用同一個外殼(拿到同一個 anchor),
   *    只有「全部都該擋」才移除那個外殼。
   *    只擋掉其中一支就整殼移除 = 誤殺無辜影片;
   *    只挖掉內層 renderer = 留下空殼(空格)。兩個都不行,所以放行,
   *    並記在 skippedShared 裡 —— 真的發生了要看得見,不能默默漏擋。
   *
   * 2. **用元素識別而非索引 splice** —— 先記下「那個元素本身」,
   *    移除時才用 indexOf 找它現在在哪。這樣不管前面刪過什麼都不會刪錯。
   *    (仍然由後往前處理,兩層保險。)
   *
   * 3. **空容器連帶清除** —— 子陣列被清空後,承載它的區塊會變成
   *    「有標題、沒內容」的空殼。往上追 anchor.up,確認那個外殼底下
   *    真的一支影片都不剩了,才把它一併移除,並繼續往上遞迴。
   */
  function filterOut(root, decide) {
    const items = [];
    // anchor 分組:同一個 (陣列, 索引) 就是同一個外殼
    const groups = new Map();   // arr -> Map(idx -> group)
    const orphans = [];         // 拿不到外殼的項目(理論上不該發生)

    walk(root, function (key, r, parentArr, index, wrapper, anchor) {
      const item = normalize(key, r);
      if (!item.videoId && !item.title) return;
      items.push(item);

      const hit = decide ? decide(item, key, r) : false;
      if (!anchor || !anchor.arr) {
        if (hit) orphans.push(item);
        return;
      }
      let byIdx = groups.get(anchor.arr);
      if (!byIdx) { byIdx = new Map(); groups.set(anchor.arr, byIdx); }
      let g = byIdx.get(anchor.idx);
      if (!g) {
        g = { anchor: anchor, el: anchor.el, total: 0, matched: 0, items: [] };
        byIdx.set(anchor.idx, g);
      }
      g.total++;
      if (hit) { g.matched++; g.items.push(item); }
    });

    // 決定哪些外殼要移除
    const doomed = [];
    let skippedShared = 0;
    groups.forEach(function (byIdx) {
      byIdx.forEach(function (g) {
        if (!g.matched) return;
        if (g.matched < g.total) { skippedShared += g.matched; return; }  // 安全機制 1
        doomed.push(g);
      });
    });

    // 由後往前移除,並用元素識別確保刪到的是同一個東西(安全機制 2)
    const removed = [];
    doomed.sort(function (a, b) { return b.anchor.idx - a.anchor.idx; });
    for (const g of doomed) {
      const arr = g.anchor.arr;
      const at = arr.indexOf(g.el);
      if (at < 0) continue;              // 已經被上層連帶移除了
      arr.splice(at, 1);
      for (const it of g.items) removed.push(it);
      pruneEmpty(g.anchor.up);           // 安全機制 3
    }

    return {
      items: items,
      removed: removed,
      skippedShared: skippedShared,
      orphans: orphans.length
    };
  }

  /**
   * 往上清除已經空掉的容器。
   * 只有在「這個外殼底下真的一支影片都不剩」時才動手 ——
   * 否則會把同一個區塊裡其他還活著的影片一起帶走。
   *
   * === 2026-08-29 修:這裡踩過一次「索引位移」的坑 ===
   *
   * 舊版是用 `cur.arr[cur.idx]` 去取那個外殼。問題是**兄弟被移除之後索引會位移**:
   * 搜尋結果頁常見「同一層底下連著好幾個 Shorts 區塊」,
   * 清掉第一個區塊之後,第二個區塊的 idx 就指到別的地方(甚至越界),
   * 取到 undefined 就直接 return —— 於是後面那幾個區塊全部留下
   * **「標題還在、裡面空的」的空殼**,畫面上就是一排排只有「Shorts」四個字的空白。
   * 使用者 2026-08-29 的截圖裡有五排,正是這個。
   *
   * 主移除迴圈本來就有「用元素識別而不是索引」的保護(安全機制 2),
   * 但往上清的這條路沒有。現在改成一律用 `anchor.el`(當初記下的元素本身),
   * 不管前面刪過什麼都不會取錯。
   */
  function pruneEmpty(anchor) {
    let cur = anchor;
    while (cur && cur.arr) {
      const el = cur.el;
      if (!el) return;
      const at = cur.arr.indexOf(el);   // 當下真正的位置,不信任舊的 idx
      if (at < 0) return;               // 已經被上層連帶移除了
      if (hasItems(el)) return;         // 還有影片活著,這個容器不能動
      cur.arr.splice(at, 1);
      cur = cur.up;
    }
  }

  /** 便利函式:走訪並回傳所有正規化後的項目(Phase 1 印 log 用) */
  function collect(root) {
    const out = [];
    walk(root, function (key, r) {
      const item = normalize(key, r);
      if (item.videoId || item.title) out.push(item);
    });
    return out;
  }

  // ---------------------------------------------------------------
  // Phase 5:Shorts 播放器的單支資料(reel/reel_item_watch)
  // ---------------------------------------------------------------

  /**
   * 從一份 `reel/reel_item_watch` 回應裡萃取「這一支 Shorts 是誰的、叫什麼」。
   *
   * === 為什麼要有這個(2026-08-30 實測定案)===
   * Shorts 卡片(首頁那一排)只給 UC ID,**沒有 @handle、沒有頻道名稱**;
   * Shorts 播放器頁面的 DOM 只有 @handle,**沒有 UC ID**。兩邊永遠對不起來。
   * 而 `reel_item_watch` 這個端點**兩種識別方式、標題、觀看數、讚數全都有**,
   * 而且**有 5/7 是在使用者滑到那支之前就先送來的**(提前抓)。
   * 它也不是 `player`,碰它不會踩到廣告阻擋器的地盤。
   *
   * 回傳的物件刻意做成跟 normalize() 一樣的形狀,
   * 這樣規則引擎 Rules.match() 可以直接吃,不必為 Shorts 另寫一套比對。
   */
  function extractReelItem(data) {
    if (!data || typeof data !== 'object') return null;

    // 先縮小範圍到「播放器疊層」那棵子樹 —— 整份回應有 20 幾萬位元組,
    // 全部深掃太貴,而且容易掃到推薦區塊裡別支影片的頻道。
    const overlay = scan(data, function (n) {
      return n.reelPlayerOverlayRenderer || n.reelPlayerOverlayViewModel
        || n.reelPlayerHeaderRenderer || undefined;
    }, 8) || data;

    const videoId = (typeof data.videoId === 'string' && data.videoId.length === 11 ? data.videoId : null)
      || scan(data, function (n) {
        return (typeof n.videoId === 'string' && n.videoId.length === 11) ? n.videoId : undefined;
      }, SCAN_DEPTH) || null;

    const channelId = findChannelId(overlay) || findChannelId(data) || null;
    const channelHandle = findChannelHandle(overlay) || findChannelHandle(data) || null;

    // 頻道名稱:舊版在 channelTitleText,新版在頻道列的 viewModel 裡
    // 頻道名稱兩種包法都認:舊版 channelTitleText、新版頻道列的 channelName
    const channelName = textOf(dig(overlay, 'reelPlayerHeaderRenderer.channelTitleText'))
      || textOf(scan(overlay, function (n) {
        return n.channelTitleText || (n.reelChannelBarViewModel && n.reelChannelBarViewModel.channelName)
          || undefined;
      }, 12))
      || textOf(scan(overlay, function (n) { return n.channelName || undefined; }, 12))
      || findChannelName(overlay)
      || '';

    const title = textOf(dig(overlay, 'reelPlayerHeaderRenderer.reelTitleText'))
      || textOf(scan(overlay, function (n) { return n.reelTitleText || undefined; }, 10))
      || findTitle(overlay)
      || '';

    // 觀看數:先用通用萃取(它認得新版那套「文字裡沒有『觀看』、只有 ▷ 圖示」的結構),
    // 再補一條「舊版把 viewCountText 藏在子節點裡」的路 —— 通用萃取的快路徑只看根節點。
    // ★ Shorts 播放器的觀看數不在播放器疊層裡,而在**影片說明面板**裡
    //   (2026-08-30 第三次實測才找到,前兩次掃 metapanel 都是 0/32、0/22):
    //     viewCountFactoidRenderer.factoid.factoidRenderer.value = { simpleText: "28,419" }
    //     videoDescriptionHeaderRenderer.views = { simpleText: "觀看次數：28,419次" }
    //   所以這條要對整份回應找,不能只找 overlay。
    const fromFactoid = findViewFactoid(data);

    const viewCountText = fromFactoid
      || findViewCountText(overlay)
      || textOf(scan(overlay, function (n) {
        return n.viewCountText || n.shortViewCountText || undefined;
      }, 12))
      || findViewCountText(data)
      || '';
    const likeCountText = findLikeCountText(overlay) || findLikeCountText(data) || '';

    return {
      kind: 'reelItemWatch',
      itemType: 'shorts',
      isShort: true,
      videoId: videoId,
      channelId: channelId,
      channelHandle: channelHandle,
      channelName: channelName,
      title: title,
      viewCountText: viewCountText,
      viewCount: parseCount(viewCountText),
      likeCountText: likeCountText,
      likeCount: parseCount(likeCountText),
      liveState: null
    };
  }

  /**
   * 從說明面板的「觀看次數」小方塊裡取觀看數。
   *
   * 只認**標籤寫著觀看**的那一顆 —— 說明面板裡還有「讚」「留言」等其他小方塊,
   * 不驗標籤就會把讚數當成觀看數(那會讓觀看數門檻整批誤判)。
   */
  function findViewFactoid(r) {
    const byFactoid = scan(r, function (n) {
      const f = n.viewCountFactoidRenderer;
      if (!f) return undefined;
      const fr = dig(f, 'factoid.factoidRenderer') || f.factoid || f;
      const v = textOf(fr && fr.value);
      if (v && parseCount(v) != null) return v;
      const a = fr && typeof fr.accessibilityText === 'string' ? fr.accessibilityText : '';
      if (a && parseCount(a) != null) return a;
      return undefined;
    }, SCAN_DEPTH);
    if (byFactoid) return byFactoid;

    // 退路:說明面板標題列的 views 欄位
    const byHeader = scan(r, function (n) {
      const h = n.videoDescriptionHeaderRenderer;
      if (!h) return undefined;
      const v = textOf(h.views);
      return v && parseCount(v) != null ? v : undefined;
    }, SCAN_DEPTH);
    return byHeader || '';
  }

  /**
   * 讚數文字。**只有 Shorts 播放器這條路拿得到** ——
   * 卡片資料層普查 96 張(2026-08-29)與 38 張(2026-08-30)都是 0。
   *
   * 三種包法都認,YouTube 改掉其中一種還有別的:
   *   ① 新版 likeCountEntity(依「有沒有按過讚」給不同字串,任一個都算)
   *   ② 舊版 likeCountText / likeCount(數字)
   *   ③ 切換按鈕的 accessibilityText(「1.2萬 個喜歡」)
   */
  function findLikeCountText(r) {
    // === 真實結構(2026-08-30 使用者實測帶回來的,不是猜的)===
    //   likeButtonViewModel → toggleButtonViewModel → defaultButtonViewModel →
    //   buttonViewModel: { iconName: "EMPTY_HEART", title: "512",
    //                      accessibilityText: "和另外 512 人都喜歡這部影片" }
    // 讚數就寫在按鈕的 title 上。認 iconName 是愛心才採信 ——
    // 光看 title 會把「訂閱」「分享」那些按鈕的文字也當成讚數。
    // ★ 一定要拿 defaultButtonViewModel(目前的讚數),不可以拿 toggledButtonViewModel
    //   —— 後者是「你按下去之後會變成的數字」,永遠多 1。
    //   2026-08-30 實測樣本:default title "512" / toggled title "513"。
    const byDefault = scan(r, function (n) {
      const d = n.defaultButtonViewModel;
      if (!d || typeof d !== 'object') return undefined;
      return heartCount(d.buttonViewModel);
    }, SCAN_DEPTH);
    if (byDefault) return byDefault;

    // 退路:結構又改了的話,至少找得到任何一顆愛心按鈕
    const byHeart = scan(r, function (n) { return heartCount(n.buttonViewModel); }, SCAN_DEPTH);
    if (byHeart) return byHeart;

    return scan(r, function (n) {
      const e = n.likeCountEntity;
      if (e && typeof e === 'object') {
        const t = textOf(e.likeCountIfIndifferent) || textOf(e.likeCountIfLiked)
          || textOf(e.likeCountIfDisliked) || textOf(e.expandedLikeCountIfIndifferent);
        if (t) return t;
      }
      const lt = textOf(n.likeCountText);
      if (lt) return lt;
      if (typeof n.likeCount === 'number') return String(n.likeCount);
      if (typeof n.likeCount === 'string' && parseCount(n.likeCount) != null) return n.likeCount;
      return undefined;
    }, SCAN_DEPTH) || '';
  }

  // ---------------------------------------------------------------
  // Phase 5:Shorts 序列(reel/reel_watch_sequence)
  // ---------------------------------------------------------------
  //
  // === 為什麼這是最好的一條路(2026-08-30 實測)===
  // 序列一次回 11 筆「接下來要播的 Shorts」,而且每一筆都帶著:
  //   command.reelWatchEndpoint.videoId          ← 是哪一支
  //   command.reelWatchEndpoint.params           ← base64,裡面藏著 UC ID
  //   ...unserializedPrefetchData.playerResponse ← YouTube 預先塞進來的整包資料
  // 所以我們可以在**使用者滑到之前**就把整批爛頻道從清單裡剔掉,
  // 純資料層、零殘留、沒有任何閃動 —— 這正是專案第一原則要的東西。
  //
  // ⚠️ 這裡讀的 playerResponse 是**序列回應自己夾帶的**,
  //    不是去攔 /youtubei/v1/player。那條紅線沒有被碰到。

  /** 從序列回應裡找出「接下來要播什麼」的那個陣列 */
  function findSequenceEntries(data) {
    return scan(data, function (n) {
      if (Array.isArray(n.entries) && n.entries.length && isSeqEntry(n.entries[0])) return n.entries;
      if (Array.isArray(n.contents) && n.contents.length && isSeqEntry(n.contents[0])) return n.contents;
      return undefined;
    }, 8) || null;
  }

  function isSeqEntry(e) {
    if (!e || typeof e !== 'object') return false;
    return !!(e.reelWatchEndpoint || (e.command && e.command.reelWatchEndpoint));
  }

  /**
   * 把序列的一筆變成規則引擎吃得下的形狀。
   *
   * === 頻道 ID 的來源順序,以及為什麼要這樣排 ===
   * ① `playerResponse.videoDetails.channelId` —— **明確標示**,最可信
   * ② `params` 的 base64 —— 只在解出**剛好一個** UC ID 時才採信
   *
   * ②為什麼要這麼保守:2026-08-30 實測解一筆真實的 params,
   * 得到的是**兩個** UC ID,分不出哪個才是這支影片的頻道。
   * 猜錯就是誤殺,而誤殺比漏擋嚴重得多 —— 所以兩個以上一律放棄。
   */
  function normalizeSeqEntry(entry, contextIds) {
    const rw = entry.reelWatchEndpoint || (entry.command && entry.command.reelWatchEndpoint) || {};
    const videoId = typeof rw.videoId === 'string' ? rw.videoId : null;

    // ① 預先夾帶的 playerResponse(這是序列自己帶的,不是去攔 player 端點)
    const vd = scan(entry, function (n) {
      const d = n.videoDetails;
      if (d && typeof d === 'object' && (d.channelId || d.viewCount)) return d;
      return undefined;
    }, 10) || null;

    let channelId = vd && typeof vd.channelId === 'string' && vd.channelId.indexOf('UC') === 0
      ? vd.channelId : null;
    let source = channelId ? 'prefetch' : null;
    let ambiguous = false;

    // ② 退而求其次:params 的 base64,而且必須「剛好一個」
    if (!channelId && typeof rw.params === 'string') {
      // 先把「情境 ID」剔掉。2026-08-30 實測:每一筆的 params 都解出兩個 UC ID,
      // 其中一個**每一筆都一樣**(使用者自己的帳號之類的情境值),另一個才會變 ——
      // 會變的那個才是這支影片的頻道。
      const all = ucAllFromBase64(rw.params);
      const cand = contextIds && contextIds.size
        ? all.filter(function (x) { return !contextIds.has(x); })
        : all;
      if (cand.length === 1) { channelId = cand[0]; source = 'params'; }
      else if (all.length > 1) { ambiguous = true; }
    }

    const viewCount = vd && vd.viewCount != null ? parseCount(String(vd.viewCount)) : null;

    return {
      kind: 'reelSequenceEntry',
      itemType: 'shorts',
      isShort: true,
      videoId: videoId,
      channelId: channelId,
      channelHandle: null,
      channelName: (vd && vd.author) || '',
      title: (vd && vd.title) || '',
      viewCount: viewCount,
      viewCountText: viewCount != null ? String(viewCount) : '',
      liveState: null,
      channelSource: source,
      ambiguousParams: ambiguous
    };
  }

  /**
   * 找出「情境 ID」—— 在**每一筆** params 裡都出現的 UC ID。
   *
   * 2026-08-30 實測:每筆 params 都解出兩個 UC ID,其中
   * `UCDtzkI83poD6mXAxVprY7NA` 在不同影片、不同時間的序列裡都一樣,
   * 顯然不是影片的頻道,而是某種固定的情境值。
   *
   * 至少要 3 筆才做這件事:只有一兩筆時「每筆都有」根本不代表什麼,
   * 那樣會把真正的頻道 ID 誤判成情境值,反而漏擋。
   */
  function findContextIds(entries) {
    const ctx = new Set();
    if (!entries || entries.length < 3) return ctx;
    let lists = [];
    for (let i = 0; i < entries.length; i++) {
      const rw = entries[i].reelWatchEndpoint || (entries[i].command && entries[i].command.reelWatchEndpoint);
      if (!rw || typeof rw.params !== 'string') continue;
      const all = ucAllFromBase64(rw.params);
      if (all.length) lists.push(all);
    }
    if (lists.length < 3) return ctx;
    lists[0].forEach(function (id) {
      const inAll = lists.every(function (l) { return l.indexOf(id) !== -1; });
      if (inAll) ctx.add(id);
    });
    // ★ 全部都被當成情境值就等於什麼都不知道,那還不如不做(寧可漏擋不可誤殺)
    if (ctx.size >= lists[0].length) ctx.clear();
    return ctx;
  }

  /** 這一筆的 prefetch 有沒有明確寫著頻道 ID */
  function prefetchChannelId(entry) {
    const vd = scan(entry, function (n) {
      const d = n.videoDetails;
      if (d && typeof d === 'object' && d.channelId) return d;
      return undefined;
    }, 10);
    return vd && typeof vd.channelId === 'string' && vd.channelId.indexOf('UC') === 0 ? vd.channelId : null;
  }

  /** 用「params 減掉情境 ID」推出來的頻道 ID(推不出唯一解就回 null) */
  function paramsChannelId(entry, contextIds) {
    const rw = entry.reelWatchEndpoint || (entry.command && entry.command.reelWatchEndpoint);
    if (!rw || typeof rw.params !== 'string') return null;
    const all = ucAllFromBase64(rw.params);
    const cand = contextIds && contextIds.size
      ? all.filter(function (x) { return !contextIds.has(x); })
      : all;
    return cand.length === 1 ? cand[0] : null;
  }

  /** 解出 base64 裡**所有**的 UC ID(ucFromBase64 只回第一個,這裡要判斷有幾個) */
  function ucAllFromBase64(str) {
    if (typeof str !== 'string' || str.length < 24 || str.length > 2048) return [];
    let raw;
    try {
      let b = decodeURIComponent(str).replace(/-/g, '+').replace(/_/g, '/');
      while (b.length % 4) b += '=';
      raw = decodeBase64(b);
    } catch (e) { return []; }
    if (!raw) return [];
    const m = raw.match(/UC[A-Za-z0-9_-]{22}/g) || [];
    // 同一個 ID 出現兩次不算歧義
    return m.filter(function (x, i) { return m.indexOf(x) === i; });
  }

  /**
   * 過濾一份 Shorts 序列。**直接把該擋的整筆從陣列裡拿掉**(零殘留)。
   *
   * 兩道安全閥:
   *   1. 認不出頻道一律放行(寧可漏擋不可誤殺)
   *   2. **至少留一筆** —— 整份清空可能讓播放器沒東西可播而卡住,
   *      那比漏擋嚴重。剩最後一筆時就停手,下一份序列再擋。
   */
  function filterReelSequence(data, shouldBlock) {
    const out = {
      total: 0, removed: [], kept: 0, unknownChannel: 0, ambiguous: 0,
      fromPrefetch: 0, fromParams: 0, spared: 0,
      contextIds: 0, paramsAgree: 0, paramsDisagree: 0, paramsDistrusted: false,
      /**
       * ★ D 案的成敗就看這個:附完整資料(驗得了觀看數)的是第幾筆。
       *
       * 固定在最前面 → 「只留驗證過的」可行:刪掉後面驗不了的,
       *   YouTube 用完會自己再送一批,而那批的最前面又是驗證過的。
       * 隨機分布 → 刪完可能剩不到能播的,D 案要打折甚至不能用。
       */
      prefetchAt: []
    };
    const entries = findSequenceEntries(data);
    if (!entries) return out;
    out.total = entries.length;

    const contextIds = findContextIds(entries);
    out.contextIds = contextIds.size;

    // ★ 先對答案再動手。
    // 有 prefetch 明確寫著 channelId 的那幾筆,拿來驗證「params 減掉情境 ID」的推論
    // 對不對。只要有**一筆對不上**,這一份序列就完全不採信 params ——
    // 誤殺一次的代價遠大於多漏擋一整份。
    for (let i = 0; i < entries.length; i++) {
      const truth = prefetchChannelId(entries[i]);
      if (!truth) continue;
      const guess = paramsChannelId(entries[i], contextIds);
      if (!guess) continue;
      if (guess === truth) out.paramsAgree++;
      else out.paramsDisagree++;
    }
    out.paramsDistrusted = out.paramsDisagree > 0;
    const useCtx = out.paramsDistrusted ? null : contextIds;

    const marks = [];
    for (let i = 0; i < entries.length; i++) {
      const item = normalizeSeqEntry(entries[i], useCtx);
      if (item.channelSource === 'prefetch') { out.fromPrefetch++; out.prefetchAt.push(i + 1); }
      else if (item.channelSource === 'params') out.fromParams++;
      if (item.ambiguousParams) out.ambiguous++;
      if (!item.channelId) { out.unknownChannel++; continue; }
      let hit = null;
      try { hit = shouldBlock(item); } catch (e) { hit = null; }
      if (hit) { item.blockedBy = hit; marks.push([i, item]); }
    }

    // 由後往前刪,索引才不會位移刪錯筆
    for (let k = marks.length - 1; k >= 0; k--) {
      if (entries.length <= 1) { out.spared += k + 1; break; }
      entries.splice(marks[k][0], 1);
      out.removed.push(marks[k][1]);
    }
    out.kept = entries.length;
    return out;
  }

  /** 一顆按鈕如果是愛心,回傳它上面的讚數文字;不是愛心就回 undefined */
  function heartCount(b) {
    if (!b || typeof b !== 'object') return undefined;
    if (b.iconName !== 'EMPTY_HEART' && b.iconName !== 'FULL_HEART') return undefined;
    if (typeof b.title === 'string' && parseCount(b.title) != null) return b.title;
    // title 有時是「喜歡」兩個字(還沒有人按讚),那就從無障礙文字裡撈數字
    if (typeof b.accessibilityText === 'string') {
      const m = b.accessibilityText.match(/[\d.,]+\s*[萬億千百KMB]?/);
      if (m && parseCount(m[0]) != null) return m[0];
    }
    return undefined;
  }

  window.NullTubeCore = {
    findViewFactoid: findViewFactoid,
    findContextIds: findContextIds,
    findSequenceEntries: findSequenceEntries,
    normalizeSeqEntry: normalizeSeqEntry,
    filterReelSequence: filterReelSequence,
    ucAllFromBase64: ucAllFromBase64,
    extractReelItem: extractReelItem,
    findLikeCountText: findLikeCountText,
    ITEM_KEYS: ITEM_KEYS,
    textOf: textOf,
    parseCount: parseCount,
    dig: dig,
    scan: scan,
    normalize: normalize,
    findLiveState: findLiveState,
    looksLiveByText: looksLiveByText,
    walk: walk,
    collect: collect,
    filterOut: filterOut,
    hasItems: hasItems
  };
})();
