// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// 規則分頁(2026-08-30 決議)—— 資料層
//
// === 這支測試在守什麼 ===
//
// ① **舊資料 = 新格式。** 沒有 pages 欄位的舊規則,行為必須跟以前一模一樣。
//    這是這次改動唯一的驗收標準:「打開來跟現在完全沒兩樣」。
//
// ② **get() 不可以回傳攤平後的結果。** 呼叫端(攔截器補 UC ID、設定頁存檔)
//    會拿 get() 的東西改一改寫回 chrome.storage。如果它回的是攤平後的規則,
//    訂閱清單裡別人的 500 個頻道就會被寫進使用者自己的規則裡,而且再也分不出來
//    —— 退訂、更新全部失效,這是不可逆的污染。
//
// ③ **每一個改規則的函式都要把 pages 帶回去。** 少帶一次,使用者按一下開關
//    就會把整份訂閱清單默默弄不見 —— 跟 2026-08-30 那個 minViewCount /
//    channels 沉默 bug 完全同一個形狀,那個 bug 已經發生過兩次了。
//
// ④ **攤平語意**:停在第一頁 = 自己的 + 所有分頁疊加;切到第 N 頁 = 只有那頁。
//
// ⑤ **同一頁裡照樣要去重**(跨分頁不用)。不然「一筆只有 @handle、
//    一筆只有 UC ID,解除封鎖要按兩次」那個修好的 bug 會回來。

global.window = globalThis;
require(P('src/core/rules.js'));
const R = globalThis.NullTubeRules;

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

const A = 'UCVXOYxfzfniFyOtk0f9gqRA';   // 使用者自己封的
const B = 'UCB6pnUkoQBlp1AFT38BK-mQ';   // 訂閱清單裡的
const C = 'UCQUSST9r0lPIpX05O6y_dwg';   // 另一份清單裡的
const D = 'UCsBjURrPoezykLs9EqgamOA';   // 兩邊都有的(歸屬要算誰的)

/** 舊格式:完全沒有 pages 這回事 */
function legacy() {
  return {
    enabled: true, blockLive: true, minViewCount: 500,
    keywords: ['game'],
    channels: [{ id: A, handle: '@a', name: 'A', addedAt: 1 }]
  };
}

/** 新格式:自己一頁 + 兩份訂閱 */
function withPages() {
  return Object.assign(legacy(), {
    pages: [
      {
        name: '內容農場清單',
        source: 'https://example.invalid/farm.json',
        updatedAt: 123,
        keywords: ['農場'],
        channels: [
          { id: B, handle: null, name: 'B', addedAt: 10 },
          { id: D, handle: null, name: 'D(清單版)', addedAt: 11 }
        ],
        removed: []
      },
      {
        name: '賽車',
        source: null, updatedAt: 0,
        keywords: [],
        channels: [{ id: C, handle: '@c', name: 'C', addedAt: 20 }],
        removed: []
      }
    ],
    activePage: 0
  });
}

// ---------------------------------------------------------------
console.log('=== ① 舊資料就是新格式,行為完全不變 ===');
// ---------------------------------------------------------------

{
  R.set(legacy());
  check('舊規則載入後黑名單 1 條', R.count() === 1, '實得 ' + R.count());
  check('舊規則的直播開關還在', R.liveBlocked() === true);
  check('舊規則的觀看數門檻還在', R.viewThreshold() === 500);
  check('舊規則的關鍵字還在', R.keywordList().join(',') === 'game');
  check('★ 沒有 pages 時自動補成空陣列', Array.isArray(R.get().pages) && R.get().pages.length === 0);
  check('★ 沒有 activePage 時停在第一頁', R.activePage() === 0);
  check('舊規則照樣擋得到', R.match({ itemType: 'video', channelId: A, title: 'x' }) != null);
  check('沒被封的照樣放行', R.match({ itemType: 'video', channelId: B, title: 'x' }) == null);
}

// ---------------------------------------------------------------
console.log('\n=== ② get() 回儲存格式,effective() 才是攤平後的 ===');
// ---------------------------------------------------------------

{
  R.set(withPages());
  const st = R.get();
  check('★ get() 只有你自己的 1 條,不含訂閱來的',
    st.channels.length === 1 && st.channels[0].id === A,
    'get() 有 ' + st.channels.length + ' 條');
  check('★ get() 帶著兩個分頁', (st.pages || []).length === 2);
  check('get() 的關鍵字只有你自己的', st.keywords.join(',') === 'game');
  check('effective() 才是攤平後的 4 條', R.effective().channels.length === 4,
    '實得 ' + R.effective().channels.length);

  // 這是最要命的一條:把 get() 的東西原樣寫回去,不可以長出東西來
  R.set(st);
  check('★ 讀出來原樣存回去,自己的規則仍然只有 1 條', R.get().channels.length === 1);
  check('★ 讀出來原樣存回去,分頁沒有被吃掉', R.get().pages.length === 2);
}

