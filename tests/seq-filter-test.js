// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// ★ Phase 5 主功能 —— Shorts 序列(reel/reel_watch_sequence)過濾
//
// === 這是「滑到之前就擋掉」的實作,所以誤殺防護比擋得到更重要 ===
//
// 2026-08-30 使用者實測帶回來的真實結構:序列一次回 11 筆,每筆有
//   command.reelWatchEndpoint.videoId / params(base64,藏著 UC ID)
//   ...unserializedPrefetchData.playerResponse(YouTube 預先夾帶的整包資料)
//
// ⚠️ 那份 playerResponse 是**序列自己夾帶的**,不是去攔 /youtubei/v1/player。
//    紅線沒有被碰到。
//
// 這支測試守住四件事:
//   1. 該擋的整筆從陣列裡消失(零殘留,不是留空殼)
//   2. 認不出頻道一律放行
//   3. ★ params 解出**多個** UC ID 時絕不猜 —— 實測過真實 params 就是兩個
//   4. ★ 絕不把清單清空(播放器會沒東西可播)

global.window = globalThis;
require(P('src/core/extract.js'));
const Core = globalThis.NullTubeCore;

let bad = 0;
function check(name, pass, detail) {
  if (!bad && false) {}
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

console.log('=== Shorts 序列過濾 ===');

/** 把 UC ID 包成 YouTube 那種 base64 參數 */
function paramsWith(ids) {
  return Buffer.from('\b\x050\x02\xba\x01\x18' + ids.join('\x01'), 'latin1').toString('base64');
}

/** 一筆序列項目。prefetch 為 null 代表 YouTube 沒有預先夾帶資料 */
function entry(videoId, ucInParams, prefetch) {
  const e = { command: { reelWatchEndpoint: { videoId: videoId } } };
  if (ucInParams) e.command.reelWatchEndpoint.params = paramsWith(ucInParams);
  if (prefetch) {
    e.command.reelWatchEndpoint.unserializedPrefetchData = {
      playerResponse: { videoDetails: prefetch }
    };
  }
  return e;
}

const BAD = 'UCQUSST9r0lPIpX05O6y_dwg';   // 假設這個頻道在黑名單裡
const OK1 = 'UCB6pnUkoQBlp1AFT38BK-mQ';
const OK2 = 'UC2Z7UBL5mvNUvehH6ph4MNw';

function build() {
  return { entries: [
    // ① 預先夾帶的資料明確寫著黑名單頻道 → 要擋
    entry('aaaaaaaaaaa', null, { channelId: BAD, author: '蛋仔小奶龍', title: '爛片', viewCount: '12345' }),
    // ② 只有 params,而且剛好一個 UC ID → 採信,要擋
    entry('bbbbbbbbbbb', [BAD], null),
    // ③ params 解出兩個 UC ID → ★ 絕不猜,放行
    entry('ccccccccccc', [BAD, OK2], null),
    // ④ 正常頻道 → 留著
    entry('ddddddddddd', null, { channelId: OK1, author: '西裝狗', title: '好片', viewCount: '9999' }),
    // ⑤ 什麼線索都沒有 → 認不出頻道,放行
    entry('eeeeeeeeeee', null, null)
  ] };
}

const blockBad = (item) => (item.channelId === BAD ? { reason: 'channel', label: item.channelName } : null);

const data = build();
const r = Core.filterReelSequence(data, blockBad);
const left = data.entries.map(function (e) { return e.command.reelWatchEndpoint.videoId; });

check('讀得到序列筆數', r.total === 5, '共 ' + r.total + ' 筆');
check('★ 擋掉的整筆從陣列裡消失(零殘留,不留空殼)',
  left.length === 3 && left.indexOf('aaaaaaaaaaa') === -1 && left.indexOf('bbbbbbbbbbb') === -1,
  '剩下:' + left.join('、'));
check('★ 預先夾帶的 channelId 認得出來', r.fromPrefetch === 2, '認出 ' + r.fromPrefetch + ' 筆');
check('★ params 只解出一個 UC ID 時才採信', r.fromParams === 1, '採信 ' + r.fromParams + ' 筆');
check('★ params 解出多個 UC ID 就放棄(誤殺防護)',
  r.ambiguous === 1 && left.indexOf('ccccccccccc') !== -1, '歧義 ' + r.ambiguous + ' 筆');
check('★ 認不出頻道一律放行', r.unknownChannel === 2 && left.indexOf('eeeeeeeeeee') !== -1,
  '放行 ' + r.unknownChannel + ' 筆');
check('正常頻道留著', left.indexOf('ddddddddddd') !== -1);
check('擋掉的項目帶得出頻道名稱(統計與確認誤殺要用)',
  r.removed.length === 2 && r.removed.some(function (x) { return x.channelName === '蛋仔小奶龍'; }));
check('觀看數解得出來(Shorts 的觀看數門檻靠它)',
  r.removed.some(function (x) { return x.viewCount === 12345; }));

// --- ★ 絕不清空 ---
const all = { entries: [
  entry('aaaaaaaaaaa', [BAD], null),
  entry('bbbbbbbbbbb', [BAD], null),
  entry('ccccccccccc', [BAD], null)
] };
const r2 = Core.filterReelSequence(all, blockBad);
check('★ 整份都該擋時,至少留一筆(清空會讓播放器沒東西可播)',
  all.entries.length === 1, '剩 ' + all.entries.length + ' 筆');
check('★ 被放過的筆數有記下來(平常應該是 0,不是 0 要看得見)',
  r2.spared === 1, '放過 ' + r2.spared + ' 筆');

// --- 純觀察模式:一筆都不可以動 ---
const obs = build();
const before = JSON.stringify(obs);
const r3 = Core.filterReelSequence(obs, function () { return null; });
check('★ 沒有規則生效時,資料一個位元都不可以被改到',
  JSON.stringify(obs) === before && r3.removed.length === 0);
check('但統計照算(萃取壞掉要看得出來,不必等開了規則才發現)',
  r3.total === 5 && r3.unknownChannel === 2);

// --- 垃圾輸入 ---
let threw = false;
try {
  Core.filterReelSequence(null, blockBad);
  Core.filterReelSequence({}, blockBad);
  Core.filterReelSequence({ entries: [] }, blockBad);
} catch (e) { threw = true; }
check('垃圾輸入不會丟例外(絕不能因此弄壞播放)', !threw);

// ---------------------------------------------------------------
// ★ 情境 ID 的剔除(2026-08-30 第二次實測抓到的問題)
// ---------------------------------------------------------------
//
// 實測:每一筆的 params 都解出**兩個** UC ID,30/30 因此被判定歧義、全部放行。
// 比對兩次不同時間的樣本後發現,其中一個 ID **每一筆都一樣**
// (UCDtzkI83poD6mXAxVprY7NA,兩次實測都出現),那是情境值不是頻道。
//
// 剔掉情境 ID 就能推出唯一解 —— 但推論不能只靠推論,所以還要對答案:
// 有些筆同時帶著明確標示的 channelId,拿它驗證推論。**對不上就整份放棄。**

const CTX = 'UCDtzkI83poD6mXAxVprY7NA';   // 每一筆都有的情境 ID

function seqWithCtx(pairs) {
  return { entries: pairs.map(function (x) {
    return entry(x.id, [x.uc, CTX], x.prefetch || null);
  }) };
}

const d2 = seqWithCtx([
  { id: 'aaaaaaaaaaa', uc: BAD },
  { id: 'bbbbbbbbbbb', uc: OK1 },
  { id: 'ccccccccccc', uc: OK2 },
  { id: 'ddddddddddd', uc: BAD }
]);
const rc = Core.filterReelSequence(d2, blockBad);
const left2 = d2.entries.map(function (e) { return e.command.reelWatchEndpoint.videoId; });
check('★ 剔掉「每一筆都有」的情境 ID 後,推得出唯一的頻道',
  rc.fromParams === 4, '採信 ' + rc.fromParams + ' 筆');
check('★ 剔除情境 ID 後真的擋得到(這是實測 0 筆的原因)',
  left2.length === 2 && left2.indexOf('aaaaaaaaaaa') === -1 && left2.indexOf('ddddddddddd') === -1,
  '剩下:' + left2.join('、'));

// --- ★ 自我驗證:推論對得上明確標示的答案 ---
const d3 = seqWithCtx([
  { id: 'aaaaaaaaaaa', uc: BAD, prefetch: { channelId: BAD, author: '壞頻道' } },
  { id: 'bbbbbbbbbbb', uc: OK1 },
  { id: 'ccccccccccc', uc: OK2 }
]);
const r4 = Core.filterReelSequence(d3, blockBad);
check('★ 推論對得上明確標示的 channelId',
  r4.paramsAgree === 1 && r4.paramsDisagree === 0,
  '對上 ' + r4.paramsAgree + ' / 對不上 ' + r4.paramsDisagree);

// --- ★ 推論對不上時,整份放棄用 params ---
// 每筆的頻道要不一樣,情境 ID 才推得出來(全一樣的話會整組被視為情境值)
const d4 = seqWithCtx([
  // prefetch 明確說是 OK1,但 params 推出來是 BAD → 推論壞了
  { id: 'aaaaaaaaaaa', uc: BAD, prefetch: { channelId: OK1, author: '其實是好頻道' } },
  { id: 'bbbbbbbbbbb', uc: BAD },
  { id: 'ccccccccccc', uc: OK2 }
]);
const r5 = Core.filterReelSequence(d4, blockBad);
const left4 = d4.entries.map(function (e) { return e.command.reelWatchEndpoint.videoId; });
check('★ 推論對不上時要察覺得到', r5.paramsDisagree === 1 && r5.paramsDistrusted === true);
check('★★ 推論一旦不可信,整份都不准用 params 擋(誤殺一次比漏擋一整份嚴重)',
  left4.length === 3, '剩 ' + left4.length + ' 筆');

// --- 筆數太少時不做情境 ID 推論 ---
const d5 = { entries: [entry('aaaaaaaaaaa', [BAD, CTX], null), entry('bbbbbbbbbbb', [OK1, CTX], null)] };
const r6 = Core.filterReelSequence(d5, blockBad);
check('★ 只有兩筆時不敢推論情境 ID(樣本太少會把真頻道當成情境值)',
  r6.fromParams === 0 && d5.entries.length === 2, '採信 ' + r6.fromParams + ' 筆');

// --- 每一筆都只有同一個 ID 時,不可以把它當成情境值而全部放棄 ---
const d6 = { entries: [entry('aaaaaaaaaaa', [BAD], null), entry('bbbbbbbbbbb', [BAD], null), entry('ccccccccccc', [BAD], null)] };
const r7 = Core.filterReelSequence(d6, blockBad);
check('★ 全部只有一個相同 ID 時,不可以整組當成情境值',
  r7.fromParams === 3 && d6.entries.length === 1, '採信 ' + r7.fromParams + ' 筆');

// ---------------------------------------------------------------
// ✗ 已拔除:「只放行驗證得了觀看數的 Shorts」(2026-08-30 實測失敗)
// ---------------------------------------------------------------
//
// 曾經做過一個開關,想把「驗不了觀看數的」整批剔除,讓觀看數門檻對 Shorts 全面生效。
// 實測結果是**兩邊都失敗**,已整個拔掉,不要再做第二次:
//   ① 每滑一支就要重抓一整份序列(22 份 / 20 支),明顯卡頓,記憶體 150MB → 260MB
//   ② 每一份序列都變成「全部該刪」,只能靠安全閥硬留一筆 —— 而留下的正是驗不了的那支,
//      使用者照樣看到 14 觀看的垃圾。等於把乾淨的刪光、只留一支爛的。
// 推定原因:序列的預先夾帶資料只有 channelId,**沒有觀看數**。
// 詳見 PROGRESS_HISTORY.md「Phase 5 結案」。

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
