# 实现计划

- [x] 1. 规则层（纯函数，先测后用）
  - [x] 1.1 `shared/domain/workCalendar.ts`：`isWorkday`、`addWorkHours`、`workHoursBetween`、`computeDue`
    - _Requirements: 8.1, 8.2_
  - [x] 1.2 属性测试：Property 6 工作时长可逆（午休、周末、节假日、调休上班）
    - **Validates: Requirements 8.1, 8.2**
  - [x] 1.3 `shared/domain/contractFlow.ts`：`validateFlowConfig`、`resolveStepHandlers`、`planArrive`（含自动通过）、`isStepDone`、`keyHash`、`decideResubmit`、`evaluateAutoCondition`、`planAutoRecheck`、`isStuck`、`computeProgress`、`assertExecutable`、`assertNotDeadlocked`、状态映射
    - _Requirements: 1.2–1.7, 4.1, 6.1, 6.3, 6.4, 7.3, 9.4, 9.5, 9.6, 12.2, 13.3, 13.6_
  - [x] 1.4 属性测试：Property 1 配置合法、Property 2 处理人非空、Property 3 自动通过、Property 5 续审、Property 12 卡住与进度
    - **Validates: Requirements 1.7, 9.2–9.6, 12.2, 13.3, 13.6**
  - [x] 1.5 规则层新增受控转换 `revokeApproval`（`APPROVED → DRAFT`），只供流程引擎调用；更新 `validation-matrix.md` 第 0 节说明
    - _Requirements: 12.4_

- [x] 2. 数据库
  - [x] 2.1 新建 `contract_flow_steps`、`contract_flow_settings`、`contract_flows`、`contract_flow_tasks`、`contract_flow_logs`、`contract_change_requests`、`contract_followups`、`work_calendar_*`、`domain_events`
    - _Requirements: 1.1, 2.1, 8.1, 12.10, 16.1, 19.1_
  - [x] 2.2 扩展现有表：合同表加 `flow_id`、`current_version_no`、`last_changed_at`；采购合同加 `delivery_deadline`（表单、schema、快照同步）；`contract_versions` 加 `operator_id`、`change_request_id`
    - _Requirements: 1.4, 12.5_
  - [x] 2.3 种子：采购、销售示例流程（指定人员留空）；工作日历默认值；S1 权限清单追加 `flow.config.manage`、`flow.intervene`、`contract.owner.transfer`
    - _Requirements: 1.1_

- [x] 3. 引擎（`backend/flow/`）
  - [x] 3.1 `facts.ts`：复用 `getContractLineSummary`、`getPurchaseFinancialSummary`、`getSalesFinancialSummary` 读执行事实，求 `evidence_doc_no`
    - _Requirements: 6.1_
  - [x] 3.2 `engine.ts` 审批与办理：`preview`、`submit`（含加急）、`approve`、`returnTo`、`reject`、`comment`、`complete`、`resubmitStep`、`withdraw`、`transfer`
    - _Requirements: 3.1–3.4, 4.1–4.5, 5.1, 5.2, 9.1, 12.1, 12.2, 12.3_
  - [x] 3.3 `engine.ts` 自动环节：到达即求值、`recheckAuto`（完成与重开）、`manualConfirm`
    - _Requirements: 6.2–6.5_
  - [x] 3.4 `engine.ts` 不卡壳：代理替换、找不到人交管理员、代录线下审批、管理员干预（换人 / 跳过 / 退回，不改流程副本）、`transferAllPending`（供 S1 停用交接）
    - _Requirements: 2.3, 9.2, 9.3, 9.4, 10.1–10.3, 11.1–11.3_
  - [x] 3.5 属性测试：Property 4 状态一致、Property 7 转交计时、Property 8 自动环节与数据一致、Property 11 不卡壳
    - 实现说明：引擎每次写入后执行 `assertNotDeadlocked`（测试环境违反即抛错）；Property 4/7/8 以 `tests/contract-flow.api.test.ts` 场景覆盖
    - **Validates: Requirements 3.3, 4.3, 4.5, 6.2–6.5, 8.5, 9.1–9.6, 10.1, 11.1, 12.1–12.4, 12.7**

