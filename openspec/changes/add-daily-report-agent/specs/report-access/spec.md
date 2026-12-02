# Report Access

## Purpose

讓已登記的同事用公司信箱登入、檢查自己的繳交狀態，並依相同的權限規則從網站或個人 API 查閱公司報表與匯出日報矩陣。

## ADDED Requirements

### Requirement: Company email sign-in
系統 SHALL 以已啟用人員的公司信箱寄送有時效、可用一次的驗證碼。系統 SHALL 限制驗證碼寄送和猜測次數，並在帳號停用後拒絕既有工作階段。

#### Scenario: 驗證碼登入及重用
- **WHEN** 已啟用同事在有效期內輸入正確驗證碼
- **THEN** 建立登入工作階段，同一驗證碼再次送出時不會建立新工作階段

#### Scenario: 未登記或停用信箱
- **WHEN** 未登記或已停用的信箱請求登入
- **THEN** 系統不建立可用的登入資格，也不透過回應揭露名冊狀態

### Requirement: Personal API tokens
系統 SHALL 讓登入使用者建立及撤銷個人 API Token，並在建立時顯示一次明文。Token SHALL 以本人身分授權操作，撤銷或帳號停用後失效。

#### Scenario: 持有個人 Token 的工具
- **WHEN** 工具用有效 Token 請求查閱公司報表或提交本人日報
- **THEN** 查閱及寫入依對應權限和報表期限判定，撤銷 Token 後拒絕後續請求

### Requirement: Company-wide submitted reports and restricted source email
系統 SHALL 讓所有已登入同事查閱已提交日報摘要和週報。原始回信 SHALL 僅對日報本人與大 PM 開放，並透過獨立的授權查詢提供。

#### Scenario: 同事和組長查閱某人的日報
- **WHEN** 另一位同事或具摘要編修權的組長查看或直接請求原始回信
- **THEN** 可查閱該人的已提交摘要，原始回信請求被拒絕，矩陣和匯出資料均不包含原文

#### Scenario: 本人或大 PM 核對摘要
- **WHEN** 日報本人或大 PM 開啟個別日報的原始回信
- **THEN** 系統顯示保存的原始純文字，回應不進入共用或瀏覽器快取

### Requirement: Daily report matrix and XLSX export
系統 SHALL 以人員為列、所選日期為欄顯示日報矩陣，支援含首尾的日期範圍、專案篩選和 `.xlsx` 匯出。矩陣標明職能、姓名、信箱與專案，並區分已交、缺交、免交與尚未到期。

#### Scenario: 篩選和匯出
- **WHEN** 同事選擇日期、專案並匯出目前矩陣
- **THEN** 下載的 Excel 包含相同範圍的標頭和日報摘要，保留多行文字、單號與全形字元，文字不會被當成公式
