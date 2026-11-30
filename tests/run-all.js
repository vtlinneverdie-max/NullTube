/**
 * NullTube — 一鍵跑完所有離線測試
 *
 * 用法(在專案根目錄):node tests/run-all.js
 *
 * 每次動到 src/ 底下任何東西,進瀏覽器之前先跑這支。
 * 全綠才可以請使用者測;有紅的先修好。
 */
const { execFileSync } = require('child_process');
const path = require('path');

const CASES = [
  ['ubo-test.js', ['', 'ct-first'], 'uBO 相容性 — NullTube 先載入(最重要)'],
  ['ubo-test.js', ['', 'ubo-first'], 'uBO 相容性 — uBO 先載入'],
  ['adblock-test.js', ['before'], 'ytInitialData 串接 — 廣告阻擋器先裝'],
  ['adblock-test.js', ['after'], 'ytInitialData 串接 — NullTube 先裝'],
  ['compat-test.js', [], 'fetch 多層包裝共存'],
  ['mock-test.js', [], '欄位萃取與零殘留移除'],
  ['viewmodel-test.js', [], '新版 viewModel 卡片萃取(channelId / viewCount)'],
  ['real-cards-test.js', [], '真實卡片結構(Shorts 頻道 ID / 合輯卡片分類)'],
  ['filter-test.js', [], 'Phase 2 過濾規則與零殘留移除'],
  ['live-test.js', [], 'Phase 3 直播偵測與整類直播開關'],
  ['shorts-target-test.js', [], 'Shorts 播放器右鍵目標(不可封錯隔壁頻道)'],
  ['alias-test.js', [], '@handle ↔ UC ID 對照(只有 handle 的規則要擋得到 Shorts)'],
  ['views-test.js', [], 'Phase 3 觀看數門檻(★ 誤殺防護比擋得到更重要)'],
  ['mutate-ubo-test.js', ['ct-first'], '★ 過濾模式 × uBO — NullTube 先載入'],
  ['mutate-ubo-test.js', ['ubo-first'], '★ 過濾模式 × uBO — uBO 先載入'],
  ['endpoint-probe-test.js', [], '★ Phase 5 Step 0 Shorts 端點偵察(證明它抓得到,實測的 0 才可信)'],
  ['reel-item-test.js', [], '★ Phase 5 Shorts 播放器單支資料萃取(頻道/@handle/觀看數/讚數)'],
  ['seq-filter-test.js', [], '★ Phase 5 Shorts 序列過濾(滑到之前就擋掉,誤殺防護最重要)'],
  ['keyword-test.js', [], '★ Phase 5.5 標題關鍵字(★ apple 不可以誤殺 pineapple、留言不可被碰)'],
  ['settings-carry-test.js', [], '★ 改一個設定不可以弄丟別的設定(修過的真 bug)'],
  ['options-rules-test.js', [], '★ Phase 6 設定頁只改一個欄位時,別的設定(含黑名單)不可以消失'],
  ['pages-test.js', [], '★ 規則分頁資料層(★ 訂閱的清單不可以混進你自己的規則)'],
  ['options-pages-test.js', [], '★ 設定頁分頁介面(假 DOM 真的點一遍,使用者沒有 DevTools)'],
  ['popup-pages-test.js', [], '★ 彈出視窗分頁介面(★ 訂閱清單擋掉的要標出是誰擋的)'],
  ['i18n-test.js', [], '★ 語言(★ 英文模式下畫面不可以出現中文、語言不可以混進規則)'],
  ['layout-test.js', [], '★ 設定頁排版一致性(★「?」不可以包在 label 裡,按下去會切掉開關)']
];

let failed = 0;
for (const [file, args, label] of CASES) {
  let ok = true, out = '';
  try {
    out = execFileSync(process.execPath, [path.join(__dirname, file), ...args], { encoding: 'utf8' });
  } catch (e) {
    ok = false;
    out = (e.stdout || '') + (e.stderr || '');
  }
  // mock-test 沒有 exit code,靠輸出判斷有沒有空洞
  if (file === 'mock-test.js' && out.indexOf('無(正確)') === -1) ok = false;
  if (!ok) failed++;
  console.log((ok ? '  通過  ' : '★ 失敗  ') + label);
  if (!ok) console.log(out.split('\n').filter(l => /FAIL|Error|失敗/.test(l)).join('\n'));
}

console.log('');
console.log(failed ? '★ ' + failed + ' 組失敗,修好再進瀏覽器' : '全部通過,可以請使用者實測');
process.exit(failed ? 1 : 0);
