/**
 * NullTube — 資料層攔截器 (interceptor.js)
 *
 * 執行環境:頁面主世界(MAIN world),run_at = document_start
 *   必須比 YouTube 自己的程式先跑,才來得及攔 ytInitialData。
 *
 * 攔截三個入口:
 *   1. window.fetch        — YouTube SPA 換頁 / 無限捲動 的主要管道
 *   2. XMLHttpRequest      — 部分 InnerTube 請求仍走 XHR
 *   3. ytInitialData 等全域變數 — 首次載入頁面時的初始資料
 *
 * === Phase 1 的關鍵原則:零副作用 ===
 *
 * 這個階段只「看」不「動」。既然不需要修改資料,就絕對不能碰原始回應。
 *
 * 使用者同時裝了「返回倒讚」與廣告阻擋器,它們也可能包裝 window.fetch。
 * 一個 Response 的 body 只能被讀一次 —— 如果我們把原始 Response 讀掉再重建,
 * 就有機會跟別人打架。所以這裡改用 res.clone() 讀副本,
 * 原始 res 原封不動、立刻回傳,連一毫秒都不耽誤 YouTube。
 *
 * Phase 2 真的要移除項目時,才會切換到「讀取 + 重建」路徑
 * (由 state.mutate 控制),屆時再專門做一輪衝突實測。
 */
