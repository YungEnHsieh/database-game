# 手機模式：給 M2 各頁的地基（docs/SPEC-mobile-playable.md §1.2、§1.7）

**怎麼判斷**：`phone/mode.ts`。觸控為主（`(hover: none) and (pointer: coarse)`）就是手機模式，不看寬度；`?phone=1`／`?phone=0` 強制（記在 sessionStorage，同分頁換頁照舊）。元件裡用 `usePhone()`，非元件用 `phoneMode.get()`。它會設 `<html data-phone>`。

**樣式**：只用 variant，不要在元件裡分兩套 JSX。
- `phone:…` 只在手機模式生效；`nophone:…` 只在桌機生效（例：桌機才有的東西 `phone:hidden`，手機才有的 `nophone:hidden`）。
- 桌機的 class 一個都不要改，只**加** `phone:` class。桌機截圖要跟 main 相同。

**頁面會落在哪**：`app.tsx` 在手機模式把頁面舞台換成 `PHONE_UI_BASE`（設計寬 390；更窄整頁等比例縮小，`data-fit`／`--fit-k`／`toStage()` 照舊可用），頁面放在置中的直欄 `#pageColumn`（最寬 520，高度＝可見高度）。頁面照舊 `absolute inset-0` 就會填滿直欄。**頁面自己上下捲**：內容區放 `overflow-y-auto`（`Frame` 已經做好），不要讓整份文件捲、不要出現橫向捲軸。蓋在頁面上的層（獎勵、更新提示、帳號卡）在直欄外、蓋滿整個舞台。

**`Frame`**：`wide` 的頁面在手機是填滿直欄的一張紙：標題列固定在上，內容區上下捲，`foot` 是固定的底列（已避開安全區）。頁面放在 `head` 的 `BackToLobby` 在手機一律變成左上的 ←（44 px，`order-first`），不必另外處理。不是 `wide` 的對話框維持一張卡片。頁面內的多欄排版改直欄：例如 `grid-cols-2 phone:grid-cols-1`（示範：`pages/SettingsPage.tsx`）。順序與內容跟桌機一樣，只是往下疊。

**hover 改 tap**（共用元件 `components/TapTip.tsx` 的 `TipBubble`／`useTapAway`、`components/TapWhy.tsx`）：觸控沒有 hover。桌機用 `hover:` 才出現的預覽／提示，在手機改成「點一下出現、點別處消失」：用一個 state 記住打開的是誰，`onClick` 切換，外層 `pointerdown` 關掉；`hover:` 樣式可以留著（觸控不會觸發）。可點的東西至少 44 px 高。

**對局**：`phone/PhoneMatch.tsx`（頂列、舞台、`PhoneKeyboard`），用視窗 px，不在縮放舞台上。手機不多出桌機沒有的按鈕、提示或頁面（M0 原型的臨時開始鈕與結算列已刪，不要再加這類東西）。

**截圖驗證**：先 `MATCH_DB=0 PORT=<自己的埠> SANDBOX=1` 起 server、`SERVER_PORT=<同埠> npx vite --port <自己的埠> --strictPort`，headless Chromium 開 CDP，手機模擬三行：`Emulation.setDeviceMetricsOverride {width:390,height:844,deviceScaleFactor:3,mobile:true}`、`Emulation.setTouchEmulationEnabled {enabled:true,maxTouchPoints:5}`、`Emulation.setEmulatedMedia` 設 `hover: none`、`pointer: coarse`。網址帶 `?phone=1`，先點掉 `#desktopOk`（進站提醒，每個分頁一次）。點擊用 `Input.dispatchTouchEvent`（touchStart／touchEnd），不要用滑鼠事件。每頁檢查 `document.documentElement.scrollWidth === innerWidth`（沒有橫向捲軸），390×700 與 360×560 都看；`?auto=1` 會掛出 `window.__tw`（state、scene、input）。
