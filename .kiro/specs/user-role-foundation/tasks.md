# 实现计划

- [x] 1. 规则层
  - [x] 1.1 新建 `shared/domain/permissions.ts`：权限点清单、内置角色与默认权限、`AMOUNT_FIELDS`、`hasPermission`、`maskAmounts`、`containsAmountField`
    - _Requirements: 2.1, 2.2, 2.4, 8.1, 8.3_
  - [x] 1.2 新建 `shared/domain/org.ts`：`validateManagerAssignment`、`validateDepartmentParent`、`resolveActingHandler`、`validateDelegation`、`buildScopeFilter`
    - _Requirements: 1.3, 1.4, 3.1, 3.2, 6.2, 6.3_
  - [x] 1.3 属性测试：Property 1 权限并集、Property 6 金额脱敏
    - **Validates: Requirements 2.4, 8.1**
  - [x] 1.4 属性测试：Property 2 上下级无环、Property 4 代理解析
    - **Validates: Requirements 1.3, 1.4, 6.2, 6.3**

- [x] 2. 数据库
  - [x] 2.1 在 `initSchema` 新增 7 张表与索引
    - _Requirements: 1.1, 2.2, 3.1, 4.1, 6.1_
  - [x] 2.2 扩展现有表：日志、财务、库存流水表加 `operator_id`；合同及售后单据加 `created_by_id`、`owner_id`、`approved_by_id`；`custom_field_definitions` 加 `is_amount`
    - _Requirements: 5.4, 9.2_
  - [x] 2.3 内置角色与权限写入（幂等：已存在则只补缺失权限，不覆盖管理员的修改）
    - _Requirements: 2.2_
  - [x] 2.4 首次启动按 `EMS_ADMIN_MOBILE`、`EMS_ADMIN_PASSWORD` 创建管理员；未设置时拒绝启动
    - _Requirements: 9.1_

- [x] 3. 认证
  - [x] 3.1 密码哈希与校验工具（scrypt、timingSafeEqual、强度校验）
    - _Requirements: 4.6_
  - [x] 3.2 `/api/auth/login`、`/logout`、`/me`、`/change-password`；失败计数与锁定
    - _Requirements: 4.1, 4.2, 4.4_
  - [x] 3.3 `authenticate` 中间件：白名单、Cookie 解析、过期与续期、`EMS_AUTH_MODE=off`
    - _Requirements: 4.3, 4.5, 9.3_
  - [x] 3.4 CORS `credentials`，`services/api.ts` 加 `credentials: 'include'`，401 时跳登录
    - _Requirements: 4.5_

- [x] 4. Checkpoint：登录可用，现有测试在 `EMS_AUTH_MODE=off` 下全部通过

- [x] 5. 组织与角色管理接口
  - [x] 5.1 部门 CRUD、用户 CRUD、重置密码
    - _Requirements: 1.1, 1.2, 1.4, 1.5, 1.6_
  - [x] 5.2 角色 CRUD、权限点列表
    - _Requirements: 2.2, 2.3_
  - [x] 5.3 代理设置与取消；代理生效写日志（待办转移由 S2 调度执行）
    - _Requirements: 6.1, 6.2, 6.4, 6.5_
  - [x] 5.4 停用预览与交接停用（事务内转交待办、合同负责人、下属上级）
    - _Requirements: 7.1, 7.2, 7.3, 7.4_
  - [x] 5.5 属性测试：Property 7 停用即失效
    - **Validates: Requirements 4.4, 7.4**

- [x] 6. 现有路由接入
  - [x] 6.1 全部写接口改用 `req.user` 写 `operator` / `operator_id`，忽略请求体 `operator`；合同写 `created_by_id`、`owner_id`、`approved_by_id`
    - _Requirements: 5.1, 5.2, 5.3_
  - [x] 6.2 按设计文档的路由权限表逐个加 `requirePermission`
    - _Requirements: 2.5_
  - [x] 6.3 列表与详情接入 `buildScopeFilter`，范围外返回 404
    - _Requirements: 3.3, 3.4, 3.5, 3.6_
  - [x] 6.4 响应统一经过 `maskAmounts`；无金额权限提交金额字段返回 403
    - _Requirements: 8.1, 8.2, 8.4_
  - [x] 6.5 属性测试：Property 3 数据范围、Property 5 操作人不可伪造
    - **Validates: Requirements 3.2, 3.4, 5.1, 5.2**
  - [x] 6.6 更新 `docs/validation-matrix.md`：每个现有写接口补“权限”“操作人”两项；新增第 13 节组织与认证接口

- [x] 7. 前端
  - [x] 7.1 `LoginPage`、首次改密、`useStore.currentUser`、`Can` 组件
    - _Requirements: 4.1, 2.6_
  - [x] 7.2 `Layout` 菜单按权限过滤，顶部用户信息与退出
    - _Requirements: 2.6_
  - [x] 7.3 用户、部门、角色管理页；`UserPicker`；代理设置
    - _Requirements: 1.1, 2.2, 6.1_
  - [x] 7.4 合同表单增加“合同负责人”；无金额权限时隐藏金额列和金额输入
    - _Requirements: 5.4, 8.1_

- [x] 8. Checkpoint：`EMS_AUTH_MODE=on` 下跑通核心合同流程测试，所有测试通过
