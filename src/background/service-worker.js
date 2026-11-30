/**
 * NullTube — 背景 service worker
 *
 * Phase 1 的範圍:
 *   只負責在安裝時寫入預設設定。
 *
 * 之後會長成:
 *   Phase 4 — 抓取頻道公開頁解析訂閱數(免 API key)與永久快取
 *   Phase 7 — 定期下載使用者訂閱的遠端規則清單
 *
 * 注意:MV3 的 service worker 會被瀏覽器隨時休眠,
 *       任何狀態都必須存進 chrome.storage,不能只放在記憶體變數裡。
 */

/**
 * 規則引擎。
 *
 * ★ **不要在這裡自己重寫一份加入/合併的邏輯。**
 *   之前這支檔案自己手寫「找找看有沒有重複、把開關帶回去」,
 *   結果 rules.js 那邊修好的東西這裡沒修 —— 分頁上線之後更嚴重:
 *   規則會被寫進錯的分頁,而使用者只會看到「封了但沒效」。
 *   rules.js 已經改成「沒有 window 也載得起來」(它自己找 self),
 *   所以這裡直接 importScripts 用同一份。
 */
importScripts('../core/rules.js');
importScripts('../core/i18n.js');
const Rules = self.NullTubeRules;
const I18n = self.NullTubeI18n;

/**
 * 語言。
 *
 * ★ service worker 隨時會被瀏覽器休眠,醒來時記憶體是空的,
 *   所以**每次要用之前都重讀一次 storage**,不能只在啟動時讀。
 *   只在啟動時讀的話,使用者換了語言之後,右鍵選單會停在舊語言,
 *   直到某次瀏覽器剛好重啟 —— 那種「有時候會、有時候不會」最難查。
 */
function withLang(done) {
  chrome.storage.local.get({ lang: null }, function (cfg) {
    I18n.setLang(cfg.lang || I18n.DEFAULT);
    done();
  });
}
function t(k, v) { return I18n.t(k, v); }

/** 預設設定。新增欄位時記得同時更新選項頁的預設值。 */
const DEFAULT_SETTINGS = {
  debug: false,         // console 輸出(預設關,免得拖慢頁面)
  enabled: true         // 總開關
};

chrome.runtime.onInstalled.addListener(function (details) {
  chrome.storage.local.get(null, function (existing) {
    const patch = {};
    for (const key in DEFAULT_SETTINGS) {
      // 只補沒有的欄位,不覆蓋使用者既有設定(升級時很重要)
      if (!(key in existing)) patch[key] = DEFAULT_SETTINGS[key];
    }
    if (Object.keys(patch).length) chrome.storage.local.set(patch);
    console.log('[NullTube] 安裝/更新完成', details.reason, patch);

    if (typeof existing.lang !== 'string' || !existing.lang) {
      const autoLang = I18n.detectLang();
      chrome.storage.local.set({ lang: autoLang });
      if (details.reason === 'install') {
        chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html#guide') });
      }
    }
  });
});

// ---------------------------------------------------------------
// Phase 2 — 右鍵封鎖頻道
// ---------------------------------------------------------------
//
// 流程(四段接力,每一段都在不同的執行環境):
//   使用者在影片上按右鍵
//     → bridge.js(ISOLATED)記下「剛剛點的是哪張卡片」
//   使用者點「NullTube:封鎖這個頻道」
//     → 這裡向該分頁要目標
//     → bridge.js 回答;DOM 上沒有頻道連結時,轉問主世界的 videoId→頻道索引
//     → 這裡把頻道寫進 chrome.storage.local
//     → bridge.js 監聽到 storage 變動,把新規則推給攔截器
//
// 為什麼寫完要處理既有卡片:
//   NullTube 的過濾發生在**資料層**,只對「之後才拿到的資料」生效。
//   畫面上已經畫出來的卡片不會自己消失,而「零殘留」原則
//   明令禁止我們在 DOM 上遮蓋或留空格,因此由 bridge 直接移除整張卡片容器。

