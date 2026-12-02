# Subtitle Masker — 影片內嵌字幕模糊遮罩

一款專為網頁影片設計的 Chrome 擴充功能（Manifest V3），可在無法關閉內嵌／燒錄字幕（硬字幕）的影片上覆蓋可自由拖曳與縮放的模糊遮罩，適合外語聽力練習或想專心看畫面時使用。零外部依賴，所有運算與設定皆在瀏覽器本機完成。

---

## 主要功能

- **自由拖曳與 8 方向縮放**：直接在影片畫面上拖曳遮罩位置、拖拉四邊與四角調整範圍；介面以 Shadow DOM 隔離，避免與原網站樣式衝突。
- **全螢幕與畫面比例等比例跟隨**：以相對比例（`0..1`）記錄遮罩位置，自動計算影片實際渲染區域（處理 `object-fit` 與上下／左右黑邊），切換視窗大小、劇場模式或全螢幕時仍精準對齊。
- **智慧貼字偵測（動態多區塊）**：
  - 內建零依賴影像文字偵測演算法，只針對偵測區（ROI）內實際出現字幕的位置覆蓋模糊（最多同時支援 8 個獨立區塊），無字幕時自動恢復透明。
  - 搭配時間平滑追蹤（Temporal Tracker）與幀率自適應排程（`requestVideoFrameCallback`），兼顧流暢度與效能。
  - 若遇到跨網域（CORS）限制或 DRM 保護影片無法讀取影格，會自動退回固定範圍遮罩並在介面提示。
- **鎖定與點擊穿透**：鎖定後遮罩不攔截點擊事件，可直接操作原播放器（暫停、進度條等）；滑鼠在影片上移動時會浮現「🔓 解鎖遮罩」按鈕，隨時快速解除鎖定。
- **懸停偷看原字幕**：滑鼠移至遮罩區域時暫時取消模糊，移開即恢復遮罩。
- **暫停時自動隱藏**：可選擇在影片暫停時收起遮罩，播放時自動恢復。
- **浮動迷你工具列**：未鎖定時在遮罩旁顯示精簡工具列，支援即時調整模糊度、透明度與切換貼字／偷看／鎖定／重設／隱藏，全螢幕觀看時無需退出即可微調。
- **外觀自訂與依網域記憶**：
  - 支援調整模糊強度（`0–30 px`）、背景透明度（`0–100%`）、遮罩圓角（`0–24 px`）與色調（深黑／深灰／霧白）。
  - 新網站預設關閉，各網域獨立儲存設定於 `chrome.storage.local`，並可在彈出視窗查看／關閉已啟用網站或一鍵緊急停用全部網站。
- **多影格（iframe）與動態頁面支援**：自動偵測並追蹤可見的主 `<video>` 元素，支援 SPA 路由切換與嵌入式播放器。

---

## 安裝方式

### 方式一：從 GitHub Releases 下載完整包（推薦）

已預先包含 AI 字幕偵測所需的 ONNX Runtime Web 與模型，下載解壓後即可直接載入，無需安裝任何工具：

1. 前往本專案的 **Releases** 頁面，下載最新版本的 `subtitle-masker-vX.Y.Z.zip` 並解壓縮至固定資料夾（使用期間請勿刪除該資料夾）。
2. 開啟 Chrome 並前往 `chrome://extensions/`。
3. 開啟右上角的 **「開發人員模式」**。
4. 點擊 **「載入未封裝項目」**，選擇剛才解壓縮後的資料夾（包含 `manifest.json` 的那層）。
5. 建議將工具列中的 **Subtitle Masker** 圖示釘選，方便快速開關。

### 方式二：從原始碼安裝（開發者）

本專案無需編譯建置，克隆後下載 AI 資源即可載入：

1. 下載或複製本專案至本機資料夾。
2. 下載本機 AI 偵測所需的 ONNX Runtime Web 與 PP-OCRv4 模型資源（需 Python 3，檔案會下載至 `vendor/ort/` 與 `models/`，不含於 Git 倉庫中）：

   ```bash
   python scripts/download_ai_assets.py
   ```

   > 若暫不下載，仍可使用內建純 JS 影像文字偵測與固定遮罩模式。

3. 依「方式一」步驟 2–5 透過 Chrome「載入未封裝項目」選擇專案根目錄即可。

> **提示**：若要在瀏覽器開啟本機 HTML／影片檔（`file://`）時使用，請在 `chrome://extensions/` 中進入 Subtitle Masker 的「詳細資訊」，並開啟 **「允許存取檔案網址」**。

---

## 使用方式

