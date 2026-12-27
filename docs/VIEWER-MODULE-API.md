# Viewer 模組介面

介面在既有 Extension API Registry 註冊。模組應在 manifest 宣告所需 API，取得使用者授權後透過現有 sandbox bridge 呼叫。適用於已掛載在目前帳戶的檔案。使用 `file.mount.list` 可查詢具備已授權原生讀取權限的掛載根。檔案識別碼沿用掛載系統的資源 ID。

| API | 輸入 | 結果 |
|---|---|---|
| `viewer.list` | `{}` | 支援的 PDF、Markdown、文字格式及格式層級的可編輯能力 |
| `viewer.resolve` | `{name, size}` | 依檔案資訊回傳格式。找不到相符格式時回傳 `viewer: null` |
| `viewer.capabilities` | `{viewerId}` | 該格式的能力 |
| `viewer.open` | `{resourceId}` | 開啟唯讀檢視器，回傳 `{sessionId, viewerId, editable}` |
| `viewer.edit` | `{resourceId}` | 開啟可信編輯器。支援 2 MiB 以內的 Markdown 與文字原始碼 |
| `viewer.close` | `{sessionId}` | 關閉同一模組與 bridge session 建立的視窗。草稿需由使用者確認，確認前回傳 `{closed: false}` |

`viewer.open` 與 `viewer.edit` 預設停用。一般模式須分別允許 API 的 R 或 W，並符合掛載資源的 RWXD。完全權限模式會授予這兩層的 RWXD，有效的模組 grant、使用者同意與瀏覽器原生權限仍是必要條件。編輯需具備原生讀寫權限。PDF 支援唯讀檢視。HTML/HTM 仍以文字原始碼開啟，文字檢視器能力新增可選欄位 `htmlPreview: true`；SVG 維持原始碼。HTML 的方框 </> 切換鍵由使用者明確按下，預覽採目前草稿（完整文件，UTF-8 2 MiB 以內），不儲存、不執行擴充模組或主站 API。內嵌 CSS/JS 在 opaque-origin sandbox 中渲染，外部資源、連線、表單、彈窗及頂層導航均受限制；不是通用多檔案編譯器或對抗惡意無限迴圈的資源隔離。

檔案內容保留在本機。模組取得視窗工作階段 ID，使用者在 Cluster 的編輯器中修改並選擇儲存。儲存前重新驗證原 API grant、模式修訂、掛載規則與原生權限，並比對原檔 SHA-256。檔案已變更時，編輯器維持衝突草稿，供使用者複製或重新載入。取消、拒絕或過期的請求不取得存檔權限。

例如，已取得 `viewer.edit` grant 的模組可透過已連線的 bridge 呼叫 `viewer.edit`，參數為 `{resourceId: "掛載資源 ID"}`。回傳的 `sessionId` 可再傳給 `viewer.close`。`editable` 表示本次成功開啟時的能力。後續修改授權仍可能阻止存檔。

外部 Renderer 註冊、Chat/Note 檔案對模組授權、以及模組在背景直接寫入文件仍屬待交付介面。

## 聊天室剪貼簿

原生 paste 事件提供的檔案與圖片使用原附件暫存流程（同一檔案大小、總量、鎖定與房間檢查），不自動發送。PNG 在瀏覽器允許時可原生複製，其餘文件使用同一聊天頁生命週期內有效 10 分鐘的暫時性剪貼簿參照，使用者在輸入框貼上後重新暫存原始位元組。不存在背景讀取系統剪貼簿或直接由擴充模組觸發的 write/read grant；任意 OS 檔案寫入、多文件依賴與 LPS 供應商留待後續實作。