const MENU_ID = 'nulltube-block-channel';

/**
 * 選單標題。
 *
 * === 為什麼要把分頁名字寫在選單上(2026-08-30)===
 *
 * 「停在哪一頁就封鎖進哪一頁」是很順手的設計,但它有一個**完全沒有症狀**的錯誤:
 * 你停在「賽車」頁時順手封了一個內容農場,它就進了賽車頁 ——
 * 之後怎麼看都正常(第一頁是疊加的,照樣擋得到),
 * 等到你要把「賽車清單」發到 GitHub,才發現裡面混了一堆不相干的東西。
 *
 * 這是分頁機制裡唯一不會自己喊出來的錯,所以要在**按下去之前**就講明白。
 */
function menuTitle(pageName) {
  return pageName ? t('menu.block.page', { name: pageName }) : t('menu.block');
}

/** 目前會封進哪一頁的名字(第一頁回空字串 —— 沒在用分頁的人不該看到多餘的字) */
function currentPageName(rulesObj, done) {
  if (!rulesObj) { done(''); return; }
  let i = 0;
  try { i = Rules.addChannelPage(rulesObj, undefined); } catch (e) { i = 0; }
  const pages = Array.isArray(rulesObj.pages) ? rulesObj.pages : [];
  done(i >= 1 && pages[i - 1] ? pages[i - 1].name : '');
}

function createMenu() {
  chrome.storage.local.get({ rules: null, lang: null }, function (cfg) {
    I18n.setLang(cfg.lang || I18n.DEFAULT);
    // 工具列圖示的滑鼠提示。manifest 的 default_title 是寫死的,
    // 但這個可以在執行時換 —— 使用者選了英文,連提示都該是英文。
    chrome.action.setTitle({ title: t('action.title') }, function () {
      void chrome.runtime.lastError;
    });
    currentPageName(cfg.rules, function (name) {
      chrome.contextMenus.removeAll(function () {
        chrome.contextMenus.create({
          id: MENU_ID,
          title: menuTitle(name),
          contexts: ['all'],
          documentUrlPatterns: ['https://www.youtube.com/*', 'https://m.youtube.com/*']
        });
      });
    });
  });
}

chrome.runtime.onInstalled.addListener(createMenu);
chrome.runtime.onStartup.addListener(createMenu);

// 使用者在設定頁或彈出視窗切換分頁時,選單標題要跟著改 ——
// 標題講的是「按下去會發生什麼」,不能是過期的資訊。
chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local') return;
  // 換語言之後,右鍵選單的字也要跟著換 —— 整份重建最省事,而且不會漏
  if (changes.lang) { createMenu(); return; }
  if (!changes.rules) return;
  withLang(function () {
    currentPageName(changes.rules.newValue, function (name) {
      chrome.contextMenus.update(MENU_ID, { title: menuTitle(name) }, function () {
        void chrome.runtime.lastError;   // 選單還沒建好就算了,不能因此炸掉
      });
    });
  });
});

chrome.contextMenus.onClicked.addListener(function (info, tab) {
  if (info.menuItemId !== MENU_ID || !tab || tab.id == null) return;

  chrome.tabs.sendMessage(tab.id, { type: 'CT_GET_TARGET' }, function (res) {
    withLang(function () {
      if (chrome.runtime.lastError || !res || !res.ok) {
        // ★ bridge.js 回的是**字典的 key**,不是現成的句子。
        //   bridge 跑在 YouTube 分頁裡,那邊不必為了幾句錯誤訊息載入整份字典;
        //   而且翻譯集中在一個地方,兩邊才不會各自長出不同的說法。
        notify(tab.id, t((res && res.errorKey) || 'toast.retry'));
        return;
      }
      blockChannel(res.channel, tab.id);
    });
  });
});

