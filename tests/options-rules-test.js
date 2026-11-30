// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// Phase 6 —— 設定頁會用到的規則操作
//
// === 這支測試在守什麼 ===
//
// 設定頁是**第一個**會這樣呼叫的地方:
//     Rules.carrySettings(rules, { blockLive: true })
// 也就是「我只想改這一個欄位,其他什麼都別動」。
//
// 在此之前,每個呼叫端都一定會在 extra 裡傳 channels,所以 carrySettings
// 沒有帶 channels 也沒事。設定頁一來就出事了 ——
// **使用者在設定頁按一下直播開關,整份黑名單就沒了**,而且不會有任何錯誤訊息。
// 這正是 2026-08-30 修過的 minViewCount 沉默 bug 的同一個形狀,只是換了個欄位。
//
// 所以這裡守兩件事:
//   ① 只改一個欄位時,**其他每一個欄位**都要原封不動(包含黑名單)
//   ② 批次解除封鎖要一次算完,而且不可以順手弄丟別的設定

global.window = globalThis;
require(P('src/core/rules.js'));
const R = globalThis.NullTubeRules;

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

const A = 'UCVXOYxfzfniFyOtk0f9gqRA';
const B = 'UCB6pnUkoQBlp1AFT38BK-mQ';
const C = 'UCQUSST9r0lPIpX05O6y_dwg';

/** 使用者把每一個設定都用上的狀態 */
function full() {
  return {
    enabled: true,
    blockLive: true,
    minViewCount: 500,
    keywords: ['game', '原神'],
    channels: [
      { id: A, handle: '@a', name: 'A', addedAt: 1 },
      { id: B, handle: null, name: 'B', addedAt: 2 },
      { id: null, handle: '@c', name: 'C', addedAt: 3 }
    ]
  };
}

/** 這份規則是不是「除了指定的那個欄位之外,全都沒變」 */
function intact(o, except) {
  const want = {
    blockLive: true, minViewCount: 500,
    keywords: 'game,原神', channels: 3
  };
  if (except) delete want[except];
  if ('blockLive' in want && o.blockLive !== true) return false;
  if ('minViewCount' in want && o.minViewCount !== 500) return false;
  if ('keywords' in want && (o.keywords || []).join(',') !== want.keywords) return false;
  if ('channels' in want && (o.channels || []).length !== 3) return false;
  return true;
}

// ---------------------------------------------------------------
console.log('=== ★ 設定頁只改一個欄位時,別的一律不可以動 ===');
// ---------------------------------------------------------------

// ① 這就是真的會出事的那一條:只改直播開關
{
  const o = R.carrySettings(full(), { blockLive: false });
  check('★ 只改直播開關,黑名單 3 條要全部還在',
    (o.channels || []).length === 3, '剩 ' + (o.channels || []).length + ' 條');
  check('★ 只改直播開關,觀看數門檻與關鍵字也要還在', intact(o, 'blockLive'));
  check('要改的那個欄位確實改了', o.blockLive === false);
}

// ② 只改觀看數門檻
{
  const o = R.carrySettings(full(), { minViewCount: 1000 });
  check('★ 只改觀看數門檻,其他全部原封不動', intact(o, 'minViewCount'));
  check('要改的那個欄位確實改了', o.minViewCount === 1000);
}

// ③ 只改關鍵字
{
  const o = R.carrySettings(full(), { keywords: ['game'] });
  check('★ 只改關鍵字,黑名單與開關全部原封不動', intact(o, 'keywords'));
  check('要改的那個欄位確實改了', (o.keywords || []).join(',') === 'game');
}

// ④ 只改總開關 —— 使用者拿它排除跟別的擴充功能的衝突,關掉再打開,設定不可以消失
{
  const off = R.carrySettings(full(), { enabled: false });
  check('★ 關掉總開關,所有設定都要留著(等他打開時原樣回來)', intact(off));
  const on = R.carrySettings(off, { enabled: true });
  check('★ 再打開總開關,設定完整回來', intact(on) && on.enabled === true);
}