// ---------------------------------------------------------------
console.log('\n=== ③ 攤平語意:第一頁疊加、第 N 頁只有自己 ===');
// ---------------------------------------------------------------

{
  R.set(withPages());
  check('停在第一頁:自己的 + 兩份清單都生效',
    R.match({ itemType: 'video', channelId: A, title: 'x' }) != null
    && R.match({ itemType: 'video', channelId: B, title: 'x' }) != null
    && R.match({ itemType: 'video', channelId: C, title: 'x' }) != null);
  check('停在第一頁:關鍵字也疊加(game + 農場)',
    R.keywordList().length === 2, R.keywordList().join(','));

  const p2 = R.setActivePage(R.get(), 2);      // 切到「賽車」
  R.set(p2);
  check('★ 切到第 2 頁:只有那頁的 C 被擋',
    R.match({ itemType: 'video', channelId: C, title: 'x' }) != null);
  check('★ 切到第 2 頁:自己封的 A 暫時不作用',
    R.match({ itemType: 'video', channelId: A, title: 'x' }) == null);
  check('★ 切到第 2 頁:另一份清單的 B 暫時不作用',
    R.match({ itemType: 'video', channelId: B, title: 'x' }) == null);
  check('★ 切分頁不會動到你自己的規則',
    R.get().channels.length === 1 && R.get().channels[0].id === A);
  check('★ 直播開關與門檻是偏好,不分頁,切到哪頁都還在',
    R.liveBlocked() === true && R.viewThreshold() === 500);

  R.set(R.setActivePage(R.get(), 99));
  check('分頁編號超出範圍就回到第一頁', R.activePage() === 0);
}

// ---------------------------------------------------------------
console.log('\n=== ④ 歸屬(from):出事時罪名要指向清單作者 ===');
// ---------------------------------------------------------------

{
  R.set(withPages());
  const flat = R.effective().channels;
  const by = {};
  flat.forEach(function (c) { by[c.id] = c.from; });
  check('自己封的 from 是 null', by[A] === null, String(by[A]));
  check('★ 訂閱來的 from 是清單名稱', by[B] === '內容農場清單', String(by[B]));
  check('另一份清單的 from 也對', by[C] === '賽車', String(by[C]));

  // 同一個頻道你自己也封過 → 歸屬算你的,不可以錯怪清單作者
  const both = withPages();
  both.channels.push({ id: D, handle: null, name: 'D(我封的)', addedAt: 2 });
  R.set(both);
  const dd = R.effective().channels.filter(function (c) { return c.id === D; });
  check('★ 兩邊都有的頻道只出現一次', dd.length === 1, '出現 ' + dd.length + ' 次');
  check('★ 兩邊都有時歸屬算你自己的', dd[0] && dd[0].from === null, String(dd[0] && dd[0].from));
}

// ---------------------------------------------------------------
console.log('\n=== ⑤ removed:你在訂閱頁按過的解除,更新後不可以復活 ===');
// ---------------------------------------------------------------

{
  const st = withPages();
  st.pages[0].removed = [B];               // 你覺得 B 是誤殺,在那一頁解除了
  R.set(st);
  check('★ 解除過的 B 不再被擋', R.match({ itemType: 'video', channelId: B, title: 'x' }) == null);
  check('同一頁其他條照樣擋', R.match({ itemType: 'video', channelId: D, title: 'x' }) != null);

  // 模擬「作者更新了清單,整份取代那一頁」—— removed 必須留著
  const after = R.get();
  after.pages[0].channels = [
    { id: B, handle: null, name: 'B', addedAt: 99 },
    { id: D, handle: null, name: 'D', addedAt: 99 }
  ];
  R.set(after);
  check('★ 整份取代之後,你刪掉的 B 仍然沒有復活',
    R.match({ itemType: 'video', channelId: B, title: 'x' }) == null);

  // handle 形式的 key 也要吃得下(大小寫、有沒有 @ 都要一樣)
  const h = withPages();
  h.pages[1].removed = ['C'.toLowerCase() === 'c' ? '@C' : '@c'];
  R.set(h);
  check('★ removed 用 @handle 也有效(大小寫不拘)',
    R.match({ itemType: 'video', channelId: C, channelHandle: '@c', title: 'x' }) == null);
}

