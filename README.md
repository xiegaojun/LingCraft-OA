# LingCraft-OA

类桌面 OA 低代码平台：Egg 4 + TypeScript（`server/`）与 Vue 3 + TypeScript + Vite + Element Plus（`web/`）的单仓 pnpm workspace。完整规格见 GitHub Issue #1，术语见 `GLOSSARY.md`，架构决策见 `docs/adr/`。

## 环境要求

- Node.js 22.19.0（`nvm use 22.19.0`，`package.json` 要求 `>=22.18.0`）
- pnpm（workspace 包：`@lingcraft/server`、`@lingcraft/web`；根目录 `e2e/` 为 Playwright 测试）
- MySQL 9.x，默认 `127.0.0.1:3306`，账号 `root/123456`
  - 开发库 `LingCraft-OA`：需先存在（`CREATE DATABASE \`LingCraft-OA\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`），空库启动时 Egg 自动建表并种子 `admin/123456`
  - 测试库 `LingCraft-OA-test`：由测试脚本自动创建/清空，与开发库隔离

## 快速开始

```bash
pnpm install
pnpm dev            # 并行启动后端 (http://127.0.0.1:7001) 与前端 (默认 http://127.0.0.1:5173，被占用时自动递增)
```

也可分别启动：`pnpm dev:server`、`pnpm dev:web`。浏览器打开前端地址，用 `admin / 123456` 登录后进入桌面壳：壁纸背景、11 个内置菜单图标（默认按菜单排序值排列）、底部 Dock、窗口层与桌面右键菜单。双击图标打开窗口（同一菜单单实例；未接入的内置菜单渲染占位页面），窗口支持拖拽移动、8 向缩放、最小化到 Dock（点击 Dock 恢复）、最大化/还原、刷新与关闭；窗口位置/大小/最大化/最小化状态与已打开窗口集合按用户持久化在 localStorage（键 `lingcraft_oa_desktop_<userId>`），刷新页面后恢复。桌面空白处右键：刷新、排序方式（名称/类型）、显示方式（大图标/小图标/列表）、打开应用管理。

「应用管理」窗口为菜单管理页面：table 列出全部菜单并可按名称搜索，支持新增/编辑/删除菜单（名称、图标、排序、内容类型、目标）；内置菜单不可删除，只可修改名称/图标/排序；本版本内容类型仅支持「外链」（表单/视图/看板标为「待接入」）。新建外链菜单后桌面立即出现图标，双击在窗口内以 iframe 打开；目标站点拒绝嵌入（同源被 X-Frame-Options/CSP 拒绝）、加载失败或超时时，回退为在浏览器新标签页打开并在窗口内提示（附手动「在新标签页打开」与「重试嵌入」）。「按钮管理」窗口为按钮管理页面：可按所属菜单筛选，新增/编辑/删除按钮（名称 + 全系统唯一权限码）。

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `pnpm typecheck` | 两个包的 TypeScript 类型检查 |
| `pnpm build` | 构建 `server`（`tsc` 就地输出 `.js`，已被 `.gitignore` 忽略）与 `web`（`vue-tsc` + `vite build` → `web/dist`） |
| `pnpm test:server` | Seam A：Vitest + 真实 MySQL 测试库 `LingCraft-OA-test` 的 HTTP API 集成测试（每个测试文件清库后启动真实 Egg 应用） |
| `PLAYWRIGHT_CHANNEL=chrome pnpm test:e2e` | Seam B：Playwright 启动真实后端（7101，测试库）与前端构建产物（4273，`vite preview`）的冒烟测试 |
| `pnpm test` | 依次运行 `test:server` 与 `test:e2e` |
| `pnpm reset:test-db` | 清空测试库 `LingCraft-OA-test` 的全部表（拒绝操作非 `*-test` 库） |
| `pnpm --filter @lingcraft/server run clean` | 删除 `server/` 下 `tsc` 就地生成的编译产物 |

> 若无法下载 Playwright 自带 Chromium（`pnpm exec playwright install chromium`），可用 `PLAYWRIGHT_CHANNEL=chrome`（或 `msedge`）复用系统浏览器。

## 环境变量（均有默认值）

- 后端：`PORT`（7001）、`MYSQL_HOST`、`MYSQL_PORT`、`MYSQL_USER`、`MYSQL_PASSWORD`、`MYSQL_DATABASE`（`LingCraft-OA`）、`MYSQL_DATABASE_TEST`（`LingCraft-OA-test`）、`JWT_SECRET`
- 前端：`WEB_PORT`（5173）、`WEB_PREVIEW_PORT`（4173）、`API_PROXY_TARGET`（`http://127.0.0.1:7001`，Vite dev/preview 将 `/api` 代理到此）
- Seam B：`E2E_SERVER_PORT`（7101）、`E2E_WEB_PORT`（4273）、`PLAYWRIGHT_CHANNEL`

## 约定

- API 前缀 `/api`，响应统一 `{ code, message, data }`，成功 `code = 0`；错误 `code` 与 HTTP 状态码一致（400 参数错误 / 401 未认证 / 403 停用或无权限 / 404 不存在 / 500 内部错误）。
- 认证（ADR-0001）：`Authorization: Bearer <token>`，JWT 有效期 24h，不使用 Cookie；前端将令牌存于 localStorage，收到 401 时清除令牌并跳回登录页。
- 鉴权中间件保护 `/api` 下除 `config.default.ts` 中 `auth.publicPaths`（登录、登出）外的全部接口，并把当前用户挂到 `ctx.currentUser`。
- 启动引导（`server/app.ts`）：`willReady` 时 `realm.sync()` 自动创建缺失的元数据表；`sys_user` 为空时种子内置超管 `admin/123456`（bcryptjs 哈希，`is_builtin = 1`）；按内置 `code` 幂等补齐 11 个内置菜单（缺失才创建，不覆盖已有名称/图标/排序），重复启动不重复种子。
- 菜单：`GET /api/menus` 返回全部菜单（菜单管理列表），`GET /api/menus/mine` 返回当前用户可见的菜单（桌面图标数据源），均按排序值升序（目前返回全部菜单，角色菜单权限过滤在 #6 接入）；`POST /api/menus`、`PUT /api/menus/:id`、`DELETE /api/menus/:id` 为菜单增删改。内置菜单 `content_type = 'builtin'`、带稳定 `code`（如 `app-manage`），不可删除，只可修改名称/图标/排序；自定义菜单本票仅支持 `external`（`target` 必须是合法 http(s) URL，其余内容类型返回 400「待接入」）；删除菜单级联清理其按钮（角色授权关系在 #6 接入后需一并清理），不删除被引用的表单/视图/看板定义。
- 按钮：`GET /api/buttons`（可选 `?menuId=` 按所属菜单筛选）、`POST /api/buttons`、`PUT /api/buttons/:id`、`DELETE /api/buttons/:id`；权限码全系统唯一（重复返回 400 明确报错），自定义权限码格式为 `<模块>:<动作>`（如 `order:export`）；`sys_button` 表随启动自动创建，暂无种子按钮（表单/视图菜单的默认按钮生成随对应票接入）。
- Seam A 的 `pretest` 会清理 `server/.egg` 缓存：tegg 的模块清单缓存只在配置/锁文件变化时失效，新增 `app/module/*` 后不清理会漏加载新模块。
