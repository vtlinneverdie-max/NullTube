/**
 * NullTube — 過濾規則引擎 (rules.js)
 *
 * 職責:
 *   拿一個 extract.js 正規化過的項目,回答一句話 ——
 *   「這個要不要擋?為什麼?」
 *
 * 為什麼獨立成一支檔案:
 *   1. 規則比對是整個專案最容易寫錯、也最容易誤殺的地方,
 *      獨立出來才能用離線測試把每一條規則釘死。
 *   2. Phase 3(行為訊號)、Phase 7(共享規則庫)都會往這裡加規則,
 *      比對邏輯集中在一處,不會散落在攔截器裡。
 *
 * 設計原則:
 *   - **寧可漏擋,不可誤殺。** 判斷不出來就放行,絕不用猜的擋掉。
 *   - 規則資料一律當成「外部輸入」防禦性處理(Phase 7 的規則來自網路)。
 *
 * 注意:此檔案在 MAIN world 執行,掛在 window.NullTubeRules 底下。
 */
(function () {
  'use strict';

  /**
   * 這支檔案有三個執行環境:
   *   ① YouTube 頁面的 MAIN world(window)
   *   ② background service worker(**沒有 window,只有 self**)
   *   ③ 離線測試的 node(globalThis)
   * 所以掛載目標要自己找 —— 寫死 window 的話,service worker 一載入就整個掛掉,
   * 而 service worker 掛掉的症狀是「右鍵封鎖沒反應」,完全看不出原因。
   */
  const root = typeof window !== 'undefined' ? window
    : (typeof self !== 'undefined' ? self : globalThis);

  if (root.NullTubeRules) return;

  /**
   * === 兩份規則:stored 與 rules ===
   *
   * `stored` 是**儲存格式**(chrome.storage 裡長的樣子,也是設定頁寫回去的東西)。
   * `rules` 是**目前生效的扁平規則**(比對時真正用的),由 stored 攤平算出來。
   *
   * 為什麼一定要分開:訂閱來的分頁是**別人的東西**。如果 get() 回傳攤平後的結果,
   * 設定頁或攔截器把它寫回儲存,別人清單裡的 500 個頻道就會混進你自己的規則裡,
   * 而且再也分不出來 —— 退訂、更新全部失效。所以 get() 一律回 stored。
   *
   * stored 的形狀(★ 第一頁的規則就存在原本的位置,所以舊資料本身就是新格式):
   *
   * {
   *   enabled: true,
   *   blockLive: false,                        // Phase 3:整類直播開關
   *   minViewCount: null,                      // Phase 3:觀看數門檻
   *   keywords: [ 'clickbait' ],               // ← 第一頁(你自己的)
   *   channels: [ { id, handle, name, addedAt } ],   // ← 第一頁(你自己的)
   *
   *   // ↓ 規則分頁(2026-08-30)
   *   pages: [ {
   *     name: '內容農場清單',    // 分頁靠**名字**識別,不是編號
   *     origin: null,           // null = 自己編的;'file' = 從檔案匯入;'url' = Phase 7 訂閱
   *     source: null,           // 來源字串:'url' 放網址、'file' 放檔名(只給人看)
   *     updatedAt: 0,           // 最後一次匯入/更新的時間(自己編的永遠是 0)
   *     keywords: [], channels: [],
   *     removed: []             // 你在這頁按過解除的 key。更新時整份取代,但要把這些扣掉,
   *   } ],                      // 否則對方下次更新就把你刪掉的又蓋回來
   *   activePage: 0             // 0 = 第一頁;1 = pages[0];以此類推
   * }
   *
   * rules(攤平後)多一個欄位:每筆頻道帶 `from`(null = 你自己封的,
   * 否則是分頁名稱)。彈出視窗要靠它講出「這支是被『XX清單』擋掉的」,
   * 出事時罪名才會指向清單作者,而不是指向 NullTube。
   */
  let stored = { enabled: true, blockLive: false, keywords: [], channels: [], pages: [], activePage: 0 };
  let rules = { enabled: true, blockLive: false, keywords: [], channels: [] };

  /** 比對用的索引。每次 set 時重建,比對時就不必每支影片都掃整個陣列。 */
  let idSet = new Set();
  let handleSet = new Set();

  /**
   * key → 這條規則來自哪一頁(null = 你自己封的)。
   *
   * 為什麼要在比對時就查得到:彈出視窗的「最近被擋掉的」要標出
   * 「這支是被『XX清單』擋掉的」。使用者發現不對勁時,第一眼看到的
   * 必須是那份清單的名字,不是 NullTube —— 出事的時候罪名要指對人。
   */
  let fromByKey = new Map();

  /**
   * Phase 5.5 —— 標題關鍵字的比對器。
   * set() 時一次編譯好正規表示式,比對時直接用,不必每支影片都重新組字串。
   * 形狀:[ { word: '原字串(小寫)', re: /.../i } ]
   */
  let keywordMatchers = [];

  /**
   * @handle ↔ UC ID 對照表。
   *
   * === 為什麼需要它(2026-08-29 實測踩到的坑)===
   *
   * 同一個頻道,在不同卡片上只會給**其中一種**識別方式:
   *   - Shorts 卡片(shortsLockupViewModel):只有 UC ID,**沒有 @handle**
   *     (實測 channelHandle 缺 18/18)
   *   - Shorts 播放器頁面(/shorts/xxx):DOM 上只有 @handle,**沒有 UC ID**
   *
   * 於是使用者在 Shorts 播放器上封鎖一個頻道 → 規則只存得到 @handle
   * → 之後所有 Shorts 卡片都只給 UC ID → **兩邊永遠對不起來,封了等於沒封**。
   * 使用者 2026-08-29 就是這樣封了三個頻道,整晚照樣一直看到它們。
   *
   * 解法:一般影片卡片(videoRenderer / lockupViewModel / channelRenderer)
   * 經常**同時**給出兩種識別方式。只要看過一次,就把對應關係記下來,
   * 之後任何一種都能換算成另一種。全部在資料層完成,不需要任何對外連線。
   */
  const aliasByHandle = new Map();   // '@handle' → UC ID
  const aliasById = new Map();       // UC ID → '@handle'
  const ALIAS_MAX = 3000;            // 純快取,滿了整批清掉重來

  /** @handle 一律轉小寫再比對(YouTube 的 handle 不分大小寫) */
  function normHandle(h) {
    if (typeof h !== 'string') return '';
    const s = h.trim().toLowerCase();
    return s ? (s[0] === '@' ? s : '@' + s) : '';
  }

  /**
   * 門檻值一律驗過:必須是有限的正整數,否則當成「這個門檻沒開」。
   *
   * 為什麼要這麼嚴:門檻是**唯一一個「一個數字就能擋掉整頁」的欄位**。
   * 負數會擋不到任何東西(還算安全),但 NaN / Infinity / 字串
   * 一旦混進比較式,行為就完全不可預測 —— 那是會讓使用者整頁空掉的等級。
   * 壞掉的值寧可當成沒開,絕不讓它進到 match()。
   * (0 也當成關閉:觀看數不可能小於 0,門檻 0 等於沒有意義的開關。)
   */
  function normThreshold(v) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    const n = Math.floor(v);
    return n > 0 ? n : null;
  }

  /** 一條關鍵字最多幾個字、總共最多幾條 —— 防止壞掉或惡意的規則拖垮比對效能 */
  const KEYWORD_MAX_LEN = 60;
  const KEYWORD_MAX_COUNT = 300;

  /**
   * Phase 5.5 —— 關鍵字清單正規化。
   *
   * 一律轉小寫、去頭尾空白、丟掉空字串、去重複。
   * 來源可能是使用者手打的一整塊文字,也可能是 Phase 7 從網路下載的清單,
   * 所以每一條都要當成外部輸入驗過。
   */
  function normKeywords(list) {
    const out = [];
    const seen = new Set();
    if (!Array.isArray(list)) return out;
    for (const raw of list) {
      if (typeof raw !== 'string') continue;
      const w = raw.trim().toLowerCase().slice(0, KEYWORD_MAX_LEN);
      if (!w || seen.has(w)) continue;
      seen.add(w);
      out.push(w);
      if (out.length >= KEYWORD_MAX_COUNT) break;
    }
    return out;
  }

  // ---------------------------------------------------------------
  // 規則分頁(2026-08-30 決議。資料層先做,介面之後才做)
  // ---------------------------------------------------------------

  const PAGE_MAX_COUNT = 50;      // 分頁數上限
  const PAGE_NAME_MAX = 40;       // 分頁名稱長度上限

  /**
   * 這筆頻道是不是在某組 key 裡面。
   *
   * ★ **UC ID 與 @handle 兩種都要比對。** 只取其中一種會出事:
   *   使用者在訂閱頁按解除時,畫面上那筆可能兩種識別方式都有,
   *   而 removed 只存了 @handle —— 只比 UC ID 就永遠對不上,
   *   使用者會看到「我明明按過解除,它還在」。
   */
  /** 一筆頻道的代表 key:有 UC ID 用 UC ID,否則用 @handle。記 removed 時用。 */
  function keyOf(c) {
    if (!c) return '';
    return c.id || normHandle(c.handle) || '';
  }

  function inKeys(keys, c) {
    if (!c || !keys.size) return false;
    if (c.id && keys.has(c.id)) return true;
    return !!(c.handle && keys.has(normHandle(c.handle)));
  }

  /** 把一組 key 正規化成 Set(UC ID 原樣、handle 一律轉小寫加 @) */
  function keySet(list) {
    const out = new Set();
    if (!Array.isArray(list)) return out;
    for (const k of list) {
      if (typeof k !== 'string' || !k) continue;
      out.add(/^UC[A-Za-z0-9_-]{22}$/.test(k) ? k : normHandle(k));
    }
    return out;
  }

  /**
   * 驗一個分頁。
   *
   * 分頁的內容可能整份來自網路(訂閱),所以跟頂層規則一樣當外部輸入處理:
   * 壞掉的欄位丟掉、沒有名字的整頁丟掉(名字是識別方式,沒有名字就無法退訂)。
   *
   * ★ **每一頁內部照樣各跑一次 mergeChannels()。**
   *   跨分頁不需要去重(攤平時自然合併),但**同一頁裡一定要**,
   *   否則「一筆只有 @handle、一筆只有 UC ID,解除封鎖要按兩次」
   *   那個修好的 bug 會整個回來(見 HISTORY,mergeChannels 就是為此而寫)。
   */
  function normPage(p) {
    if (!p || typeof p !== 'object') return null;
    const name = typeof p.name === 'string' ? p.name.trim().slice(0, PAGE_NAME_MAX) : '';
    if (!name) return null;
    const chans = [];
    if (Array.isArray(p.channels)) {
      for (const c of p.channels) {
        const one = normChannel(c);
        if (one) chans.push(one);
      }
    }
    const source = typeof p.source === 'string' && p.source ? p.source.slice(0, 500) : null;
    return {
      name: name,
      // === origin:這一頁的內容是哪裡來的(2026-08-30 從檔案新增分頁)===
      //   null   = 使用者自己編的,想怎麼改就怎麼改
      //   'file' = 從一個 JSON 檔匯入的
      //   'url'  = Phase 7 從網址訂閱的
      // 'file' 與 'url' 統稱**外來清單**,兩者的規矩完全一樣(見 isExternal):
      // 不可以把新封鎖寫進去、更新時整份取代、使用者按解除記進 removed。
      // ★ 舊資料沒有這個欄位,有 source 的一律當成 'url' —— 那時只有訂閱會設 source。
      origin: p.origin === 'file' ? 'file' : (p.origin === 'url' || source ? 'url' : null),
      // source 是「來源的字串」:'url' 頁放網址,'file' 頁放檔名(給使用者辨認用)。
      // ★ Phase 7 要去抓網路更新時,**一定要先確認 origin === 'url'** ——
      //   照著 source 就去抓的話,會拿一個檔名當網址送出去。
      source: source,
      updatedAt: typeof p.updatedAt === 'number' ? p.updatedAt : 0,
      keywords: normKeywords(p.keywords).filter(function (w) { return compileKeyword(w) != null; }),
      channels: mergeChannels(chans),
      removed: Array.from(keySet(p.removed))
    };
  }

  /** 驗整組分頁。名字重複的後來者丟掉 —— 名字是識別方式,不能有兩個一樣的。 */
  function normPages(v) {
    const out = [];
    const seen = new Set();
    if (!Array.isArray(v)) return out;
    for (const p of v) {
      const one = normPage(p);
      if (!one || seen.has(one.name)) continue;
      seen.add(one.name);
      out.push(one);
      if (out.length >= PAGE_MAX_COUNT) break;
    }
    return out;
  }

  /** 目前在第幾頁。超出範圍一律回 0(第一頁)—— 分頁被刪掉時不能卡在不存在的頁。 */
  function normActive(v, pages) {
    const n = typeof v === 'number' && isFinite(v) ? Math.floor(v) : 0;
    return (n >= 1 && n <= pages.length) ? n : 0;
  }

  /**
   * 把 stored 攤平成「目前生效的規則」。
   *
   * === 兩種情況(使用者 2026-08-30 拍板的語意)===
   *
   * - **停在第一頁(activePage 0)**:你自己的規則 **+ 後面所有分頁疊加**,最嚴格。
   * - **切到第 N 頁**:**只有那一頁**生效,其他頁暫時不作用。
   *   這是使用者刻意要的「用切換分頁調整過濾強度」,也是找出誤殺的方法:
   *   切到一個幾乎沒規則的分頁,被誤殺的頻道就自己冒出來了。
   *   忘記切回來不會有事 —— 垃圾一回來使用者一眼就認得,這個錯誤會自己喊出來。
   *
   * === 為什麼直播開關與觀看數門檻不分頁 ===
   * 那兩個是「你自己的偏好」,不是誰的清單內容,所以永遠留在頂層、兩種情況都生效。
   * 這跟匯入不碰它們是同一個道理。
   *
   * === 重複 ===
   * 攤平時**以 key 去重**,先出現的贏 —— 你自己的規則排最前面,
   * 所以同一個頻道你自己也封過的話,`from` 會是「你自己封的」(null),
   * 這樣歸屬才不會錯怪清單作者。
   */
  function flatten(st) {
    const own = { keywords: st.keywords, channels: st.channels, name: null };
    const parts = st.activePage === 0
      ? [own].concat(st.pages.map(function (p) {
        const gone = keySet(p.removed);
        return {
          name: p.name,
          keywords: p.keywords,
          // removed 是「你在這頁按過解除的」,攤平時就要扣掉。
          // 留在資料裡不刪,是為了訂閱更新整份取代之後還扣得掉。
          channels: p.channels.filter(function (c) { return !inKeys(gone, c); })
        };
      }))
      : (function () {
        const p = st.pages[st.activePage - 1];
        const gone = keySet(p.removed);
        return [{
          name: p.name,
          keywords: p.keywords,
          channels: p.channels.filter(function (c) { return !inKeys(gone, c); })
        }];
      })();

    const channels = [];
    const keywords = [];
    const seenCh = new Set();      // UC ID 與 @handle 混在同一組,兩種都認得出重複
    const seenKw = new Set();
    for (const part of parts) {
      for (const c of part.channels) {
        if (!c.id && !c.handle) continue;
        if (inKeys(seenCh, c)) continue;
        if (c.id) seenCh.add(c.id);
        if (c.handle) seenCh.add(normHandle(c.handle));
        channels.push({
          id: c.id, handle: c.handle, name: c.name, addedAt: c.addedAt,
          from: part.name          // null = 你自己封的
        });
      }
      for (const w of part.keywords) {
        if (seenKw.has(w)) continue;
        seenKw.add(w);
        keywords.push(w);
      }
    }
    return {
      enabled: st.enabled,
      blockLive: st.blockLive,
      minViewCount: st.minViewCount,
      keywords: keywords,
      channels: channels
    };
  }

  /** 正規表示式跳脫。關鍵字是使用者手打的,裡面什麼符號都可能有。 */
  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * 把一條關鍵字編成比對器。
   *
   * === 為什麼不是單純的「包含就擋」(2026-08-30 使用者提出的情境)===
   *
   * 使用者說:有人封鎖 `apple`,結果想查鳳梨的英文 `pineapple` 就炸了。
   * 英文有詞界的概念,單純的字串包含會把 `apple` 擋進 `pineapple`、
   * 把 `ai` 擋進 `main` / `said` / `rain` —— 那是整頁消失等級的誤殺。
   *
   * 中文沒有詞界(「羅」跟「羅布樂思」之間沒有空格),硬加詞界會變成永遠擋不到。
   *
   * 所以**逐邊決定**,不是逐條決定:
   *   關鍵字的第一個字元是英數 → 左邊要求前面不是英數
   *   關鍵字的最後一個字元是英數 → 右邊要求後面不是英數
   * 這樣 `demo影片` 這種中英混合的關鍵字兩邊也各自處理得剛好。
   *
   * 用 `(?<![A-Za-z0-9])` 而不是 `\b`:`\b` 碰到 `c++` 這種以符號結尾的
   * 關鍵字會直接失效,而使用者確實可能打出這種字。
   *
   * @return {object|null} { word, re },編不出來就回 null(寧可少一條也不能丟例外)
   */
  function compileKeyword(word) {
    if (!word) return null;
    try {
      const first = word[0];
      const last = word[word.length - 1];
      const left = /[A-Za-z0-9]/.test(first) ? '(?<![A-Za-z0-9])' : '';
      const right = /[A-Za-z0-9]/.test(last) ? '(?![A-Za-z0-9])' : '';
      return { word: word, re: new RegExp(left + escapeRe(word) + right, 'i') };
    } catch (e) {
      return null;   // 舊瀏覽器不支援 lookbehind 之類的狀況,整條放棄
    }
  }

  /**
   * 驗一份規則,回傳乾淨的副本。**不會動到目前生效中的規則。**
   *
   * 傳進來的東西可能來自 chrome.storage、使用者匯入的檔案,
   * 也可能來自網路上的共享清單(Phase 7),
   * 所以每個欄位都要驗過 —— 壞掉的規則寧可整條丟掉,也不能讓它擋錯東西。
   *
   * 為什麼要跟 set() 拆開:匯入檔案時得先「看看這份東西驗完剩什麼」
   * 才能告訴使用者「這個檔案裡有 30 個頻道、2 個關鍵字,要匯入嗎」——
   * 那個時候還不能真的套用。
   */
  function sanitize(next) {
    const safe = {
      enabled: true, blockLive: false, minViewCount: null,
      keywords: [], channels: [],
      pages: [], activePage: 0
    };
    if (next && typeof next === 'object') {
      safe.enabled = next.enabled !== false;   // 沒寫就當開啟
      safe.blockLive = next.blockLive === true; // 沒寫就當關閉(這是會影響很多卡片的開關,預設一定要保守)
      safe.minViewCount = normThreshold(next.minViewCount);
      // 編不出比對器的關鍵字整條丟掉,連清單也不留 ——
      // 不然畫面會顯示「這條規則在」但實際上永遠擋不到,比沒有還糟。
      safe.keywords = normKeywords(next.keywords).filter(function (w) {
        return compileKeyword(w) != null;
      });
      if (Array.isArray(next.channels)) {
        for (const c of next.channels) {
          const one = normChannel(c);
          if (one) safe.channels.push(one);
        }
      }
      safe.pages = normPages(next.pages);
      safe.activePage = normActive(next.activePage, safe.pages);
    }
    safe.channels = mergeChannels(safe.channels);
    return safe;
  }

  /**
   * 驗一筆頻道規則。壞掉的回 null(由呼叫端丟掉)。
   * 頂層規則與分頁規則共用同一份驗證 —— 訂閱來的分頁一樣是外部輸入,
   * 不能因為它「看起來像規則」就少驗一層。
   */
  function normChannel(c) {
    if (!c || typeof c !== 'object') return null;
    const id = typeof c.id === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(c.id) ? c.id : null;
    const handle = normHandle(c.handle);
    if (!id && !handle) return null;      // 兩個識別方式都沒有 = 這條規則沒有意義
    return {
      id: id,
      handle: handle || null,
      name: typeof c.name === 'string' ? c.name.slice(0, 100) : '',
      addedAt: typeof c.addedAt === 'number' ? c.addedAt : 0
    };
  }

  /**
   * 套用一份規則(驗過、攤平之後裝進比對索引)。
   *
   * 這裡是**唯一**把分頁攤平的地方。攤完之後比對熱路徑看到的就只是
   * 一份扁平清單與兩個 Set,跟沒有分頁的時候一模一樣 ——
   * 分頁只活在儲存層與介面層,不進 match(),所以效能不受影響。
   */
  function set(next) {
    stored = sanitize(next);
    const safe = flatten(stored);
    rules = safe;
    idSet = new Set();
    handleSet = new Set();
    fromByKey = new Map();
    for (const c of safe.channels) {
      if (c.id) { idSet.add(c.id); fromByKey.set(c.id, c.from || null); }
      if (c.handle) { handleSet.add(c.handle); fromByKey.set(c.handle, c.from || null); }
    }
    // 關鍵字在這裡一次編譯好,比對時就不必每支影片都重新組正規表示式。
    // sanitize() 已經把編不出來的丟掉了,所以這裡不會有 null。
    keywordMatchers = [];
    for (const w of safe.keywords) {
      const m = compileKeyword(w);
      if (m) keywordMatchers.push(m);
    }
    return rules;
  }

  /**
   * 回傳**儲存格式**的規則(含分頁),不是攤平後的結果。
   *
   * ★ 呼叫端會拿它去改一改再寫回 chrome.storage(攔截器補 UC ID 就是這樣做的)。
   *   回攤平後的結果會把訂閱分頁的內容寫進你自己的規則裡,那是不可逆的污染。
   *   要「目前生效的規則」請用 effective()。
   */
  function get() { return stored; }

  /** 目前生效的扁平規則(每筆頻道帶 `from`)。顯示歸屬、統計用。 */
  function effective() { return rules; }

  /** 目前有哪些分頁(唯讀副本)。介面之後要用。 */
  function pageList() { return stored.pages.map(function (p) { return Object.assign({}, p); }); }

  /** 目前停在第幾頁(0 = 第一頁)。 */
  function activePage() { return stored.activePage; }

  /**
   * 切換分頁,回傳新的規則物件(不直接寫儲存,由呼叫端負責)。
   * 超出範圍一律回到第一頁 —— 分頁被刪掉時不能卡在不存在的頁。
   */
  function setActivePage(rulesObj, i) {
    const base = rulesObj && typeof rulesObj === 'object' ? rulesObj : {};
    const pages = normPages(base.pages);
    return carrySettings(base, { activePage: normActive(i, pages) });
  }

  /**
   * 合併「其實是同一個頻道」的規則。
   *
   * === 為什麼會有重複(2026-08-29 實測)===
   *
   * 使用者先在 Shorts 播放器上封鎖某頻道 → 只存得到 @handle;
   * 後來又在別處封鎖同一個頻道 → 只存得到 UC ID。
   * 當下兩條**認不出是同一個頻道**(沒有共同欄位),所以變成兩筆。
   * 等對照表把 UC ID 補進第一條之後,兩條的 UC ID 就一樣了 —— 重複浮現。
   *
   * 不合併的話:清單越來越髒、使用者要解除兩次才真的解除,
   * Phase 7 的共享規則庫還會把重複帶給別人。
   *
   * 合併規則:UC ID 相同或 @handle 相同就是同一條。
   * 欄位取「有值的那個」,加入時間取**較早**的(那才是使用者第一次封鎖的時間)。
   */
  function mergeChannels(list) {
    const out = [];
    const byId = new Map();
    const byHandle = new Map();

    for (const c of list) {
      const id = c.id || null;
      const h = c.handle ? normHandle(c.handle) : '';
      const hit = (id && byId.get(id)) || (h && byHandle.get(h)) || null;

      if (hit) {
        hit.id = hit.id || id;
        hit.handle = hit.handle || (h || null);
        hit.name = hit.name || c.name || '';
        if (c.addedAt && (!hit.addedAt || c.addedAt < hit.addedAt)) hit.addedAt = c.addedAt;
        // 合併之後可能多出一種識別方式,索引要補上,不然下一筆對不到
        if (hit.id) byId.set(hit.id, hit);
        if (hit.handle) byHandle.set(normHandle(hit.handle), hit);
        continue;
      }

      const entry = { id: id, handle: h || null, name: c.name || '', addedAt: c.addedAt || 0 };
      out.push(entry);
      if (id) byId.set(id, entry);
      if (h) byHandle.set(h, entry);
    }
    return out;
  }

  /**
   * 把「某個 @handle 其實是這個 UC ID」套進一份規則,順便合併因此浮現的重複。
   * 回傳新的規則物件(不直接寫儲存,由呼叫端負責)。
   */
  function withAlias(rulesObj, handle, id) {
    const base = rulesObj && typeof rulesObj === 'object' ? rulesObj : { channels: [] };
    const h = normHandle(handle);
    const list = (Array.isArray(base.channels) ? base.channels : []).map(function (c) {
      if (c && !c.id && normHandle(c.handle) === h) {
        return { id: id, handle: c.handle, name: c.name, addedAt: c.addedAt };
      }
      return c;
    });
    return carrySettings(base, { channels: mergeChannels(list) });
  }

  /**
   * 從一張卡片學到「這個 @handle 就是這個 UC ID」。
   *
   * @param  {object} item  normalize() 的輸出
   * @return {object|null}  發現「某條只有 @handle 的規則其實對應到這個 UC ID」時,
   *                        回 { handle, id } 請呼叫端把規則補完整;否則回 null
   *
   * 為什麼要回報給呼叫端:對照表只活在這一次頁面載入裡,
   * 下次重新整理又要重學。把 UC ID **補進規則本身**才是永久的修法,
   * 而且使用者在彈出視窗裡看得到規則變完整了。
   */
  function learnAlias(item) {
    if (!item || !item.channelId || !item.channelHandle) return null;
    const id = item.channelId;
    const h = normHandle(item.channelHandle);
    if (!h || !/^UC[A-Za-z0-9_-]{22}$/.test(id)) return null;
    if (aliasByHandle.get(h) === id) return null;     // 已經學過了

    if (aliasByHandle.size > ALIAS_MAX) { aliasByHandle.clear(); aliasById.clear(); }
    aliasByHandle.set(h, id);
    aliasById.set(id, h);

    // 這個 handle 剛好是某條「只有 handle」的規則 → 請呼叫端把 UC ID 補進去。
    // ★ 只看**你自己的**規則(stored.channels):補完整之後要寫回儲存,
    //   而訂閱分頁是別人的東西,我們不改它的內容。
    for (const c of stored.channels) {
      if (!c.id && c.handle && normHandle(c.handle) === h) return { handle: h, id: id };
    }
    return null;
  }

  /** 目前學到幾組對照(診斷報告用) */
  function aliasCount() { return aliasByHandle.size; }

  /** 目前有幾條規則(面板顯示用) */
  function count() { return rules.channels.length; }

  /** 有沒有任何規則會生效 —— 沒有的話攔截器就完全不進修改路徑,維持零副作用 */
  function active() {
    return rules.enabled
      && (rules.channels.length > 0 || rules.blockLive
        || rules.minViewCount != null || keywordMatchers.length > 0);
  }

  /** 直播開關是否開著(面板與報告顯示用) */
  function liveBlocked() { return rules.enabled && rules.blockLive === true; }

  /**
   * 觀看數門檻,沒開就回 null(面板、報告與稽核指標都要用)。
   * 注意跟 `rules.minViewCount` 的差別:這個函式會把「總開關關掉」也算成沒開。
   */
  function viewThreshold() {
    return rules.enabled ? rules.minViewCount : null;
  }

  /**
   * 目前生效的關鍵字清單(面板、報告與稽核指標都要用)。
   * 跟 `rules.keywords` 的差別:這個函式會把「總開關關掉」也算成沒有關鍵字。
   */
  function keywordList() {
    return rules.enabled ? rules.keywords.slice() : [];
  }

  /**
   * 哪些卡片會套用關鍵字比對。
   *
   * === 為什麼是白名單而不是「全部套用」===
   *
   * 留言在結構上本來就進不來(extract.js 的 ITEM_KEYS 白名單沒有 commentRenderer),
   * 所以不必擔心 YTBlock 那種「別人影片下面的留言也被處理掉」的問題。
   * 但頻道卡片的「標題」其實是**頻道名稱**,貼文的標題是一整段自由文字 ——
   * 拿關鍵字去比對這兩種,擋掉的東西會跟使用者想的差很遠。
   * 所以只對「標題就是影片標題」的三種卡片生效。
   */
  function keywordApplies(itemType) {
    return itemType === 'video' || itemType === 'shorts' || itemType === 'playlist';
  }

  /**
   * 判斷一個項目要不要擋。
   *
   * @param  {object} item  extract.js 的 normalize() 輸出
   * @return {object|null}  要擋就回 { reason, label },不擋回 null
   *
   * 頻道識別**同時接受 UC ID 與 @handle** ——
   * 實測顯示有些新版卡片只給其中一種(Shorts 只有 UC ID、
   * 某些 lockup 只有 @handle),只認一種會漏擋。
   */
  function match(item) {
    if (!active() || !item) return null;

    // 卡片只給其中一種識別方式時,用對照表補上另一種再比對。
    // **刻意不修改 item 本身** —— 欄位健康度統計看的是「卡片原本有沒有給」,
    // 在這裡填進去會讓那份數字說謊。
    let id = item.channelId || null;
    let h = normHandle(item.channelHandle);
    if (id && !h) h = aliasById.get(id) || '';
    else if (!id && h) id = aliasByHandle.get(h) || null;

    if (id && idSet.has(id)) {
      return { reason: 'channel', label: item.channelName || id, from: fromByKey.get(id) || null };
    }
    if (h && handleSet.has(h)) {
      return { reason: 'channel', label: item.channelName || h, from: fromByKey.get(h) || null };
    }

    // Phase 5.5 — 標題關鍵字。
    //
    // 放在頻道之後、直播之前:關鍵字是使用者**親手打進去**的規則,
    // 「你封鎖了某個關鍵字」比「這是直播」「觀看數不夠」都更貼近
    // 他對「為什麼這支不見了」的認知。頻道黑名單一樣是手動加的,而且更精確,所以排更前面。
    if (keywordMatchers.length && keywordApplies(item.itemType)) {
      // ★ 守門:抓不到標題就放行,絕不猜。
      //   寧可漏擋不可誤殺 —— 漏掉幾支由攔截器的 titleUnknown 稽核指標盯著。
      const title = typeof item.title === 'string' ? item.title : '';
      if (title) {
        for (const m of keywordMatchers) {
          if (m.re.test(title)) return { reason: 'keyword', label: m.word };
        }
      }
    }

    // Phase 3 — 整類直播開關。
    // 刻意放在頻道比對之後:同一張卡片如果兩個條件都中,
    // 「這個頻道被你封鎖了」比「這是直播」更貼近使用者的認知。
    //
    // 為什麼是開關而不是門檻:直播顯示的是「N 人正在觀看」的瞬間值,
    // 跟一般影片的累計觀看數不可比,拿它當品質訊號一定會誤判。
    if (rules.blockLive) {
      if (item.liveState === 'live') return { reason: 'live', label: '直播中' };
      if (item.liveState === 'upcoming') return { reason: 'live', label: '即將直播/首播' };
    }

    // Phase 3 第二項 —— 觀看數門檻。
    //
    // 放在最後:同一張卡片如果多個條件都中,「這個頻道被你封鎖了」與
    // 「這是直播」都比「觀看數不夠」更貼近使用者對「為什麼不見了」的認知。
    if (rules.minViewCount != null) {
      // ★ 守門一:只對影片與 Shorts 套用。
      //   播放清單、合輯、頻道卡片、貼文**本來就沒有觀看數**,
      //   把門檻套上去會變成「一次擋掉整批」—— 這是最容易發生的誤殺。
      if (item.itemType === 'video' || item.itemType === 'shorts') {
        // ★ 守門二:抓不到觀看數就放行,絕不猜。
        //   寧可漏擋不可誤殺,是這個專案一貫的取捨。
        //   漏擋的量由攔截器的 viewsUnknown 稽核指標盯著,不會默默發生。
        if (typeof item.viewCount === 'number' && item.viewCount < rules.minViewCount) {
          return { reason: 'views', label: '觀看數 ' + item.viewCount };
        }
      }
    }
    return null;
  }

  /**
   * 把一個頻道加進黑名單,回傳新的規則物件(不直接改儲存,由呼叫端負責寫入)。
   * 重複加入會就地更新名稱,不會產生兩筆。
   *
   * @param {number} [index]  要加進哪一頁。不給就用規則裡的 activePage ——
   *   **「停在哪一頁,就封鎖進哪一頁」是使用者拍板的語意**,呼叫端不必自己判斷。
   *
   * ★ 訂閱來的分頁不能加東西進去(那是別人的清單,而且下次更新就會被蓋掉),
   *   這種情況一律落到「我的規則」。呼叫端可以用 addChannelPage() 先問會進哪一頁,
   *   好把話講清楚,不要讓使用者以為封進了他正在看的那一頁。
   */
  function addChannel(rulesObj, ch, index) {
    const base = rulesObj && typeof rulesObj === 'object' ? rulesObj : { enabled: true, channels: [] };
    const target = addChannelPage(base, index);
    if (target > 0) return addChannelToPage(base, ch, target);
    const list = Array.isArray(base.channels) ? base.channels.slice() : [];
    const id = typeof ch.id === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(ch.id) ? ch.id : null;
    const handle = normHandle(ch.handle);
    if (!id && !handle) return base;   // 認不出頻道就不要亂加

    const i = list.findIndex(function (c) {
      return (id && c.id === id) || (handle && normHandle(c.handle) === handle);
    });
    const entry = {
      id: id,
      handle: handle || null,
      name: typeof ch.name === 'string' ? ch.name.slice(0, 100) : '',
      addedAt: Date.now()
    };
    if (i >= 0) {
      // 已經有了:補上缺的識別方式,名稱以新的為準(舊的可能是空的)
      entry.id = entry.id || list[i].id;
      entry.handle = entry.handle || list[i].handle;
      entry.name = entry.name || list[i].name;
      entry.addedAt = list[i].addedAt || entry.addedAt;
      list[i] = entry;
    } else {
      list.push(entry);
    }
    // 所有設定都要原樣帶回去 —— 少帶一個欄位就等於默默把使用者的設定關掉
    return carrySettings(base, { channels: list });
  }

  /**
   * 這次封鎖會進哪一頁?
   * 沒指定就用 activePage;外來清單(匯入/訂閱)不能寫,一律落到「我的規則」(0)。
   */
  function addChannelPage(rulesObj, index) {
    const st = sanitize(rulesObj);
    const i = normActive(typeof index === 'number' ? index : st.activePage, st.pages);
    return isExternal(st, i) ? 0 : i;
  }

  /** 把一個頻道加進某個**分頁**(不是第一頁)。同一頁內照樣合併,不會產生重複。 */
  function addChannelToPage(rulesObj, ch, index) {
    const st = sanitize(rulesObj);
    if (index < 1 || index > st.pages.length) return st;
    const one = normChannel({
      id: ch && ch.id, handle: ch && ch.handle,
      name: ch && ch.name, addedAt: Date.now()
    });
    if (!one) return st;             // 認不出頻道就不要亂加
    return carrySettings(st, {
      pages: st.pages.map(function (p, i) {
        return i === index - 1
          ? Object.assign({}, p, { channels: mergeChannels(p.channels.concat([one])) })
          : p;
      })
    });
  }

  /**
   * 把「不是這次要改的」設定原樣帶回去。
   *
   * === 為什麼要有這個函式 ===
   * 原本每個改規則的函式都自己手寫 `blockLive: base.blockLive === true`,
   * 結果 `minViewCount` 從頭到尾沒人帶 —— **右鍵封鎖一個頻道,
   * 就會把使用者設好的觀看數門檻默默關掉**。
   * 設定欄位只會越來越多,每加一個就要記得改三個地方,遲早再漏一次,
   * 所以集中在這裡一次帶完。
   *
   * === channels 也要帶(2026-08-30 Phase 6 補上)===
   * 原本 channels 不在這裡,因為當時每個呼叫端都一定會用 extra 傳它。
   * 設定頁一來就不是這樣了 —— 它會呼叫 carrySettings(rules, { blockLive: true }),
   * 只想改一個開關、根本沒打算碰黑名單。少帶的話,
   * **使用者在設定頁按一下直播開關,整份黑名單就沒了**,而且沒有任何錯誤訊息。
   * 有傳 channels 的呼叫端行為完全不變(Object.assign 讓 extra 蓋過預設)。
   *
   * === pages / activePage 也要帶(2026-08-30 規則分頁)===
   * 完全同上,只是換一個欄位:訂閱來的分頁如果沒被帶回去,
   * 使用者按一下任何開關就會把整份訂閱清單弄不見。
   */
  function carrySettings(base, extra) {
    const pages = normPages(base.pages);
    return Object.assign({
      enabled: base.enabled !== false,
      blockLive: base.blockLive === true,
      minViewCount: normThreshold(base.minViewCount),
      keywords: normKeywords(base.keywords),
      channels: Array.isArray(base.channels) ? base.channels.slice() : [],
      // ★ 分頁也要帶。少帶的話,使用者右鍵封鎖一個頻道
      //   就會把訂閱的整份清單默默清掉 —— 跟 channels 那個 bug 同一個形狀。
      pages: pages,
      activePage: normActive(base.activePage, pages)
    }, extra);
  }

  /** 從黑名單移除(用 id 或 handle 都可以),回傳新的規則物件 */
  function removeChannel(rulesObj, key) {
    const base = rulesObj && typeof rulesObj === 'object' ? rulesObj : { enabled: true, channels: [] };
    const list = Array.isArray(base.channels) ? base.channels : [];
    const k = typeof key === 'string' ? key : '';
    const kh = normHandle(k);
    return carrySettings(base, {
      channels: list.filter(function (c) {
        return !(c.id === k || (c.handle && normHandle(c.handle) === kh));
      })
    });
  }

  /**
   * 一次從黑名單移除多條(Phase 6 設定頁的「解除選取的 N 條」)。
   *
   * === 為什麼不讓設定頁自己跑迴圈呼叫 removeChannel ===
   *
   * 每呼叫一次 removeChannel 就會經過一次 carrySettings(),
   * 迴圈跑 N 次就是把整份設定搬運 N 次 —— 中間任何一次出錯,
   * 使用者的觀看數門檻或關鍵字就默默不見了(這正是 2026-08-30 修過的那個 bug)。
   * 一次算完、寫一次,才只有一個地方會出錯。
   *
   * @param {string[]} keys  UC ID 或 @handle 都可以,混著給也行
   */
  function removeChannels(rulesObj, keys) {
    const base = rulesObj && typeof rulesObj === 'object' ? rulesObj : { enabled: true, channels: [] };
    const list = Array.isArray(base.channels) ? base.channels : [];
    const ids = new Set();
    const handles = new Set();
    (Array.isArray(keys) ? keys : []).forEach(function (k) {
      if (typeof k !== 'string' || !k) return;
      ids.add(k);
      handles.add(normHandle(k));
    });
    if (!ids.size) return carrySettings(base, { channels: list.slice() });
    return carrySettings(base, {
      channels: list.filter(function (c) {
        return !(ids.has(c.id) || (c.handle && handles.has(normHandle(c.handle))));
      })
    });
  }

  // ---------------------------------------------------------------
  // 分頁的增刪改(給設定頁用。一律回傳新的規則物件,不直接寫儲存)
  // ---------------------------------------------------------------
  //
  // 這幾個函式都用「分頁編號」定位:**0 = 第一頁(你自己的,存在頂層)**,
  // 1 = pages[0],以此類推 —— 跟 activePage 的編號方式一致。
  //
  // ★ 第一頁不能改名、不能刪除。它是「你自己的規則」,不是一個可有可無的分類;
  //   刪掉它等於刪掉使用者親手封的每一條,那不該由一顆按鈕做到。

  /**
   * 取某一頁的頻道清單(唯讀副本)。0 = 第一頁。
   * ★ **已經被你關掉的(removed)不會出現** —— 那些條目實際上已經不生效,
   *   還顯示在清單裡的話,使用者會以為自己沒解除成功。
   */
  function pageChannels(rulesObj, index) {
    const st = sanitize(rulesObj);
    if (index === 0) return st.channels.slice();
    const p = st.pages[index - 1];
    if (!p) return [];
    const gone = keySet(p.removed);
    return p.channels.filter(function (c) { return !inKeys(gone, c); });
  }

  /** 某一頁被你關掉的條目數(訂閱頁才會有)。介面要顯示「還原」時用得到。 */
  function pageRemovedCount(rulesObj, index) {
    if (index === 0) return 0;
    const st = sanitize(rulesObj);
    const p = st.pages[index - 1];
    return p ? p.removed.length : 0;
  }

  /**
   * 這一頁是不是**外來清單**(從檔案匯入的,或從網址訂閱的)。
   *
   * ★ 判斷「能不能寫進去 / 解除要不要記進 removed」時,一律問這個,不要問 isSubscribed。
   *   兩者的共同點是**更新時整份取代**:從檔案匯入的分頁可以按「從檔案更新」重新匯入,
   *   跟訂閱去抓新版是同一件事。所以使用者按過解除的條目要記進 removed,
   *   真的刪掉的話,下次一更新就整批復活,而使用者只會覺得「我明明解除過」。
   */
  function isExternal(rulesObj, index) {
    if (index === 0) return false;
    const st = sanitize(rulesObj);
    const p = st.pages[index - 1];
    return !!(p && p.origin);
  }

  /**
   * 這一頁是不是**訂閱**來的(Phase 7,有來源網址、會自己去抓新版)。
   * ★ 只有「要不要顯示訂閱相關的東西 / 要不要去抓網路」才問這個。
   *   權限判斷請用 isExternal() —— 從檔案匯入的也不歸我們改。
   */
  function isSubscribed(rulesObj, index) {
    if (index === 0) return false;
    const st = sanitize(rulesObj);
    const p = st.pages[index - 1];
    return !!(p && p.origin === 'url');
  }

  /**
   * 新增一個分頁。名字重複或空白就回 null(由介面顯示錯誤,不要默默吃掉)。
   * @param {object} opts { origin, source, channels, keywords }
   *   origin 不給就是「使用者自己編的」;從檔案匯入要給 'file',訂閱要給 'url'。
   */
  function addPage(rulesObj, name, opts) {
    const st = sanitize(rulesObj);
    const nm = typeof name === 'string' ? name.trim().slice(0, PAGE_NAME_MAX) : '';
    if (!nm) return null;
    if (st.pages.length >= PAGE_MAX_COUNT) return null;
    if (st.pages.some(function (p) { return p.name === nm; })) return null;
    const o = opts || {};
    const origin = o.origin === 'file' ? 'file' : (o.origin === 'url' || o.source ? 'url' : null);
    const page = normPage({
      name: nm,
      origin: origin,
      source: o.source || null,
      updatedAt: origin ? Date.now() : 0,
      channels: o.channels || [],
      keywords: o.keywords || [],
      removed: []
    });
    return carrySettings(st, { pages: st.pages.concat([page]) });
  }

  /**
   * 用一份新內容**整份取代**某個外來分頁(從檔案更新;Phase 7 訂閱更新走的也是這條)。
   *
   * === 三件不能動的事(這是整個更新流程的重點)===
   *
   * 1. **名字不換。** 名字是使用者對這份清單的稱呼,也是分頁列上他認得的那顆按鈕。
   *    新檔案裡叫什麼不重要 —— 對方改個標題不該讓使用者的分頁列突然換一個名字。
   * 2. **removed 留著。** 使用者按過解除的那幾條,更新後照樣不生效。
   *    這正是「整份取代」還能安全的原因;清掉 removed 的話,
   *    每次更新都會把使用者關掉的東西整批復活,而他查不出為什麼。
   * 3. **origin 留著。** 從檔案來的永遠是從檔案來的,不會因為更新一次就變成訂閱。
   *
   * @param {object} opts { channels, keywords, source }  source 只是給人看的來源字串
   * @return {object|null} 編號不對、或那一頁不是外來清單就回 null(自己編的分頁不該被整份蓋掉)
   */
  function replacePage(rulesObj, index, opts) {
    const st = sanitize(rulesObj);
    if (index < 1 || index > st.pages.length) return null;
    const old = st.pages[index - 1];
    if (!old.origin) return null;
    const o = opts || {};
    const next = normPage({
      name: old.name,
      origin: old.origin,
      source: typeof o.source === 'string' && o.source ? o.source : old.source,
      updatedAt: Date.now(),
      channels: o.channels || [],
      keywords: o.keywords || [],
      removed: old.removed
    });
    return carrySettings(st, {
      pages: st.pages.map(function (p, i) { return i === index - 1 ? next : p; })
    });
  }

  /**
   * 某一頁「被你關掉」的那幾條(唯讀副本),給「還原」介面列出來。
   *
   * 回的是**頻道物件**,不是 key —— 介面要顯示頻道名稱才有意義,
   * 只給 key 的話使用者看到的是一串 UC 開頭的亂碼,根本不知道自己要還原什麼。
   * 清單更新後那一條已經不在了(對方拿掉了),就只回得出 key,標成沒有名稱。
   */
  function pageRemoved(rulesObj, index) {
    if (index === 0) return [];
    const st = sanitize(rulesObj);
    const p = st.pages[index - 1];
    if (!p) return [];
    const gone = keySet(p.removed);
    const out = [];
    const seen = new Set();
    p.channels.forEach(function (c) {
      if (!inKeys(gone, c)) return;
      out.push(Object.assign({}, c));
      seen.add(keyOf(c));
      if (c.id) seen.add(c.id);
      if (c.handle) seen.add(normHandle(c.handle));
    });
    gone.forEach(function (k) {
      if (seen.has(k)) return;
      // 清單裡已經沒有這一條了(對方更新時拿掉了)。還是要列出來,
      // 否則使用者會覺得「我關掉的數字對不起來」。
      out.push(/^UC[A-Za-z0-9_-]{22}$/.test(k)
        ? { id: k, handle: null, name: '', addedAt: 0 }
        : { id: null, handle: k, name: '', addedAt: 0 });
    });
    return out;
  }

  /**
   * 把「被你關掉」的條目還原回去(從 removed 拿掉)。
   * @param {string[]} [keys] 不給就是**全部還原**
   *
   * ★ 這是唯一會讓外來分頁**變嚴格**的操作(規則變多),
   *   所以不必提醒重新整理 —— 資料層對新載入的內容自然生效。
   */
  function restoreRemoved(rulesObj, index, keys) {
    const st = sanitize(rulesObj);
    if (index < 1 || index > st.pages.length) return st;
    const all = keys == null;
    const ks = all ? null : keySet(keys);
    if (!all && !ks.size) return st;
    return carrySettings(st, {
      pages: st.pages.map(function (p, i) {
        if (i !== index - 1) return p;
        return Object.assign({}, p, {
          removed: all ? [] : p.removed.filter(function (k) { return !ks.has(k); })
        });
      })
    });
  }

  /** 改名。第一頁不能改、名字重複或空白就回 null。 */
  function renamePage(rulesObj, index, name) {
    const st = sanitize(rulesObj);
    const nm = typeof name === 'string' ? name.trim().slice(0, PAGE_NAME_MAX) : '';
    if (index < 1 || index > st.pages.length || !nm) return null;
    if (st.pages.some(function (p, i) { return i !== index - 1 && p.name === nm; })) return null;
    const pages = st.pages.map(function (p, i) {
      return i === index - 1 ? Object.assign({}, p, { name: nm }) : p;
    });
    return carrySettings(st, { pages: pages });
  }

  /**
   * 刪除一個分頁(= 退訂)。
   * 刪掉之後如果剛好停在那一頁,要回到第一頁 —— 不能卡在不存在的分頁上。
   */
  function deletePage(rulesObj, index) {
    const st = sanitize(rulesObj);
    if (index < 1 || index > st.pages.length) return null;
    const pages = st.pages.filter(function (p, i) { return i !== index - 1; });
    return carrySettings(st, {
      pages: pages,
      activePage: normActive(st.activePage === index ? 0
        : (st.activePage > index ? st.activePage - 1 : st.activePage), pages)
    });
  }

  /**
   * 從某一頁移除幾條規則。
   *
   * === 外來清單不一樣(這是 2026-08-30 討論的重點)===
   *
   * 自己編的分頁 → 真的刪掉。
   * 外來清單(從檔案匯入 / 從網址訂閱)→ **不刪內容,改記進 removed**。
   *   因為更新的做法是「整份取代那一頁」,真的刪掉的話,
   *   對方下次一更新就把你刪掉的又蓋回來,而你只會覺得
   *   「我明明按過解除,它還在」—— 完全查不出原因。
   */
  function removeChannelsAt(rulesObj, keys, index) {
    const st = sanitize(rulesObj);
    const ks = keySet(keys);
    if (!ks.size) return st;
    if (index === 0) return removeChannels(st, Array.from(ks));
    if (index < 1 || index > st.pages.length) return st;
    const pages = st.pages.map(function (p, i) {
      if (i !== index - 1) return p;
      if (p.origin) {
        // 外來清單(匯入/訂閱):內容不動,只記「這幾條被關掉了」
        const merged = new Set(p.removed);
        p.channels.forEach(function (c) { if (inKeys(ks, c)) merged.add(keyOf(c)); });
        return Object.assign({}, p, { removed: Array.from(merged) });
      }
      return Object.assign({}, p, {
        channels: p.channels.filter(function (c) { return !inKeys(ks, c); })
      });
    });
    return carrySettings(st, { pages: pages });
  }

  /**
   * 把幾條規則從一頁搬到另一頁(設定頁的「搬到…」)。
   *
   * ★ 從**訂閱來的分頁**搬出去,實際上是**複製**:目標頁得到一份,
   *   來源頁記進 removed(內容不動,因為那是別人的清單)。
   *   這正是「想保留其中某幾筆,就複製到自己的分頁」——是複製,不是搬移。
   */
  function moveChannels(rulesObj, keys, from, to) {
    const st = sanitize(rulesObj);
    const ks = keySet(keys);
    if (!ks.size || from === to) return st;
    const src = pageChannels(st, from).filter(function (c) { return inKeys(ks, c); });
    if (!src.length) return st;

    // 先放進目標頁(同一頁內照樣合併,不可以產生重複)
    let next;
    if (to === 0) {
      next = carrySettings(st, { channels: mergeChannels(st.channels.concat(src)) });
    } else if (to >= 1 && to <= st.pages.length) {
      next = carrySettings(st, {
        pages: st.pages.map(function (p, i) {
          return i === to - 1
            ? Object.assign({}, p, { channels: mergeChannels(p.channels.concat(src)) })
            : p;
        })
      });
    } else {
      return st;
    }
    // 再從來源頁移除(訂閱來的會自動變成記進 removed)
    return removeChannelsAt(next, Array.from(ks), from);
  }

  root.NullTubeRules = {
    effective: effective,
    pageList: pageList,
    activePage: activePage,
    setActivePage: setActivePage,
    flatten: flatten,
    pageChannels: pageChannels,
    addChannelPage: addChannelPage,
    pageRemovedCount: pageRemovedCount,
    pageRemoved: pageRemoved,
    restoreRemoved: restoreRemoved,
    isSubscribed: isSubscribed,
    isExternal: isExternal,
    addPage: addPage,
    replacePage: replacePage,
    renamePage: renamePage,
    deletePage: deletePage,
    removeChannelsAt: removeChannelsAt,
    moveChannels: moveChannels,
    set: set,
    sanitize: sanitize,
    get: get,
    match: match,
    count: count,
    active: active,
    learnAlias: learnAlias,
    aliasCount: aliasCount,
    mergeChannels: mergeChannels,
    withAlias: withAlias,
    liveBlocked: liveBlocked,
    carrySettings: carrySettings,
    viewThreshold: viewThreshold,
    keywordList: keywordList,
    keywordApplies: keywordApplies,
    normKeywords: normKeywords,
    addChannel: addChannel,
    removeChannel: removeChannel,
    removeChannels: removeChannels,
    normHandle: normHandle
  };
})();
