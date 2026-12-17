# Implementation status & handoff

LingCraft-OA v1 的 `/implement-spec` 执行交接（更新于 2026-12-17，换机前）。
Spec：GitHub Issue #1；票：#2–#18 均为它的子 issue（`ready-for-agent`、原生 blocked-by）；**依赖/frontier 以 GitHub issue 为准**。
集成分支：`feat/lingcraft-oa-v1`（已推送 origin）。`main` 仍是 Initial commit，收尾时再合。

## 已完成（已合并进集成分支并关闭的票）

| 票 | 内容 | 合并提交 |
|---|---|---|
| #2 | 工程骨架与登录到桌面（walking skeleton） | 6fe3074 |
| #3 | 桌面壳与窗口管理器 | b663996 |
| #4 | 菜单管理与按钮管理 | aca0464 |
| #5 | 组织架构与用户管理 | 71a7b5f |
| #6 | 角色管理与权限生效 | 1c4de43 |
| #8 | 表单设计器、建表与表单运行时 | b013196（+依赖修复 9f5bdcc） |
| #9 | 表单受控演进 | 86a80e1 |
| #10 | 表单业务组件 | ca3985a |
| #11 | 视图设计器与单表单视图运行时 | 6292d6d（+E2E 适配 6542a47） |

另：`8b73417` 为用户视觉改版（**实体哑光控制台**、琥珀高亮、任务栏应用搜索、无顶栏、Dock→任务栏）——设计方向已从 spec 的液态玻璃改为哑光控制台；后续 UI（尤其 #18）按此为准。基础文档提交 `faf2ef3`（AGENTS.md / GLOSSARY.md / docs/agents / docs/adr）。

## 剩余票（8 张）

| 票 | 内容 | 依赖 | 备注 |
|---|---|---|---|
| #12 | 视图组合表单与自定义 API 数据源 | #10, #11 | frontier，下一步 |
| #13 | 流程设计器、最简审批与流程中心 | #6, #8 | frontier |
| #14 | 审批人类型、或签/会签与条件分支 | #5, #6, #13 | 依赖 #13 |
| #15 | 驳回与退回线、转交、撤回、重新提交 | #13 | 依赖 #13 |
| #16 | 抄送节点与「抄送我的」 | #13 | 依赖 #13 |
| #17 | 看板设计器、看板运行时与看板菜单内容类型 | #8 | frontier |
| #7 | 个人中心 | #3 | frontier（小票） |
| #18 | 视觉打磨（原票写的是液态玻璃；按新哑光方向重写 prompt） | 多个 UI 票 | 最后 |

建议顺序：#12 → #13 → #14 → #15 → #16 → #17 → #7 → #18（#7 可插空）。

## 每票编排流程（/implement-spec 约定）

1. worktree：`git worktree add <WT_ROOT>/ticket-NN -b ticket/NN-slug feat/lingcraft-oa-v1`（旧机 `WT_ROOT=F:/LingCraft-OA-wt`，新机按盘符自定）。
2. 后台启动**实施子代理**（fresh context）：prompt 指向 `gh issue view NN` + `GLOSSARY.md` + ADR + 现有代码/README；调用 Skill `tdd`；只测两个 seam；带 token 纪律；不得 push / 改 issue / 直接合并；完成前 `git merge feat/lingcraft-oa-v1`。
3. 后台启动**合并子代理**（主仓库 `F:/LingCraft-OA`）：`git merge --no-ff ticket/NN-slug`，解冲突，复跑 Seam A / typecheck / build / Seam B（`PLAYWRIGHT_CHANNEL=chrome`）；不得 push。
4. 编排者 `gh issue comment <NN>` + `gh issue close <NN>` → 下一个 frontier。
5. 全部完成后：集成分支跑 `/code-review`，修复；清理 worktree（`git worktree remove` + `git worktree prune`）；按需 `/pr` 或合入 `main`。

串行执行（所有 worktree 共用 MySQL 测试库与 E2E 端口，避免冲突）。

## 环境与命令

- **Node 22.19+**（Egg 4 要求 `>=22.18`，package.json engines）；若默认 node 是旧版：`export PATH="<node22安装路径>:$PATH"`（旧机为 `/d/nvm/v22.19.0`）或 `nvm use 22.x`。换终端不保留 export。
- pnpm；**MySQL**（默认 127.0.0.1:3306 root/123456，env `MYSQL_HOST/PORT/USER/PASSWORD/DATABASE` 可覆盖）；开发库 `LingCraft-OA`（utf8mb4，须存在；空库启动自动建表 + 种子 admin/123456、部门「总部」、11 个内置菜单）；测试库 `LingCraft-OA-test`（测试自动建/清，勿动其他库）。
- **Chrome** + `PLAYWRIGHT_CHANNEL=chrome`（Playwright 自带 Chromium 未安装/下载不通）；E2E 端口 7101/4273，dev 端口 7001/5173（被占用时 Vite 自动递增）；访问用 `127.0.0.1`（`localhost` 的 IPv6 可能被占）。
- `gh` CLI 用于读/关 issue；github.com 直连不通时走代理 `http://127.0.0.1:7890`（`git -c http.proxy=http://127.0.0.1:7890 push`；`gh` 加 `HTTPS_PROXY`）；`api.github.com` 可直连。
- 常用命令：`pnpm install`；`pnpm dev`（admin/123456）；`pnpm test:server`（Seam A：Vitest + 真实 MySQL 测试库）；`PLAYWRIGHT_CHANNEL=chrome pnpm test:e2e`（Seam B）；`pnpm typecheck`；`pnpm build`；`pnpm reset:test-db`。

