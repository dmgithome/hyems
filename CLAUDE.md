# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 构建命令

```bash
# 包管理器: pnpm

# 开发
npm run dev             # 前端开发服务器 (端口 3000)
npm run dev:backend     # 后端 Express 服务器 (端口 3001)

# 构建
npm run build           # Vite 生产构建
npm run preview         # 预览生产构建
```

## 项目架构

**技术栈**: React 19 + TypeScript 5.8, Vite 6, Express 5, SQLite (better-sqlite3)

**Monorepo 结构** (pnpm workspace):
```
hyems/
├── frontend/           # React 前端
│   ├── App.tsx         # 主应用组件
│   ├── components/     # 20 个 React 组件
│   ├── services/api.ts # API 客户端 (含 localStorage 降级)
│   └── store/          # Zustand 状态管理
├── backend/
│   ├── server.ts       # Express 服务器 (1256 行)
│   ├── schema.sql      # 数据库结构
│   └── ems.db          # SQLite 数据库
```

**前端组件** (`components/`):
- `Dashboard.tsx` - 数据可视化仪表盘 (Recharts)
- `Layout.tsx` - 侧边栏 + 头部布局
- `DeviceList.tsx` - 设备管理
- `ContractList.tsx` - 采购/销售合同
- `RepairList.tsx` - 维修工单
- `InventoryTable.tsx` - 库存概览
- `CustomFieldManager.tsx` - 动态字段配置

**状态管理**: Zustand + React Hook Form + Zod 验证

**UI 库**: Tailwind CSS (CDN) + Lucide React 图标

## 数据库

**SQLite** (WAL 模式) 表结构:
- `companies` - 供应商/合作伙伴
- `products` - 产品型号 (支持 BOM)
- `devices` - 设备实例 (序列号)
- `inventory_summary` - 库存汇总
- `purchase_contracts` / `sales_contracts` - 合同管理
- `repairs`, `returns`, `loans` - 售后服务
- `enum_types`, `enum_items` - 数据字典
- `custom_field_definitions` - 动态字段定义

## 特性

**API 降级**: 后端不可用时自动切换到 localStorage 模拟存储

**端口**:
- 前端: `http://localhost:3000`
- 后端 API: `http://localhost:3001/api`

**界面语言**: 简体中文