// ⑤ 有傳 channels 的呼叫端行為不可以被改變(addChannel / removeChannel 都是這種)
{
  const o = R.carrySettings(full(), { channels: [] });
  check('extra 有傳 channels 時,以 extra 為準(舊呼叫端行為不變)',
    (o.channels || []).length === 0);
}

// ⑥ carrySettings 不可以把 base 的陣列直接交出去 ——
//    設定頁拿到後如果就地改動,會連帶改到「還沒寫進 storage 的那份」
{
  const base = full();
  const o = R.carrySettings(base, {});
  o.channels.push({ id: C, handle: null, name: 'X', addedAt: 4 });
  check('★ 回傳的 channels 要是新陣列,改它不可以動到來源',
    base.channels.length === 3, '來源變成 ' + base.channels.length + ' 條');
}

// ---------------------------------------------------------------
console.log('\n=== 批次解除封鎖(設定頁的「解除選取的 N 條」)===');
// ---------------------------------------------------------------

{
  // 混著給 UC ID 與 @handle —— 設定頁的清單上這兩種 key 本來就會同時出現
  const o = R.removeChannels(full(), [A, '@c']);
  check('一次解除兩條(UC ID 與 @handle 混著給)',
    (o.channels || []).length === 1, '剩 ' + (o.channels || []).length + ' 條');
  check('留下的是對的那一條', o.channels[0].id === B);
  check('★ 批次解除不可以弄丟別的設定',
    o.blockLive === true && o.minViewCount === 500
    && (o.keywords || []).join(',') === 'game,原神');
}

{
  // 設定頁的清單上,只有 @handle 的規則顯示的 key 就是 @handle
  const o = R.removeChannels(full(), ['@C']);
  check('用 @handle 解除也要成功,而且大小寫不分',
    (o.channels || []).length === 2 && !o.channels.some(function (c) { return c.handle === '@c'; }));
}

{
  const o = R.removeChannels(full(), []);
  check('沒有選任何一條時,黑名單原封不動', (o.channels || []).length === 3);
  check('沒有選任何一條時,其他設定也原封不動', intact(o));
}

{
  const o = R.removeChannels(full(), ['UC完全不存在的頻道', null, '', 123]);
  check('★ 給了不存在或壞掉的 key,不可以誤刪任何一條',
    (o.channels || []).length === 3, '剩 ' + (o.channels || []).length + ' 條');
}

{
  const o = R.removeChannels(full(), [A, A, A]);
  check('同一條重複給也只是刪掉它', (o.channels || []).length === 2);
}

// 一次刪光是合法操作(使用者按全選再解除),但別的設定還是要留著
{
  const o = R.removeChannels(full(), [A, B, '@c']);
  check('全部解除後黑名單為空', (o.channels || []).length === 0);
  check('★ 全部解除後,開關/門檻/關鍵字都還在',
    o.blockLive === true && o.minViewCount === 500
    && (o.keywords || []).join(',') === 'game,原神');
}

// ---------------------------------------------------------------
console.log('\n=== 設定頁寫出去的東西,規則引擎要吃得下 ===');
// ---------------------------------------------------------------

{
  // 設定頁的完整流程:讀 → 改一個欄位 → 寫回 → 攔截器 set()
  const saved = R.carrySettings(full(), { blockLive: false });
  R.set(saved);
  check('讀回來:黑名單 3 條', R.count() === 3, '剩 ' + R.count() + ' 條');
  check('讀回來:直播開關已關', R.liveBlocked() === false);
  check('讀回來:觀看數門檻還在', R.viewThreshold() === 500);
  check('讀回來:關鍵字還在', R.keywordList().join(',') === 'game,原神');
  check('讀回來:規則仍然生效', R.active() === true);
}

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
