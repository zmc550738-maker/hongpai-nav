# 紅牌重機導航（hongpai-nav）

網站版：https://zmc550738-maker.github.io/hongpai-nav/
GitHub Pages 分支：`claude/project-thread-2nsyip`（不是 main）。
修改規則：先 pull 最新版 `index.html`／`beta.html`／`version.json`，每次修改版本號 +1（`APP_VERSION` 與 `version.json` 同步），`beta.html` 與 `index.html` 保持相同，一起推送到 Pages 分支，推完確認線上 `version.json`。

## 測速資料更新步驟

目前資料：警政署固定式測速，下載日期2026-12-13，1,908支，來源檔 `NPA_TD1.csv`（無資料日期欄位，以實際下載日標示）。

1. 取得新版警政署固定式測速照相開放資料 CSV，欄位需含：`CityName, RegionName, Address, DeptNm, BranchNm, Longitude, Latitude, direct, limit`（第二列為中文欄名，略過）。
2. 逐筆轉成 `index.html` 內 `CAMERAS` 陣列格式：
   `[緯度, 經度, 速限, 方向代碼, 區間旗標, "縣市+鄉鎮+地址"]`
   - 方向代碼：拍攝方向文字編碼為方位角（0=北、90=東、180=南、270=西，斜向 45/135/225/315）；雙向為 `9`，方向不明為 `-1`（保守提醒）。
   - 區間旗標：地址或方向含「區間測速」為 `1`，其餘 `0`。
   - 地址字串需保留「國道X號」開頭寫法，程式以此排除國道測速（國3甲保留）；「高架／陸橋／橋上／匝道」字樣用於橋上／橋下分辨，不要改寫掉。
3. 檢查：筆數、經緯度在台灣範圍、速限合理（25–110）、座標小數位數（≤3 位誤差可達約 100 公尺，盡量以地址重新定位）。
4. 換入 `index.html` 的 `CAMERAS`，並更新兩處資料日期標示（說明頁「測速照相提醒」段落、規劃結果 `renderCamSummary`）：「測速資料：警政署固定式測速，下載日期YYYY-MM-DD，N支」（每次更新改成實際下載日期）。
5. 驗證：`node --check` 主腳本；模擬測速提醒（沿線列入、方向、橋上／橋下、國道排除、車速分級）；版本號 +1、`version.json` 同步、`beta.html` 複製相同後推送。