## 已落地约定（后续票会用到）

- 内置 11 菜单：`content_type='builtin'` + 稳定 `code`；业务内容类型 `external | form | view | dashboard`。form/view 菜单保存时自动生成默认按钮：form → `menu:<id>:submit`；view → `menu:<id>:add|edit|delete`。dashboard 待 #17。
- 权限：`perm` 模块 `PermissionService`；`/api/auth/me`（及登录）返回 `menuIds`/`menuCodes`/`buttonCodes`；系统管理 API 按菜单 code 做 403（user-manage / org-manage / role-manage / app-manage / button-manage / form-design / view-design）；业务记录动作接口用请求头 `X-Menu-Id` + 按钮权限码校验（视图行操作已接；表单「提交审批」`menu:<id>:submit` 留给 #13）；admin 超管绕过。
- 表单（#8/#9/#10）：`/api/forms` + `/api/forms/:id/records`；字段类型 `input|textarea|number|date|datetime|radio|checkbox|select|multiSelect|switch|userSelect|deptSelect|relation|serial`；受控 DDL（ADR-0002：可加列/改类型、不可删列、软删表单不 DROP 表）；`hidden` 隐藏/停用；运行时用自研 Element Plus 渲染器（与 form-create renderer 的等价偏差）；`serial_counter` 表生成流水号；`/api/form-options/{users,depts,records/:formId}`。
- 视图（#11）：`/api/views`（`view-design` 权限）+ `GET /api/views/:id/data`（分页 + 结构化筛选，白名单 + 参数化 SQL）；菜单 type=view + 目标校验 + 默认按钮；前端视图设计器/运行时；`GET /api/forms/:id` 对表单/视图菜单持有者放行。
- 流程：尚未实现（#13 起）；业务表已有 `flow_status`（默认 `none`）/`flow_instance_id` 系统列；审批引擎自研（ADR-0004：自有 JSON DSL + LogicFlow 画布）；条件运算符集合与视图筛选一致（eq/ne/contains/gt/gte/lt/lte/between）。
- 角色/用户（#5/#6）：sys_role / sys_user_role / sys_role_menu / sys_role_button；被用户引用的角色不可删（400）；删菜单/按钮/角色/用户级联清理授权关系；`/api/menus/mine` 按菜单权限过滤。

## 已知坑/注意

- 子代理轮次上限 150。长票（#6/#8/#11）接近上限 → prompt 必须要求「每个纵向切片变绿就 commit」+ token 纪律（只跑相关测试文件；全量 Seam A / typecheck / build / Seam B 只收尾各跑一次；输出 `| tail -30`；不读整份 issue #1；不做整仓 grep）。#11 的合并子代理曾在 E2E 调试上耗尽 2 小时/150 轮 → merger prompt 加时间盒（失败先分类：测试适配 vs 产品 bug）。
- E2E/测试偶发：Seam A 高负载下偶发 `HookTimeoutError: Hook timed out in 60000ms`（Egg 启动慢）→ 单独重跑该文件即过（非产品 bug）；`roles.spec.ts` 曾有一次点击未生效 flake（复跑通过，收尾 code-review 可关注）。
- 新增 tegg 模块后 `server/.egg` 缓存不失效：`pretest` 已清；E2E 前 `pnpm --dir server run clean`。
- `pnpm install --frozen-lockfile` 若报 `ERR_PNPM_IGNORED_BUILDS`（core-js-pure）→ 已在 `pnpm-workspace.yaml` 的 allowBuilds 配 `core-js-pure: false`。
- 改版后 `form.spec.ts` 的设计器调色板用点击添加（`clickPaletteItem`）而非鼠标拖拽（任务栏改版后窗口变高、拖拽落点不稳）；`form-business.spec.ts` 仍用自带拖拽 helper。
- 若本机有 `pnpm dev` 在跑（7001/5173），测试仍用 7101/4273 与测试库，互不影响；合并/清理前留意不要杀掉用户进程。

## 在新电脑继续

```bash
git clone https://github.com/xiegaojun/LingCraft-OA.git
cd LingCraft-OA && git checkout feat/lingcraft-oa-v1
pnpm install
pnpm dev   # 127.0.0.1:5173（被占用会递增），admin / 123456
```

新 Qoder 会话提示词：

> 继续 LingCraft-OA 的 /implement-spec：先读 `docs/agents/implementation-status.md`、`GLOSSARY.md` 与 GitHub issues #1–#18；按 blocked-by 找 frontier（下一条 #12），沿用同一套 worktree → 实施子代理 → 合并子代理 → 关 issue 流程。
