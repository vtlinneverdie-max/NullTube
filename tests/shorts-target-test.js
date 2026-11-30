// 路徑一律相對於專案根目錄,搬動專案也不會壞
const P = (rel) => require('path').join(__dirname, '..', rel);

// Shorts 播放器頁面的右鍵目標判定
//
// === 為什麼需要這支測試 ===
//
// 到 2026-08-29 為止,NullTube 出過的 bug 幾乎全部集中在「資料層以外」:
// 右鍵目標判定、DOM 移除、可過濾項目清單。資料層有離線測試守著,從沒出過錯。
// 這支測試就是把「右鍵目標判定」也納入守備範圍。
//
// 守的是兩件事:
//   1. Shorts 播放器頁面上,右鍵**要能認出正在播的那一支**
//      (那一頁的影片不是連結,唯一的來源是網址)
//   2. **絕不可以認到前後那幾支 Shorts 的頻道** ——
//      YouTube 會把上下幾支預先放進 DOM,猜錯就是封鎖到使用者沒看過的頻道,
//      而且畫面上完全看不出來封錯了
//
// 這裡用一個手寫的最小假 DOM,不引入任何相依套件
// (專案至今零相依,不值得為了測試破例)。

// ---------------------------------------------------------------
// 最小假 DOM
// ---------------------------------------------------------------
//
// 只實作 bridge.js 真正會用到的:
//   getAttribute / matches / querySelector / querySelectorAll
//   parentElement / textContent / documentElement
// 選擇器支援:逗號清單、標籤、#id、.class、[attr]、[attr="v"]、
//            [attr^="v"]、[attr*="v"]
// **不支援後代選擇器(有空白的部分一律不比對)** —— 目前的程式碼沒有靠它做判斷。

function E(tag, attrs, kids, text) {
  const node = {
    tagName: String(tag).toLowerCase(),
    attrs: attrs || {},
    childNodes: [],
    parentElement: null,
    ownText: text || ''
  };
  node.getAttribute = function (k) {
    return Object.prototype.hasOwnProperty.call(node.attrs, k) ? String(node.attrs[k]) : null;
  };
  Object.defineProperty(node, 'textContent', {
    get: function () {
      return node.childNodes.reduce(function (acc, c) { return acc + c.textContent; }, node.ownText);
    }
  });
  node.matches = function (sel) { return matchesSel(node, sel); };
  node.querySelector = function (sel) { return node.querySelectorAll(sel)[0] || null; };
  node.querySelectorAll = function (sel) {
    const out = [];
    (function walk(n) {
      n.childNodes.forEach(function (c) {
        if (matchesSel(c, sel)) out.push(c);
        walk(c);
      });
    })(node);
    return out;
  };
  (kids || []).forEach(function (c) { c.parentElement = node; node.childNodes.push(c); });
  return node;
}