1. 開啟含有影片的網頁，點擊瀏覽器工具列的 **Subtitle Masker** 圖示。
2. 開啟右上角開關即可針對目前網域啟用遮罩（新網站預設為關閉）。
3. 直接在影片上拖曳遮罩與邊角控制點，對齊字幕區域；或使用浮動迷你工具列與彈出視窗調整：
   - **外觀設定**：模糊強度、背景透明度、遮罩圓角、遮罩色調。
   - **智慧貼字偵測**：開啟後，遮罩框會轉為「智慧偵測區 (ROI)」，並可透過「偵測靈敏度」（`20–90`）在少誤判與高召回之間微調。
   - **互動選項**：鎖定遮罩（防誤觸）、懸停偷看原字幕、暫停時自動隱藏遮罩。
   - **重設遮罩位置**：一鍵恢復預設字幕區位置。

---

## 專案架構

```text
my-subtitle-masker/
├── manifest.json                 # Chrome Extension Manifest V3 設定檔
├── icons/                        # 擴充功能圖示 (16 / 48 / 128 px)
├── popup/
│   ├── popup.html                # 彈出控制面板結構
│   ├── popup.css                 # 彈出控制面板樣式
│   └── popup.js                  # 彈出面板邏輯、網站狀態管理與即時同步
├── content/
│   ├── content.js                # Content script 進入點，協調儲存、訊息與各模組生命週期
│   ├── video-tracker.js          # 追蹤可見的主 <video>、尺寸、全螢幕狀態與播放狀態
│   ├── overlay.js                # Shadow DOM 遮罩、拖曳/縮放、浮動工具列與智慧多區塊渲染
│   └── subtitle-detector.js      # 影片影格取樣、CORS/DRM 偵測與可插拔偵測後端控制器
├── shared/
│   ├── defaults.js               # 預設設定、正規化工具與影片渲染幾何換算
│   ├── text-detector-core.js     # 純 JS 字幕文字區塊偵測核心與時間平滑追蹤器
│   └── frame-scheduler.js        # 幀鎖定自適應跳幀排程器 (AdaptiveFrameScheduler)
└── test/
    ├── geometry.test.mjs         # 幾何換算與設定正規化單元測試
    ├── text-detector.test.mjs    # 文字偵測核心單元測試
    ├── frame-scheduler.test.mjs  # 自適應排程器單元測試
    ├── verify_extension.py       # Manifest V3、圖示尺寸與 CSP 靜態合規檢查腳本
    └── test-player.html          # 本機手動測試用影片播放器頁面
```

> **擴充偵測後端**：`content/subtitle-detector.js` 中的 `SubtitleDetectorController` 提供 `setBackend(backend)` 介面，日後若需替換為 ONNX Runtime Web / WebGPU 等 AI 模型，只需實作 `detect(imageData, options) -> { boxes, stats }` 即可接入。

---

## 測試與驗證

### 執行單元測試（需 Node.js 18+）

```bash
node --test test/geometry.test.mjs test/text-detector.test.mjs test/frame-scheduler.test.mjs test/dbnet-postprocess.test.mjs
```

### 執行 Manifest V3 與靜態合規檢查（需 Python 3）

```bash
python test/verify_extension.py
```

### 本機手動測試

可直接以瀏覽器開啟 `test/test-player.html`（需開啟「允許存取檔案網址」，或以任意本機靜態伺服器提供服務）來測試遮罩拖曳、全螢幕跟隨與智慧偵測效果。

---

## 打包與發布

- **自動發布（GitHub Actions）**：更新 `manifest.json` 的 `version` 後，推送對應的 `v*` 標籤即可自動跑測試、抓取 AI 資源、打包完整 ZIP 並建立 GitHub Release：

  ```bash
  git tag v1.0.0
  git push origin v1.0.0
  ```

- **本機打包（Windows PowerShell）**：於專案根目錄執行以下腳本，會在 `dist/` 產生含 AI 資源的完整 `subtitle-masker-v<version>.zip`：

  ```powershell
  .\scripts\package-extension.ps1
  ```

---

## 權限說明

| 權限 | 用途說明 |
| --- | --- |
| `storage` | 以網域為單位將遮罩位置與外觀設定儲存在瀏覽器本機（`chrome.storage.local`）。 |
| `activeTab` / `scripting` | 當擴充功能剛載入或重新載入而分頁尚未重新整理時，於使用者點擊彈出視窗時按需注入腳本。 |
| `<all_urls>`（Content Script） | 支援在各類影片網站與嵌入式 iframe 內偵測 `<video>` 元素（新網站預設停用，僅於使用者主動啟用後才渲染遮罩）。 |

本擴充功能不會收集、傳送或上傳任何瀏覽紀錄、影片內容或個人資料。

---

## 授權條款

本專案採用 [MIT License](LICENSE) 授權。

> 透過 `scripts/download_ai_assets.py` 下載的第三方元件（ONNX Runtime Web 與 PP-OCRv4 模型）各自依循其原專案之授權條款。
