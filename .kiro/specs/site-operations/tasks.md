# 实现计划

- [ ] 1. 规则层
  - [ ] 1.1 `shared/domain/repairSla.ts`：`predictLevel`、`slaState`、`escalationTargets`；属性测试 Property 2、3
    - _Requirements: 11.1, 11.2, 11.5, 11.7, 12.3_
    - **Validates: Requirements 11.1, 11.2, 11.5**
  - [ ] 1.2 `shared/domain/siteOps.ts`：截止日规则解析、计划唯一键、检查项判定（数值范围、关键项去向）、考核合格判定、追加更正规则
    - _Requirements: 5.1, 6.1, 7.2, 7.3, 15.2_
  - [ ] 1.3 `shared/domain/assessment.ts`：29～38 判定、月报 13 项计算；属性测试 Property 6、7
    - _Requirements: 17.1, 18.1_
    - **Validates: Requirements 17.1, 17.3, 18.1**

- [ ] 2. 数据库
  - [ ] 2.1 新建运维档案、位置、验收、检查项、计划规则、计划、记录、结果、院方确认、异常、分级规则、维修日志、送修单、培训、签到、成绩、新进人员、SPD 核查、月报各表
    - _Requirements: 1.1, 2.1, 4.1, 5.1, 6.1, 7.6, 8.1, 9.1, 10.5, 14.1, 15.1, 16.1, 18.1_
  - [ ] 2.2 扩展 `products`、`devices`、`repair_tickets`；枚举 `DEVICE_CATEGORY`；S1 权限清单追加 5 个权限点
    - _Requirements: 3.1, 3.2, 10.1, 11.1_
  - [ ] 2.3 种子：检查项（HW-TZ-01 拆分 97 条）、默认计划规则、默认分级规则、默认验收测试项、默认考核评分项
    - _Requirements: 4.2, 5.2, 6.2, 11.1, 15.1_

- [ ] 3. 维修模式修正（先做，影响现有行为）
  - [ ] 3.1 报修与完成按 `repair_mode` 处理设备状态；返厂三种去向
    - _Requirements: 10.1–10.4, 10.6_
  - [ ] 3.2 属性测试 Property 5；更新现有维修测试
    - **Validates: Requirements 10.2, 10.6**

- [ ] 4. Checkpoint：现有全部测试通过

- [ ] 5. 档案、位置、运行状态、验收
  - [ ] 5.1 运维档案与位置接口；档案不完整提醒；改工程师时转交
    - _Requirements: 1.1, 1.2, 1.3, 2.1, 2.2, 2.3_
  - [ ] 5.2 运行状态驱动（出库 → 待安装、停用 / 恢复 / 搬迁 / 撤出）
    - _Requirements: 3.2, 3.3, 3.4, 13.1–13.4_
  - [ ] 5.3 安装验收：试运行、院方确认、通过联动（设备在用、维保、计划、S2 `ACCEPTANCE_DONE`、S3 `ACCEPTANCE`）、遗留项、重验、撤销
    - _Requirements: 4.1–4.7_

- [ ] 6. 巡查养护
  - [ ] 6.1 检查项与计划规则管理
    - _Requirements: 5.1, 5.3, 6.1_
  - [ ] 6.2 `planner.ts` 计划生成、取消、改派、调整；属性测试 Property 1
    - _Requirements: 6.2–6.6_
    - **Validates: Requirements 6.2, 6.3, 6.4**
  - [ ] 6.3 记录开始（扫码、更新 `last_seen_at`）、逐项保存、提交（关键项、证书、PDF）、找不到设备、更正与作废；属性测试 Property 8
    - _Requirements: 7.1–7.7_
    - **Validates: Requirements 7.7, 14.3, 15.4**
  - [ ] 6.4 院方确认：现场签名、短信链接、公开接口、重发、异议、未确认关闭；属性测试 Property 4
    - _Requirements: 8.1–8.6_
    - **Validates: Requirements 8.1, 8.2**
  - [ ] 6.5 异常跟踪
    - _Requirements: 9.1–9.4_

- [ ] 7. 维修时限
  - [ ] 7.1 响应、到场扫码、挂起 / 恢复、已恢复（院方确认关闭）、调级、改模式、改派、取消；维修日志
    - _Requirements: 11.3–11.6, 12.1, 12.2, 12.4, 12.5_
  - [ ] 7.2 时限调度：预警、超时、两级升级；一级必达
    - _Requirements: 11.7, 12.3_
  - [ ] 7.3 送修单与超期提醒
    - _Requirements: 10.5_

- [ ] 8. 培训考核与 SPD 核查
  - [ ] 8.1 培训、签到二维码与公开签到、讲师补录与作废、导出 HW-BD-09 / 10
    - _Requirements: 14.1–14.4_
  - [ ] 8.2 考核评分、合格判定、补考、成绩更正、新进人员
    - _Requirements: 15.1–15.5_
  - [ ] 8.3 SPD 月度核查待办与填写
    - _Requirements: 16.1, 16.2, 16.3_

- [ ] 9. 看板、证据包、月报、台账
  - [ ] 9.1 考核看板接口与证据包 ZIP
    - _Requirements: 17.1, 17.2, 17.3_
  - [ ] 9.2 月报生成、编辑、定稿；HW-TZ-01～03 台账导出；年度计划导出
    - _Requirements: 18.1, 18.2, 18.3_

- [ ] 10. 调度与事件
  - [ ] 10.1 `site/scheduler.ts` 全部定时任务；事件写入（含必达标记）
    - _Requirements: 19.1, 19.2_

- [ ] 11. 前端
  - [ ] 11.1 电脑端：运维档案、位置、产品设备类别、检查项、计划规则、验收单、计划总览、记录查询、异常、维修时限视图、送修单、培训、SPD 核查、考核看板、月报
    - _Requirements: 1–18_
  - [ ] 11.2 手机端：我的计划、执行、院方签名、短信确认页、维修处理、验收、讲师端与签到页、我的异常、驻场核查
    - _Requirements: 4.4, 7.1–7.5, 8.1, 11.3–11.6, 14.2, 16.1_

- [ ] 12. 文档与验收
  - [ ] 12.1 API 集成测试 `tests/site-operations.api.test.ts`（设计文档 7 组场景）
  - [ ] 12.2 更新 `docs/validation-matrix.md` 第 18 节；第 5 节维修工单按维修模式调整
  - [ ] 12.3 Checkpoint：全部测试通过
