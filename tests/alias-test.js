// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// @handle ↔ UC ID 對照表
//
// === 這支測試守的是 2026-08-29 那個「封了卻沒效」的 bug ===
//
// 同一個頻道在不同卡片上只會給其中一種識別方式:
//   - Shorts 卡片(shortsLockupViewModel):只有 UC ID,沒有 @handle
//   - Shorts 播放器頁面(/shorts/xxx):DOM 上只有 @handle,沒有 UC ID
//
// 於是使用者在 Shorts 播放器封鎖一個頻道 → 規則只存得到 @handle
// → 之後所有 Shorts 卡片只給 UC ID → 兩邊永遠對不起來,封了等於沒封。
// 使用者實際遇到的就是「封了三個垃圾頻道,整晚照樣一直看到」。
//
// 修法是從「同時給出兩種識別方式」的卡片學到對應關係,
// 並把 UC ID 補回規則裡(永久有效,不必每次重學)。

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

const SPAM_ID = 'UCspamspamspamspamspam12';   // UC + 22 字元
const SPAM_HANDLE = '@nuntius6552';
const OTHER_ID = 'UCotherotherotherother12';

/** Shorts 卡片:只有 UC ID,沒有 @handle(實測 18/18 都是這樣) */
const shortsCard = { channelId: SPAM_ID, channelName: '' };
/** Shorts 播放器上封鎖時拿到的:只有 @handle */
const handleOnlyRule = { handle: SPAM_HANDLE, name: SPAM_HANDLE };

