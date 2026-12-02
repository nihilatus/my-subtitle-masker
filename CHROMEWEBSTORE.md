# Chrome Web Store Listing — Subtitle Masker — 影片內嵌字幕模糊遮罩

> Last Updated: 2026-12-02

## Store Listing

**Extension Name** [REQUIRED]
<!-- Must match manifest.json "name". Max 75 characters. -->
Subtitle Masker — 影片內嵌字幕模糊遮罩

**Short Description** [REQUIRED]
<!-- Max 132 characters. Shown in search results and tiles. Be specific about function. -->
在網頁影片上覆蓋可自由拖曳與縮放的模糊遮罩，遮蔽無法關閉的內嵌硬字幕，支援智慧貼字、全螢幕跟隨與懸停偷看原字幕。

**Detailed Description** [REQUIRED]
<!-- Plain text only (CWS strips markdown). User-benefit focused, no implementation details. -->
在任何網頁影片上覆蓋可自由拖曳與縮放的模糊遮罩，幫您輕鬆遮蔽無法關閉的內嵌／燒錄字幕（硬字幕），專注練習外語聽力或享受純淨畫面。

主要功能
• 自由拖曳與八方向縮放 — 直接在影片畫面上拖拉調整遮罩位置與大小，操作直覺不干擾原本網頁版面。
• 智慧貼字偵測 — 開啟後自動辨識偵測區內實際出現字幕的位置，只模糊有字的地方，沒有字幕時自動恢復透明。
• 全螢幕與視窗等比例跟隨 — 切換全螢幕、劇場模式或調整視窗大小時，遮罩會自動貼合影片畫面比例，不跑位。
• 鎖定與點擊穿透 — 鎖定遮罩後即可直接點擊原播放器暫停或拖曳進度條；滑鼠移過影片時會浮現解鎖按鈕，隨時解除。
• 懸停偷看原字幕 — 聽不清楚時，將滑鼠移到遮罩上即可暫時看清原字幕，移開後自動恢復模糊。
• 暫停時自動隱藏 — 可設定影片暫停時自動收起遮罩，方便查單字或截圖，繼續播放後自動恢復。
• 浮動迷你工具列 — 不必退出全螢幕，直接在影片旁即時微調模糊強度、透明度或切換智慧貼字與鎖定狀態。
• 外觀自訂與依網域記憶 — 支援調整模糊強度、透明度、圓角與深黑／深灰／霧白色調；新網站預設關閉，各網站設定獨立記憶，也可一鍵停用全部網站。

使用方式
1. 開啟含有影片的網頁，點擊瀏覽器工具列的 Subtitle Masker 圖示。
2. 開啟右上角開關，為目前網站啟用字幕遮罩（新網站預設為關閉）。
3. 直接在影片上拖曳或拉動邊角調整遮罩範圍，並可隨時在彈出視窗或浮動工具列微調外觀與互動選項。

隱私承諾
Subtitle Masker 不會收集、儲存或傳送任何個人資料、瀏覽紀錄或影片內容。所有網域設定皆只保存在您的裝置本機，智慧貼字分析也完全在您的瀏覽器本機即時運算，不會上傳至任何伺服器。

權限說明
• 儲存空間 — 用於在您的裝置本機記住各個網站的遮罩位置與外觀偏好設定。
• 存取目前分頁與網站內容 — 用於在您主動啟用的影片網站（包含嵌入式播放器）上顯示與定位字幕遮罩；未啟用的網站不會顯示任何遮罩。

支援與回饋
遇到問題或有功能建議嗎？歡迎聯絡 [TODO: 填入聯絡 Email] 或前往 [TODO: 填入支援網址，例如 GitHub Issues]。

Version 1.0.0 — 首次發布，支援自由拖曳縮放遮罩、智慧貼字偵測、全螢幕等比例跟隨、鎖定穿透、懸停偷看原字幕與依網域記憶設定。

**Category** [REQUIRED]
Accessibility

**Single Purpose** [REQUIRED]
<!-- One sentence. Narrow and easy to understand for CWS reviewers. -->
Overlays a customizable blur mask on web videos to hide hardcoded (burned-in) subtitles for language listening practice and distraction-free viewing.

**Primary Language** [REQUIRED]
Chinese (Traditional) — 繁體中文

---

## Graphics & Assets