// ---------------------------------------------------------------
console.log('\n=== ⑥ 每個改規則的函式都要把分頁帶回去(沉默 bug 防線)===');
// ---------------------------------------------------------------

{
  const base = withPages();

  const afterToggle = R.carrySettings(base, { blockLive: false });
  check('★ 只改直播開關,分頁不可以消失', (afterToggle.pages || []).length === 2,
    '剩 ' + (afterToggle.pages || []).length + ' 頁');
  check('只改直播開關,自己的黑名單也還在', (afterToggle.channels || []).length === 1);

  const afterAdd = R.addChannel(base, { id: C, handle: null, name: 'C' });
  check('★ 右鍵封鎖一個頻道,分頁不可以消失', (afterAdd.pages || []).length === 2);

  const afterDel = R.removeChannels(base, [A]);
  check('★ 批次解除封鎖,分頁不可以消失', (afterDel.pages || []).length === 2);

  const afterAlias = R.withAlias(base, '@a', A);
  check('★ 攔截器補 UC ID,分頁不可以消失', (afterAlias.pages || []).length === 2);
}

// ---------------------------------------------------------------
console.log('\n=== ⑧ 分頁一樣是外部輸入,壞掉的要丟掉 ===');
// ---------------------------------------------------------------

{
  const dirty = Object.assign(legacy(), {
    pages: [
      { name: '', channels: [] },                                   // 沒名字 → 整頁丟掉
      null,                                                          // 不是物件 → 丟掉
      { name: '好的', channels: [{ id: 'not-a-uc-id' }, { id: B }] }, // 壞的那條丟掉
      { name: '好的', channels: [{ id: C }] }                        // 名字重複 → 丟掉
    ]
  });
  R.set(dirty);
  const pages = R.get().pages;
  check('★ 沒名字/形狀壞掉/名字重複的分頁都丟掉', pages.length === 1, '剩 ' + pages.length + ' 頁');
  check('★ 分頁裡壞掉的那條規則丟掉,好的留著',
    pages[0].channels.length === 1 && pages[0].channels[0].id === B);
  check('壞掉的分頁不會擋錯東西', R.match({ itemType: 'video', channelId: C, title: 'x' }) == null);

  // ⑤ 同一頁裡照樣要去重(這是修過的真 bug,不可以放回來)
  const dup = Object.assign(legacy(), {
    pages: [{
      name: '重複',
      channels: [
        { id: null, handle: '@same', name: '', addedAt: 5 },
        { id: B, handle: '@same', name: 'B', addedAt: 9 }
      ]
    }]
  });
  R.set(dup);
  check('★ 同一頁裡的同一個頻道要併成一筆(解除封鎖不可以要按兩次)',
    R.get().pages[0].channels.length === 1, '剩 ' + R.get().pages[0].channels.length + ' 條');
  check('併起來之後兩種識別方式都在',
    R.get().pages[0].channels[0].id === B && R.get().pages[0].channels[0].handle === '@same');
}

// ---------------------------------------------------------------
console.log('\n=== ⑨ 熱路徑不碰分頁(效能不受影響)===');
// ---------------------------------------------------------------

{
  // 攤平只在 set() 發生一次;match() 看到的永遠是扁平的 Set。
  // 這裡用「一頁 2000 條」壓一下,確認比對時間不會因為分頁而變慢。
  const many = { name: '大清單', channels: [] };
  for (let i = 0; i < 2000; i++) {
    many.channels.push({ id: null, handle: '@bulk' + i, name: '', addedAt: 0 });
  }
  R.set(Object.assign(legacy(), { pages: [many] }));
  const t0 = Date.now();
  for (let i = 0; i < 20000; i++) {
    R.match({ itemType: 'video', channelId: A, channelHandle: null, title: 'x' });
  }
  const ms = Date.now() - t0;
  check('★ 2000 條分頁規則下,2 萬次比對仍在 500ms 內', ms < 500, ms + 'ms');
  check('大清單照樣擋得到', R.match({ itemType: 'video', channelHandle: '@bulk1999', title: 'x' }) != null);
}

// ---------------------------------------------------------------
console.log('\n=== ⑩ 分頁的增刪改(設定頁要用的)===');
// ---------------------------------------------------------------

