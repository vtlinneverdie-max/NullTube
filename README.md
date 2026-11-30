# NullTube

在 **YouTube 資料層**過濾不想看的頻道與低品質影片，畫面上**零殘留**（不留空格、灰塊或佔位符），**完全離線、零對外連線**，並與 uBlock Origin、Return YouTube Dislike 等擴充功能無縫共存。

## 功能特色

- **右鍵封鎖頻道**：在任何影片卡片或 Shorts 上按右鍵即可封鎖該頻道，當場移除、無須重整。
- **Shorts 完整支援**：支援首頁 Shorts 短片列與 Shorts 播放序列提前過濾，並自動學習 `@handle` 與 `UC ID` 對應。
- **行為訊號與關鍵字（選用）**：
  - 觀看數門檻（擋掉低於指定觀看數的影片與 Shorts）
  - 整類擋掉直播與首播
  - 標題關鍵字過濾（英文自動辨識詞界，避免誤殺；不影響留言區）
- **雙語介面**：內建繁體中文 / English 即時切換。
- **極致隱私**：規則只存在本機瀏覽器（`chrome.storage.local`），無任何網路連線與追蹤。

## 安裝方式（Edge / Chrome）

1. 下載此專案（點選右上角 `Code` → `Download ZIP` 並解壓縮到固定資料夾，或使用 `git clone`）。
2. 在瀏覽器網址列輸入 `edge://extensions`（Chrome 為 `chrome://extensions`）。
3. 開啟**「開發人員模式」**。
4. 點選**「載入解壓縮的擴充功能」**，選擇包含 `manifest.json` 的資料夾。
5. 重新整理已開啟的 YouTube 分頁即可開始使用。

## 使用說明

- **封鎖頻道**：在 YouTube 影片縮圖或 Shorts 上按**滑鼠右鍵** → 點選「**NullTube：封鎖這個頻道**」。
- **查看統計與快速開關**：點選瀏覽器右上角的 NullTube 圖示。
- **管理黑名單與關鍵字**：在彈出視窗點選「**⚙ 設定**」。
- **放寬規則時**：解除封鎖、關閉開關或刪除關鍵字後，請**重新整理 YouTube 分頁**讓原本被過濾的影片重新載入。

## 問題回報

若遇到異常，請先重新整理 YouTube 分頁。若問題仍在：

1. 在該 YouTube 分頁點選右上角的 **NullTube 圖示**。
2. 展開底部的「詳細診斷與報告」，點選**「複製診斷報告」**（僅含攔截與欄位統計，不含個人資料或觀看紀錄）。
3. 前往本專案的 [Issues](https://github.com/vtlinneverdie-max/nulltube/issues) 建立回報並貼上報告。

## 離線測試

修改 `src/` 程式碼後，可直接使用 Node.js 執行完整測試套件（含 uBlock Origin 載入順序相容性、零殘留移除與雙語檢查）：

```bash
node tests/run-all.js
```

## 授權條款

Copyright © 2026 vtlinneverdie-max

本專案採用 [創用 CC 姓名標示－非商業性 4.0 國際（CC BY-NC 4.0）](https://creativecommons.org/licenses/by-nc/4.0/deed.zh-hant) 授權條款，完整內容請見 [LICENSE](LICENSE)。

- **可自由使用、修改與散布**（僅限非商業用途）
- **必須註明原作者版權**（`vtlinneverdie-max`）
- **禁止任何商業用途**（如需商業授權請另行聯繫作者）
