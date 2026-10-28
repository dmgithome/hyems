# 实现计划

- [ ] 0. 部署前提（与开发并行，由使用者负责）
  - [ ] 0.1 准备已备案的 HTTPS 域名与服务器；认证服务号；配置网页授权域名、JS 安全域名、IP 白名单；申请 3 个模板消息
  - [ ] 0.2 开通短信签名与模板；准备 SMTP 账号
  - [ ] 0.3 `services/api.ts` base URL 改为相对路径 `/api`，配置反向代理

- [ ] 1. 规则层
  - [ ] 1.1 `shared/domain/notify.ts`：接收人展开、免打扰判断、合并分组、短信兜底判断、去重键
    - _Requirements: 4.2, 5.2, 6.2, 6.3, 7.1, 7.2, 7.3_
  - [ ] 1.2 属性测试：Property 1 合并、Property 2 免打扰、Property 3 短信兜底、Property 4 不重复
    - **Validates: Requirements 4.2, 5.1, 5.2, 6.1–6.3, 7.1–7.3**
  - [ ] 1.3 `shared/domain/deviceCode.ts`：签名、解析、校验；属性测试 Property 5
    - **Validates: Requirements 12.2, 13.1**

- [ ] 2. 数据库
  - [ ] 2.1 新建 `reminder_rules`、`notifications`、`notification_deliveries`、`user_notify_prefs`、`idempotency_keys`、`public_report_limits`
    - _Requirements: 3.1, 4.3, 5.2, 6.1, 18.3_
  - [ ] 2.2 扩展现有表：`users` 加免打扰时段；`repair_tickets` 加来源、报修人、时间点、重开次数；`devices` 加标签打印时间
    - _Requirements: 6.3, 13.3, 14.2, 12.4_
  - [ ] 2.3 提醒规则种子（需求 5.1 全部规则及默认参数、接收人、必达标记）；系统设置“售后电话”“运维负责人”
    - _Requirements: 5.1_

- [ ] 3. 通知中心
  - [ ] 3.1 渠道适配器：微信服务号（token 缓存、模板选择）、短信、邮件；未配置自动跳过
    - _Requirements: 4.1, 4.4_
  - [ ] 3.2 `dispatcher.ts`：事件 → 规则 → 接收人 → 消息 → 投递；合并与免打扰；发送与重试；必达短信兜底
    - _Requirements: 3.1, 4.2, 4.3, 7.1, 7.2, 7.3_
  - [ ] 3.3 `scanRules.ts`：维保、借出、出借合同、押金、维修未接单 / 过久、退货未处理
    - _Requirements: 5.1_
  - [ ] 3.4 `digest.ts`：早报、周报
    - _Requirements: 8.1, 8.2, 8.3_
  - [ ] 3.5 消息中心、个人设置、提醒规则管理接口（规则只影响提醒，不触碰业务状态）
    - _Requirements: 3.1–3.4, 5.2, 5.3, 6.1–6.3_

- [ ] 4. Checkpoint：`runDispatcherOnce` 驱动的通知集成测试通过（渠道用测试替身）

- [ ] 5. 微信与扫码
  - [ ] 5.1 网页授权回调、绑定 / 解绑、自动登录（S1 `MOBILE` 会话）
    - _Requirements: 1.1–1.4_
  - [ ] 5.2 JS-SDK 签名接口
    - _Requirements: 11.1_
  - [ ] 5.3 扫码解析、设备卡接口（按权限与金额权限裁剪、可执行操作）
    - _Requirements: 11.1–11.4_
  - [ ] 5.4 设备标签打印（电脑端），入库完成提示打印
    - _Requirements: 12.1–12.4_

- [ ] 6. 维修与公开报修
  - [ ] 6.1 调整 `POST /api/repairs`（编号生成、客户推导、来源、分类可空）与状态规则（完成前必填、重新打开）；更新 `tests/repair-category.property.test.ts`、`validation-matrix.md` 第 5 节
    - _Requirements: 13.3, 14.3, 14.4_
  - [ ] 6.2 接单、记录、完成、重新打开接口；设备时间线补充
    - _Requirements: 14.1, 14.2, 14.5_
  - [ ] 6.3 公开简卡、公开报修、公开照片上传；限流、重复报修、短信回执
    - _Requirements: 13.1–13.5_
  - [ ] 6.4 属性测试：Property 6 公开字段白名单、Property 8 维修状态流转
    - **Validates: Requirements 13.1, 14.2, 14.3, 14.4**

- [ ] 7. 手机业务接口
  - [ ] 7.1 首页聚合
    - _Requirements: 2.1–2.5_
  - [ ] 7.2 出入库待办列表；位置更新
    - _Requirements: 15.1, 17.1, 17.2_
  - [ ] 7.3 幂等中间件（`X-Request-Id`）；属性测试 Property 7
    - **Validates: Requirements 18.3**
  - [ ] 7.4 API 集成测试 `tests/mobile-notify.api.test.ts`

- [ ] 8. 手机前端（`mobile.html` + `mobile/`）
  - [ ] 8.1 框架：入口、hash 路由、底部导航、登录与微信自动登录、权限过滤
    - _Requirements: 1.1, 1.2, 2.5_
  - [ ] 8.2 首页、消息中心、我的（代理、提醒设置、解绑）
    - _Requirements: 2.1–2.4, 3.2, 3.3, 6.1, 6.3, 9.3_
  - [ ] 8.3 环节处理页（附件预览、拍照上传）、我的合同、合同详情、催办、跟进（语音输入）、登记收款
    - _Requirements: 9.1, 9.2, 9.4, 10.1–10.4_
  - [ ] 8.4 扫一扫、设备卡、公开简卡、报修、维修处理（草稿保存）
    - _Requirements: 11.1–11.3, 13.1, 13.2, 14.1, 14.2, 18.1, 18.2_
  - [ ] 8.5 连续扫码出入库（本机暂存）、借出、归还、退货收货、位置更新
    - _Requirements: 15.2, 15.3, 15.4, 16.1, 16.2, 16.3, 17.1_
  - [ ] 8.6 手机端 E2E（375×812 视口）

- [ ] 9. 文档
  - [ ] 9.1 更新 `docs/validation-matrix.md` 第 16 节；第 5 节维修工单规则调整

- [ ] 10. Checkpoint：全部测试通过；在真实服务号上验证一次推送、一次网页授权、一次扫码