| Asset | Dimensions | Status | Filename |
|-------|-----------|--------|----------|
| Store Icon [REQUIRED] | 128×128 PNG | ✅ Ready | `icons/icon-128.png` |
| Screenshot 1 [REQUIRED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-1-main.png` |
| Screenshot 2 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-2-popup.png` |
| Screenshot 3 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-3-smart-detect.png` |
| Screenshot 4 [RECOMMENDED] | 1280×800 PNG | ✅ Ready | `store-assets/screenshot-4-interactions.png` |
| Small Promo Tile [RECOMMENDED] | 440×280 PNG | ✅ Ready | `store-assets/promo-small-440x280.png` |
| Marquee Promo Tile | 1400×560 | ⬜ Not created | |

### Screenshot Notes
- **Screenshot 1 (`screenshot-1-main.png`)**: 影片播放主畫面，呈現模糊遮罩覆蓋於內嵌硬字幕上方、8 方向縮放控制點與浮動迷你工具列。
- **Screenshot 2 (`screenshot-2-popup.png`)**: 呈現點擊工具列後的繁體中文彈出控制面板，包含外觀微調（模糊強度、透明度、圓角、色調）、智慧偵測、互動開關與已啟用網站管理。
- **Screenshot 3 (`screenshot-3-smart-detect.png`)**: 呈現「智慧貼字偵測」模式，顯示 ROI 偵測框內僅針對實際出現文字的區塊動態套用模糊。
- **Screenshot 4 (`screenshot-4-interactions.png`)**: 呈現「鎖定點擊穿透」與「懸停偷看原字幕」兩大實用情境對照。

---

## Permissions Justification

<!-- Copy-paste directly into Chrome Developer Dashboard permission justification fields. -->

| Permission | Type | Justification |
|------------|------|---------------|
| `storage` | permissions | Used exclusively with `chrome.storage.local` to save each website's user-configured mask position, size, visual styling (blur, opacity, tint, corner radius), and on/off toggle locally on the user's device. |
| `activeTab` | permissions | Used when the user clicks the extension toolbar icon so the popup can connect to the currently active tab and inject the mask overlay on demand if the tab was already open before the extension was installed or updated. |
| `scripting` | permissions | Used together with `activeTab` strictly to inject the extension's bundled content scripts into the active tab when the user opens the popup on a tab that has not been refreshed since installation or update. No remote code is ever injected. |
| `<all_urls>` (`all_frames: true`) | content_scripts | Users watch videos with burned-in (hardcoded) subtitles across a wide variety of streaming, educational, news, and local video pages—often inside embedded iframe players. The content script checks the local per-domain setting on page load and remains completely dormant (renders no UI and runs no detection) on any site unless the user explicitly toggles the extension on for that domain. |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** No

<!-- All 9 CWS data categories below are unchecked (NOT collected, NOT transmitted). -->

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | N/A | No |
| Health info | No | No | N/A | No |
| Financial info | No | No | N/A | No |
| Authentication info | No | No | N/A | No |
| Personal communications | No | No | N/A | No |
| Location | No | No | N/A | No |
| Web history | No | No | N/A | No |
| User activity | No | No | N/A | No |
| Website content | No | No | N/A | No |

### Data Use Certification
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

---

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
`[TODO: 將 docs/privacy.html 發布至公開網址（例如 GitHub Pages: https://<username>.github.io/<repo>/privacy.html）後填入此處，提交前請親自點擊確認可正常開啟]`

Local source file: `docs/privacy.html`

---

## Distribution

**Visibility**: Public
**Regions**: All regions

---

## Developer Info

**Publisher Name** [REQUIRED]
`[TODO: 填入 Chrome Web Store 開發者／發行者名稱]`

**Contact Email** [REQUIRED]
`[TODO: 填入公開聯絡 Email（Google 審核通知與使用者支援用）]`

**Support URL / Email** [RECOMMENDED]
`[TODO: 填入支援網址（例如 GitHub Issues）或支援 Email]`

**Homepage URL** [RECOMMENDED]
`[TODO: 填入專案首頁或 GitHub Repository 網址]`

---

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.0.0 | 2026-12-02 | Initial Chrome Web Store submission preparation: draggable/resizable blur mask, smart subtitle text detection, fullscreen aspect-ratio tracking, click-through lock, hover-to-peek, pause auto-hide, and per-domain local settings. | Draft |

---

## Review Notes

### Known Issues / Limitations
- On videos protected by DRM or strict cross-origin (CORS) policies where video frames cannot be read locally, the optional Smart Subtitle Detection automatically and gracefully falls back to the fixed blur mask and displays a clear status indicator in the popup.
- The extension does not run on restricted browser pages (`chrome://`, Chrome Web Store pages) and displays a clear notice in the popup when opened there.
- To test on local `file://` video files, users must explicitly enable "Allow access to file URLs" on the extension details page.

### Rejection History
<!-- Track any CWS review feedback here if applicable.
| Date | Reason | Fix Applied | Resubmitted |
|------|--------|-------------|-------------|
-->
