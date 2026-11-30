/**
 * NullTube — 語言(i18n)
 *
 * 自建雙語字典([繁體中文, English]),支援使用者一鍵切換,
 * 並將語言偏好存於 chrome.storage.local 頂層 `lang`(不混入規則)。
 */
(function () {
  'use strict';

  const root = typeof window !== 'undefined' ? window
    : (typeof self !== 'undefined' ? self : globalThis);
  if (root.NullTubeI18n) return;

  const LANGS = [
    { id: 'zh-Hant', label: '繁體中文', sub: 'Traditional Chinese' },
    { id: 'en', label: 'English', sub: '英文' }
  ];

  const DEFAULT = 'zh-Hant';
  const INDEX = { 'zh-Hant': 0, 'en': 1 };

  let cur = DEFAULT;

  /** 初次安裝未指定語言時,依瀏覽器介面語言自動選擇預設值 */
  function detectLang() {
    try {
      const nav = root.navigator;
      const raw = nav && (nav.language || (nav.languages && nav.languages[0]));
      if (typeof raw === 'string' && raw.trim()) {
        return /^zh/i.test(raw.trim()) ? 'zh-Hant' : 'en';
      }
    } catch (e) { /* 忽略 */ }
    return DEFAULT;
  }

  // ---------------------------------------------------------------
  // 字典 —— [ 繁體中文, English ]
  // ---------------------------------------------------------------

  const M = {
    // --- 通用 ---
    'page.title': ['NullTube 設定', 'NullTube settings'],
    'ui.none': ['(無名稱)', '(no name)'],

    // --- 語言 ---
    'lang.done': ['已切換成繁體中文。', 'Switched to English.'],

    // --- 分頁列 ---
    'nav.rules': ['過濾設定', 'Filters'],
    'nav.channels': ['頻道黑名單', 'Blocked channels'],
    'nav.keywords': ['標題關鍵字', 'Title keywords'],
    'nav.guide': ['使用說明', 'How to use'],

    // --- 過濾設定 ---
    'rules.hint': [
      '修改後會<b>立即套用</b>到已開啟的 YouTube 分頁。',
      'Changes apply <b>immediately</b> to open YouTube tabs.'
    ],
    'sw.enabled': ['啟用 NullTube', 'Enable NullTube'],
    'sw.enabled.tip': [
      '關掉之後,NullTube <b>完全不會修改 YouTube 的任何資料</b>。'
      + '<p>懷疑與其他擴充功能衝突時,可先關閉此開關測試。</p>',
      'When off, NullTube <b>does not touch YouTube’s data at all</b>.'
      + '<p>Turn this off first if you want to test for conflicts with another extension.</p>'
    ],
    'sw.live': ['擋掉所有直播與首播', 'Hide all live streams and premieres'],
    'sw.live.tip': [
      '直播顯示的是「N 人正在觀看」的<b>瞬間值</b>,無法與累計觀看數直接比較,'
      + '因此設計為整類開關。',
      'Live streams show a <b>momentary</b> viewer count rather than total views, '
      + 'so they are filtered with an all-or-nothing toggle.'
    ],
    'sw.views.a': ['擋掉觀看數低於', 'Hide videos with fewer than'],
    'sw.views.b': ['的影片', 'views'],
    'sw.views.tip': [
      '<b>只對影片與 Shorts 生效。</b>播放清單、合輯、頻道卡片沒有觀看數,不會被誤殺。'
      + '<p>讀取不到觀看數的項目一律<b>放行</b>(寧可漏擋不可誤殺)。</p>',
      '<b>Applies to videos and Shorts only.</b> Playlists, mixes and channel cards are untouched.'
      + '<p>Items with no readable view count are <b>allowed through</b> to avoid false positives.</p>'
    ],
    'said.enabled.on': ['NullTube 已啟用。', 'NullTube is on.'],
    'said.enabled.off': ['NullTube 已停用。', 'NullTube is off.'],
    'said.live.on': ['已開始擋掉直播與首播。', 'Live streams and premieres are now hidden.'],
    'said.live.off': ['已不再擋直播。', 'Live streams are no longer hidden.'],
    'said.views.set': ['門檻已設為 {n}。', 'Threshold set to {n}.'],
    'said.views.off': ['觀看數門檻已關閉。', 'View-count threshold is off.'],
    'said.reload': [
      ' —— 已被過濾的影片不會自動復原,請重新整理 YouTube 分頁。',
      ' — already filtered videos will not reappear until you reload the YouTube tab.'
    ],

    // --- 頻道黑名單 ---
    'ch.hint': [
      '在 YouTube 影片或 Shorts 上按右鍵 →「NullTube:封鎖這個頻道」即可加入黑名單。',
      'Right-click any video or Short on YouTube and choose "NullTube: block this channel" to add it here.'
    ],
    'ch.search': [
      '搜尋頻道名稱、UC ID 或 @handle…',
      'Search by channel name, UC ID or @handle…'
    ],
    'ch.sort.added': ['最近加入優先', 'Newest first'],
    'ch.sort.oldest': ['最早加入優先', 'Oldest first'],
    'ch.sort.name': ['依名稱排序', 'By name'],
    'ch.all': ['全選目前顯示', 'Select all shown'],
    'ch.none': ['取消全選', 'Clear selection'],
    'ch.move': ['搬過去', 'Move'],
    'ch.del': ['解除選取項目', 'Unblock selected'],
    'ch.empty.mine': [
      '目前沒有封鎖任何頻道。<br>在 YouTube 影片縮圖上按右鍵 →「NullTube:封鎖這個頻道」即可加入。',
      'Nothing blocked yet.<br>Right-click a video thumbnail on YouTube and choose "NullTube: block this channel".'
    ],
    'ch.empty.page': [
      '「{name}」目前沒有規則。<br>回「我的規則」勾選項目並按「搬過去」即可分類至此。',
      '"{name}" has no rules yet.<br>Go back to "My rules", tick entries and press "Move" to file them here.'
    ],
    'ch.empty.page.note': [
      '(目前停在此分頁,僅此分頁的規則生效)',
      '(you are on this page, so only its rules are active right now)'
    ],
    'ch.warn.handle': [
      '⚠ 有 {n} 條規則只有 @handle,尚未取得 UC ID',
      '⚠ {n} rules have only an @handle, no UC ID yet'
    ],
    'ch.warn.handle.line': [
      '無須手動處理,下次看到該頻道的一般影片時會自動補齊。',
      'Nothing to do — the UC ID is filled in automatically next time a normal video from that channel appears.'
    ],
    'ch.warn.handle.tip': [
      '僅有 @handle 的規則<b>暫時擋不到首頁 Shorts 卡片</b>(Shorts 卡片僅提供 UC ID)。'
      + '<p>看到該頻道的一般影片時,NullTube 會自動補上 UC ID 並永久生效。</p>',
      'Handle-only rules <b>cannot match Shorts shelf cards yet</b> because Shorts cards carry only a UC ID.'
      + '<p>NullTube fills the UC ID in automatically as soon as it sees a regular video from that channel.</p>'
    ],
    'ch.count.all': ['共 {n} 個頻道', '{n} channels'],
    'ch.count.page': ['「{name}」共 {n} 個頻道', '{n} channels on "{name}"'],
    'ch.count.found': ['(符合搜尋 {n} 個)', ' ({n} match your search)'],
    'ch.none.found': ['沒有符合「{q}」的頻道。', 'No channels match "{q}".'],
    'ch.flag.handle': ['僅 handle', 'handle only'],
    'ch.unblock': ['解除', 'Unblock'],
    'ch.del.n': ['解除選取的 {n} 條', 'Unblock {n} selected'],
    'ch.copy': ['複製過去', 'Copy'],
    'ch.move.n': ['搬過去 {n} 條', 'Move {n}'],
    'ch.copy.n': ['複製過去 {n} 條', 'Copy {n}'],
    'ch.said.removed': ['已在「{name}」解除 {n} 條。', 'Unblocked {n} on "{name}".'],
    'ch.said.moved': ['已將 {n} 條搬移至「{name}」。', 'Moved {n} to "{name}".'],
    'ch.said.copied': [
      '已將 {n} 條複製至「{name}」。',
      'Copied {n} to "{name}".'
    ],

    // --- 規則分頁(相容舊分頁資料)---
    'pg.mine': ['我的規則', 'My rules'],
    'pg.add': ['+ 新增分頁', '+ New page'],
    'pg.rename': ['改名', 'Rename'],
    'pg.del': ['刪除分頁', 'Delete page'],
    'pg.restore': ['還原已關閉的 {n} 條', 'Restore {n} turned off'],
    'pg.badge.file': ['匯入', 'imported'],
    'pg.badge.url': ['訂閱', 'subscribed'],
    'pg.banner': [
      '目前只有 <b>{name}</b> 分頁生效,其他規則<b>暫停作用</b>。',
      'Only <b>{name}</b> is active right now; other rules are <b>paused</b>.'
    ],
    'pg.banner.external': [
      '新封鎖的頻道會存入「我的規則」。',
      'Newly blocked channels go to "My rules".'
    ],
    'pg.banner.external.tip': [
      '這是{kind}清單,新封鎖的頻道一律寫入「我的規則」;在此按解除會暫時關閉該項目,可隨時還原。',
      'This list came from {kind}. Newly blocked channels go to "My rules", and unblocking here simply turns entries off so they can be restored anytime.'
    ],
    'pg.banner.back': ['回到我的規則', 'Back to my rules'],
    'pg.said.switched.mine': [
      '已回到「我的規則」,全部規則恢復生效。',
      'Back on "My rules" — every rule is active again.'
    ],
    'pg.said.switched': [
      '已切換至「{name}」,目前僅此分頁生效。',
      'Switched to "{name}" — only this page is active now.'
    ],
    'pg.prompt.new': [
      '新分頁名稱:',
      'Name for the new page:'
    ],
    'pg.prompt.rename': ['輸入新名稱:', 'Rename this page to:'],
    'pg.said.added': [
      '已新增分頁「{name}」。',
      'Page "{name}" created.'
    ],
    'pg.said.renamed': ['已改名為「{name}」。', 'Renamed to "{name}".'],
    'pg.said.badname': [
      '名稱不可空白,且不可與現有分頁重複。',
      'The name cannot be blank or repeat an existing page.'
    ],
    'pg.confirm.del': [
      '確定刪除分頁「{name}」?(內含 {n} 條規則將一併移除)',
      'Delete page "{name}" and its {n} rules?'
    ],
    'pg.said.deleted': ['已刪除分頁「{name}」({n} 條規則)。', 'Deleted "{name}" ({n} rules).'],
    'pg.confirm.restore': [
      '還原在「{name}」關閉的 {n} 條規則?\n\n{list}',
      'Restore the {n} entries turned off in "{name}"?\n\n{list}'
    ],
    'pg.confirm.restore.more': ['\n・…等共 {n} 條', '\n· …{n} in total'],
    'pg.restore.bullet': ['・', '· '],
    'pg.said.restored': [
      '已還原 {n} 條規則。',
      'Restored {n} entries.'
    ],

    // --- 標題關鍵字 ---
    'kw.hint': [
      '標題含有這些字詞的影片會整筆移除。<b>一行一個字詞</b>,不分大小寫。',
      'Videos with matching words in the title are removed completely. <b>One word or phrase per line</b>, case-insensitive.'
    ],
    'kw.placeholder': ['劇透\n標題黨\n一行一個字詞', 'spoiler\nclickbait\none per line'],
    'kw.save': ['儲存關鍵字', 'Save keywords'],
    'kw.said.saved': ['已儲存 {n} 個關鍵字。', 'Saved {n} keywords.'],
    'kw.said.cleared': ['已清空所有關鍵字。', 'All keywords cleared.'],
    'kw.note': [
      '此處編輯的關鍵字屬於<b class="hl">「我的規則」</b>。',
      'Keywords edited here belong to <b class="hl">"My rules"</b>.'
    ],
    'kw.note.tip': [
      '切換到其他分頁時,這些關鍵字會暫停作用,切回「我的規則」即恢復。',
      'While viewing another page these keywords are paused until you switch back to "My rules".'
    ],
    'kw.card.title': ['關鍵字比對規則說明', 'How keyword matching works'],
    'kw.card.body': [
      '<p>✅ <b class="hl">只比對影片標題,不影響留言區。</b></p>'
      + '<p>✅ <b class="hl">英文自動辨識詞界:</b>封鎖 <code>ai</code> 不會誤殺 <code>main</code>;中文則直接比對包含。</p>'
      + '<p>✅ 僅套用於影片、Shorts 卡片與播放清單,不會誤擋搜尋結果的頻道名稱。</p>'
      + '<p>❌ 滑動播放中的 Shorts 因 YouTube 未提前提供標題,僅能依頻道黑名單過濾。</p>',
      '<p>✅ <b class="hl">Titles only — comments are never touched.</b></p>'
      + '<p>✅ <b class="hl">Smart word boundaries:</b> blocking <code>ai</code> will not catch <code>main</code>, while CJK scripts match substrings naturally.</p>'
      + '<p>✅ Applies to videos, Shorts cards and playlists without catching channel cards in search results.</p>'
      + '<p>❌ Shorts already playing in the feed carry no title in advance and are filtered by channel instead.</p>'
    ],

    // --- 使用說明 ---
    'guide.hint': [
      '裝好即可直接使用，以下是三個重點：',
      'Works right out of the box. Here are the three essentials:'
    ],
    'guide.1.title': ['① 怎麼封鎖與過濾', '① How to block and filter'],
    'guide.1.body': [
      '<p><b>封鎖頻道：</b>在 YouTube 影片或 Shorts 上按<b>滑鼠右鍵</b> → 點選 <b>「NullTube:封鎖這個頻道」</b>，該頻道的影片會立即消失。</p>'
      + '<p><b>解除封鎖：</b>前往<b>「頻道黑名單」</b>分頁即可搜尋或解除。</p>'
      + '<p><b>進階過濾：</b>可在<b>「過濾設定」</b>擋直播、設定觀看數門檻或新增標題關鍵字。</p>',
      '<p><b>Block a channel:</b> right-click any video or Short on YouTube and select <b>"NullTube: block this channel"</b>. Videos from that channel vanish immediately.</p>'
      + '<p><b>Unblock:</b> open the <b>"Blocked channels"</b> tab to search or remove entries anytime.</p>'
      + '<p><b>Optional filters:</b> hide live streams, set a minimum view threshold, or add title keywords under <b>"Filters"</b>.</p>'
    ],
    'guide.2.title': ['② 零殘留與重新整理', '② No leftovers and refreshing'],
    'guide.2.body': [
      '<p>NullTube 在 YouTube 繪製畫面之前直接從<b>資料層</b>剔除影片，不留空格或佔位符，且<b>完全離線、零對外連線</b>。</p>'
      + '<p><b>新增封鎖</b>會當場生效；但<b>放寬規則</b>（解除封鎖、關閉開關或刪除關鍵字）後，請<b>重新整理 YouTube 分頁</b>讓原本被過濾的影片重新載入。</p>',
      '<p>NullTube removes unwanted videos at the <b>data layer</b> before YouTube renders the page — leaving zero blank slots or placeholders, with <b>zero network connections</b>.</p>'
      + '<p><b>Blocking</b> takes effect on the spot. When you <b>loosen a rule</b> (unblock a channel, turn off a switch, or remove a keyword), <b>reload the YouTube tab</b> so previously filtered videos can load again.</p>'
    ],
    'guide.3.title': ['③ 問題排解與回報', '③ Troubleshooting and feedback'],
    'guide.3.body': [
      '<p>若遇到異常，請先<b>重新整理 YouTube 分頁</b>（或在擴充功能頁面重新載入 NullTube）。</p>'
      + '<p>若問題仍在，請點工具列的 NullTube 圖示 → 展開底部「詳細診斷」→ 按<b>「複製診斷報告」</b>（不含個人資料或觀看紀錄），並前往 <a href="{issues}" target="_blank" rel="noopener">GitHub Issues</a> 回報。</p>',
      '<p>If something looks off, <b>reload your YouTube tab</b> first (or reload NullTube on the extensions page).</p>'
      + '<p>Still not working? Click the NullTube toolbar icon, expand "Diagnostics" at the bottom, press <b>"Copy diagnostic report"</b> (stats only, no personal data or watch history), and open an issue on <a href="{issues}" target="_blank" rel="noopener">GitHub Issues</a>.</p>'
    ],

    // --- 右鍵選單與提示(service worker)---
    'action.title': ['NullTube', 'NullTube'],
    'menu.block': ['NullTube:封鎖這個頻道', 'NullTube: block this channel'],
    'menu.block.page': [
      'NullTube:封鎖這個頻道 → {name}',
      'NullTube: block this channel → {name}'
    ],
    'toast.blocked': ['已封鎖「{name}」', 'Blocked "{name}"'],
    'toast.blocked.page': [' → {name}', ' → {name}'],
    'toast.blocked.shorts': [
      '(目前播放中的這支不會自動跳過,往上滑即不再出現)',
      ' (the current Short is not skipped; swipe up and it will not return)'
    ],
    'toast.dup': ['此頻道已在「{name}」中', 'That channel is already in "{name}"'],
    'toast.dup.plain': ['此頻道已在黑名單中', 'That channel is already blocked'],
    'toast.unknown': ['無法辨識頻道,未執行封鎖', 'Could not identify that channel — nothing was blocked'],
    'toast.retry': ['請重新整理 YouTube 分頁後再試一次', 'Please reload the YouTube tab and try again'],
    'err.nobridge': [
      '攔截器未回應,請重新整理頁面',
      'The interceptor did not respond — please reload the tab'
    ],
    'err.nocard': [
      '找不到點選的影片,請直接在影片縮圖上按右鍵',
      'Could not find the clicked video — right-click directly on a thumbnail'
    ],
    'err.multi': [
      '這是合輯卡片(含多個頻道),無法判斷要封鎖哪個頻道',
      'This mix card contains multiple channels, so NullTube cannot tell which one to block'
    ],
    'err.notcard': [
      '此處不是影片卡片,請在影片縮圖或標題上按右鍵',
      'Not a video card — right-click on a video thumbnail or title'
    ],
    'err.noshorts': [
      '尚無此 Shorts 的頻道資訊,請上下滑動或重新整理後再試',
      'Channel info not loaded yet — swipe or reload the tab and try again'
    ],
    'err.novideo': [
      '尚無此影片的頻道資訊,請往下捲動或重新整理後再試',
      'Channel info not loaded yet — scroll down or reload the tab and try again'
    ],

    // --- 彈出視窗 ---
    'pop.loading': ['讀取中…', 'Loading…'],
    'pop.removed': ['本頁已過濾 <b>{n}</b> 部影片', '<b>{n}</b> filtered on this page'],
    'pop.by.channel': ['頻道黑名單', 'Channels'],
    'pop.by.keyword': ['標題關鍵字', 'Keywords'],
    'pop.by.live': ['直播與首播', 'Live'],
    'pop.by.views': ['觀看數不足', 'Low views'],
    'pop.kw.count': ['{n} 個字詞', '{n} words'],
    'pop.kw.none': ['尚未設定', 'None'],
    'pop.edit': ['編輯 ›', 'Edit ›'],
    'pop.empty': [
      '尚無過濾規則。<br>在 YouTube 影片縮圖上<b>按右鍵</b>即可封鎖頻道,或開啟上方開關。',
      'No active rules yet.<br><b>Right-click</b> any video thumbnail on YouTube to block a channel, or enable a filter above.'
    ],
    'pop.alarm.views': [
      '抓不到觀看數而放行 {n} / {seen} 支',
      '{n} of {seen} allowed through with no readable view count'
    ],
    'pop.alarm.title': [
      '抓不到標題而放行 {n} / {seen} 支',
      '{n} of {seen} allowed through with no readable title'
    ],
    'pop.alarm.skip': [
      '為避免誤殺而放行 {n} 支、找不到外殼 {o} 支',
      '{n} allowed through to avoid false positives, {o} without container'
    ],
    'pop.alarm.copy': [
      '請展開下方「詳細診斷」複製報告並至 GitHub Issues 回報',
      'Expand "Diagnostics" below, copy the report, and open a GitHub Issue'
    ],
    'pop.pages': ['目前分頁', 'Current page'],
    'pop.pgwarn': [
      '僅 <b>{name}</b> 分頁生效,其他規則暫停作用。',
      'Only <b>{name}</b> is active; other rules are paused.'
    ],
    'pop.pgwarn.here': ['新封鎖也會存入此頁。', 'Newly blocked channels go here too.'],
    'pop.pgwarn.mine': [
      '新封鎖的頻道會存入<b>「我的規則」</b>。',
      'Newly blocked channels go to <b>"My rules"</b>.'
    ],
    'pop.ch.count': ['最近封鎖({name} · {n})', 'Recently blocked ({name} · {n})'],
    'pop.ch.all': ['共 {n} 個頻道', '{n} total'],
    'pop.unblock': ['解除', 'Unblock'],
    'pop.manage': ['管理全部 ›', 'Manage ›'],
    'pop.recent': ['本頁最近擋掉的影片', 'Recently filtered on this page'],
    'pop.tag.live': ['直播', 'Live'],
    'pop.tag.keyword': ['關鍵字', 'Keyword'],
    'pop.notitle': ['(無標題)', '(no title)'],
    'pop.disabled': [
      'NullTube 已停用。開啟右上角開關即可恢復過濾。',
      'NullTube is off. Turn on the switch in the top-right corner to resume.'
    ],
    'pop.paused': [
      '本頁已暫停攔截。重新整理 YouTube 分頁即可恢復。',
      'Paused on this tab. Reload the YouTube tab to resume.'
    ],
    'pop.copy': ['📋 複製診斷報告', '📋 Copy diagnostic report'],
    'pop.copied': ['✓ 已複製診斷報告', '✓ Diagnostic report copied'],
    'pop.copyfail': ['複製失敗', 'Copy failed'],
    'pop.opts': ['⚙ 設定', '⚙ Settings'],
    'pop.guide': ['❓ 說明', '❓ Guide'],
    'msg.notab': ['找不到作用中分頁', 'No active tab'],
    'msg.notab.d': ['請在 YouTube 分頁點選此圖示。', 'Click this icon while viewing a YouTube tab.'],
    'msg.nohere': ['目前不在 YouTube 分頁', 'Not on a YouTube tab'],
    'msg.nohere.d': [
      '請切換至 YouTube 分頁；若已在 YouTube 上，請重新整理一次頁面。',
      'Switch to a YouTube tab — or reload the page if NullTube was just updated.'
    ],
    'msg.nobridge': ['攔截器尚未就緒', 'Interceptor not ready'],
    'msg.nobridge.d': ['請重新整理一次 YouTube 分頁。', 'Please reload the YouTube tab.'],

    // --- 詳細診斷 ---
    'diag.title': ['詳細診斷與報告', 'Diagnostics & report'],
    'diag.stats': ['攔截統計', 'Interception stats'],
    'diag.initial': ['初始資料', 'Initial data'],
    'diag.items': ['影片項目', 'Video items'],
    'diag.parseErrors': ['解析失敗', 'Parse failures'],
    'diag.parseMs': ['解析耗時', 'Parse time'],
    'diag.audit': ['規則稽核', 'Rule audit'],
    'diag.viewsUnknown': ['無觀看數放行', 'Allowed: no views'],
    'diag.titleUnknown': ['無標題放行', 'Allowed: no title'],
    'diag.skipped': ['防誤殺放行', 'Allowed: shared slot'],
    'diag.orphans': ['找不到外殼', 'No container'],
    'diag.perKeyword': ['各關鍵字命中數', 'Hits per keyword'],
    'diag.perKeyword.note': [
      '若單一關鍵字命中數異常偏高,可對照上方「本頁最近擋掉的影片」確認是否誤殺。',
      'If one keyword is unusually high, check "Recently filtered on this page" above for false positives.'
    ],
    'diag.health': [
      '欄位健康度(共 {n} 支影片,顯示缺失數)',
      'Field health ({n} videos; counts missing fields)'
    ],
    'diag.health.nonvideo': [
      '另有 {n} 張播放清單/合輯卡片不列入統計',
      '{n} playlist/mix cards excluded'
    ],
    'diag.health.empty': [
      '尚未攔截到影片,請在 YouTube 首頁捲動後再查看。',
      'Nothing intercepted yet — scroll the YouTube home page first.'
    ],
    'diag.miss': ['{f} 缺', '{f} missing'],
    'diag.miss.unknown': ['★ 無法辨識頻道', '★ Channel unknown'],
    'diag.live': ['直播中', 'Live now'],
    'diag.upcoming': ['即將直播/首播', 'Upcoming'],
    'diag.liveMissed': ['★ 疑似漏判直播', '★ Likely missed live'],
    'diag.kind.nonvideo': ['(+{n} 非影片)', '(+{n} non-video)'],
    'diag.compat': ['擴充功能相容性', 'Extension compatibility'],
    'diag.compat.wrapped': ['前置 fetch 包裝', 'fetch wrapped before us'],
    'diag.compat.taken': ['後續 fetch 接手', 'fetch wrapped after us'],
    'diag.compat.jsonparse': ['JSON.parse 已改寫', 'JSON.parse patched'],
    'diag.compat.responsejson': ['Response.json 已改寫', 'Response.json patched'],
    'diag.checking': ['檢查中', 'checking'],
    'ui.yes': ['是', 'yes'],
    'ui.no': ['否', 'no'],
    'diag.key.ok': ['正常', 'normal'],
    'diag.key.locked': ['被鎖定', 'locked'],
    'diag.key.taken': ['被接手', 'taken over'],
    'diag.note.wrapped': [
      'window.fetch 已被其他擴充功能包裝(正常現象,NullTube 會串接呼叫)',
      'window.fetch was already wrapped by another extension (normal — NullTube chains through it)'
    ],
    'diag.note.patched': [
      'JSON.parse 或 Response.prototype.json 已被改寫(廣告阻擋器常見行為)',
      'JSON.parse or Response.prototype.json is patched (common for ad blockers)'
    ],
    'diag.last': ['最近攔截批次:{src}({n} 支)', 'Last batch: {src} ({n} items)'],
    'diag.none': ['無', 'none'],
    'diag.nodata': ['尚未攔到資料', 'Nothing intercepted yet'],
    'diag.tag.blocked': ['已擋', 'blocked'],
    'diag.live.soon': ['即將開始', 'upcoming'],
    'diag.tag.noid': ['無ID', 'no ID'],
    'diag.no.channel': ['(無頻道名)', '(no channel name)'],
    'diag.no.channelid': ['(無頻道ID)', '(no channel ID)'],
    'diag.no.views': ['(無觀看數)', '(no view count)'],
    'diag.samples': ['結構樣本', 'Raw structure samples'],
    'diag.samples.note': [
      '有 {n} 種卡片缺少欄位,已自動保留結構樣本於診斷報告中。',
      '{n} card types had missing fields; raw samples are included in the diagnostic report.'
    ],
    'diag.samples.missing': ['缺:', 'missing: ']
  };

  // ---------------------------------------------------------------
  // API
  // ---------------------------------------------------------------

  function normLang(id) { return INDEX[id] != null ? id : DEFAULT; }

  function lang() { return cur; }

  function setLang(id) { cur = normLang(id); return cur; }

  function t(key, vars) {
    const pair = M[key];
    if (!pair) return '[' + key + ']';
    let s = pair[INDEX[cur]] || pair[0];
    if (vars) {
      for (const k in vars) {
        s = s.split('{' + k + '}').join(String(vars[k]));
      }
    }
    return s;
  }

  function apply(doc) {
    const d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d || !d.querySelectorAll) return;
    Array.prototype.forEach.call(d.querySelectorAll('[data-i18n]'), function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    Array.prototype.forEach.call(d.querySelectorAll('[data-i18n-html]'), function (el) {
      el.innerHTML = t(el.getAttribute('data-i18n-html'));
    });
    Array.prototype.forEach.call(d.querySelectorAll('[data-i18n-ph]'), function (el) {
      el.placeholder = t(el.getAttribute('data-i18n-ph'));
    });
  }

  const STORAGE_KEY = 'lang';

  root.NullTubeI18n = {
    LANGS: LANGS,
    DEFAULT: DEFAULT,
    STORAGE_KEY: STORAGE_KEY,
    MESSAGES: M,
    lang: lang,
    setLang: setLang,
    normLang: normLang,
    detectLang: detectLang,
    t: t,
    apply: apply
  };
})();