{
  const one = R.addPage(legacy(), '賽車');
  check('新增分頁', one && one.pages.length === 1 && one.pages[0].name === '賽車');
  check('★ 新增分頁不會動到你自己的規則', one.channels.length === 1 && one.channels[0].id === A);
  check('名字空白 → 回 null(介面要顯示錯誤,不可以默默吃掉)', R.addPage(legacy(), '  ') === null);
  check('★ 名字重複 → 回 null', R.addPage(one, '賽車') === null);

  const named = R.renamePage(one, 1, '賽車與重機');
  check('改名', named.pages[0].name === '賽車與重機');
  check('★ 第一頁不能改名(那是你自己的規則,不是一個分類)', R.renamePage(one, 0, 'x') === null);
  check('改成跟別頁重複的名字 → 回 null',
    R.renamePage(R.addPage(one, '另一頁'), 2, '賽車') === null);

  // 刪除分頁時,activePage 要跟著修正,不能卡在不存在的頁
  const two = R.addPage(R.addPage(legacy(), 'P1'), 'P2');
  const onP2 = R.setActivePage(two, 2);
  check('切到第 2 頁', onP2.activePage === 2);
  check('★ 刪掉正停著的那一頁 → 回到第一頁', R.deletePage(onP2, 2).activePage === 0);
  check('★ 刪掉前面的分頁 → 目前頁碼往前移一格', R.deletePage(onP2, 1).activePage === 1);
  check('第一頁不能刪', R.deletePage(two, 0) === null);
}

// ---------------------------------------------------------------
console.log('\n=== ⑪ 搬移規則(讓使用者把 33 條分類出去)===');
// ---------------------------------------------------------------

{
  let st = R.addPage(legacy(), '賽車');
  st.channels.push({ id: B, handle: null, name: 'B', addedAt: 2 });
  st = R.moveChannels(st, [B], 0, 1);
  check('搬走之後,第一頁少一條', st.channels.length === 1 && st.channels[0].id === A);
  check('搬走之後,目標頁多一條', st.pages[0].channels.length === 1 && st.pages[0].channels[0].id === B);

  R.set(st);
  check('★ 搬移不影響過濾結果(停在第一頁時照樣兩條都擋)',
    R.match({ itemType: 'video', channelId: A, title: 'x' }) != null
    && R.match({ itemType: 'video', channelId: B, title: 'x' }) != null);

  const back = R.moveChannels(st, [B], 1, 0);
  check('搬得回來', back.channels.length === 2 && back.pages[0].channels.length === 0);
  check('搬到同一頁 = 什麼都不做', R.moveChannels(st, [B], 1, 1).pages[0].channels.length === 1);
}

// ---------------------------------------------------------------
console.log('\n=== ⑫ 訂閱來的分頁:內容不改,只記 removed ===');
// ---------------------------------------------------------------

{
  const sub = R.addPage(legacy(), '別人的清單', {
    source: 'https://example.invalid/x.json',
    channels: [{ id: B, handle: null, name: 'B', addedAt: 1 },
      { id: C, handle: null, name: 'C', addedAt: 2 }]
  });
  check('訂閱分頁認得出來', R.isSubscribed(sub, 1) === true);
  check('自己的分頁不算訂閱', R.isSubscribed(R.addPage(legacy(), '我的'), 1) === false);

  const afterDel = R.removeChannelsAt(sub, [B], 1);
  check('★ 訂閱分頁的內容不可以被刪掉(對方還會更新)',
    afterDel.pages[0].channels.length === 2, '剩 ' + afterDel.pages[0].channels.length + ' 條');
  check('★ 改成記進 removed', (afterDel.pages[0].removed || []).indexOf(B) >= 0);
  R.set(afterDel);
  check('記進 removed 之後就不再擋它了',
    R.match({ itemType: 'video', channelId: B, title: 'x' }) == null);
  check('同一頁其他條照樣擋', R.match({ itemType: 'video', channelId: C, title: 'x' }) != null);

  // 從訂閱頁「搬」出去,實際上是複製
  const copied = R.moveChannels(sub, [C], 1, 0);
  check('★ 從訂閱頁搬出去 = 複製一份到自己的頁', copied.channels.length === 2);
  check('★ 訂閱頁的內容還是原封不動', copied.pages[0].channels.length === 2);
  check('★ 但那一條在訂閱頁被關掉了(不然會擋兩次、也退不掉)',
    (copied.pages[0].removed || []).indexOf(C) >= 0);

  // 自己的分頁就是真的刪掉
  let mine = R.addPage(legacy(), '我的分類');
  mine = R.moveChannels((function () {
    const m = JSON.parse(JSON.stringify(mine));
    m.channels.push({ id: B, handle: null, name: 'B', addedAt: 2 });
    return m;
  })(), [B], 0, 1);
  const delMine = R.removeChannelsAt(mine, [B], 1);
  check('自己的分頁 → 真的刪掉', delMine.pages[0].channels.length === 0);
  check('自己的分頁不需要記 removed', (delMine.pages[0].removed || []).length === 0);
}

