# Provider 與 Parameter 管理

在既有 `/database` 管理員工作區使用「供應商」與「參數」入口。沿用管理員 session、同源驗證、系統日誌、工作區配色及六套語言。兩頁按需載入，初次載入各使用一個列表請求。搜尋及篩選在本地執行，詳細資訊在單項展開或長按時取得。桌面可用右鍵、Context Menu 鍵或 Shift+F10。離開頁面會取消發出的請求和長按計時器。

正式 Registry 預設沒有供應商、監測值或參數資料。測試 fixture 獨立於 Worker 的正式組裝，不會註冊到正式 Registry。V5 只用於列表和互動參考。

## 系統內部註冊

由可信任的 Worker 組裝程式呼叫 `adminCatalogsFor(env)`。每個模塊的 scoped handle 只建立一次，後續使用同一 handle。瀏覽器、Extension、Agent 和第三方無法取得內部註冊端口。以下程式僅為使用範例。

```js
import {adminCatalogsFor} from './plugins/admin-catalog-api.mjs';

const catalogs = adminCatalogsFor(env);
const provider = catalogs.providers.forModule('example-module');
provider.registerProvider({
  id: 'example.provider',
  name: {'zh-TW': '系統供應商', en: 'System provider'},
  description: {en: 'Provides the application gateway.'},
  icon: {kind: 'system', name: 'provider'}
});
provider.registerService('example.provider', {
  id: 'example.gateway',
  name: {en: 'Gateway'},
  category: {en: 'API gateway'},
  responsibility: {en: 'Routes application requests.'},
  status: 'UNKNOWN',
  metrics: [{id: 'rps', name: {en: 'Requests per second'}, value: null, unit: 'req/s', precision: 1}]
});

const parameters = catalogs.parameters.forModule('example-module');
parameters.registerCategory({
  id: 'example.runtime',
  name: {en: 'Runtime'},
  icon: {kind: 'system', name: 'category'}
});
parameters.registerParameters([{
  id: 'example.interval',
  categoryId: 'example.runtime',
  name: {'zh-TW': '更新間隔', en: 'Refresh interval'},
  remark: {en: 'Applies on the next refresh.'},
  type: 'duration',
  currentValue: 15000,
  defaultValue: 15000,
  unit: 'ms',
  validation: {min: 1000, max: 60000},
  mutable: true,
  exportable: true,
  icon: {kind: 'svg', paths: [{d: 'M4 6h16v12H4z', fill: '#235c85'}]}
}]);
parameters.registerCompatibility(get => get('example.interval') >= 1000);
const interval = await parameters.getValue('example.interval');
```

Provider handle 支援 `registerProvider`、`registerService`、`unregisterProvider`、`unregisterService`、`updateProvider`、`updateService`、`updateStatus`、`updateMetrics`、`updateIcon`。狀態、指標和圖示更新傳入 `provider` 或 `service`，以及項目 ID。供應商狀態由其模塊明確提供，省略時為 `UNKNOWN`。移除有服務的供應商會被拒絕。服務可由不同模塊註冊，每個模塊只能更新或移除自己註冊的項目。

Parameter handle 支援批次註冊、分類註冊、解除註冊、說明與圖示更新、內部讀值及同模塊相容性規則。支援 boolean、integer、float、string、enum、duration（非負整數）、array 和 object。類型和規則由註冊模塊提供。管理端更新數值、單項還原、全部還原與檔案匯入都經過同一組驗證。敏感參數唯讀，且不會在列表、搜尋、匯出或管理端詳細回應中顯示其數值。

兩個 Registry 的 `subscribe(callback)` 均回傳解除訂閱函式。註冊、修改、移除及參數提交會通知本 Worker 執行個體中的訂閱者。跨執行個體讀值透過 DB02 讀取最新版本，V1 不提供跨執行個體主動通知。模塊可以決定是否使用新值，沒有自動重啟、即時配置遷移或自動監測。

圖示接受 `system` 名稱、受控本地資源 `/assets/favicon.svg`，以及無腳本的 SVG 路徑資料。SVG 路徑可使用共享文字顏色 `currentColor` 或指定六位十六進位色。拒絕 SVG markup、遠端網址、事件屬性、引用或不受控資產。圖示故障使用預設圖示。文字欄位可使用單一字串或六語言對照物件，缺少當前語言時優先用英文。

## 管理端接口與持久化

所有操作採 `POST /api/v1/database/<operation>`，需要有效的既有管理員 session 和同源標頭。沒有註冊 HTTP 端點。

| 操作 | 請求 |
| --- | --- |
| `provider-list` | 空物件，回傳兩層列表 |
| `provider-detail` | `{kind, id}` |
| `parameter-list` | 空物件，回傳版本、分類和列表 |
| `parameter-detail` | `{id}` |
| `parameter-set` | `{revision, item: {id, type, value}}` |
| `parameter-reset` | `{revision, id}` |
| `parameter-reset-preview` / `parameter-reset-all` | 預覽傳空物件，套用傳 `{revision}` |
| `parameter-export` | 空物件，下載 `{version: 1, exportedAt, items}` |
| `parameter-import-preview` / `parameter-import` | 預覽傳 `{document}`，套用傳 `{document, revision}` |

匯入預覽會返回項目位置、錯誤碼及版本；套用時重新驗證整份文件並提交一次 CAS。同一版本只允許一筆成功寫入，競爭失敗回傳 409。匯出只包含明確設定 `exportable: true` 的非敏感可修改參數。管理操作寫入既有系統日誌，稽核訊息只含固定事件與結果，無請求內容或參數值。內部註冊失敗也會使用固定代碼報記。

DB02 v13 的 `013-admin-parameters.sql` 透過既有 Database Plugin 與 `db02.state` permit 保存資料。只有可修改參數需要該持久化路徑，缺少 DB02 配置時會拒絕寫入。DB00 沿用既有管理員驗證與稽核記錄，沒有新增參數資料表。正式 migration 及部署需獨立安排。

Worker 更新後，現有節點的唯讀 Registry 仍可從 DB02 v12 讀取。參數持久化需要 v13，結構探測也會反映 v12 尚未升級。

## 驗證

- `backend/test/admin-catalogs.test.mjs` 測試內部擁有權、父子關係、圖示驗證、訂閱、敏感資料遮罩、預覽、匯入原子性、版本碰撞、管理員 session 及同源檢查。
- `backend/test/database-plugin-migration.test.mjs` 使用 PostgreSQL/PGlite 驗證 DB02 CAS 與執行角色無權直接存取資料表。
- `tests/database_admin_ui.py` 透過正式管理登入及測試 fixture 驗證供應商搜尋、短按與長按、設定、全量還原確認、匯出、匯入，以及手機和桌面的語言佈局。
