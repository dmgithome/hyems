# 项目结构

```
equipflow-ems/
├── App.tsx                 # 主应用组件，Tab 路由
├── index.tsx               # React 入口
├── types.ts                # 所有 TypeScript 接口和枚举
├── components/             # React 组件 (20+)
│   ├── Layout.tsx          # 侧边栏 + 头部布局
│   ├── Dashboard.tsx       # 统计图表仪表盘
│   ├── DeviceList.tsx      # 设备管理（含分页）
│   ├── ContractList.tsx    # 采购/销售合同
│   ├── InventoryTable.tsx  # 库存总览
│   ├── RepairList.tsx      # 维修工单
│   ├── ReturnList.tsx      # 退货/RMA 管理
│   ├── LoanList.tsx        # 设备借出
│   ├── Modal.tsx           # 通用弹窗组件
│   ├── Pagination.tsx      # 分页组件
│   └── ...                 # 其他功能组件
├── services/
│   ├── api.ts              # API 客户端（含本地降级）
│   └── mockDb.ts           # 本地存储模拟（未使用）
├── store/
│   └── useStore.ts         # Zustand 全局状态
├── backend/
│   ├── server.ts           # Express API 服务器 (~1600 行)
│   ├── schema.sql          # 数据库结构参考
│   ├── seed.sql            # 种子数据参考
│   └── ems.db              # SQLite 数据库文件
├── tests/                  # 属性测试
│   └── *.property.test.ts
└── 配置文件
    ├── vite.config.ts
    ├── tsconfig.json
    └── package.json
```

## 关键模式

- **单文件后端**：所有 API 路由在 `backend/server.ts`
- **集中类型定义**：所有接口在 `types.ts`
- **Tab 导航**：App.tsx 通过 `activeTab` 状态切换视图
- **API 降级**：`services/api.ts` 在后端不可用时降级到 localStorage
- **枚举驱动 UI**：下拉框数据来自 `enum_types`/`enum_items` 表
- **自定义字段**：通过 `custom_field_definitions` 扩展实体字段

## 数据库表 (SQLite)

核心表：`companies`, `products`, `devices`, `inventory_summary`
合同表：`purchase_contracts`, `sales_contracts`, `*_contract_lines`
财务表：`payment_records`, `receipt_records`, `invoice_records`
服务表：`repair_tickets`, `return_orders`, `loan_orders`
配置表：`enum_types`, `enum_items`, `custom_field_definitions`
审计表：`contract_logs`, `operation_logs`, `stock_movements`