// ---------------------------------------------------------------
console.log('\n=== ⑬ 步驟 B:停在哪一頁,就封鎖進哪一頁 ===');
// ---------------------------------------------------------------

{
  const two = R.addPage(R.addPage(legacy(), '賽車'), '內容農場');

  check('停在第一頁時,封鎖進第一頁', R.addChannelPage(two, undefined) === 0);
  const onP1 = R.setActivePage(two, 1);
  check('★ 停在「賽車」時,封鎖要進賽車頁', R.addChannelPage(onP1, undefined) === 1);

  const added = R.addChannel(onP1, { id: B, handle: null, name: 'B' });
  check('★ 真的加進賽車頁', added.pages[0].channels.length === 1 && added.pages[0].channels[0].id === B);
  check('★ 沒有加進你自己的規則', added.channels.length === 1 && added.channels[0].id === A);
  check('其他分頁沒被動到', added.pages[1].channels.length === 0);
  check('開關與門檻照樣帶回去', added.blockLive === true && added.minViewCount === 500);

  // 同一頁加兩次要合併,不可以變兩條
  const twice = R.addChannel(added, { id: B, handle: '@b', name: 'B 新名字' }, 1);
  check('★ 同一頁重複加入會合併成一條', twice.pages[0].channels.length === 1);
  check('合併時補上缺的識別方式', twice.pages[0].channels[0].handle === '@b');

  // 訂閱來的分頁不能寫進去,要落到「我的規則」
  const sub = R.setActivePage(
    R.addPage(legacy(), '別人的清單', { source: 'https://example.invalid/x.json' }), 1);
  check('★ 停在訂閱分頁時,封鎖要落到「我的規則」', R.addChannelPage(sub, undefined) === 0);
  const toMine = R.addChannel(sub, { id: C, handle: null, name: 'C' });
  check('★ 真的進了我的規則,沒有污染別人的清單',
    toMine.channels.length === 2 && toMine.pages[0].channels.length === 0);
}

// ---------------------------------------------------------------
console.log('\n=== ⑭ 步驟 B:match() 要說得出「是誰擋的」===');
// ---------------------------------------------------------------

{
  R.set(withPages());
  const mine = R.match({ itemType: 'video', channelId: A, title: 'x' });
  const theirs = R.match({ itemType: 'video', channelId: B, title: 'x' });
  check('自己封的:from 是 null', mine && mine.from === null, String(mine && mine.from));
  check('★ 訂閱來的:from 是清單名稱', theirs && theirs.from === '內容農場清單',
    String(theirs && theirs.from));

  // 用 @handle 命中的也要有來源
  const byHandle = R.match({ itemType: 'video', channelHandle: '@c', title: 'x' });
  check('★ 用 @handle 命中時也說得出來源', byHandle && byHandle.from === '賽車',
    String(byHandle && byHandle.from));

  // 關鍵字/直播/門檻擋掉的沒有來源,不可以亂標
  R.set(Object.assign(legacy(), { keywords: ['game'] }));
  const kw = R.match({ itemType: 'video', channelId: 'UCzzzzzzzzzzzzzzzzzzzzzz', title: 'game 遊戲' });
  check('關鍵字擋掉的不帶來源', kw && kw.reason === 'keyword' && !kw.from);
}

// ---------------------------------------------------------------
console.log('\n=== ⑮ rules.js 在「沒有 window」的環境也要載得起來 ===');
// ---------------------------------------------------------------

{
  // background service worker 沒有 window,只有 self。
  // 這裡寫死 window 的話,service worker 一載入就整個掛掉,
  // 而症狀是「右鍵封鎖完全沒反應」—— 沒有錯誤訊息、使用者也開不了 DevTools。
  const vm = require('vm');
  const fs = require('fs');
  const box = { console: console };
  box.self = box;
  box.globalThis = box;
  vm.createContext(box);
  let err = null;
  try {
    vm.runInContext(fs.readFileSync(P('src/core/rules.js'), 'utf8'), box);
  } catch (e) { err = e; }
  check('★ 沒有 window 也不拋錯(service worker 就是這個環境)', err === null, err && err.message);
  check('★ 掛在 self 上,service worker 用得到', !!box.self.NullTubeRules);
  check('service worker 需要的函式都在',
    !!(box.self.NullTubeRules
      && box.self.NullTubeRules.addChannel
      && box.self.NullTubeRules.addChannelPage
      && box.self.NullTubeRules.pageChannels));
}

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