// ---------------------------------------------------------------
console.log('=== 這就是使用者遇到的狀況 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, channels: [handleOnlyRule] });
check('規則存進去了', Rules.count() === 1);
check('★ 還沒學到對照之前,Shorts 卡片擋不掉(這就是那個 bug)',
  !Rules.match(shortsCard));

// ---------------------------------------------------------------
console.log('');
console.log('=== 學到對照之後就擋得掉 ===');
// ---------------------------------------------------------------

// 一般影片卡片經常同時給出兩種識別方式 —— 這是對照表的來源
const bothCard = { channelId: SPAM_ID, channelHandle: SPAM_HANDLE, channelName: '垃圾頻道' };
const up = Rules.learnAlias(bothCard);

check('學到對照時會回報「這條規則該補 UC ID 了」',
  up && up.id === SPAM_ID && up.handle === SPAM_HANDLE, JSON.stringify(up));
check('★ 補上之後,只有 UC ID 的 Shorts 卡片就擋得掉了',
  (Rules.match(shortsCard) || {}).reason === 'channel');
check('同一組對照不會重複回報(避免一直寫 storage)',
  Rules.learnAlias(bothCard) === null);
check('對照表數量查得到', Rules.aliasCount() >= 1);

// 反方向也要成立:規則只有 UC ID,卡片只給 @handle
Rules.set({ enabled: true, channels: [{ id: SPAM_ID, name: '垃圾頻道' }] });
check('反方向:規則只有 UC ID,卡片只給 @handle 也擋得掉',
  !!Rules.match({ channelHandle: SPAM_HANDLE }));

// ---------------------------------------------------------------
console.log('');
console.log('=== 不可以擴大打擊範圍 ===');
// ---------------------------------------------------------------

Rules.set({ enabled: true, channels: [handleOnlyRule] });
check('沒關係的頻道不會被波及', !Rules.match({ channelId: OTHER_ID }));
check('沒關係的 handle 不會被波及', !Rules.match({ channelHandle: '@someoneelse' }));
check('兩種識別方式都沒有的卡片一律放行', !Rules.match({ channelName: '只有名字' }));

// ★ 欄位健康度統計看的是「卡片原本有沒有給」,
//   比對時在 item 上把欄位填進去會讓那份數字說謊
const probe = { channelId: SPAM_ID };
Rules.match(probe);
check('★ match() 不可以修改傳進來的卡片(健康度統計要誠實)',
  probe.channelHandle === undefined, JSON.stringify(probe));

// ---------------------------------------------------------------
console.log('');
console.log('=== learnAlias 的防禦 ===');
// ---------------------------------------------------------------

check('只有一種識別方式時學不到東西', Rules.learnAlias({ channelId: OTHER_ID }) === null);
check('格式錯的 UC ID 不收',
  Rules.learnAlias({ channelId: 'UC太短', channelHandle: '@x' }) === null);
check('空的輸入不會爆炸', Rules.learnAlias(null) === null && Rules.learnAlias({}) === null);

// 規則本來就有 UC ID 的話,不需要補,也就不該回報
Rules.set({ enabled: true, channels: [{ id: OTHER_ID, handle: '@other', name: '' }] });
check('規則已經有 UC ID 就不必補',
  Rules.learnAlias({ channelId: OTHER_ID, channelHandle: '@other' }) === null);

// ---------------------------------------------------------------
console.log('');
console.log('=== 端到端:靠對照表擋掉 Shorts,而且零殘留 ===');
// ---------------------------------------------------------------

/** Shorts 卡片(只有 UC ID,沒有 handle —— 跟實測結構一致) */
function shortsLockup(videoId, channelId) {
  return { richItemRenderer: { content: { shortsLockupViewModel: {
    entityId: 'shorts-shelf-item-' + videoId,
    onTap: { innertubeCommand: { reelWatchEndpoint: {
      videoId: videoId,
      // 頻道 ID 只藏在這串 base64 裡(見 extract.js 的 ucFromBase64)
      params: Buffer.from('' + channelId, 'binary').toString('base64')
    } } },
    overlayMetadata: { primaryText: { content: '垃圾影片 ' + videoId },
      secondaryText: { content: '1.2萬次觀看' } }
  } } } };
}

// 規則只有 @handle —— 跟使用者當下的狀態一模一樣
Rules.set({ enabled: true, channels: [handleOnlyRule] });

const before = { contents: { richGridRenderer: { contents: [
  shortsLockup('aaaaaaaaaaa', SPAM_ID), shortsLockup('bbbbbbbbbbb', OTHER_ID)
] } } };
const r0 = Core.filterOut(before, function (item) { return !!Rules.match(item); });
check('確認測試資料裡的 Shorts 真的只有 UC ID、沒有 handle',
  r0.items.length === 2 && r0.items[0].channelId === SPAM_ID && !r0.items[0].channelHandle,
  JSON.stringify({ id: r0.items[0].channelId, h: r0.items[0].channelHandle }));

// 學到對照(模擬使用者捲到一張同時有兩種識別方式的一般卡片)
Rules.learnAlias(bothCard);

const after = { contents: { richGridRenderer: { contents: [
  shortsLockup('aaaaaaaaaaa', SPAM_ID), shortsLockup('bbbbbbbbbbb', OTHER_ID)
] } } };
const r1 = Core.filterOut(after, function (item) { return !!Rules.match(item); });
const left = after.contents.richGridRenderer.contents;

check('★ 只有 @handle 的規則,現在擋得掉只有 UC ID 的 Shorts', r1.removed.length === 1,
  '移除 ' + r1.removed.length + ' 支');
check('沒被封鎖的那支留著', left.length === 1);
check('陣列沒有留下 undefined 的洞', left.every(function (x) { return x && x.richItemRenderer; }));
check('沒有為避免誤殺而放行', r1.skippedShared === 0);
check('沒有找不到外殼的項目', r1.orphans === 0);

// ---------------------------------------------------------------
console.log('');
console.log('=== 合併重複的規則 ===');
// ---------------------------------------------------------------
//
// 2026-08-29 使用者的規則清單裡真的出現了這個:
//   • @nuntius6552 | UC ID:UC87uf... | @handle:@nuntius6552
//   • (無名稱)     | UC ID:UC87uf... | @handle:無          ← 同一個頻道
// 先在 Shorts 播放器封鎖(只存到 handle)、後來又在別處封鎖(只存到 UC ID),
// 當下兩條認不出是同一個頻道。對照表把 UC ID 補進第一條之後,重複就浮現了。

// 順序很重要:一條只有 handle、一條只有 UC ID 時,**兩條沒有任何共同欄位**,
// 光看規則本身根本分不出是不是同一個頻道 —— 這時候合併就是亂猜。
// 所以一定要先靠對照表把 UC ID 補上,再合併(withAlias 就是這個順序)。
{
  const merged = Rules.mergeChannels([
    { id: null, handle: SPAM_HANDLE, name: SPAM_HANDLE, addedAt: 100 },
    { id: SPAM_ID, handle: null, name: '', addedAt: 200 }
  ]);
  check('★ 還沒補 UC ID 之前不可以亂合併(兩條沒有共同欄位)',
    merged.length === 2, '剩 ' + merged.length + ' 條');
}

{
  const merged = Rules.mergeChannels([
    { id: SPAM_ID, handle: SPAM_HANDLE, name: '垃圾頻道', addedAt: 100 },
    { id: SPAM_ID, handle: null, name: '', addedAt: 200 }
  ]);
  check('UC ID 相同的兩條要合併成一條', merged.length === 1, '剩 ' + merged.length + ' 條');
}

{
  const merged = Rules.mergeChannels([
    { id: SPAM_ID, handle: null, name: '', addedAt: 200 },
    { id: SPAM_ID, handle: SPAM_HANDLE, name: '垃圾頻道', addedAt: 100 }
  ]);
  check('合併後兩種識別方式都要留著',
    merged[0].id === SPAM_ID && merged[0].handle === SPAM_HANDLE, JSON.stringify(merged[0]));
  check('合併後名稱取有值的那個', merged[0].name === '垃圾頻道');
  check('合併後加入時間取較早的(第一次封鎖的時間)', merged[0].addedAt === 100,
    '拿到 ' + merged[0].addedAt);
}

{
  const merged = Rules.mergeChannels([
    { id: SPAM_ID, handle: null, name: '', addedAt: 0 },
    { id: OTHER_ID, handle: '@other', name: '', addedAt: 0 }
  ]);
  check('不同頻道不可以被合在一起', merged.length === 2, '剩 ' + merged.length + ' 條');
}

// withAlias:補完 UC ID + 合併,一次做完(這是實際寫回 storage 的那份)
{
  const next = Rules.withAlias({
    enabled: true, blockLive: true,
    channels: [
      { id: null, handle: SPAM_HANDLE, name: SPAM_HANDLE, addedAt: 100 },
      { id: SPAM_ID, handle: null, name: '', addedAt: 200 },
      { id: OTHER_ID, handle: null, name: '別人', addedAt: 300 }
    ]
  }, SPAM_HANDLE, SPAM_ID);

  check('withAlias:補完 UC ID 之後重複的兩條併成一條',
    next.channels.length === 2, '剩 ' + next.channels.length + ' 條');
  check('withAlias:併起來的那條兩種識別方式都在',
    next.channels[0].id === SPAM_ID && next.channels[0].handle === SPAM_HANDLE);
  check('withAlias:沒關係的規則原封不動', next.channels[1].id === OTHER_ID);
  check('withAlias:blockLive 要保留(少帶一個欄位就等於偷偷關掉開關)',
    next.blockLive === true);
}

// 規則存進來的時候就要合併,執行期的清單才乾淨
{
  Rules.set({ enabled: true, channels: [
    { id: SPAM_ID, handle: null, name: '' },
    { id: SPAM_ID, handle: SPAM_HANDLE, name: '垃圾頻道' }
  ] });
  check('set() 也會合併重複', Rules.count() === 1, '剩 ' + Rules.count() + ' 條');
  check('合併後照樣擋得到', !!Rules.match({ channelId: SPAM_ID }));
}

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