(function () {
  'use strict';

  if (window.__NullTubeInstalled) return;
  window.__NullTubeInstalled = true;

  const Core = window.NullTubeCore;
  if (!Core) {
    console.error('[NullTube] extract.js 未載入,攔截器停止運作');
    return;
  }

  // 規則引擎。載不到的話一律不過濾(退回 Phase 1 的純觀察行為),
  // 絕不因為規則模組壞掉就亂擋東西。
  const Rules = window.NullTubeRules || null;

  const TAG = '[NullTube]';

  /** 執行期狀態,可在 devtools console 用 window.__nulltube 檢查 */
  const state = {
    observe: true,      // 是否解析攔到的資料(關掉就連 clone 都不做,完全零成本)
    debug: false,       // 是否輸出到 console
    panel: false,       // 預設不啟用頁內浮動面板(工具列彈出視窗已涵蓋全部診斷)
    mutate: false,      // 是否真的修改資料(由規則是否啟用自動推導)
    hookInitial: true,  // 是否攔截 ytInitialData(懷疑衝突時可一鍵關掉排除嫌疑)
    keepRaw: false,     // 預設不常駐保留整包原始 JSON,降低每個分頁的記憶體佔用
    lastRaw: null,
    /**
     * 原始結構樣本。每種卡片類型只留一份,而且只在「有欄位抓不到」時才留。
     * 用途:欄位抓不到時,不必再靠猜 —— 直接把真實結構帶回來看。
     * 每份上限 6KB,種類數個位數,記憶體影響可忽略。
     */
    samples: {},
    lastItems: [],
    lastSource: '',
    stats: {
      fetch: 0,         // 攔到的 fetch 次數
      xhr: 0,           // 攔到的 XHR 次數
      initial: 0,       // 攔到的初始資料次數
      items: 0,         // 累計看到的影片項目數
      parseErrors: 0,
      totalParseMs: 0,  // 累計解析耗時,用來確認效能沒失控
      ruleUpgrades: 0,  // 幫「只有 @handle」的規則補上 UC ID 的次數
      rebuilds: 0,      // 重建過幾次 Response(只在真的移除東西時才會發生)
      rebuildMs: 0      // 重建的累計耗時,這是過濾路徑上最貴的動作
    },
    /** 欄位健康度:累計統計哪些欄位抓不到,這是 Phase 1 要回答的核心問題 */
    health: {
      total: 0,         // 只計真正的影片/Shorts —— 這才是欄位缺失的分母
      nonVideo: 0,      // 播放清單、合輯、頻道卡片:本來就沒有觀看數與頻道 ID,不列入統計
      // channelUnknown = UC ID 與 @handle 兩個都沒有 —— 這才是 Phase 2 真正在意的數字。
      // 只缺其中一個不影響黑名單(兩種識別方式都會比對)。
      missing: { videoId: 0, title: 0, channelId: 0, channelHandle: 0, channelUnknown: 0, channelName: 0, viewCount: 0 },
      byKind: {},       // { rendererKey: { total, nonVideo, videoId, channelId, channelHandle, viewCount } }
      byType: {},       // { video: n, shorts: n, playlist: n, ... } 純粹讓報告看得出組成
      /**
       * 直播統計(Phase 3)。
       * `liveMissed` 是稽核指標:觀看數文字看起來是「N 人正在觀看」、
       * 結構性偵測卻沒認出來的張數。**平常必須是 0**;
       * 不是 0 就代表 YouTube 換了角標結構,直播開關正在漏擋。
       */
      live: 0,          // 直播中
      upcoming: 0,      // 即將直播 / 首播
      liveMissed: 0     // ★ 疑似直播但沒被偵測到
    },
    /** 過濾成果統計(Phase 2) */
    filtered: {
      total: 0,           // 總共移除幾支
      byChannel: {},      // { 頻道名稱: 次數 }
      recent: [],         // 最近移除的項目,給使用者確認有沒有誤殺
      byReason: { channel: 0, keyword: 0, live: 0, views: 0 },   // 依「為什麼被擋」分類
      byKeyword: {},      // { 關鍵字: 命中次數 } —— 看得出哪一條在幹活、哪一條在誤殺
      skippedShared: 0,   // 該擋但為避免誤殺而放行的次數(平常應為 0)
      orphans: 0,         // 拿不到外殼、無法安全移除的次數(平常應為 0)
      /**
       * ★ 觀看數門檻的稽核指標(Phase 3 第二項)。
       *
       * 門檻開著、卡片是影片/Shorts、但**觀看數抓不到而只好放行**的張數。
       * 規則引擎刻意「認不出就放行」(寧可漏擋不可誤殺),
       * 代價是漏擋會悄悄發生 —— 這個數字就是讓它不再悄悄發生的東西。
       * 佔比一高就代表 YouTube 換了觀看數欄位,門檻正在整批漏擋。
       */
      viewsUnknown: 0,
      /**
       * ★ 標題關鍵字的稽核指標(Phase 5.5)。
       *
       * 關鍵字設了、卡片是影片/Shorts/播放清單、但**標題抓不到而只好放行**的張數。
       * 跟 viewsUnknown 同一個道理:規則引擎刻意「認不出就放行」,
       * 這個數字就是讓漏擋不再悄悄發生的東西。
       */
      titleUnknown: 0
    },
    /**
     * ★ Phase 5 Step 0:Shorts 端點偵察(唯讀,不影響任何過濾)。
     *
     * 要回答的問題只有一個:**滑 Shorts 的時候,YouTube 有沒有在「畫面出現之前」
     * 用某個「不是 player」的端點送來頻道/標題/讚數?**
     * 有 → Phase 5 可以在序列層提前擋掉;沒有 → 那條路是死的,要換設計。
     *
     * 為什麼非量不可:舊紀錄寫著「直接開 Shorts 只會打 reel_watch_sequence」,
     * 但那是在 reel_item_watch 已經從攔截清單移除之後觀察到的 ——
     * **沒在看,當然看不到**,那句話不能當證據。
     */
    endpointProbe: {
      seen: {},        // { 端點名稱: { total, onShorts } } —— 所有 youtubei 端點的呼叫次數
      bodies: 0,       // 實際讀過內容的回應數(只讀 reel/ 底下、非 player 的)
      capped: false,   // 已達讀取上限
      hits: { channel: 0, title: 0, like: 0, views: 0 },  // 內容裡出現哪些線索
      /**
       * ★ 決定 Phase 5 設計的關鍵量測:**這份資料是提前送來的嗎?**
       *
       * 作法:比對「這份回應講的是哪支影片」與「當下網址正在播的是哪支」。
       *   不一樣 → YouTube 在你滑到之前就先抓好了 = **提前擋做得到**
       *   一模一樣 → 只有播到才抓 = 只能「看到了才知道」,要換設計
       */
      timing: {
        ahead: 0,      // 回的不是當下這支(提前抓)
        same: 0,       // 回的就是當下這支
        unknown: 0,    // 抓不到 videoId,無法判斷
        pairs: []      // 最多 12 組「回應的 ID ← 當下網址的 ID」,人工複核用
      },
      samples: []      // 最多 3 份節錄,讓我們直接看到真實結構
    },
    /**
     * ★ Phase 5:從 Shorts 播放器(reel_item_watch)學到的東西。
     *
     * 這條路解掉兩個長年死角:
     *   ① Shorts 卡片沒有 @handle、播放器 DOM 沒有 UC ID —— 這裡兩個都有,
     *      所以「只有 @handle 的規則擋不到 Shorts」會自己被補完整。
     *   ② 在 Shorts 播放器上按右鍵封鎖,以前常常「查不到這支 Shorts 的頻道」。
     */
    shorts: {
      seen: 0,          // 解析過幾支
      learned: 0,       // 成功認出頻道(UC ID 或 @handle)的支數
      noChannel: 0,     // ★ 認不出頻道的支數,平常應該接近 0
      withLike: 0,      // 抓得到讚數的支數(讚數門檻可不可行就看這個)
      withViews: 0,     // 抓得到觀看數的支數
      hitAhead: 0,      // ★ 在使用者滑到之前就判定「這支該擋」的支數
      hitNow: 0,        // 判定該擋、但已經是當下這支(來不及提前處理)
      examples: [],     // 最多 5 支的萃取結果,用來確認欄位真的抓對了
      /**
       * ★ 針對性結構樣本。2026-08-30 實測:頻道 32/32 抓到,
       * 但觀看數與讚數 0/32 —— 表示那兩個欄位的位置跟推測不符。
       * 與其再猜一次,不如**把真實結構帶回來**(專案一貫作法)。
       * 只在「該欄位真的抓不到」時才留,抓得到就不浪費記憶體。
       */
      rawSamples: {}
    },
    /** reel_watch_sequence 的原始結構樣本:用來判斷序列裡有沒有頻道線索 */
    seqSample: '',
    /**
     * ★ Phase 5 主功能:Shorts 序列過濾的統計。
     *
     * 每個數字都有明確用途,少一個就會有漏擋悄悄發生:
     *   unknownChannel — 認不出頻道只好放行的筆數(佔比高 = 萃取失效)
     *   ambiguous      — params 解出多個 UC ID、不敢採信的筆數(誤殺防護生效的次數)
     *   spared         — 為了不把清單清空而放過的筆數(平常應該是 0)
     */
    seq: {
      responses: 0, entries: 0, removed: 0, kept: 0,
      unknownChannel: 0, ambiguous: 0, spared: 0,
      fromPrefetch: 0, fromParams: 0,
      /**
       * ★ params 推論的自我驗證。
       * 有些筆同時帶著「明確標示的 channelId」與「params」——
       * 拿前者當答案去驗後者的推論。**disagree 只要不是 0,推論就不可信**,
       * 那一份序列會完全放棄用 params(誤殺一次比漏擋一整份嚴重)。
       */
      paramsAgree: 0, paramsDisagree: 0, distrusted: 0, contextIds: 0,
      recent: [],     // 最近擋掉的幾筆,給使用者確認沒有誤殺
      /** ★ 每份序列「附完整資料的是第幾筆 / 共幾筆」,D 案的判斷依據 */
      prefetchLayout: []
    },
    /** videoId → 頻道資訊。右鍵封鎖時用來查「這支影片是誰的」 */
    channelIndex: new Map(),
    /** 相容性偵測結果:有沒有別的擴充功能也在動同樣的東西 */
    compat: {
      fetchWasWrapped: false,
      xhrOpenWasWrapped: false,
      jsonParsePatched: false,
      responseJsonPatched: false,
      fetchTakenOver: null,   // 安裝後是否又被別人包了一層(稍後檢查)
      notedFetchLater: false, // 上面那句備註是否已經記過(複檢會跑兩次,避免重複)
      initialKeys: {},        // { ytInitialData: '正常' | '被鎖定' | '被接手' }
      notes: []
    }
  };

  // ---------------------------------------------------------------
  // 相容性偵測(安裝前先照一張環境快照)
  // ---------------------------------------------------------------

  /** 判斷一個函式是不是瀏覽器原生的(沒有被別的擴充功能包過) */
  function isNative(fn) {
    if (typeof fn !== 'function') return false;
    try {
      return /\{\s*\[native code\]\s*\}/.test(Function.prototype.toString.call(fn));
    } catch (e) {
      return false;
    }
  }

  // 在我們動手之前先看看:有沒有人已經改過這些東西?
  state.compat.fetchWasWrapped = !isNative(window.fetch);
  state.compat.xhrOpenWasWrapped = !isNative(XMLHttpRequest.prototype.open);
  state.compat.jsonParsePatched = !isNative(JSON.parse);
  try {
    state.compat.responseJsonPatched = !isNative(Response.prototype.json);
  } catch (e) { /* 某些環境取不到,忽略 */ }

  if (state.compat.fetchWasWrapped) {
    state.compat.notes.push('window.fetch 在 NullTube 之前已被其他擴充功能包裝(這是正常的,我們會呼叫下一層)');
  }
  if (state.compat.jsonParsePatched || state.compat.responseJsonPatched) {
    state.compat.notes.push('JSON.parse 或 Response.prototype.json 已被改寫(廣告阻擋器常見行為)');
  }

  // ---------------------------------------------------------------
  // 工具
  // ---------------------------------------------------------------

  /**
   * 判斷這個 URL 是不是我們要攔的 InnerTube 端點。
   *
   * === 重要:絕不攔 /youtubei/v1/player ===
   * player 回應是「單一支正在播放的影片」的資料,裡面沒有任何影片清單可以過濾,
   * 對 NullTube 毫無用處 —— 但它正是廣告阻擋器工作的地方(adPlacements 藏在這)。
   * 攔它只會製造衝突,沒有任何好處。
   */
  function isTargetUrl(url) {
    if (typeof url !== 'string') return false;
    return url.indexOf('/youtubei/v1/browse') !== -1   // 首頁 / 頻道頁 / 訂閱 / 無限捲動
      || url.indexOf('/youtubei/v1/next') !== -1       // 觀看頁側邊推薦
      || url.indexOf('/youtubei/v1/search') !== -1     // 搜尋結果
      || url.indexOf('/youtubei/v1/reel/reel_watch_sequence') !== -1; // Shorts 序列
  }

  /** 從 URL 取出簡短的端點名稱,log 好讀 */
  function endpointName(url) {
    const m = String(url).match(/\/youtubei\/v1\/([\w/_]+)/);
    return m ? m[1] : String(url);
  }

  /** 現在是不是停在 Shorts 播放器頁面 */
  function onShortsPage() {
    return String(location.pathname || '').indexOf('/shorts/') === 0;
  }

  /**
   * 記一筆「YouTube 打了哪個 youtubei 端點」。純計數,不讀任何內容。
   * player 也會被記名字 —— 只記名字,絕不碰它的內容(見 isTargetUrl 的說明)。
   */
  function noteEndpoint(url) {
    if (typeof url !== 'string' || url.indexOf('/youtubei/v1/') === -1) return;
    const name = endpointName(url);
    const seen = state.endpointProbe.seen;
    let e = seen[name];
    if (!e) e = seen[name] = { total: 0, onShorts: 0 };
    e.total++;
    if (onShortsPage()) e.onShorts++;
  }

  /**
   * 這個端點的「內容」可不可以拿來偵察?
   *
   * 條件非常嚴格,只放行 reel/ 底下、而且不是我們本來就在攔的那個:
   *   - **絕不包含 player**(紅線:那是廣告阻擋器的地盤)
   *   - 只在 Shorts 頁面上偵察,別的頁面一概不做,免得白花成本
   */
  function isProbeUrl(url) {
    if (typeof url !== 'string') return false;
    if (url.indexOf('/youtubei/v1/player') !== -1) return false;   // ★ 紅線
    if (url.indexOf('/youtubei/v1/reel/') === -1) return false;
    if (url.indexOf('reel_watch_sequence') !== -1) return false;   // 這個已經走正常攔截路徑
    return onShortsPage();
  }

  /**
   * 從一份大回應裡挖出某棵子樹,轉成字串節錄。
   *
   * 為什麼不整份 stringify:reel_item_watch 一份就 22 萬位元組,
   * 開頭全是追蹤參數 —— 直接切前 2000 字會什麼都看不到(2026-08-30 實測踩到)。
   */
  function subtreeSample(data, pick) {
    try {
      const node = Core.scan(data, pick, 10);
      if (!node) return '★ 連這棵子樹都找不到';
      return JSON.stringify(node).slice(0, 1600);
    } catch (e) {
      return '★ 取樣失敗:' + e.message;
    }
  }

  /**
   * ★ Phase 5:處理一份 Shorts 播放器的單支資料。
   *
   * 這裡**只學不擋** —— 學到的東西立刻有兩個用處:
   *   ① 右鍵封鎖查得到這支 Shorts 的頻道(以前常常查不到)
   *   ② 只有 @handle 的規則會被自動補上 UC ID,從此擋得到 Shorts 卡片
   * 至於「提前跳過」要怎麼做,得先看過序列的結構才能決定,所以現在只統計不動手。
   */
  function handleReelItem(data, text) {
    if (!Core.extractReelItem) return;
    let item = null;
    try {
      item = Core.extractReelItem(data);
    } catch (e) {
      state.stats.parseErrors++;
      return;
    }
    if (!item || !item.videoId) return;

    const sh = state.shorts;
    sh.seen++;
    if (item.channelId || item.channelHandle) sh.learned++; else sh.noChannel++;
    if (item.likeCount != null) sh.withLike++;
    if (item.viewCount != null) sh.withViews++;

    indexChannel(item);
    learnAlias(item);

    // 這支「如果規則已經生效,會不會被擋掉」——
    // 現在只統計不動手,用來確認提前判定真的來得及。
    if (Rules && Rules.active && Rules.active()) {
      let hit = null;
      try { hit = Rules.match(item); } catch (e) { hit = null; }
      if (hit) {
        const cur = (String(location.pathname || '').match(/\/shorts\/([\w-]{11})/) || [])[1] || '';
        if (cur && cur !== item.videoId) sh.hitAhead++; else sh.hitNow++;
      }
    }

    // ★ 抓不到的欄位,把它「應該在」的那棵子樹帶回來看。
    // 每種只留一份,而且抓得到就不留 —— 抓得到還留就只是浪費記憶體。
    // 觀看數連兩輪都抓不到,而且上一輪把 metapanel 整棵倒出來也只看到頻道列 ——
    // 所以這次改成**直接在原始文字裡找「觀看」兩個字出現在哪**。
    // 一個都找不到,就代表 Shorts 播放器根本沒有觀看數,那就不必再追了。
    if (item.viewCount == null && !sh.rawSamples.觀看數 && typeof text === 'string') {
      const hits = [];
      let from = 0;
      while (hits.length < 4) {
        const at = text.indexOf('觀看', from);
        if (at === -1) break;
        hits.push('…' + text.slice(Math.max(0, at - 220), at + 120) + '…');
        from = at + 2;
      }
      sh.rawSamples.觀看數 = hits.length
        ? '「觀看」出現 ' + hits.length + ' 處:' + hits.join('  ||  ')
        : '★ 整份回應裡連「觀看」兩個字都沒有 —— Shorts 播放器沒有觀看數,不必再追';
    }
    if (item.likeCount == null && !sh.rawSamples.讚數) {
      sh.rawSamples.讚數 = subtreeSample(data, function (n) {
        return n.likeButtonViewModel || n.likeButton || n.reelActionBarViewModel || undefined;
      });
    }

    if (sh.examples.length < 5) {
      sh.examples.push(item.videoId + ' | ' + (item.channelName || '(無名稱)')
        + ' | UC:' + (item.channelId || '無')
        + ' | @:' + (item.channelHandle || '無')
        + ' | 觀看:' + (item.viewCountText || '無')
        + ' | 讚:' + (item.likeCountText || '無'));
    }
    notifyPanel();
  }

  /**
   * 讀內容偵察的上限。
   * 提高到 40 是因為「提前 vs 同時」要多看幾支才算得準
   * —— 只比對第一個 videoId,成本很低;真正貴的是留節錄,那個仍然只留 3 份。
   */
  const PROBE_LIMIT = 40;

  /**
   * 偵察一份回應的「文字」,看裡面有沒有 Phase 5 需要的線索。
   *
   * 刻意用字串比對而不是走訪物件:成本低、而且不必事先知道結構長什麼樣
   * —— 我們現在正是「不知道結構」才要偵察。
   */
  function probeBody(text, source) {
    const pr = state.endpointProbe;
    if (typeof text !== 'string' || !text) return;

    // ★ 學習不設上限 —— 那已經不是偵察,而是 Phase 5 的功能本身。
    // 只有「留節錄 / 累計線索」那部分才受上限保護。
    if (source.indexOf('reel_item_watch') !== -1) {
      try { handleReelItem(JSON.parse(text), text); } catch (e) { /* 解析失敗就算了 */ }
    }

    if (pr.bodies >= PROBE_LIMIT) { pr.capped = true; return; }
    pr.bodies++;

    const hasChannel = /UC[A-Za-z0-9_-]{22}/.test(text) || text.indexOf('channelTitleText') !== -1;
    const hasTitle = text.indexOf('reelTitleText') !== -1 || text.indexOf('accessibilityText') !== -1
      || text.indexOf('overlayMetadata') !== -1;
    const hasLike = /"like(Count|Button|Status)/.test(text) || text.indexOf('likeCountEntity') !== -1;
    const hasViews = text.indexOf('viewCountText') !== -1 || text.indexOf('shortViewCountText') !== -1
      || text.indexOf('觀看') !== -1;

    if (hasChannel) pr.hits.channel++;
    if (hasTitle) pr.hits.title++;
    if (hasLike) pr.hits.like++;
    if (hasViews) pr.hits.views++;

    // ★ 時序比對:這份回應講的是哪一支?跟當下網址上正在播的是不是同一支?
    const m = text.match(/"videoId"\s*:\s*"([\w-]{11})"/);
    const cur = (String(location.pathname || '').match(/\/shorts\/([\w-]{11})/) || [])[1] || '';
    if (!m || !cur) {
      pr.timing.unknown++;
    } else if (m[1] === cur) {
      pr.timing.same++;
      if (pr.timing.pairs.length < 12) pr.timing.pairs.push(m[1] + ' ← 網址 ' + cur + '(同一支)');
    } else {
      pr.timing.ahead++;
      if (pr.timing.pairs.length < 12) pr.timing.pairs.push(m[1] + ' ← 網址 ' + cur + '(★ 提前)');
    }

    if (pr.samples.length < 3) {
      pr.samples.push(source + ' 長度 ' + text.length + ' 位元組|頻道 ' + (hasChannel ? '有' : '無')
        + '/標題 ' + (hasTitle ? '有' : '無')
        + '/讚數 ' + (hasLike ? '有' : '無')
        + '/觀看數 ' + (hasViews ? '有' : '無')
        + '|節錄:' + text.slice(0, 1200));
    }
    notifyPanel();
  }

  /** 通知診斷面板重新繪製(節流,避免捲動時狂觸發) */
  let notifyTimer = 0;
  function notifyPanel() {
    if (notifyTimer) return;
    notifyTimer = setTimeout(function () {
      notifyTimer = 0;
      try {
        window.dispatchEvent(new CustomEvent('nulltube:update'));
      } catch (e) { /* 忽略 */ }
    }, 250);
  }

  // ---------------------------------------------------------------
  // 核心處理:拿到一份解析好的 JSON,做該做的事
  // ---------------------------------------------------------------

  /**
   * 累計欄位健康度。
   * 這是 Phase 1 存在的理由:確認我們對 YouTube 資料結構的推測到底對不對。
   * 例如「shortsLockupViewModel 的 channelId 缺 18/18」就直接說明
   * 新版 Shorts 卡片的頻道 ID 藏在別的地方,Phase 5 之前非解決不可。
   */
  function accumulateHealth(items) {
    const h = state.health;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const type = it.itemType || 'video';
      h.byType[type] = (h.byType[type] || 0) + 1;

      let k = h.byKind[it.kind];
      if (!k) k = h.byKind[it.kind] = { total: 0, nonVideo: 0, videoId: 0, channelId: 0, channelHandle: 0, channelUnknown: 0, viewCount: 0 };

      // 播放清單/合輯/頻道卡片不列入欄位缺失統計 ——
      // 它們本來就沒有 videoId、頻道 ID 與觀看數,算進去只會讓數字看起來像壞掉。
      if (type !== 'video' && type !== 'shorts') {
        h.nonVideo++;
        k.nonVideo++;
        continue;
      }

      h.total++;
      k.total++;
      if (!it.videoId) { h.missing.videoId++; k.videoId++; }
      if (!it.title) h.missing.title++;
      if (!it.channelId) { h.missing.channelId++; k.channelId++; }
      if (!it.channelHandle) { h.missing.channelHandle++; k.channelHandle++; }
      if (!it.channelId && !it.channelHandle) { h.missing.channelUnknown++; k.channelUnknown++; }
      if (!it.channelName) h.missing.channelName++;
      if (it.viewCount == null) { h.missing.viewCount++; k.viewCount++; }

      // ★ 觀看數門檻的稽核指標。
      // 跟上面的 h.missing.viewCount 用途不同,不可互相取代:
      //   missing.viewCount = 欄位健康度(不管門檻開不開都在算)
      //   viewsUnknown      = 門檻**開著的時候**因為抓不到觀看數而漏擋的張數
      // 使用者關心的是後者 —— 那才是「我開了門檻卻沒擋到」的原因。
      if (Rules && Rules.viewThreshold && Rules.viewThreshold() != null && it.viewCount == null) {
        state.filtered.viewsUnknown++;
      }

      // ★ 標題關鍵字的稽核指標(Phase 5.5)。同樣不能跟 h.missing.title 互相取代:
      //   missing.title = 欄位健康度(不管有沒有設關鍵字都在算)
      //   titleUnknown  = **有設關鍵字的時候**因為抓不到標題而漏擋的張數
      if (Rules && Rules.keywordList && Rules.keywordList().length
        && Rules.keywordApplies && Rules.keywordApplies(it.itemType) && !it.title) {
        state.filtered.titleUnknown++;
      }

      // 直播統計。liveMissed 專門用來抓「YouTube 換了角標結構」——
      // 文字看起來是直播、結構卻沒認出來,就是偵測失效的訊號。
      if (it.liveState === 'live') h.live++;
      else if (it.liveState === 'upcoming') h.upcoming++;
      else if (Core.looksLiveByText && Core.looksLiveByText(it)) h.liveMissed++;
    }
  }

  /**
   * 處理一份 InnerTube 資料。
   *
   * @param {object} data   已 JSON.parse 的資料
   * @param {string} source 來源標籤,例如 'fetch:browse'
   * @returns {boolean}     資料是否被修改過(Phase 1 永遠是 false)
   *
   * Phase 2 起,過濾邏輯會插在這裡:
   *   先用 Core.walk 蒐集要移除的位置,再「由後往前」splice,
   *   否則索引會位移刪錯項目。
   */
  function processData(data, source) {
    if (!data || typeof data !== 'object') return false;

    // ★ Phase 5:留一份 Shorts 序列的原始結構。
    // 要判斷「能不能在序列層直接把整批擋掉」,就得先看它到底給了什麼 ——
    // 只有 ID?還是像卡片一樣有 base64 參數(那裡面藏得住 UC ID)?
    if (!state.seqSample && source.indexOf('reel_watch_sequence') !== -1) {
      // 上一版直接 stringify 整份,2500 字全被開頭的 responseContext 吃掉,
      // 什麼也沒看到 —— 這一版直接鑽到「清單本身」再取樣。
      try {
        const seq = Core.scan(data, function (n) {
          if (Array.isArray(n.entries)) return n.entries;
          if (Array.isArray(n.contents) && n.contents.length && n.contents[0]
            && (n.contents[0].reelWatchEndpoint || n.contents[0].command)) return n.contents;
          return undefined;
        }, 8);
        state.seqSample = seq
          ? '清單共 ' + seq.length + ' 筆,前 2 筆:' + JSON.stringify(seq.slice(0, 2)).slice(0, 1800)
          : '★ 找不到清單陣列。整份回應的頂層鍵:' + Object.keys(data).join('、');
      } catch (e) { /* 忽略 */ }
    }

    const t0 = performance.now();

    // 過濾是否要真的動手。任何一個條件不成立就走純觀察路徑,
    // 資料一個位元都不會被碰到 —— 這是 Phase 1 的零副作用保證,能留就留。
    const filtering = state.mutate && Rules && Rules.active();

    const res = Core.filterOut(data, function (item, key, r) {
      captureSample(key, item, r);
      indexChannel(item);
      learnAlias(item);
      if (!filtering) return false;
      const hit = Rules.match(item);
      if (!hit) return false;
      item.blockedBy = hit;
      return true;
    });

    // ★ Phase 5:Shorts 序列過濾。
    // 一般卡片的過濾走上面的 Core.filterOut;序列的結構完全不同
    // (它不是「卡片」,是「接下來要播什麼」的清單),所以單獨處理。
    let seqChanged = false;
    if (source.indexOf('reel_watch_sequence') !== -1) {
      seqChanged = filterSequence(data, filtering);
    }

    const items = res.items;
    const cost = performance.now() - t0;

    state.stats.items += items.length;
    state.stats.totalParseMs += cost;
    state.lastItems = items;
    state.lastSource = source;
    if (state.keepRaw) state.lastRaw = data; // 只留最後一筆,舊的自然被 GC
    accumulateHealth(items);
    accumulateFiltered(res, source);

    if (state.debug) logItems(source, items, cost);
    notifyPanel();

    return res.removed.length > 0 || seqChanged;
  }

  /**
   * 過濾一份 Shorts 序列,並累計統計。
   *
   * 即使沒有規則生效也會跑一次(只統計不刪),
   * 這樣「序列裡有幾筆、認得出幾筆」隨時看得到,不必等到開了規則才發現萃取壞掉。
   */
  function filterSequence(data, filtering) {
    if (!Core.filterReelSequence) return false;
    let r = null;
    try {
      r = Core.filterReelSequence(data, function (item) {
        if (!filtering) return null;          // 純觀察:只統計,一筆都不刪
        return Rules.match(item);
      });
    } catch (e) {
      state.stats.parseErrors++;
      return false;                            // 出錯一律放行整份,絕不弄壞播放
    }
    const q = state.seq;
    q.responses++;
    q.entries += r.total;
    q.kept = r.kept;
    q.unknownChannel += r.unknownChannel;
    q.ambiguous += r.ambiguous;
    q.spared += r.spared;
    q.fromPrefetch += r.fromPrefetch;
    q.fromParams += r.fromParams;
    q.paramsAgree += r.paramsAgree;
    q.paramsDisagree += r.paramsDisagree;
    q.contextIds = r.contextIds;
    if (q.prefetchLayout.length < 8) {
      q.prefetchLayout.push('共 ' + r.total + ' 筆,附完整資料的是第 '
        + (r.prefetchAt.length ? r.prefetchAt.join('、') : '(一筆都沒有)') + ' 筆');
    }
    if (r.paramsDistrusted) q.distrusted++;
    q.removed += r.removed.length;
    for (const it of r.removed) {
      // 順手學起來:序列裡的頻道也要進索引,右鍵封鎖才查得到
      indexChannel(it);
      if (q.recent.length < 20) {
        q.recent.push((it.channelName || it.channelId || '?') + ' / ' + (it.title || it.videoId));
      }
      state.filtered.total++;
      const reason = (it.blockedBy && it.blockedBy.reason) || 'channel';
      state.filtered.byReason[reason] = (state.filtered.byReason[reason] || 0) + 1;
      const name = it.channelName || it.channelId || '(不明)';
      state.filtered.byChannel[name] = (state.filtered.byChannel[name] || 0) + 1;
    }
    return r.removed.length > 0;
  }

  /**
   * 累計過濾成果。
   *
   * `skippedShared` 特別重要:它代表「該擋但為了不誤殺而放行」的次數。
   * 平常應該是 0;一旦持續出現,就表示 YouTube 把多支影片塞進同一個外殼,
   * 得回頭想新的移除策略,而不是默默漏擋。
   */
  function accumulateFiltered(res, source) {
    const f = state.filtered;
    f.skippedShared += res.skippedShared;
    f.orphans += res.orphans;
    if (!res.removed.length) return;
    f.total += res.removed.length;
    for (const it of res.removed) {
      // 標記起來,面板與報告的「最後一批」才分得出哪些是被擋掉的。
      // 那份清單列的是「我們看到的」而不是「留下來的」,不標記會被誤讀成沒擋到。
      it.removed = true;
      const reason = (it.blockedBy && it.blockedBy.reason) || 'channel';
      f.byReason[reason] = (f.byReason[reason] || 0) + 1;
      // 「依頻道」只統計頻道黑名單擋掉的。直播是整類擋掉的,
      // 混進同一份清單會變成「直播中 37」這種讀不懂的頻道名。
      if (reason === 'channel') {
        const label = (it.blockedBy && it.blockedBy.label) || it.channelName || it.channelId || '(不明)';
        f.byChannel[label] = (f.byChannel[label] || 0) + 1;
      }
      // 關鍵字另外記一份「哪一條擋掉幾支」。
      // 使用者要判斷某條關鍵字是不是在誤殺,先看的就是這個數字大不大。
      if (reason === 'keyword') {
        const kw = (it.blockedBy && it.blockedBy.label) || '(不明)';
        f.byKeyword[kw] = (f.byKeyword[kw] || 0) + 1;
      }
    }
    // 只留最近 30 筆,給使用者看「到底擋了什麼」,避免無限成長
    f.recent = res.removed.map(function (it) {
      return {
        title: it.title,
        channel: it.channelName || it.channelId,
        reason: (it.blockedBy && it.blockedBy.reason) || 'channel',
        // 這條規則是哪來的:null = 使用者自己封的,否則是規則分頁的名字。
        // 彈出視窗要靠它標出「這支是被『XX清單』擋掉的」——
        // 訂閱的清單亂擋時,使用者第一眼要看到的是那份清單的名字,不是 NullTube。
        from: (it.blockedBy && it.blockedBy.from) || null,
        source: source
      };
    }).concat(f.recent).slice(0, 30);
  }

  /**
   * 學習 @handle ↔ UC ID 的對應,並在發現「某條規則只存了 handle」時把 UC ID 補進去。
   *
   * 為什麼一定要補進規則本身(而不是只留在記憶體的對照表):
   *   對照表只活在這一次頁面載入裡,重新整理就沒了。
   *   使用者在 Shorts 播放器上封鎖的頻道只存得到 @handle,
   *   而 Shorts 卡片只給 UC ID —— 不補的話,每次都要先看到一張
   *   「同時有兩種識別方式」的卡片,那個頻道的 Shorts 才擋得掉,
   *   等於時靈時不靈。補進規則之後就永久有效。
   *
   * 每個 handle 一頁只送一次,避免重複寫 storage。
   */
  const upgradedHandles = new Set();

  function learnAlias(item) {
    if (!Rules || !Rules.learnAlias) return;
    let up = null;
    try {
      up = Rules.learnAlias(item);
    } catch (e) {
      return;   // 學不到就算了,絕不能因此影響頁面
    }
    if (!up || upgradedHandles.has(up.handle)) return;
    upgradedHandles.add(up.handle);
    state.stats.ruleUpgrades++;
    // 主世界不能碰 chrome.storage,交給 bridge.js 寫回去。
    // 送的是「補完 UC ID 並合併過重複」的完整規則 ——
    // 合併邏輯留在 rules.js 一處,不要散到 bridge 去(那邊拿不到 Rules)。
    let next = null;
    try {
      next = Rules.withAlias(Rules.get(), up.handle, up.id);
    } catch (e) {
      return;
    }
    window.postMessage({ __nulltube: 'setRules', rules: next }, '*');
  }

  /**
   * 記住「這支影片屬於哪個頻道」。
   *
   * 右鍵封鎖需要這個索引:使用者在畫面上右鍵時,我們只拿得到 DOM 裡的網址
   * (也就是 videoId),但真正要封鎖的是頻道。新版 Shorts 卡片的 DOM 裡
   * 根本沒有頻道連結,只能靠這裡查 —— 頻道 ID 是攔截時從 base64 解出來的。
   *
   * 上限 3000 筆,超過就整批清掉重來(比逐筆淘汰便宜,而且這是純快取,
   * 掉了頂多下次右鍵查不到)。
   */
  function indexChannel(item) {
    if (!item.videoId) return;
    // 直播開關與觀看數門檻都是「整類」的,即使認不出頻道,
    // 也要能掃掉使用者按下開關**當下畫面上已經畫好**的那幾張,
    // 所以只要有直播狀態或觀看數就一定要入索引。
    if (!item.channelId && !item.channelHandle
      && !item.liveState && item.viewCount == null) return;
    if (state.channelIndex.size > 3000) state.channelIndex.clear();
    state.channelIndex.set(item.videoId, {
      channelId: item.channelId,
      channelHandle: item.channelHandle,
      liveState: item.liveState,
      channelName: item.channelName,
      title: item.title,
      // 這兩個是給 blockedIds 用的:Rules.match() 判斷觀看數門檻時
      // 一定要有 itemType(擋掉播放清單誤殺)與 viewCount。
      // 少存這兩個欄位的話,開關打開的當下畫面不會有任何變化 ——
      // 使用者會以為門檻沒生效。
      itemType: item.itemType,
      viewCount: item.viewCount
    });
  }

  /**
   * 欄位抓不到時,留一份該卡片的原始 JSON。
   *
   * 為什麼要這樣做:
   *   2026-08-27 的實測顯示新版 lockupViewModel 的 channelId 與 viewCount
   *   100% 抓不到,而使用者又開不了 DevTools,只能靠猜結構 —— 很沒效率。
   *   有了樣本,下次直接看真實結構就好。
   *
   *   每種卡片類型只留一份、每份上限 6KB,而且只在真的缺欄位時才留。
   */
  function captureSample(kind, item, raw) {
    if (state.samples[kind]) return;                       // 這種類型已經有樣本了
    // 播放清單/合輯卡片本來就沒有頻道與觀看數,不能讓它占走這個類型唯一的樣本名額
    // (2026-08-27 第二次實測就發生過:lockupViewModel 的樣本被一張「合輯」卡片吃掉,
    //  真正該看的影片卡片反而沒留下來。)
    if (item.itemType && item.itemType !== 'video' && item.itemType !== 'shorts') return;
    if (item.channelId && item.viewCount != null) return;  // 欄位都抓到就不必留
    try {
      const json = JSON.stringify(raw);
      state.samples[kind] = {
        kind: kind,
        missing: [
          item.channelId ? null : 'channelId',
          item.channelHandle ? null : 'channelHandle',
          item.viewCount == null ? 'viewCount' : null,
          item.publishedText ? null : 'publishedText'
        ].filter(Boolean),
        truncated: json.length > 6000,
        json: json.slice(0, 6000)
      };
    } catch (e) { /* 序列化失敗就算了,不能因此影響頁面 */ }
  }

  /** 把攔到的清單印成表格(只有 state.debug 打開時才會用到) */
  function logItems(source, items, cost) {
    if (!items.length) {
      console.debug(TAG, source, '— 無影片項目', '(' + cost.toFixed(1) + 'ms)');
      return;
    }
    const shorts = items.filter(function (i) { return i.isShort; }).length;
    console.groupCollapsed(
      TAG + ' ' + source + ' — ' + items.length + ' 項(Shorts ' + shorts + ')' +
      ' 解析 ' + cost.toFixed(1) + 'ms'
    );
    console.table(items.map(function (i) {
      return {
        類型: i.kind,
        videoId: i.videoId,
        標題: i.title.length > 40 ? i.title.slice(0, 40) + '…' : i.title,
        頻道: i.channelName,
        頻道ID: i.channelId,
        觀看: i.viewCountText,
        觀看數: i.viewCount,
        Shorts: i.isShort
      };
    }));
    console.groupEnd();
  }

  // ---------------------------------------------------------------
  // 1. fetch 攔截(零副作用版)
  // ---------------------------------------------------------------
  //
  // 重點在下面那個 res.clone():
  //   我們讀的是「副本」,原始 res 一口都沒咬,立刻原封不動回傳給 YouTube。
  //   解析在背景進行,不阻塞頁面,也不會跟其他包裝 fetch 的擴充功能搶 body。

  const origFetch = window.fetch;

  const ctFetch = function (input, init) {
    // 取得 URL(input 可能是字串,也可能是 Request 物件)
    let url = '';
    try {
      url = typeof input === 'string' ? input : (input && input.url) || '';
    } catch (e) { /* 取不到就當作不是目標 */ }

    // 一律呼叫下一層。下一層可能是原生 fetch,也可能是別的擴充功能的包裝。
    const p = origFetch.apply(this, arguments);

    // ★ Phase 5 Step 0:先記一筆「打了哪個端點」(純計數,不讀內容)
    if (state.observe) {
      try { noteEndpoint(url); } catch (e) { /* 偵察永遠不能影響 YouTube */ }
    }

    // reel_item_watch 負責持續學習 Shorts 的頻道對應,不受 PROBE_LIMIT 上限阻斷;
    // 其餘 reel/ 偵察端點在達上限後不再讀取內容。
    if (state.observe && isProbeUrl(url)
      && (!state.endpointProbe.capped || url.indexOf('reel_item_watch') !== -1)) {
      return p.then(function (res) {
        try {
          if (res && res.ok && typeof res.clone === 'function') {
            res.clone().text().then(function (text) {
              try { probeBody(text, 'fetch:' + endpointName(url)); } catch (e) { /* 忽略 */ }
            }).catch(function () { /* 忽略 */ });
          }
        } catch (e) { /* 忽略 */ }
        return res;
      });
    }

    if (!state.observe || !isTargetUrl(url)) return p;

    return p.then(function (res) {
      try {
        // 不是我們認得的 Response(可能被別的擴充功能換成自訂物件)就放行
        if (!res || !res.ok || typeof res.clone !== 'function') return res;

        const source = 'fetch:' + endpointName(url);

        // === 路徑 A:沒有任何規則要生效 —— 維持 Phase 1 的零副作用 ===
        // 沒有規則就沒有理由碰資料,連一毫秒都不該耽誤 YouTube。
        if (!state.mutate || !Rules || !Rules.active()) {
          const copy = res.clone();
          copy.text().then(function (text) {
            try {
              processData(JSON.parse(text), source);
              state.stats.fetch++;
            } catch (err) {
              state.stats.parseErrors++;
              if (state.debug) console.warn(TAG, '解析失敗', source, err);
            }
          }).catch(function () {
            state.stats.parseErrors++;
          });
          return res; // 原始回應原封不動
        }

        // === 路徑 B:要過濾 —— 必須等解析完才能把回應交出去 ===
        // 讀的仍然是 clone,原始 res 的 body 一口都沒咬。
        // 只有「真的移除了東西」才重建 Response;沒動到就把原始的還回去。
        return res.clone().text().then(function (text) {
          let data;
          try {
            data = JSON.parse(text);
          } catch (err) {
            state.stats.parseErrors++;
            return res;
          }
          let changed = false;
          try {
            changed = processData(data, source);
            state.stats.fetch++;
          } catch (err) {
            state.stats.parseErrors++;
            return res;   // 過濾出錯一律放行原始資料,寧可沒擋到也不能弄壞頁面
          }
          if (!changed) return res;
          // 只有真的移除了東西才會走到這裡。
          // JSON.stringify 一份完整的 InnerTube 回應是這條路徑上最貴的動作,
          // 所以單獨計時 —— 使用者反映卡頓時才有數字可以看,不必用猜的。
          const t1 = performance.now();
          const body = JSON.stringify(data);
          const out = rebuildResponse(res, body);
          state.stats.rebuilds++;
          state.stats.rebuildMs += performance.now() - t1;
          return out;
        }).catch(function () {
          state.stats.parseErrors++;
          return res;
        });
      } catch (e) {
        // 任何意外都不能影響 YouTube,靜靜記一筆就好
        state.stats.parseErrors++;
      }
      return res; // 原始回應原封不動
    });
  };

  /**
   * 把改過的 JSON 包回一個 Response。
   *
   * === 這裡每一行都是踩過雷才有的 ===
   *
   * `new Response(body, init)` 造出來的物件,`url` 會變成空字串、
   * `redirected` / `type` 也會變成預設值 —— 實測證實(tests/old-vs-new.js)。
   * YouTube 或其他擴充功能只要讀了 `res.url`,就會拿到錯的東西。
   *
   * uBlock Origin 自己重建 Response 時就特地把這四個欄位補回去,
   * 我們照抄它的作法。這不是防禦性程式碼,是必要條件。
   *
   * 補不回去就寧可放棄過濾、回傳原始回應 —— 破壞別人永遠比漏擋嚴重。
   */
  function rebuildResponse(res, body) {
    try {
      const out = new Response(body, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers
      });
      Object.defineProperties(out, {
        url: { value: res.url, writable: false, configurable: true },
        ok: { value: res.ok, writable: false, configurable: true },
        redirected: { value: res.redirected, writable: false, configurable: true },
        type: { value: res.type, writable: false, configurable: true }
      });
      return out;
    } catch (e) {
      state.stats.parseErrors++;
      return res;
    }
  }

  window.fetch = ctFetch;

  // ---------------------------------------------------------------
  // 2. XMLHttpRequest 攔截(零副作用版)
  // ---------------------------------------------------------------
  //
  // 純觀察階段不去遮蔽 responseText / response 的 getter
  // (那會跟同樣在動這些屬性的擴充功能打架),
  // 只掛一個 load 監聽器讀完之後做統計,對 YouTube 完全透明。
  //
  // Phase 2 需要真的修改資料時,才會啟用 state.mutate 分支去接管 getter。

  const XHRProto = XMLHttpRequest.prototype;
  const origOpen = XHRProto.open;
  const origSend = XHRProto.send;

  XHRProto.open = function (method, url) {
    try { this.__ctUrl = url; } catch (e) { /* 唯讀情況忽略 */ }
    return origOpen.apply(this, arguments);
  };

  XHRProto.send = function () {
    try {
      if (state.observe) {
        noteEndpoint(this.__ctUrl);
        if (isProbeUrl(this.__ctUrl)
          && (!state.endpointProbe.capped || String(this.__ctUrl).indexOf('reel_item_watch') !== -1)) {
          probeXhr(this);
        }
      }
      if (state.observe && isTargetUrl(this.__ctUrl)) observeXhr(this);
    } catch (e) {
      state.compat.notes.push('XHR 掛鉤失敗,已放行:' + e.message);
    }
    return origSend.apply(this, arguments);
  };

  /**
   * ★ Phase 5 Step 0:被動偵察一個 XHR 的回應文字。
   * 只掛 load 監聽器被動讀取 —— **絕不**在 instance 上定義 responseText getter,
   * 那正是 2026-08-27 弄壞 uBlock Origin 的作法。
   */
  function probeXhr(xhr) {
    xhr.addEventListener('load', function () {
      try {
        if (xhr.readyState !== 4) return;
        const type = xhr.responseType;
        let text = '';
        if (type === '' || type === 'text') text = xhr.responseText;
        else if (type === 'json') text = JSON.stringify(xhr.response);
        else return;
        probeBody(text, 'xhr:' + endpointName(xhr.__ctUrl));
      } catch (err) { /* 偵察失敗不算錯,忽略 */ }
    });
  }

  /** 只讀不改:等這個 XHR 完成後解析一次,純粹為了統計 */
  function observeXhr(xhr) {
    xhr.addEventListener('load', function () {
      try {
        if (xhr.readyState !== 4) return;
        const type = xhr.responseType;
        let data = null;
        if (type === 'json') {
          data = xhr.response;              // 已經是物件,直接看
        } else if (type === '' || type === 'text') {
          data = JSON.parse(xhr.responseText);
        } else {
          return;                            // arraybuffer / blob 不處理
        }
        processData(data, 'xhr:' + endpointName(xhr.__ctUrl));
        state.stats.xhr++;
      } catch (err) {
        state.stats.parseErrors++;
      }
    });
  }

  // ---------------------------------------------------------------
  // 3. 頁面初始資料攔截(只攔 ytInitialData)
  // ---------------------------------------------------------------
  //
  // YouTube 在 HTML 裡用 inline script 直接寫 window.ytInitialData = {...}。
  // 這是唯一無法「零接觸」的地方 —— 必須在 document_start 先把屬性換成
  // accessor,賦值當下才攔得到。
  //
  // === 血的教訓:絕不碰 ytInitialPlayerResponse ===
  //
  // 2026-08-27 使用者回報「裝了 NullTube 之後 YouTube 廣告全回來了」。
  // 原因就是這裡:廣告阻擋器擋 YouTube 廣告的主要手法,
  // 就是在 window.ytInitialPlayerResponse 上裝攔截器把 adPlacements 拿掉。
  // NullTube 也在同一個位置裝攔截器,兩邊互相覆蓋,誰後裝誰贏 ——
  // 結果 NullTube 贏了,廣告阻擋器失效。
  //
  // 而 ytInitialPlayerResponse 是「單一支正在播放的影片」的資料,
  // 裡面沒有任何影片清單可以過濾,NullTube 根本用不到。
  // 同理 ytInitialGuideData(左側訂閱清單)也不是我們的目標。
  // 只留 ytInitialData —— 首頁 / 搜尋 / 頻道頁 / Shorts 的清單都在裡面。
  //
  // 另外,這裡的 setter 會「串接」而不是「取代」:
  // 如果已經有別人裝了 setter,我們看完之後一定把值交棒給他,
  // 不會把別人的攔截吃掉。

  const INITIAL_KEYS = [
    'ytInitialData'   // 首頁 / 搜尋 / 頻道頁 / Shorts 清單的主資料
  ];

  /** 記下我們自己裝的 setter,稍後用來判斷有沒有被別人接手 */
  const ourSetters = {};
  /** 記下原本的屬性描述子,需要時可以整個還原(面板的「解除掛鉤」用) */
  const originalDescriptors = {};

  INITIAL_KEYS.forEach(function (key) {
    const existing = Object.getOwnPropertyDescriptor(window, key);
    originalDescriptors[key] = existing || null;

    // 已經被別人用不可重設的方式鎖住 —— 不硬幹,記一筆就好
    if (existing && existing.configurable === false) {
      state.compat.initialKeys[key] = '被鎖定(其他擴充功能已接管,NullTube 略過)';
      state.compat.notes.push(key + ' 已被其他擴充功能鎖定,NullTube 不介入');
      return;
    }

    // 前一個攔截者(可能是廣告阻擋器)。有的話我們一定要交棒給他。
    const prevSet = existing && existing.set;
    const prevGet = existing && existing.get;
    let value = existing && !prevGet ? existing.value : undefined;

    if (prevSet) {
      state.compat.notes.push(key + ' 已有其他擴充功能的攔截器,NullTube 以串接方式加入(不取代)');
    }

    const setter = function (v) {
      // 先處理再交棒。
      // Phase 2 起 processData() 會**就地**把該擋的項目從 v 裡面 splice 掉,
      // 所以順序很重要:一定要先過濾完,才把 v 交給下一個攔截者與 YouTube。
      // 就地修改也代表這裡不需要重建物件,不會影響串接的其他擴充功能。
      try {
        if (state.observe && state.hookInitial) {
          processData(v, 'initial:' + key);
          state.stats.initial++;
        }
      } catch (err) {
        state.stats.parseErrors++;
      }
      // 再交棒。有前人就給前人處理,沒有才自己存。
      // 這一步保證別的擴充功能該做的事一件都不會少做。
      if (prevSet) prevSet.call(this, v);
      else value = v;
    };
    ourSetters[key] = setter;

    try {
      Object.defineProperty(window, key, {
        configurable: true,   // 保持可重設,別人要接手就讓他接
        enumerable: true,
        get: function () { return prevGet ? prevGet.call(this) : value; },
        set: setter
      });
      state.compat.initialKeys[key] = prevSet ? '正常(串接在其他擴充功能之後)' : '正常';
    } catch (e) {
      state.compat.initialKeys[key] = '無法攔截:' + e.message;
      state.compat.notes.push('無法攔截 ' + key + ':' + e.message);
    }
  });

  /**
   * 解除初始資料掛鉤,把屬性還原成單純的值。
   * 用途:懷疑 NullTube 跟別的擴充功能衝突時,一鍵排除嫌疑,不必反覆停用整個擴充功能。
   */
  function unhookInitial() {
    INITIAL_KEYS.forEach(function (key) {
      try {
        const current = window[key];
        delete window[key];
        Object.defineProperty(window, key, {
          configurable: true, enumerable: true, writable: true, value: current
        });
        state.compat.initialKeys[key] = '已手動解除掛鉤';
      } catch (e) { /* 還原失敗就算了,不能再製造問題 */ }
    });
    state.hookInitial = false;
    notifyPanel();
  }

  // ---------------------------------------------------------------
  // 安裝後複檢:有沒有人在我們之後又動了同樣的東西?
  // ---------------------------------------------------------------

  function recheckCompat() {
    state.compat.fetchTakenOver = (window.fetch !== ctFetch);
    // 複檢會跑兩次(3 秒、10 秒),用旗標擋掉重複的備註。
    // 原本是用 notes.indexOf('fetchLater') 判斷,但 notes 裡存的是完整中文句子,
    // 永遠找不到這個字串,所以同一句話被推了兩次。
    if (state.compat.fetchTakenOver && !state.compat.notedFetchLater) {
      state.compat.notedFetchLater = true;
      state.compat.notes.push('window.fetch 在 NullTube 之後又被包了一層(通常無害,代表另一個擴充功能也在攔)');
    }
    INITIAL_KEYS.forEach(function (key) {
      if (!ourSetters[key]) return;
      const d = Object.getOwnPropertyDescriptor(window, key);
      if (d && d.set && d.set !== ourSetters[key]) {
        state.compat.initialKeys[key] = '被接手(其他擴充功能後來覆蓋了攔截)';
      }
    });
    notifyPanel();
  }

  // 等 YouTube 和其他擴充功能都跑完再檢查
  setTimeout(recheckCompat, 3000);
  setTimeout(recheckCompat, 10000);

  // ---------------------------------------------------------------
  // 與擴充功能設定的橋接
  // ---------------------------------------------------------------
  //
  // 主世界拿不到 chrome.storage,所以由 ISOLATED world 的 bridge.js
  // 讀出設定後用 postMessage 送過來。Phase 2 起規則也會走同一條路。

  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || typeof d !== 'object') return;

    // --- 設定同步 ---
    if (d.__nulltube === 'settings') {
      if (typeof d.debug === 'boolean') state.debug = d.debug;
      if (typeof d.panel === 'boolean') state.panel = d.panel;
      notifyPanel();
      return;
    }

    // --- 規則同步(Phase 2)---
    // 規則存在 chrome.storage,主世界拿不到,一律由 bridge.js 推過來。
    // state.mutate 由「有沒有規則」決定 —— 沒有規則就完全不進修改路徑,
    // 維持 Phase 1 的零副作用,不給其他擴充功能製造任何風險。
    if (d.__nulltube === 'rules') {
      try {
        if (Rules) {
          Rules.set(d.rules);
          state.mutate = Rules.active();
        }
      } catch (e) {
        state.mutate = false;   // 規則壞掉一律停止過濾,絕不亂擋
      }
      notifyPanel();
      return;
    }

    // --- 查「目前畫面上哪些影片該被擋掉」 ---
    // 用途:使用者剛按下封鎖時,畫面上已經畫好的卡片不會自己消失。
    // 資料層過濾只對「之後才拿到的資料」有效,所以這裡回報一份 videoId 清單,
    // 讓 bridge.js 把那些**整張卡片**從畫面上拿掉(不是遮蓋、不留佔位符)。
    if (d.__nulltube === 'blockedIds') {
      const ids = [];
      try {
        if (Rules && Rules.active()) {
          state.channelIndex.forEach(function (info, videoId) {
            if (Rules.match(info)) ids.push(videoId);
          });
        }
      } catch (e) { /* 查不到就回空陣列,不能影響頁面 */ }
      window.postMessage({ __nulltube: 'response', id: d.id, payload: { ok: true, ids: ids } }, '*');
      return;
    }

    // --- 右鍵封鎖:查「這支影片是哪個頻道的」 ---
    // 畫面上只拿得到 videoId,頻道要靠攔截時建的索引查。
    // 新版 Shorts 卡片的 DOM 裡根本沒有頻道連結,只能這樣查。
    if (d.__nulltube === 'lookup') {
      const info = state.channelIndex.get(d.videoId) || null;
      window.postMessage({
        __nulltube: 'response', id: d.id,
        payload: info ? { ok: true, videoId: d.videoId, channel: info }
          : { ok: false, error: '這支影片還沒被攔截到,查不到頻道' }
      }, '*');
      return;
    }

    // --- 工具列彈出視窗來要資料 ---
    // 流程:popup → bridge.js(ISOLATED)→ 這裡(MAIN)→ 原路回去
    if (d.__nulltube === 'request') {
      let payload;
      try {
        payload = {
          ok: true,
          url: location.href,
          observe: state.observe,
          stats: state.stats,
          health: state.health,
          compat: state.compat,
          filtered: state.filtered,
          rules: Rules ? Rules.get() : null,
          liveBlocked: Rules ? Rules.liveBlocked() : false,
          viewThreshold: Rules && Rules.viewThreshold ? Rules.viewThreshold() : null,
          keywords: Rules && Rules.keywordList ? Rules.keywordList() : [],
          mutate: state.mutate,
          lastSource: state.lastSource,
          items: state.lastItems.slice(0, 25),
          samples: state.samples,
          memoryMB: performance.memory
            ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1)
            : null,
          report: report()
        };
      } catch (e) {
        payload = { ok: false, error: String(e && e.message || e) };
      }
      window.postMessage({ __nulltube: 'response', id: d.id, payload: payload }, '*');
      return;
    }

    // --- 工具列彈出視窗下指令 ---
    if (d.__nulltube === 'command') {
      if (d.cmd === 'pause') { state.observe = false; unhookInitial(); }
      else if (d.cmd === 'resume') { state.observe = true; }
      else if (d.cmd === 'togglePanel') { state.panel = !state.panel; }
      notifyPanel();
      window.postMessage({ __nulltube: 'response', id: d.id, payload: { ok: true, observe: state.observe, panel: state.panel } }, '*');
    }
  });

  // ---------------------------------------------------------------
  // 對外介面(診斷面板與 console 共用)
  // ---------------------------------------------------------------

  /** 產生純文字診斷報告。面板的「複製診斷報告」按鈕就是輸出這個。 */
  /** 擋掉的原因 → 報告上顯示的字。看報告的人不需要知道我們內部的鍵名。 */
  const REASON_LABEL = {
    channel: '頻道', keyword: '關鍵字', live: '直播', views: '觀看數'
  };

  function report() {
    const s = state.stats;
    const h = state.health;
    const lines = [];
    lines.push('=== NullTube 診斷報告 ===');
    lines.push('時間:' + new Date().toLocaleString());
    lines.push('網址:' + location.href);
    lines.push('');
    lines.push('[攔截統計]');
    lines.push('  fetch ' + s.fetch + ' 次 / XHR ' + s.xhr + ' 次 / 初始資料 ' + s.initial + ' 次');
    lines.push('  累計影片項目 ' + s.items + ' 支,解析失敗 ' + s.parseErrors + ' 次');
    lines.push('  累計解析耗時 ' + Math.round(s.totalParseMs) + ' ms'
      + '(重建回應 ' + s.rebuilds + ' 次,耗時 ' + Math.round(s.rebuildMs) + ' ms)');
    lines.push('  ↑ 這兩個數字就是 NullTube 用掉的 CPU 時間。'
      + '如果它們很小卻覺得卡,問題不在 NullTube。');
    lines.push('');
    lines.push('[過濾成果]');
    if (!Rules || !Rules.active()) {
      lines.push('  目前沒有生效中的規則,NullTube 完全沒有修改任何資料(零副作用觀察模式)');
    } else {
      const f = state.filtered;
      const vt = Rules.viewThreshold ? Rules.viewThreshold() : null;
      const kws = Rules.keywordList ? Rules.keywordList() : [];
      lines.push('  規則:' + Rules.count() + ' 個頻道'
        + ',直播開關:' + (Rules.liveBlocked() ? '開(直播與首播一律擋掉)' : '關')
        + ',觀看數門檻:' + (vt != null ? '低於 ' + vt + ' 就擋' : '關')
        + ',標題關鍵字:' + (kws.length ? kws.length + ' 條' : '關')
        + ',已移除 ' + f.total + ' 支');
      lines.push('  依原因:頻道黑名單 ' + (f.byReason.channel || 0)
        + ' 支 / 標題關鍵字 ' + (f.byReason.keyword || 0) + ' 支'
        + ' / 直播與首播 ' + (f.byReason.live || 0) + ' 支'
        + ' / 觀看數不足 ' + (f.byReason.views || 0) + ' 支');

      // ★ Phase 5.5 —— 標題關鍵字的稽核區。
      // 使用者看不到 DevTools,唯一能判斷「這條關鍵字有沒有在誤殺」的地方就是這裡:
      //   ① 每條各擋掉幾支 —— 某條數字大得離譜就是它在掃到不該掃的東西
      //   ② 下面「最近擋掉」清單裡標了 [關鍵字] 的那幾筆 —— 直接看標題就知道冤不冤
      if (kws.length) {
        lines.push('  標題關鍵字清單(比對標題,不比對留言;只對影片/Shorts/播放清單生效):');
        kws.forEach(function (w) {
          lines.push('    ・' + w + ' — 擋掉 ' + (f.byKeyword[w] || 0) + ' 支'
            + (/^[A-Za-z0-9]/.test(w) || /[A-Za-z0-9]$/.test(w)
              ? '(英數邊界比對,不會誤中 pineapple 裡的 apple)' : '(直接比對包含)'));
        });
        const seenT = state.health.total || 0;
        lines.push('  ★ 有關鍵字卻因為抓不到標題而放行:' + f.titleUnknown + ' 支'
          + (seenT ? '(共看過 ' + seenT + ' 支影片/Shorts)' : '')
          + (f.titleUnknown > seenT * 0.3
            ? '  ← 佔比過高,代表 YouTube 換了標題欄位、關鍵字正在整批漏擋,要回報' : ''));
      }
      // ★ 觀看數門檻的稽核指標。門檻沒開時這個數字沒有意義,所以不印。
      if (vt != null) {
        const seen = state.health.total || 0;
        lines.push('  ★ 門檻開著卻因為抓不到觀看數而放行:' + f.viewsUnknown + ' 支'
          + (seen ? '(共看過 ' + seen + ' 支影片/Shorts)' : '')
          + (f.viewsUnknown > seen * 0.3
            ? '  ← 佔比過高,代表 YouTube 換了觀看數欄位、門檻正在整批漏擋,要回報'
            : ''));
      }
      // 把規則的實際內容印出來。
      // 「有規則卻擋不到」時,幾乎都是存進去的識別方式跟卡片上的對不起來
      // (例如只存了 @handle,但卡片只給 UC ID),不印出來就只能猜。
      (Rules.get().channels || []).forEach(function (c) {
        lines.push('    • ' + (c.name || '(無名稱)')
          + ' | UC ID:' + (c.id || '無')
          + ' | @handle:' + (c.handle || '無'));
      });
      const names = Object.keys(f.byChannel);
      if (names.length) {
        lines.push('  依頻道:' + names.map(function (n) { return n + ' ' + f.byChannel[n]; }).join('、'));
      }
      // ★ 最近擋掉的標題清單。
      // 這是使用者唯一能親眼確認「有沒有誤殺」的東西 —— 數字只說得出擋了幾支,
      // 說不出擋掉的是不是冤枉的。標題印出來,一眼就看得出來。
      // 放在報告裡(而不是面板上)是使用者的選擇:面板不要再多按鈕。
      if (f.recent.length) {
        lines.push('  最近擋掉的(確認有沒有誤殺):');
        f.recent.slice(0, 15).forEach(function (r) {
          // ★ 來源要印進報告。以後有人回報「你的外掛把我常看的頻道擋光了」,
          //   報告裡直接寫著是哪份訂閱清單擋的,不用猜。
          lines.push('    ✂ [' + (REASON_LABEL[r.reason] || r.reason || '?') + ']'
            + (r.from ? '[清單:' + r.from + ']' : '') + ' '
            + (r.title || '(無標題)') + ' — ' + (r.channel || '(無頻道)'));
        });
      }
      // 這兩個數字平常必須是 0,不是 0 就代表移除策略要重新想
      lines.push('  為避免誤殺而放行:' + f.skippedShared + ' 支 / 找不到外殼:' + f.orphans + ' 支'
        + (f.skippedShared || f.orphans ? '  ★ 不是 0,要回報' : ''));
      // 只存了 @handle 的規則對 Shorts 卡片永遠無效(Shorts 只給 UC ID),
      // 所以看到「UC ID:無」的規則,要靠對照表把它補完整。
      lines.push('  @handle ↔ UC ID 對照:已學到 ' + Rules.aliasCount() + ' 組'
        + ',本頁補完整的規則 ' + s.ruleUpgrades + ' 條');
      const halfRules = (Rules.get().channels || []).filter(function (c) { return !c.id; }).length;
      if (halfRules) {
        lines.push('  ★ 還有 ' + halfRules + ' 條規則只有 @handle 沒有 UC ID —— '
          + '這種規則擋不到 Shorts 卡片(Shorts 只給 UC ID),'
          + '看到那個頻道的一般影片卡片時會自動補上');
      }
    }
    lines.push('');
    lines.push('[欄位健康度] 共 ' + h.total + ' 支影片/Shorts,數字為抓不到的筆數');
    if (h.nonVideo) {
      const types = Object.keys(h.byType).filter(function (t) { return t !== 'video' && t !== 'shorts'; })
        .map(function (t) { return t + ' ' + h.byType[t]; }).join('、');
      lines.push('  另有 ' + h.nonVideo + ' 張非影片卡片不列入統計(' + types
        + ')—— 播放清單/合輯本來就沒有頻道 ID 與觀看數');
    }
    lines.push('  videoId 缺 ' + h.missing.videoId
      + ' / title 缺 ' + h.missing.title
      + ' / channelId 缺 ' + h.missing.channelId
      + ' / channelHandle 缺 ' + h.missing.channelHandle
      + ' / channelName 缺 ' + h.missing.channelName
      + ' / viewCount 缺 ' + h.missing.viewCount);
    lines.push('  ★ 完全認不出頻道(UC ID 與 @handle 都沒有):' + h.missing.channelUnknown
      + ' —— 這個數字才是 Phase 2 黑名單的死角');
    lines.push('  直播偵測:直播中 ' + h.live + ' 支 / 即將直播或首播 ' + h.upcoming + ' 支'
      + ' / ★ 疑似直播但沒認出來 ' + h.liveMissed + ' 支'
      + (h.liveMissed ? '  ← 不是 0,代表 YouTube 換了角標結構,直播開關正在漏擋,要回報'
        : '(這個要是 0)'));
    lines.push('  ↑ NullTube 刻意不解析直播的「N 人正在觀看」——'
      + '那是瞬間值,跟累計觀看數不能比,所以直播做成整類開關,不做門檻。');
    lines.push('  依卡片類型:');
    for (const kind in h.byKind) {
      const k = h.byKind[kind];
      lines.push('    ' + kind + ' — 共 ' + k.total
        + (k.nonVideo ? '(另有 ' + k.nonVideo + ' 張非影片卡片)' : '')
        + ',videoId 缺 ' + k.videoId
        + ',channelId 缺 ' + k.channelId
        + ',channelHandle 缺 ' + k.channelHandle
        + ',viewCount 缺 ' + k.viewCount);
    }
    lines.push('');
    // ★ Phase 5 Step 0 —— 這一段就是要拿來判斷「提前擋 Shorts」做不做得到
    lines.push('[Shorts 端點偵察]');
    const pr = state.endpointProbe;
    const eps = Object.keys(pr.seen);
    if (!eps.length) {
      lines.push('  這一頁還沒看到任何 youtubei 端點');
    } else {
      lines.push('  YouTube 打過的端點(括號內是「在 Shorts 頁面上」打的次數):');
      eps.sort(function (a, b) { return pr.seen[b].total - pr.seen[a].total; }).forEach(function (n) {
        lines.push('    ' + n + ' — ' + pr.seen[n].total + ' 次(Shorts 頁面 ' + pr.seen[n].onShorts + ' 次)');
      });
    }
    lines.push('  讀過內容的 reel 回應:' + pr.bodies + ' 份' + (pr.capped ? '(已達上限)' : ''));
    const tm = pr.timing;
    lines.push('  ★ 是不是「提前」送來的:提前 ' + tm.ahead + ' 份 / 就是當下這支 ' + tm.same
      + ' 份 / 判斷不了 ' + tm.unknown + ' 份');
    lines.push('    ↑ 提前 > 0 → **在使用者滑到之前就擋得掉**,Phase 5 照原定方式做;'
      + '全部都是「當下這支」→ 只能看到了才知道,要回頭換設計');
    if (tm.pairs.length) {
      lines.push('    比對明細(回應的影片 ID ← 當下網址的影片 ID):');
      tm.pairs.forEach(function (x) { lines.push('      ' + x); });
    }
    lines.push('  其中含有 → 頻道 ' + pr.hits.channel + ' 份 / 標題 ' + pr.hits.title
      + ' 份 / 讚數 ' + pr.hits.like + ' 份 / 觀看數 ' + pr.hits.views + ' 份');
    lines.push('  ↑ 判讀方式:');
    lines.push('    ・端點清單裡除了 reel_watch_sequence 與 player 之外,還有別的端點在 Shorts 頁面被呼叫'
      + ',而且上面「含有頻道」不是 0 → **可以提前擋**,Phase 5 照原定方式做');
    lines.push('    ・只剩 reel_watch_sequence 與 player → 資料只走 player,那條路是死的,要換設計');
    // ★ Phase 5 主功能:Shorts 序列過濾
    const q = state.seq;
    lines.push('');
    lines.push('[Shorts 序列過濾] 收到 ' + q.responses + ' 份序列,共 ' + q.entries + ' 筆');
    lines.push('  ★ 已在「滑到之前」擋掉 ' + q.removed + ' 筆,最後一份剩 ' + q.kept + ' 筆');
    lines.push('  頻道來源:預先夾帶的資料 ' + q.fromPrefetch + ' 筆 / params 解碼 ' + q.fromParams + ' 筆');
    lines.push('  ★ 認不出頻道只好放行:' + q.unknownChannel + ' 筆'
      + (q.entries && q.unknownChannel > q.entries * 0.5
        ? '  ← 超過一半,代表序列萃取失效,要回報' : ''));
    lines.push('  params 推不出唯一解、不敢採信:' + q.ambiguous + ' 筆(這是誤殺防護,不是錯誤)');
    lines.push('  ★ params 推論的自我驗證:對上 ' + q.paramsAgree + ' 筆 / 對不上 ' + q.paramsDisagree + ' 筆'
      + (q.paramsDisagree ? '  ← 不是 0!推論不可信,已整份放棄用 params,要回報' : ''));
    lines.push('    ↑ 拿「明確標示的 channelId」當答案,驗證「params 減掉情境 ID」推得對不對。'
      + '(這一份序列裡的情境 ID 有 ' + q.contextIds + ' 個;整份不採信 ' + q.distrusted + ' 次)');
    lines.push('  ★ 附完整資料(驗得了觀看數)的位置 —— D 案成敗就看這個:');
    q.prefetchLayout.forEach(function (x) { lines.push('    · ' + x); });
    lines.push('    ↑ 固定落在最前面幾筆 → 「只留驗證過的」可行;散在各處 → D 案要打折');
    lines.push('  為了不把清單清空而放過:' + q.spared + ' 筆' + (q.spared ? '  ← 不是 0,要回報' : '(這個要是 0)'));
    q.recent.forEach(function (x) { lines.push('    ✂ ' + x); });

    // ★ Phase 5:從 Shorts 播放器學到什麼
    const sh = state.shorts;
    lines.push('');
    lines.push('[Shorts 播放器學習] 解析過 ' + sh.seen + ' 支');
    lines.push('  認出頻道 ' + sh.learned + ' 支 / ★ 認不出頻道 ' + sh.noChannel + ' 支'
      + (sh.noChannel ? '  ← 不是 0 就代表萃取有死角,要回報' : '(這個要接近 0)'));
    lines.push('  抓得到觀看數 ' + sh.withViews + ' 支 / ★ 抓得到讚數 ' + sh.withLike + ' 支');
    lines.push('    ↑ 讚數只有這條路拿得到(卡片資料層普查兩次都是 0),'
      + '這個數字不是 0 → Shorts 的讚數門檻做得成');
    lines.push('  ★ 提前判定「這支該擋」' + sh.hitAhead + ' 支 / 來不及(已經是當下這支)'
      + sh.hitNow + ' 支');
    lines.push('    ↑ 現在只判定不動手。提前那格是 Phase 5「滑到之前就擋掉」的可行性數字。');
    sh.examples.forEach(function (x) { lines.push('    • ' + x); });
    for (const k in sh.rawSamples) {
      lines.push('  ── ★ ' + k + '抓不到,這是它應該在的地方的真實結構 ──');
      lines.push('  ' + sh.rawSamples[k]);
    }
    if (state.seqSample) {
      lines.push('  ── Shorts 序列(reel_watch_sequence)原始結構節錄 ──');
      lines.push('  ' + state.seqSample);
      lines.push('  ↑ 看這裡面有沒有 params 之類的 base64 —— 有的話就能在序列層一次擋掉整批');
    }

    pr.samples.forEach(function (x, i) {
      lines.push('  ── 樣本 ' + (i + 1) + ' ──');
      lines.push('  ' + x);
    });
    lines.push('');
    lines.push('[相容性]');
    lines.push('  安裝前 fetch 已被別人包裝:' + (state.compat.fetchWasWrapped ? '是' : '否'));
    lines.push('  安裝後 fetch 又被接手:' + (state.compat.fetchTakenOver === null ? '尚未檢查' : (state.compat.fetchTakenOver ? '是' : '否')));
    lines.push('  JSON.parse 被改寫:' + (state.compat.jsonParsePatched ? '是' : '否'));
    lines.push('  Response.prototype.json 被改寫:' + (state.compat.responseJsonPatched ? '是' : '否'));
    lines.push('  XHR.open 已被別人包裝:' + (state.compat.xhrOpenWasWrapped ? '是' : '否'));
    for (const key in state.compat.initialKeys) {
      lines.push('  ' + key + ':' + state.compat.initialKeys[key]);
    }
    if (state.compat.notes.length) {
      lines.push('  備註:');
      state.compat.notes.forEach(function (n) { lines.push('    - ' + n); });
    }
    lines.push('');
    if (performance.memory) {
      lines.push('[記憶體] JS Heap ' + (performance.memory.usedJSHeapSize / 1048576).toFixed(1) + ' MB');
      lines.push('');
    }
    const sampleKinds = Object.keys(state.samples);
    if (sampleKinds.length) {
      lines.push('[原始結構樣本] 以下卡片類型有欄位抓不到,附上真實 JSON 供比對');
      sampleKinds.forEach(function (kind) {
        const smp = state.samples[kind];
        lines.push('  --- ' + kind + '(缺:' + smp.missing.join('、') + ')'
          + (smp.truncated ? ',已截斷至 6000 字' : '') + ' ---');
        lines.push(smp.json);
        lines.push('');
      });
    }
    lines.push('[最後一批:' + state.lastSource + ',' + state.lastItems.length + ' 支]');
    lines.push('  ↓ 這是「攔到的」清單,不是「留下來的」。標示【已擋】的已經從資料裡移除了。');
    state.lastItems.slice(0, 30).forEach(function (i, n) {
      lines.push('  ' + (n + 1) + '. ' + (i.removed ? '【已擋】' : '') + '[' + i.kind + '] ' + (i.videoId || '無ID')
        + ' | ' + (i.title || '無標題')
        + ' | 頻道:' + (i.channelName || '無') + '(' + (i.channelId || i.channelHandle || '無ID') + ')'
        + ' | 觀看:' + (i.viewCountText || '無') + ' → ' + i.viewCount
        + (i.isShort ? ' | SHORTS' : '')
        + (i.liveState === 'live' ? ' | 直播中' : (i.liveState === 'upcoming' ? ' | 即將開始' : '')));
    });
    return lines.join('\n');
  }

  window.__nulltube = {
    state: state,
    report: report,
    /** 顯示目前統計 */
    stats: function () { console.log(report()); },
    /** 最後一批攔到的項目 */
    items: function () { return state.lastItems; },
    /** 最後一份原始 JSON,用來人工探索 YouTube 的資料結構 */
    raw: function () { return state.lastRaw; },
    /** 解除 ytInitialData 掛鉤(排除衝突嫌疑用) */
    unhook: unhookInitial,
    /** 完全暫停觀察:連 clone 都不做,NullTube 等同不存在 */
    pause: function () { state.observe = false; unhookInitial(); console.log(TAG, '已暫停'); },
    /** console 輸出開關 */
    quiet: function () { state.debug = false; },
    verbose: function () { state.debug = true; }
  };

  // 規則是稍後由 bridge.js 推進來的,所以剛啟動時一定是觀察模式。
  // 真正的狀態要看診斷面板的「過濾成果」那一段。
  console.log(TAG, '攔截器已啟動(尚未收到規則,目前為零副作用觀察模式)');
})();
