// 對照:舊版「讀掉再重建 Response」vs 新版「讀 clone 副本」
// 看看重建 Response 到底會遺失什麼
(async function () {
  const URL_ = 'https://www.youtube.com/youtubei/v1/browse?prettyPrint=false';
  const body = JSON.stringify({ ok: 1 });

  function makeRes() {
    // 模擬真實回應:帶有 url、redirected 等中繼資料
    const r = new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    Object.defineProperty(r, 'url', { value: URL_, configurable: true });
    return r;
  }

  // --- 舊版作法 ---
  const oldRes = await (async () => {
    const res = makeRes();
    const text = await res.text();          // 消耗掉原始 body
    return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
  })();

  // --- 新版作法 ---
  const newRes = await (async () => {
    const res = makeRes();
    res.clone().text().then(() => {});      // 只讀副本
    return res;                              // 原封不動
  })();

  const rows = [
    ['res.url',        oldRes.url || '(空字串)',      newRes.url],
    ['res.redirected', String(oldRes.redirected),      String(newRes.redirected)],
    ['res.type',       oldRes.type,                    newRes.type],
    ['body 可讀',      String(!oldRes.bodyUsed),       String(!newRes.bodyUsed)]
  ];
  console.log('屬性'.padEnd(16) + '舊版(重建)'.padEnd(24) + '新版(clone)');
  console.log('-'.repeat(66));
  rows.forEach(r => console.log(String(r[0]).padEnd(16) + String(r[1]).padEnd(28) + r[2]));
})();