/** 比對單一個選擇器部分,例如 `a[href^="/@"]` 或 `ytd-shorts` 或 `#video-title` */
function matchesPart(node, part) {
  if (!part || part.indexOf(' ') >= 0) return false;   // 不支援後代選擇器
  let rest = part;

  const tagM = rest.match(/^[a-zA-Z][\w-]*/);
  if (tagM) {
    if (node.tagName !== tagM[0].toLowerCase()) return false;
    rest = rest.slice(tagM[0].length);
  }

  while (rest.length) {
    let m;
    if ((m = rest.match(/^#([\w-]+)/))) {
      if (node.getAttribute('id') !== m[1]) return false;
    } else if ((m = rest.match(/^\.([\w-]+)/))) {
      const cls = (node.getAttribute('class') || '').split(/\s+/);
      if (cls.indexOf(m[1]) < 0) return false;
    } else if ((m = rest.match(/^\[([\w-]+)(?:([~^*|$]?=)"([^"]*)")?\]/))) {
      const v = node.getAttribute(m[1]);
      if (v === null) return false;
      if (m[2] === '=' && v !== m[3]) return false;
      if (m[2] === '^=' && v.indexOf(m[3]) !== 0) return false;
      if (m[2] === '*=' && v.indexOf(m[3]) < 0) return false;
    } else {
      return false;                      // 看不懂的選擇器一律不比對
    }
    rest = rest.slice(m[0].length);
  }
  return true;
}

function matchesSel(node, sel) {
  return String(sel).split(',').some(function (p) { return matchesPart(node, p.trim()); });
}

// ---------------------------------------------------------------
// 環境樁:bridge.js 是 IIFE,require 進來就會立刻執行
// ---------------------------------------------------------------

const noop = function () {};
global.chrome = {
  runtime: { lastError: null, onMessage: { addListener: noop } },
  storage: { local: { get: noop, set: noop }, onChanged: { addListener: noop } }
};
global.window = { addEventListener: noop, postMessage: noop };
global.location = { pathname: '/' };
global.document = { addEventListener: noop, documentElement: null };

const Bridge = require(P('src/content/bridge.js'));

let bad = 0;
function check(name, pass, detail) {
  if (!pass) bad++;
  console.log((pass ? 'OK    ' : 'FAIL  ') + name + (detail ? '  (' + detail + ')' : ''));
}

/** 把一棵樹掛成目前的 document */
function mount(root) {
  global.document.documentElement = root;
  global.document.querySelector = root.querySelector;
  global.document.querySelectorAll = root.querySelectorAll;
}

const SHORT_ID = 'abcdefghijk';   // 11 碼

/**
 * 造一個 Shorts 播放器頁面。
 * 重點:**前後幾支 Shorts 也在 DOM 裡**,而且是不同的頻道 ——
 * 這正是會讓程式封錯人的現場。
 */
function shortsPage(opts) {
  const o = opts || {};
  const clickArea = E('div', { id: 'player-area' }, [], '影片本身');

  const activeAttrs = o.noActiveFlag ? {} : { 'is-active': '' };
  const activeKids = [E('h2', { id: 'video-title' }, [], '五殺蹦蹦蹦!羊癲瘋發威啦'), clickArea];
  const handleHref = o.handleHref || '/@Bunnyclips1';
  if (!o.noChannel) activeKids.push(E('a', { href: handleHref }, [], handleHref.slice(1)));

  const prev = E('ytd-reel-video-renderer', {}, [
    E('a', { href: '/@PrevChannel' }, [], '@PrevChannel')
  ]);
  const active = E('ytd-reel-video-renderer', activeAttrs, activeKids);
  const next = E('ytd-reel-video-renderer', {}, [
    E('a', { href: '/channel/UCnextnextnextnextnext1' }, [], '下一支的頻道')
  ]);

  const blackMargin = E('div', { id: 'black-margin' }, [], '');
  const root = E('html', {}, [
    E('body', {}, [E('ytd-shorts', {}, [prev, active, next]), blackMargin])
  ]);
  mount(root);
  return { root: root, clickArea: clickArea, blackMargin: blackMargin, prev: prev, active: active };
}

// ---------------------------------------------------------------
console.log('=== Shorts 播放器頁面(/shorts/xxx)===');
// ---------------------------------------------------------------

global.location.pathname = '/shorts/' + SHORT_ID;

let page = shortsPage();
let t = Bridge.findTarget(page.clickArea);

// 這一條就是使用者 2026-08-29 回報的問題:右鍵回「這裡不是影片卡片」。
// 原因是播放器頁面的影片不是 <a>,通用走訪一定爬不到。
check('右鍵點在影片上,認得出這支 Shorts', t.videoId === SHORT_ID, '拿到 ' + t.videoId);
check('頻道抓的是正在播的那一支', t.channelHandle === '@Bunnyclips1', '拿到 ' + t.channelHandle);
check('標記為 Shorts 播放器(提示文案要用)', t.onShortsPlayer === true);
check('標題也抓得到', /五殺/.test(t.title), t.title);

// 使用者回報「點旁邊的黑色區域就可以用」—— 那不是碰巧成功,
// 是碰巧爬到了隔壁那支的連結。黑邊也必須得到同一個答案。
t = Bridge.findTarget(page.blackMargin);
check('點影片外的黑邊,答案要一樣', t.videoId === SHORT_ID && t.channelHandle === '@Bunnyclips1',
  t.videoId + ' / ' + t.channelHandle);

// ★ 最重要的一條:絕不可以封鎖到前後那幾支的頻道
check('★ 不會抓到上一支的頻道', t.channelHandle !== '@PrevChannel');
check('★ 不會抓到下一支的頻道', t.channelId !== 'UCnextnextnextnextnext1');

// 就算使用者右鍵點在「上一支」那一格的殘影上,
// 頻道仍然要以「正在播的那一格」為準 —— 因為 videoId 是從網址來的,
// 兩者必須是同一支,否則會湊出「A 的影片 + B 的頻道」。
t = Bridge.findTarget(page.prev);
check('★ 點到上一支的殘影,頻道仍以正在播的那一格為準',
  t.videoId === SHORT_ID && t.channelHandle === '@Bunnyclips1',
  t.videoId + ' / ' + t.channelHandle);

// YouTube 哪天拿掉 is-active 標記時的退路:改用「使用者點在哪一格」
page = shortsPage({ noActiveFlag: true });
t = Bridge.findTarget(page.clickArea);
check('沒有 is-active 標記時,退回「點在哪一格」', t.channelHandle === '@Bunnyclips1',
  '拿到 ' + t.channelHandle);

// 播放器裡完全找不到頻道連結時,videoId 還是要給出去 ——
// 攔截器的索引還有機會回答「這支是誰的」,不能在這裡就放棄。
page = shortsPage({ noChannel: true });
t = Bridge.findTarget(page.clickArea);
check('抓不到頻道時仍回報 videoId(留給索引查)',
  t.videoId === SHORT_ID && !t.channelHandle && !t.channelId);

// ---------------------------------------------------------------
// ★ 2026-08-29 使用者實測回報的 bug:非 ASCII 的 @handle
//
// 使用者在 `@菜园一只猪-x6f` 這個頻道的 Shorts 上按右鍵封鎖,
// 畫面下方跳出「查不到這支 Shorts 的頻道,請先回首頁的 Shorts 短片區捲一下」——
// 但那一頁的 handle 明明就顯示在標題旁邊。
//
// 原因:舊的樣式是 /^\/(@[\w.-]+)/,而 JS 的 `\w` 只等於 [A-Za-z0-9_],
// 中文字第一個就比對失敗,整條頻道連結被當成「認不出頻道」跳過。
// 這不只影響 Shorts —— 資料層的 extract.js 有一份一模一樣的寫法。
// ---------------------------------------------------------------
page = shortsPage({ handleHref: '/@菜园一只猪-x6f' });
t = Bridge.findTarget(page.clickArea);
check('★ 中文 @handle 抓得到(舊版在這裡會回 null)',
  t.channelHandle === '@菜园一只猪-x6f', '拿到 ' + t.channelHandle);

// href 有時是百分比編碼的,那種形式也一樣要還原成原文,
// 否則規則裡存的是原文、比對時拿到的是 %E8%8F%9C...,兩邊永遠對不起來。
page = shortsPage({ handleHref: encodeURI('/@菜园一只猪-x6f') });
t = Bridge.findTarget(page.clickArea);
check('★ 百分比編碼的 handle 要還原成原文',
  t.channelHandle === '@菜园一只猪-x6f', '拿到 ' + t.channelHandle);

// 日文與韓文一起顧到,免得下次換一種語言又中一次
page = shortsPage({ handleHref: '/@テスト頻道_01' });
t = Bridge.findTarget(page.clickArea);
check('★ 日文 @handle 抓得到', t.channelHandle === '@テスト頻道_01', '拿到 ' + t.channelHandle);

// 但也不能變得太寬鬆:純粹的 "/@" 後面沒東西,不可以認成頻道
page = shortsPage({ handleHref: '/@' });
t = Bridge.findTarget(page.clickArea);
check('空的 /@ 不可以被當成頻道', !t.channelHandle, '拿到 ' + t.channelHandle);

// ---------------------------------------------------------------
console.log('');
console.log('=== 一般頁面不受影響(回歸測試)===');
// ---------------------------------------------------------------

global.location.pathname = '/';

const VID = 'vvvvvvvvvvv';
const titleEl = E('span', { id: 'video-title' }, [], '一般影片標題');
const card = E('ytd-rich-item-renderer', {}, [
  E('a', { href: '/watch?v=' + VID }, [titleEl]),
  E('a', { href: '/@SomeChannel' }, [], 'Some Channel')
]);
mount(E('html', {}, [E('body', {}, [card])]));

t = Bridge.findTarget(titleEl);
check('首頁格線卡片照常認得出來', t.videoId === VID, '拿到 ' + t.videoId);
check('首頁卡片抓得到頻道', t.channelHandle === '@SomeChannel', '拿到 ' + t.channelHandle);
check('一般頁面不會被標成 Shorts 播放器', !t.onShortsPlayer);

// 合輯卡片:一張卡片掛好幾個頻道,本來就沒有唯一答案,要拒絕而不是亂猜
const mixTitle = E('span', { id: 'video-title' }, [], '合輯');
const mix = E('ytd-rich-item-renderer', {}, [
  E('a', { href: '/watch?v=' + VID }, [mixTitle]),
  E('a', { href: '/@ArtistOne' }, [], 'A'),
  E('a', { href: '/@ArtistTwo' }, [], 'B')
]);
mount(E('html', {}, [E('body', {}, [mix])]));
t = Bridge.findTarget(mixTitle);
check('合輯卡片要標成 multiChannel,不亂猜', t.multiChannel === true && !t.channelHandle);

// ---------------------------------------------------------------
console.log('');
console.log('=== currentShortsId ===');
// ---------------------------------------------------------------

global.location.pathname = '/shorts/' + SHORT_ID;
check('Shorts 網址解得出 id', Bridge.currentShortsId() === SHORT_ID);
global.location.pathname = '/watch';
check('一般影片頁回 null', Bridge.currentShortsId() === null);
global.location.pathname = '/';
check('首頁回 null', Bridge.currentShortsId() === null);
global.location.pathname = '/shorts/太短';
check('id 長度不對就不認', Bridge.currentShortsId() === null);

console.log('');
console.log(bad ? '★ ' + bad + ' 項失敗' : '全部通過');
process.exit(bad ? 1 : 0);