- [x] 4. Checkpoint：规则层与引擎测试全部通过

- [x] 5. 逆向流程
  - [x] 5.1 撤销审核申请与确认（校验无执行与财务记录）
    - _Requirements: 12.4_
  - [x] 5.2 变更单：`POST .../change` 改为创建并提交申请；审批走 `change_step_seqs`；生效时基准版本检查、规则重放、短事务写入、记录版本、`recheckAuto`；失败退回
    - _Requirements: 12.5_
  - [x] 5.3 终止申请；作废时取消流程
    - _Requirements: 12.6, 12.7_
  - [x] 5.4 属性测试：Property 10 变更单生效
    - **Validates: Requirements 12.5**

- [x] 6. 冻结、门禁与接入点
  - [x] 6.1 `isContractFrozen` 扩展到 `PENDING_APPROVAL`（主单、明细、款项）
    - _Requirements: 7.1, 7.2_
  - [x] 6.2 五个执行接口接入 `assertExecutable`；`PUT .../audit-status` 只允许 `VOID`
    - _Requirements: 7.3, 7.4_
  - [x] 6.3 `recheckAuto` 接入：入库、付款、出库、收款、发票、退货处理、S3 附件 / 冲销 / 冲红 / 款项、变更生效
    - 实现说明：S3 的附件、冲销、冲红、款项接口随 S3 实现时接入；其余已接入
    - _Requirements: 6.2_
  - [x] 6.4 属性测试：Property 9 冻结与门禁
    - **Validates: Requirements 7.1, 7.2, 7.3**

- [x] 7. 调度与事件
  - [x] 7.1 `scheduler.ts`：预警、超时、重复超时（加急频率）、超时转交、代理生效转移、退回滞留、跟进到期、日期类自动环节
    - _Requirements: 6.6, 8.3, 8.4, 8.5, 13.6, 16.2_
  - [x] 7.2 `domain_events` 写入与载荷（含 `urgent`）
    - _Requirements: 3.4, 19.1, 19.2_

- [x] 8. 接口
  - [x] 8.1 流程配置读写、完成条件清单、工作日历
    - _Requirements: 1.1–1.8, 2.2, 8.1_
  - [x] 8.2 合同流程操作与任务处理接口（设计文档 API 表）
    - _Requirements: 3–6, 9–12_
  - [x] 8.3 跟踪列表、卡点看板、日报数据、流程轴
    - _Requirements: 13.1–13.6, 14.1–14.3_
  - [x] 8.4 催办、跟进、负责人移交
    - _Requirements: 15.1–15.3, 16.1–16.3, 17.1, 17.2_
  - [x] 8.5 初始化：示例流程与工作日历种子；处理人为空时拒绝提交并通知管理员
    - _Requirements: 18.1, 18.2_
  - [x] 8.6 API 集成测试 `tests/contract-flow.api.test.ts`（设计文档 10 组场景）
  - [x] 8.7 更新 `docs/validation-matrix.md` 第 14 节

- [x] 9. 前端
  - [x] 9.1 合同流程配置页（环节卡片、拖动排序、四栏配置、变更环节选择）
    - _Requirements: 1.1–1.8_
  - [x] 9.2 合同跟踪页（我负责的 / 待我处理 / 卡点看板）
    - _Requirements: 13.4, 14.1, 14.2, 15.1_
  - [x] 9.3 流程轴与任务操作面板；提交对话框（预览、加急）
    - _Requirements: 3.1, 3.4, 4.1–4.4, 5.1, 5.2, 6.5, 13.5_
  - [x] 9.4 代录线下审批、管理员干预、撤销审核、变更 / 终止入口
    - _Requirements: 10.1, 11.1, 12.4, 12.5, 12.6_
  - [x] 9.5 合同列表显示当前环节与处理人；跟进记录面板；工作日历页
    - _Requirements: 13.4, 16.1, 8.1_

- [x] 10. Checkpoint：全部测试通过（直接改审核状态的现有用例改用 `approveContractViaFlow`）
