// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// ★ 改一個設定,不可以把別的設定弄丟
//
// === 這支測試是因為找到一個真的 bug 才寫的(2026-08-30)===
//
// 原本每個改規則的函式都自己手寫「blockLive 要帶回去」,
// 但 `minViewCount` **從頭到尾沒有任何一個地方帶** ——
// 也就是說:**使用者右鍵封鎖一個頻道,就會把自己設好的觀看數門檻默默關掉。**
//
// 這種 bug 不會有任何錯誤訊息,使用者只會覺得「這功能好像時好時壞」。
// 修法是集中成 Rules.carrySettings() 一處。
// **以後每新增一個設定欄位,就到下面的 fullSettings() 與 kept() 各加一行。**

global.window = globalThis;
require(P('src/core/rules.js'));
const R = globalThis.NullTubeRules;

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

console.log('=== 改規則不可以弄丟其他設定 ===');

/** 使用者把每一個設定都打開的狀態 */
function fullSettings() {
  return {
    enabled: true,
    blockLive: true,
    minViewCount: 500,
    keywords: ['game', '原神'],
    channels: [
      { id: 'UCVXOYxfzfniFyOtk0f9gqRA', handle: '@a', name: 'A', addedAt: 1 },
      { id: null, handle: '@onlyhandle', name: '', addedAt: 2 }
    ]
  };
}

/** 一個規則物件是不是把所有設定都完整帶著 */
function kept(o) {
  return o.blockLive === true && o.minViewCount === 500
    && Array.isArray(o.keywords) && o.keywords.join(',') === 'game,原神';
}

// ① 右鍵封鎖新頻道 —— 這就是真的踩到的那條路
const afterAdd = R.addChannel(fullSettings(), { id: 'UCB6pnUkoQBlp1AFT38BK-mQ', name: '新封鎖的' });
check('★ 封鎖一個頻道之後,直播開關、觀看數門檻與標題關鍵字都還在',
  kept(afterAdd), '直播 ' + afterAdd.blockLive + ' / 門檻 ' + afterAdd.minViewCount
  + ' / 關鍵字 ' + JSON.stringify(afterAdd.keywords));
check('封鎖確實生效了', (afterAdd.channels || []).length === 3);

// ② 解除封鎖
const afterRemove = R.removeChannel(fullSettings(), 'UCVXOYxfzfniFyOtk0f9gqRA');
check('★ 解除封鎖之後,設定都還在', kept(afterRemove));
check('解除確實生效了', (afterRemove.channels || []).length === 1);

// ③ 自動補上 UC ID(滑 Shorts 時會一直發生)
const afterAlias = R.withAlias(fullSettings(), '@onlyhandle', 'UCQUSST9r0lPIpX05O6y_dwg');
check('★ 自動補完 UC ID 之後,設定都還在', kept(afterAlias));
check('UC ID 確實補上了',
  (afterAlias.channels || []).some(function (c) { return c.id === 'UCQUSST9r0lPIpX05O6y_dwg'; }));

// ④ set() 之後讀得回來
R.set(fullSettings());
check('讀進規則引擎後,觀看數門檻還在', R.viewThreshold() === 500);
check('讀進規則引擎後,直播開關還在', R.liveBlocked() === true);
check('讀進規則引擎後,標題關鍵字還在',
  R.keywordList().join(',') === 'game,原神', R.keywordList().join(','));

// ⑤ 沒寫的欄位一律當關閉(這是會影響很多內容的開關,預設必須保守)
R.set({ enabled: true, channels: [] });
check('★ 沒寫 blockLive 就當關閉', R.liveBlocked() === false);
check('★ 沒寫 minViewCount 就當沒開', R.viewThreshold() === null);
check('★ 沒寫 keywords 就當沒設', R.keywordList().length === 0);

// ⑥ 總開關關掉時,每個設定都要一起失效
R.set({ enabled: false, blockLive: true, minViewCount: 500, keywords: ['game'], channels: [] });
check('★ 總開關關掉時,所有設定一律視為關閉',
  R.liveBlocked() === false && R.viewThreshold() === null && R.keywordList().length === 0);
check('總開關關掉時,規則引擎完全不生效', R.active() === false);

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
