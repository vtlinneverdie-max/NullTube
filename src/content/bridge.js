/**
 * NullTube — 內容腳本橋接 (bridge.js)
 *
 * 執行環境:ISOLATED world(擴充功能自己的沙箱),run_at = document_start
 *
 * 存在的理由:
 *   攔截器必須跑在頁面主世界才攔得到 fetch 與 ytInitialData,
 *   但主世界拿不到 chrome.* API。這支檔案就是兩邊的傳聲筒:
 *
 *     chrome.storage / popup  <--->  bridge.js  <--->  主世界攔截器
 *          (擴充功能側)                            (postMessage)
 *
 * 兩條路各自獨立:
 *   1. 設定下行:storage 有變動就 postMessage 給主世界
 *   2. 查詢上行:工具列彈出視窗要診斷資料,經這裡轉給主世界再原路帶回
 */
(function () {
  'use strict';

  /** 這些設定需要同步到主世界。新增欄位時記得同時更新 service-worker.js 的預設值。 */
  const SYNCED_KEYS = ['debug'];

  // ---------------------------------------------------------------
  // 設定下行
  // ---------------------------------------------------------------

  function pushSettings(settings) {
    settings.__nulltube = 'settings';
    window.postMessage(settings, '*');
  }

  chrome.storage.local.get({ debug: false }, function (cfg) {
    if (chrome.runtime.lastError) return;
    pushSettings({ debug: cfg.debug });
  });

  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area !== 'local') return;
    const patch = {};
    SYNCED_KEYS.forEach(function (k) {
      if (changes[k]) patch[k] = changes[k].newValue;
    });
    if (Object.keys(patch).length) pushSettings(patch);
    // 規則走自己的通道(格式不同,而且要立刻生效)
    if (changes.rules) {
      pushRules(changes.rules.newValue);
      // 規則推進去之後,順手把畫面上已經畫好的那幾張清掉,
      // 使用者才會看到「按了就消失」,而不是「要重新整理才會消失」。
      setTimeout(sweepBlocked, 60);
    }
  });

  // ---------------------------------------------------------------
  // 查詢上行(彈出視窗 ←→ 主世界)
  // ---------------------------------------------------------------

  let seq = 0;
  const pending = new Map();   // id → { resolve, timer }

  // 主世界的回覆一律走這裡
  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    const d = ev.data;

    // 主世界學到「這個 @handle 就是這個 UC ID」,把補完整(並合併過重複)的規則寫回去。
    // 只有 @handle 的規則擋不到 Shorts 卡片(Shorts 只給 UC ID),
    // 補上去之後那條規則才是真的有效,而且是永久的。
    if (d && d.__nulltube === 'setRules') { writeRules(d.rules); return; }

    if (!d || d.__nulltube !== 'response') return;
    const slot = pending.get(d.id);
    if (!slot) return;
    pending.delete(d.id);
    clearTimeout(slot.timer);
    slot.resolve(d.payload);
  });

  /**
   * 送一則訊息到主世界並等回覆。
   * 一定要有 timeout —— 如果攔截器沒載入成功,不能讓彈出視窗一直空轉。
   */
  function askMainWorld(message, done) {
    const id = ++seq;
    const timer = setTimeout(function () {
      pending.delete(id);
      done({ ok: false, errorKey: 'err.nobridge' });
    }, 1500);
    pending.set(id, { resolve: done, timer: timer });
    message.id = id;
    window.postMessage(message, '*');
  }

  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'CT_ASK') {
      askMainWorld({ __nulltube: msg.kind, cmd: msg.cmd }, sendResponse);
      return true;   // 非同步回覆,必須回傳 true
    }

    // 背景那邊的右鍵選單被按了,要知道剛剛按在誰身上
    if (msg.type === 'CT_GET_TARGET') {
      resolveTarget(sendResponse);
      return true;
    }

    // 背景要在頁面上顯示一行提示(它自己碰不到 DOM)
    if (msg.type === 'CT_TOAST') {
      toast(msg.text);
      sendResponse({ ok: true });
      return;
    }
  });

  /** 頁面下方浮一行字,兩秒多後自己消失。純提示,不碰 YouTube 既有的任何節點。 */
  function toast(text) {
    try {
      const el = document.createElement('div');
      // 前綴用半形冒號 —— 這裡加不了翻譯(bridge 不載字典),
      // 半形在中英兩種句子後面都不突兀,全形接英文會很怪。
      el.textContent = 'NullTube: ' + text;
      el.style.cssText = 'position:fixed;left:50%;bottom:32px;transform:translateX(-50%);'
        + 'z-index:2147483647;background:#1a73e8;color:#fff;padding:10px 16px;border-radius:8px;'
        + 'font:14px system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.3);pointer-events:none';
      (document.body || document.documentElement).appendChild(el);
      setTimeout(function () { el.remove(); }, 2600);
    } catch (e) { /* 提示失敗不重要,絕不能因此影響頁面 */ }
  }

  // ---------------------------------------------------------------
  // 規則下行(Phase 2)
  // ---------------------------------------------------------------
  //
  // 規則存在 chrome.storage.local,主世界拿不到,由這裡推過去。
  // 一有變動就立刻推 —— 使用者剛封鎖的頻道,下一次捲動就該消失。

  function pushRules(rules) {
    window.postMessage({ __nulltube: 'rules', rules: rules || { enabled: true, channels: [] } }, '*');
  }

  chrome.storage.local.get({ rules: null }, function (cfg) {
    if (chrome.runtime.lastError) return;
    pushRules(cfg.rules);
  });

  /**
   * 把主世界算好的規則寫回 chrome.storage。
   *
   * 觸發時機:攔截器在某張卡片上同時看到同一個頻道的 @handle 與 UC ID,
   * 於是把「只有 handle」的那條規則補完整(順便合併因此浮現的重複)。
   * 這是 2026-08-29 那個「封了三個頻道卻整晚照樣出現」的修法 ——
   * Shorts 卡片只給 UC ID,規則只有 handle 就永遠對不起來。
   *
   * **主世界的訊息一律當成外部輸入**:同一個頁面裡的任何腳本都能發這種訊息,
   * 所以每個欄位都要驗過,而且**只接受「規則變得更完整」的結果** ——
   * 條數只能少(合併)不能多,絕不讓它塞進新的封鎖規則。
   */
  function writeRules(next) {
    if (!next || typeof next !== 'object' || !Array.isArray(next.channels)) return;

    const clean = [];
    for (const c of next.channels) {
      if (!c || typeof c !== 'object') return;                     // 形狀不對就整份丟掉
      const id = typeof c.id === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(c.id) ? c.id : null;
      const handle = typeof c.handle === 'string' && c.handle ? c.handle : null;
      if (!id && !handle) return;
      clean.push({
        id: id, handle: handle,
        name: typeof c.name === 'string' ? c.name.slice(0, 100) : '',
        addedAt: typeof c.addedAt === 'number' ? c.addedAt : 0
      });
    }

    chrome.storage.local.get({ rules: null }, function (cfg) {
      if (chrome.runtime.lastError) return;
      const base = cfg.rules && typeof cfg.rules === 'object' ? cfg.rules : null;
      if (!base || !Array.isArray(base.channels)) return;
      // 條數只能變少(合併)或不變;變多代表這不是我們預期的補完整,不寫
      if (clean.length > base.channels.length) return;
      if (JSON.stringify(clean) === JSON.stringify(base.channels)) return;   // 沒變就別寫
      // 開關與門檻一律沿用儲存裡的值,不接受主世界改動。
      // 從 base 出發、只覆寫 channels —— 這樣以後再加新欄位,
      // 也不會因為這裡忘了列出來而被默默清掉(這個坑在 blockLive 上踩過一次)。
      chrome.storage.local.set({
        rules: Object.assign({}, base, {
          enabled: base.enabled !== false,
          blockLive: base.blockLive === true,
          channels: clean
        })
      });
    });
  }

  /**
   * 把「已經畫在畫面上」的被封鎖卡片清掉。
   *
   * === 為什麼會有這段,以及它為什麼不違反「零殘留」原則 ===
   *
   * NullTube 的過濾發生在資料層,但那只對**之後才拿到的資料**有效。
   * 使用者剛按下封鎖的那一刻,畫面上已經畫好的卡片還在那裡。
   *
   * 第一版的作法是「重新載入整個分頁」。實測後使用者回報兩個問題:
   * 捲動位置會跳回最上面,而且體感很突兀。
   *
   * 現在改成把那幾張卡片**整個元素移除**。這跟原則並不衝突 ——
   * 原則禁止的是「在 DOM 上遮蓋」與「留下空格或佔位符」,
   * 而這裡是把整張卡片連根拿掉,版面會自己補上,不留任何痕跡。
   * 資料層仍然是唯一的過濾機制,這段只負責「規則生效前就已經畫出來的那幾張」。
   *
   * 找不到可辨識的卡片容器時就放著不動 —— 寧可留著,也不亂刪 YouTube 的節點。
   */
  const CARD_TAGS = [
    'ytd-rich-item-renderer', 'ytd-video-renderer', 'ytd-compact-video-renderer',
    'ytd-grid-video-renderer', 'ytd-playlist-video-renderer', 'ytd-reel-item-renderer',
    'ytm-shorts-lockup-view-model', 'ytm-shorts-lockup-view-model-v2',
    'yt-lockup-view-model'
  ].join(',');

  const VIDEO_LINKS = 'a[href*="/watch?v="], a[href^="/shorts/"]';

  /**
   * 找出「該整個移除的卡片容器」。
   *
   * === 這裡踩過一次坑,務必看懂再改 ===
   *
   * 第一版用 `a.closest(CARD_TAGS)`,拿到的是**最近**的容器。
   * 首頁卡片的結構是 `ytd-rich-item-renderer > yt-lockup-view-model > ... > a`,
   * closest 會停在內層的 `yt-lockup-view-model` ——
   * 移除它之後,外層的 `ytd-rich-item-renderer` 變成一個**空盒子**,
   * 而它還佔著格線上的一格,畫面上就是一塊空白。
   * 使用者實測回報的就是這個(「A ▯ C」中間空一格),
   * 正是「零殘留」原則禁止的空格。
   *
   * 現在改成往上找到**最外層**的卡片容器,判斷條件是
   * 「這個容器裡只有這一支影片」—— 一旦容器裡開始出現第二支影片,
   * 就代表它是裝好幾張卡片的區塊,不能動。
   */
  function findCardContainer(a) {
    let el = a, best = null, hops = 0;
    while (el && el !== document.body && hops++ < 30) {
      if (el.matches && el.matches(CARD_TAGS)) {
        if (distinctVideoCount(el) <= 1) best = el;
        else break;    // 裝了不只一支影片,再往上都不能碰
      }
      el = el.parentElement;
    }
    return best;
  }

  /** 這張卡片所屬的橫向輪播(Shorts 短片區、首頁精選橫排),不在輪播裡就回 null */
  function carouselOf(el) {
    return (el.closest && el.closest(
      'ytd-rich-shelf-renderer, ytd-reel-shelf-renderer, ytd-horizontal-card-list-renderer,'
      + ' yt-horizontal-list-renderer, ytd-shelf-renderer')) || null;
  }

  /**
   * 這一排「還有沒有沒露臉的下一張」可以遞補?
   *
   * === 為什麼需要這個判斷 ===
   *
   * 使用者實測回報:Shorts 那排固定顯示 5 張,封鎖一支就只剩 4 張,右邊空一塊。
   * 但同樣的移除動作在一般格線上卻是正常的(後面的影片會自己遞補上來)。
   *
   * 差別在於這一排「畫出來的」有沒有多於「看得到的」:
   *   - 內容比可視寬度寬(scrollWidth > clientWidth)
   *     → 移除一張之後,後面的會往左移遞補,那排仍然是滿的,看不出來
   *   - 內容剛好等於可視寬度
   *     → 移除一張就真的少一張,右邊空一塊 = 空格
   *
   * 所以先移除、再量一次。量到會變短就退回重新載入,
   * 讓過濾回到資料層做 —— 那邊是從整份清單(可能有 20 支)裡拿掉一支,
   * YouTube 會自己從剩下的 19 支畫滿,不可能有空格。
   *
   * 量不到(元素被移除、還沒排版完)一律當作「會變短」,寧可多刷一次也不留空格。
   */
  function carouselHasSlack(shelf) {
    try {
      const box = shelf.querySelector('#contents, #items, #scroll-container') || shelf;
      if (!box.clientWidth) return false;
      return box.scrollWidth > box.clientWidth + 8;   // 8px 容差,避免邊界誤判
    } catch (e) {
      return false;
    }
  }

  /** 這個節點底下有幾支「不同的」影片 */
  function distinctVideoCount(el) {
    const seen = Object.create(null);
    const links = el.querySelectorAll(VIDEO_LINKS);
    Array.prototype.forEach.call(links, function (a) {
      const id = videoIdFromHref(a.getAttribute('href'));
      if (id) seen[id] = true;
    });
    return Object.keys(seen).length;
  }

  function sweepBlocked() {
    askMainWorld({ __nulltube: 'blockedIds' }, function (res) {
      if (!res || !res.ok || !res.ids || !res.ids.length) return;
      let removed = 0;
      let needReload = false;
      res.ids.forEach(function (id) {
        const links = document.querySelectorAll(
          'a[href*="v=' + id + '"], a[href*="/shorts/' + id + '"]');
        Array.prototype.forEach.call(links, function (a) {
          const card = findCardContainer(a);
          if (!card || !card.parentNode) return;

          // 橫向輪播(Shorts 短片區)要先記住是哪一排,移除後才驗得了有沒有變短
          const shelf = carouselOf(card);
          card.remove();
          removed++;

          // 移除後這排如果已經沒有「還沒露臉的下一張」可以遞補,就會空一塊。
          // 那就放棄快路徑,改用重新載入 —— 讓資料層去處理(見 carouselHasSlack)。
          if (shelf && !carouselHasSlack(shelf)) needReload = true;
        });
      });
      if (needReload) { location.reload(); return; }
      if (!removed) return;
      sweepEmptyShelves();

      // 自我檢查:清完之後畫面上還有沒有殘留?
      // 有的話就退回「重新載入分頁」—— 那條路一定乾淨,因為過濾會回到資料層。
      // 寧可讓使用者被捲回頂端,也不能留下一格空白。
      if (hasResidue()) location.reload();
    });
  }

  /**
   * 偵測畫面上有沒有「空格」殘留。兩種:
   *   1. 空的卡片容器 —— 盒子還在、裡面沒東西,佔著版面
   *   2. 短少的格線列 —— YouTube 把卡片預先切成一列 N 張,
   *      抽掉一張之後那一列會比別列少,右邊空一塊
   * 任何一種成立就代表 DOM 移除這條路走不通,必須退回重新載入。
   */
  function hasResidue() {
    const cards = document.querySelectorAll(CARD_TAGS);
    for (let i = 0; i < cards.length; i++) {
      if (!cards[i].querySelector(VIDEO_LINKS) && cards[i].clientHeight > 40) return true;
    }
    const rows = document.querySelectorAll('ytd-rich-grid-row');
    if (rows.length > 1) {
      let max = 0;
      const counts = [];
      Array.prototype.forEach.call(rows, function (r) {
        const n = r.querySelectorAll(CARD_TAGS).length;
        counts.push(n);
        if (n > max) max = n;
      });
      // 最後一列本來就可能不滿,不列入判斷
      for (let i = 0; i < counts.length - 1; i++) {
        if (counts[i] < max) return true;
      }
    }
    return false;
  }

  /**
   * 卡片被拿掉之後,可能留下一個「有標題、沒內容」的空區塊 ——
   * 那就是原則裡說的空格。資料層那邊由 extract.js 的 pruneEmpty 處理,
   * 這裡處理的是畫面上已經存在的那幾個。
   */
  function sweepEmptyShelves() {
    const shelves = document.querySelectorAll(
      'ytd-rich-section-renderer, ytd-rich-shelf-renderer, ytd-reel-shelf-renderer, ytd-shelf-renderer');
    Array.prototype.forEach.call(shelves, function (sh) {
      if (!sh.querySelector(CARD_TAGS) && sh.parentNode) sh.remove();
    });
  }

  // ---------------------------------------------------------------
  // 右鍵封鎖:記住使用者剛剛右鍵點在哪一張卡片上
  // ---------------------------------------------------------------
  //
  // 為什麼要在這裡先記下來,而不是等選單被按了才找:
  //   右鍵選單一旦跳出來,`document` 上就沒有「剛剛點的是誰」這個資訊了。
  //   所以在 contextmenu 事件當下就把目標存起來,選單被按時再回答。
  //
  // 為什麼認的是 videoId 而不是頻道:
  //   卡片的 DOM 裡不一定有頻道連結(新版 Shorts 卡片就完全沒有),
  //   但幾乎一定有影片連結。拿到 videoId 之後,再去問主世界
  //   「這支影片是誰的」—— 那份索引是攔截時建的,頻道 ID 是從 base64 解出來的。

  let lastTarget = null;

  /**
   * 從右鍵點擊的位置,判斷「使用者指的是哪一張卡片」。
   *
   * === 這裡有一個會封鎖到錯誤頻道的陷阱,務必看懂再改 ===
   *
   * 第一版是「一路往上爬,邊爬邊找影片連結和頻道連結」。
   * 問題是這兩個東西**不保證來自同一張卡片**:
   * 爬到 `ytd-rich-grid-row` 這種一次裝四張卡片的容器時,
   * `querySelector` 回的是**那一排第一張卡片**的頻道連結 ——
   * 使用者右鍵點第三張,結果封鎖到第一張的頻道。
   *
   * 現在的作法:
   *   1. 先往上找到「第一個包含影片連結的祖先」= 這張卡片的邊界
   *   2. 頻道連結**只在這張卡片裡面找**,絕不往上跨界
   * 找不到就回報找不到,寧可讓使用者換個地方按,也不要封錯頻道。
   */
  /** Shorts 播放器頁面上,一格 Shorts 的容器 */
  const REEL_ITEM_TAGS = 'ytd-reel-video-renderer, ytd-shorts-video-renderer';

  /** 目前這一頁正在播的 Shorts;不在 Shorts 播放器上就回 null */
  function currentShortsId() {
    const m = String(location.pathname || '').match(/^\/shorts\/([\w-]{11})/);
    return m ? m[1] : null;
  }

  /**
   * 從 `/@handle` 這種路徑取出 @handle,取不到回 null。
   *
   * === 為什麼不能用 `\w` 列舉合法字元(2026-08-29 實測 bug)===
   *
   * 舊寫法是 `/^\/(@[\w.-]+)/`。JS 正規表示式的 `\w` **只等於 [A-Za-z0-9_]**,
   * 不含中文、日文、韓文。而 YouTube 的 @handle 是允許 Unicode 的,
   * 例如 `@菜园一只猪-x6f`。這種 handle 的第一個字就比對失敗 → 整條頻道連結
   * 被當成「認不出頻道」跳過 → 使用者在該頻道的 Shorts 上按右鍵封鎖,
   * 只會得到「查不到這支 Shorts 的頻道」,即使畫面上 handle 就寫在標題旁邊。
   *
   * 所以改成**反過來寫**:「@ 之後一路吃到路徑分隔符為止」,
   * 不再試圖列舉哪些字元合法 —— 那份清單永遠會漏掉某種語言。
   *
   * 另外 href 屬性有時是百分比編碼的(`/@%E8%8F%9C...`),
   * 那種形式也一樣比對不到原文,所以取出來之後要還原。
   */
  const HANDLE_PATH_RE = /^\/(@[^\/?#&\s]+)/;

  function handleFromUrl(u) {
    if (typeof u !== 'string') return null;
    const m = u.match(HANDLE_PATH_RE);
    if (!m) return null;
    let h = m[1];
    if (h.indexOf('%') !== -1) {
      // 壞掉的編碼(單獨一個 %)會丟例外,那就當原樣用,不要整個放棄
      try { h = decodeURIComponent(h); } catch (e) { /* 用原樣 */ }
    }
    // YouTube 的 handle 上限 30 字,留寬一點但仍要有上限,免得吃到奇怪的東西
    return (h.length > 1 && h.length <= 64) ? h : null;
  }

  /**
   * 在指定範圍裡找「這是誰的頻道」。
   *
   * @return {null | 'multi' | { id, handle, name }}
   *
   * 只有「整個範圍指向同一個頻道」時才給答案。
   * 合輯(Mix)卡片會同時掛好幾個藝人的頻道,那種情況「屬於誰」根本沒有答案,
   * 隨便抓一個就是封錯人,所以回 'multi' 讓上層拒絕。
   */
  function singleChannelIn(root) {
    if (!root || !root.querySelectorAll) return null;
    const links = root.querySelectorAll('a[href^="/channel/UC"], a[href^="/@"]');
    const seen = Object.create(null);
    let first = null;
    Array.prototype.forEach.call(links, function (c) {
      const href = c.getAttribute('href') || '';
      const mc = href.match(/\/channel\/(UC[\w-]{22})/);
      const handle = handleFromUrl(href);
      const key = mc ? mc[1] : (handle ? handle.toLowerCase() : null);
      if (!key) return;
      if (!seen[key]) {
        seen[key] = true;
        if (!first) first = { c: c, id: mc ? mc[1] : null, handle: handle };
      }
    });
    if (Object.keys(seen).length > 1) return 'multi';
    if (!first) return null;
    return {
      id: first.id,
      handle: first.handle,
      name: (first.c.textContent || '').trim().slice(0, 100)
    };
  }

  /**
   * Shorts 播放器頁面(`/shorts/xxxxxxxxxxx`)的右鍵目標。
   *
   * === 為什麼這一頁必須走專用路徑,不能沿用底下的通用走訪 ===
   *
   * 2026-08-29 使用者實測:在 Shorts 上按右鍵,回「這裡不是影片卡片」。
   * 原因是通用走訪靠「往上爬找 `<a href="/shorts/ID">`」來認卡片,
   * 而**播放器頁面上那支影片根本不是連結** —— 它就是頁面本身,
   * 唯一寫著 videoId 的地方是網址列。所以一定爬不到,必然失敗。
   *
   * 更危險的是使用者回報的另一半:「點旁邊的黑色區域就可以用」。
   * 那不是碰巧成功,是**碰巧爬到了上一支或下一支 Shorts 的連結** ——
   * YouTube 會把前後幾支預先放進 DOM。
   * 也就是說那條路可能**封鎖到使用者根本沒看到的頻道**,
   * 而且畫面上完全看不出來封錯了。同一次測試裡「換個分頁就成功」的
   * 不一致行為,正是這個猜測的副作用。
   *
   * 這一頁「正在播的是哪一支」沒有任何歧義 —— 就寫在網址上。
   * 所以一律以網址為準,不再猜。
   */
  function findShortsPlayerTarget(node) {
    const id = currentShortsId();
    if (!id) return null;

    const out = {
      videoId: id, channelId: null, channelHandle: null,
      channelName: '', title: '', onShortsPlayer: true
    };

    // 1. **一律以 YouTube 標記「正在播」的那一格為準。**
    //    videoId 已經從網址拿到了,而網址指的就是正在播的這一支;
    //    頻道如果取自別格,就會湊出「A 的影片 + B 的頻道」這種封錯人的組合。
    //    前後幾支 Shorts 都在 DOM 裡,所以這個配對必須嚴格。
    let item = document.querySelector('ytd-reel-video-renderer[is-active]');
    // 2. 沒有這個標記(YouTube 換版)才退回「使用者點在哪一格上」
    if (!item) {
      let el = node, hops = 0;
      while (el && el !== document.documentElement && hops++ < 25) {
        if (el.matches && el.matches(REEL_ITEM_TAGS)) { item = el; break; }
        el = el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
      }
    }
    // 3. 連格子都認不出來(YouTube 換了結構)→ 退到整個播放器容器,
    //    但 singleChannelIn 只有在「整個範圍只有一個頻道」時才會給答案,
    //    所以不會因此封錯人。
    const scope = item || document.querySelector('ytd-shorts, #shorts-container');

    const ch = singleChannelIn(scope);
    if (ch === 'multi') out.multiChannel = true;
    else if (ch) { out.channelId = ch.id; out.channelHandle = ch.handle; out.channelName = ch.name; }

    if (item) {
      const t = item.querySelector('h2, #video-title, .title, [id="video-title"]');
      if (t) out.title = (t.textContent || '').trim().slice(0, 120);
    }
    return out;
  }

  function findTarget(node) {
    // Shorts 播放器頁面走專用路徑(見上面的說明:通用走訪在那一頁
    // 不只是失敗,而是會猜到隔壁那支 Shorts 的頻道)
    const shorts = findShortsPlayerTarget(node);
    if (shorts) return shorts;

    const out = { videoId: null, channelId: null, channelHandle: null, channelName: '', title: '' };

    // --- 步驟 1:找出這張卡片的邊界 ---
    let card = null;
    let el = node;
    let hops = 0;
    while (el && el !== document.documentElement && hops++ < 25) {
      if (el.matches && el.matches('a[href]')) {
        const id = videoIdFromHref(el.getAttribute('href'));
        if (id) { out.videoId = id; card = el.parentElement || el; break; }
      }
      if (el.querySelector) {
        const a = el.querySelector('a[href*="/watch?v="], a[href^="/shorts/"]');
        const id = a && videoIdFromHref(a.getAttribute('href'));
        if (id) { out.videoId = id; card = el; break; }
      }
      el = el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
    }
    if (!card) return out;

    // --- 步驟 2:只在這張卡片裡面找標題與頻道 ---
    const t = card.querySelector('#video-title, h3 a, h3, [title]');
    if (t) out.title = ((t.getAttribute && t.getAttribute('title')) || t.textContent || '').trim().slice(0, 120);

    // 頻道只在這張卡片裡面找,絕不往上跨界(見上面的陷阱說明)
    const ch = singleChannelIn(card);
    if (ch === 'multi') {
      out.multiChannel = true;      // 合輯卡片,交給 resolveTarget 決定怎麼處理
    } else if (ch) {
      out.channelId = ch.id;
      out.channelHandle = ch.handle;
      out.channelName = ch.name;
    }
    return out;
  }

  /** 從 href 取出 11 碼的 videoId(一般影片與 Shorts 兩種格式) */
  function videoIdFromHref(href) {
    const h = href || '';
    const m = h.match(/[?&]v=([\w-]{11})/) || h.match(/\/shorts\/([\w-]{11})/);
    return m ? m[1] : null;
  }

  document.addEventListener('contextmenu', function (ev) {
    try {
      lastTarget = findTarget(ev.target);
      lastTarget.at = Date.now();
    } catch (e) {
      lastTarget = null;
    }
  }, true);

  /**
   * 回答「剛剛右鍵點的是哪個頻道」。
   *
   * === 順序很重要:先問攔截器的索引,DOM 只當備援 ===
   *
   * 第一版是反過來的(DOM 優先),結果實測完全擋不到東西:
   * DOM 上拿到的通常只有 `/@handle`,但卡片資料裡的 `channelHandle`
   * 有三成是空的(2026-08-27 實測:101 支 lockup 有 15 支沒有 handle),
   * 於是規則存的是 handle、影片認的是 UC ID,兩邊永遠對不起來 ——
   * 「規則 1 個頻道,已移除 0 支」就是這樣來的。
   *
   * 攔截器的索引是從**資料層**建的,UC ID 的取得率是 100%
   * (Shorts 的還是從 base64 解出來的),所以一律以它為準。
   * 而且盡量把 UC ID 與 @handle **兩個都存進規則**,之後不管卡片
   * 只給哪一種都擋得到。
   */
  // 給離線測試用的出口。瀏覽器裡沒有 module,這幾行不會有任何作用。
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      findTarget: findTarget,
      findShortsPlayerTarget: findShortsPlayerTarget,
      currentShortsId: currentShortsId,
      singleChannelIn: singleChannelIn
    };
  }

  function resolveTarget(done) {
    const t = lastTarget;
    if (!t || (Date.now() - t.at) > 60000) {
      done({ ok: false, errorKey: 'err.nocard' });
      return;
    }
    if (!t.videoId) {
      // 連影片連結都找不到,多半是點在版面空白處
      if (t.multiChannel) {
        done({ ok: false, errorKey: 'err.multi' });
        return;
      }
      if (t.channelId || t.channelHandle) { done({ ok: true, channel: t, from: 'dom' }); return; }
      done({ ok: false, errorKey: 'err.notcard' });
      return;
    }

    askMainWorld({ __nulltube: 'lookup', videoId: t.videoId }, function (res) {
      if (res && res.ok && res.channel && (res.channel.channelId || res.channel.channelHandle)) {
        const ch = res.channel;
        done({ ok: true, from: 'index', channel: {
          videoId: t.videoId,
          // 兩種識別方式都盡量帶上:索引沒有的就用 DOM 補
          channelId: ch.channelId || t.channelId || null,
          channelHandle: ch.channelHandle || t.channelHandle || null,
          channelName: ch.channelName || t.channelName || '',
          title: ch.title || t.title || '',
          // 讓 service-worker 知道要提醒「這支不會自動跳過」(Phase 5 才會做)
          onShortsPlayer: !!t.onShortsPlayer
        } });
        return;
      }
      // 索引查不到(例如這支影片是頁面載入前就畫好的),退回 DOM
      if (t.channelId || t.channelHandle) {
        done({ ok: true, channel: t, from: 'dom' });
        return;
      }
      if (t.multiChannel) {
        done({ ok: false, errorKey: 'err.multi' });
        return;
      }
      // ★ 回的是**字典的 key**,由 service worker 翻譯後顯示。
      //   bridge 跑在 YouTube 分頁裡,不必為了幾句話載入整份字典;
      //   翻譯集中在一處,兩邊才不會各自長出不同的說法。
      done({ ok: false, errorKey: t.onShortsPlayer ? 'err.noshorts' : 'err.novideo' });
    });
  }
})();
