# Report Organization

## Purpose

讓大 PM 管理人員、部門、小組、專案與組長，並保存用於報表及催繳判定的歷史關係，讓人員調組或停用後仍能正確查詢紀錄。

## ADDED Requirements

### Requirement: Staff roster and organizational administration
系統 SHALL 以固定人員識別碼及唯一公司信箱管理員工。大 PM SHALL 能建立部門、小組和專案，指定組長、停用人員及安排調組，系統 SHALL 保存異動者與時間。

#### Scenario: 員工更換信箱或離職
- **WHEN** 大 PM 更新同事的登入信箱或停用帳號
- **THEN** 已提交報表仍沿用原人員識別碼，停用後拒絕新登入與寫入，歷史報表仍可查閱

#### Scenario: 一般同事嘗試調組
- **WHEN** 沒有大 PM 權限的同事請求改動組織指派
- **THEN** 系統拒絕請求，原有組織資料維持原值

### Requirement: Historical membership and leadership
系統 SHALL 以生效日保存成員、專案與小組的關係，以及小組長指派。每位同事同一日期至多有一個有效小組。報表歸屬與日報催繳組長 SHALL 以回報日期判定。

#### Scenario: 調組後收到舊日期的日報
- **WHEN** 同事週四從 A 組調到 B 組，之後在期限內補交週三的日報
- **THEN** 週三的資料歸 A 組，週四起的工作歸 B 組，員工身分維持一致

#### Scenario: 成員指派期間重疊
- **WHEN** 大 PM 建立一筆同時涵蓋既有有效組別日期的指派，且未同時結束原指派
- **THEN** 系統拒絕造成重疊的異動
