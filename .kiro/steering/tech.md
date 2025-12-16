# 技术栈与构建系统

## 包管理器
- **pnpm** (v10.20.0) - 所有包操作使用 `pnpm`

## 前端
- React 19 + TypeScript 5.8
- Vite 6 (开发服务器端口 3000)
- Zustand 4.5 状态管理
- React Hook Form + Zod 表单验证
- Recharts 数据可视化
- Lucide React 图标库
- Tailwind CSS (CDN 引入)
- Sonner 消息提示

## 后端
- Express 5 (端口 3001)
- better-sqlite3 (SQLite，WAL 模式)
- tsx 执行 TypeScript

## 测试
- Vitest + fast-check 属性测试

## 常用命令

```bash
# 开发
pnpm run dev           # 前端开发服务器 (端口 3000)
pnpm run dev:backend   # 后端 Express 服务器 (端口 3001)

# 构建与预览
pnpm run build         # 生产构建
pnpm run preview       # 预览生产构建

# 测试
pnpm run test          # 运行测试 (vitest --run)
pnpm run test:watch    # 监听模式
```

## API 架构
- REST API 地址：`http://localhost:3001/api`
- 前端在后端不可用时降级到 localStorage
- 路径别名：`@/*` 映射到项目根目录

## TypeScript 配置
- Target: ES2022
- Module: ESNext，bundler 解析
- JSX: react-jsx
- 未启用严格模式

## 语言偏好
- 与用户交流时使用**简体中文**回答
- 所有生成的文档、注释、说明也使用**简体中文**编写