/** 把一個頻道寫進黑名單,然後重新載入分頁讓過濾生效 */
function blockChannel(ch, tabId) {
  if (!ch || (!ch.channelId && !ch.channelHandle)) {
    notify(tabId, t('toast.unknown'));
    return;
  }
  chrome.storage.local.get({ rules: null }, function (cfg) {
    const base = cfg.rules && typeof cfg.rules === 'object'
      ? cfg.rules : { enabled: true, channels: [] };

    const id = /^UC[A-Za-z0-9_-]{22}$/.test(String(ch.channelId || '')) ? ch.channelId : null;
    const handle = normHandle(ch.channelHandle);

    // 會封進哪一頁?停在哪一頁就進哪一頁;外來清單(匯入/訂閱)不能寫,會落到「我的規則」。
    const target = Rules.addChannelPage(base, undefined);
    const pages = Array.isArray(base.pages) ? base.pages : [];
    const pageName = target >= 1 && pages[target - 1] ? pages[target - 1].name : '';

    // 已經在**這一頁**就不必再加。別頁有不算重複 ——
    // 那是刻意的:同一個頻道可以同時出現在你自己的清單與別人的清單裡。
    const here = Rules.pageChannels(base, target);
    const dup = here.some(function (c) {
      return (id && c.id === id) || (handle && normHandle(c.handle) === handle);
    });
    if (dup) {
      notify(tabId, pageName ? t('toast.dup', { name: pageName }) : t('toast.dup.plain'));
      return;
    }

    // ★ 一律走 Rules.addChannel():它會把開關、門檻、分頁全部原樣帶回去,
    //   而且知道該寫進哪一頁。這裡自己手寫的話,兩邊邏輯遲早分岔
    //   —— 使用者只會看到「封了但沒效」,而那極難查。
    chrome.storage.local.set({
      rules: Rules.addChannel(base, {
        id: id, handle: handle || null,
        name: String(ch.channelName || '').slice(0, 100)
      }, target)
    }, function () {
      // 不重新載入分頁。
      // bridge.js 監聽到 storage 變動後會做兩件事:
      //   1. 把新規則推給攔截器(之後拿到的資料都會被過濾掉)
      //   2. 把畫面上已經畫好的那幾張卡片整個移除
      // 第一版是直接 chrome.tabs.reload(),實測後使用者回報捲動位置會跳回頂端。
      // 在 Shorts 播放器上封鎖時要多說一句:規則已經生效,但「正在播的這一支」
      // 不會自己跳掉(那是 Phase 5 的事)。不講的話使用者會以為封鎖失敗 ——
      // 這是 Phase 2 學到的「診斷輸出要防止誤讀」。
      notify(tabId, t('toast.blocked', {
        name: ch.channelName || ch.channelId || ch.channelHandle
      })
        // 有分頁時一定要講進了哪一頁 —— 封錯分頁是沒有症狀的錯誤,
        // 這行字是使用者唯一會看到的線索。
        + (pageName ? t('toast.blocked.page', { name: pageName }) : '')
        + (ch.onShortsPlayer ? t('toast.blocked.shorts') : ''));
    });
  });
}

/** @handle 一律小寫並補上 @,與 rules.js 的規則保持一致 */
function normHandle(h) {
  if (typeof h !== 'string') return '';
  const s = h.trim().toLowerCase();
  return s ? (s[0] === '@' ? s : '@' + s) : '';
}

/**
 * 給使用者一句回饋(頁面下方浮一行字,兩秒後消失)。
 *
 * 刻意不用 `chrome.notifications`(要多一個權限,而且跳系統通知太吵),
 * 也刻意不用 `chrome.scripting.executeScript`
 * (那需要 "scripting" 權限**加上** host_permissions,
 *  為了一行提示多要兩個權限,上架審查時很難解釋,也違反最小權限原則)。
 *
 * 既然 bridge.js 本來就在每個 YouTube 分頁裡,直接請它畫就好,零額外權限。
 */
function notify(tabId, text) {
  chrome.tabs.sendMessage(tabId, { type: 'CT_TOAST', text: String(text) }, function () {
    void chrome.runtime.lastError;   // 分頁還沒載入 bridge 就算了,不能因此炸掉
  });
}
