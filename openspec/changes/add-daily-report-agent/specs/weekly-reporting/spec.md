# Weekly Reporting

## Purpose

讓組長從上週實際工作日的日報和 Jira 工單生成草稿、編修與提交週報，讓大 PM 可管理各組繳交進度與會議時程。

## ADDED Requirements

### Requirement: Weekly reporting period and meeting schedule
系統 SHALL 為各組以同一週期整理上週週一到週日的官方工作日。會議預設為報表週期結束後的週二下午。大 PM SHALL 能調整單一週次的會議、實際結束時間及交件截止，並查看各組繳交狀況。

#### Scenario: 週二會議改至週四
- **WHEN** 大 PM 將這一週的週報會議改至週四並設定交件截止
- **THEN** 會議、交件及編修期限依更新後的設定計算，週報仍涵蓋原本的上週工作日

### Requirement: Editable suggestions sourced from daily reports
系統 SHALL 依歷史小組歸屬與工作日生成週報草稿。草稿可預選項目，組長可以勾選、編修、手動補充或自行撰寫，重產 SHALL 保留現有草稿編修及已提交內容。

#### Scenario: 新日報、重複單號與重產
- **WHEN** 同事補交上週日報，組長在已有編修或正式提交後重跑生成
- **THEN** 新工作成為候選，由組長決定納入，原編修和公司可見版本維持原有內容；同一人同工單的多天實質進度會保留在彙整中

#### Scenario: 主備 LLM 都失敗
- **WHEN** 週報生成的主用及備援 LLM 都無法處理
- **THEN** 顯示生成失敗且可重試，保留已有的候選草稿、組長編修與正式週報

### Requirement: Company-visible publication and meeting-based edit deadline
組長 SHALL 能首次提交所負責小組的週報。在會議結束滿 168 小時前，每次儲存已提交的週報 SHALL 立即更新同事可查閱的版本。期限屆滿後 SHALL 拒絕儲存。

#### Scenario: 會後儲存已發布週報
- **WHEN** 首次提交後，組長在會議結束滿 168 小時前儲存修改
- **THEN** 成功後一般同事重新讀取即可看到修改，畫面顯示最後更新時間，無需再次提交

#### Scenario: 編修期限邊界
- **WHEN** 組長於會議結束恰滿 168 小時時或之後送出修改
- **THEN** 系統拒絕修改並保留原週報版本

### Requirement: Jira lookups with author credentials
系統 SHALL 讓同事設定及移除自己的 Jira 憑證。生成草稿時，只補查已回報的工單，依日報作者的個人憑證查詢，未設定個人憑證時才使用共用憑證。

#### Scenario: 個人金鑰可查到受限工單
- **WHEN** 作者的個人憑證查到報表中已有的 Jira 單號，且組長將摘要提交
- **THEN** 查到的標題、狀態及到期日可隨週報供全公司查閱，憑證不得出現在任何報表或查詢結果

#### Scenario: 缺少個人憑證或查詢失敗
- **WHEN** 作者沒設定個人憑證，或其個人憑證無法查詢某工單
- **THEN** 前者用共用憑證查詢，後者保留原單號和回報進度、顯示補查未完成，草稿仍可使用
