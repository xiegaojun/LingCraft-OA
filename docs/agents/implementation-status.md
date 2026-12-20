# Implementation status & handoff

LingCraft-OA v1 的 `/implement-spec` 收尾交接（更新于 2026-12-18）。
Spec：GitHub Issue #1；票：#2–#18（17 张，均为它的子 issue）**已全部实现、合并进集成分支并关闭**。
集成分支：`feat/lingcraft-oa-v1`（已推送 origin）。`main` 仍是 Initial commit，收尾时再合（`/pr` 或合入 `main`）。

## v2 实施（/implement-spec #19，进行中）

- Spec：Issue #19；子票 #20–#39（20 张，`ready-for-agent`，原生 sub-issue + blocked-by 依赖；前沿见 #19 的 Tickets 表格）。
- 术语：`GLOSSARY.md` 已更新（主部门、标签页、待办浮窗、工作台、按钮定义/配置、标准/自定义按钮、子表单、草稿、隐藏域、带出字段、文件/文件夹/文件管理、设置、主题）。
- 决策：ADR-0006（双主题）、ADR-0007（文件本地磁盘+UUID 直链）、ADR-0008（子表单 JSON 列）、ADR-0009（按钮定义+配置两层）、ADR-0010（自定义按钮/事件执行用户 JS）；文档改动已提交（2535d99）。
- 进度（已合并 19/20；原始 20 张中仅剩 #39；#34 拆分为 #40/#41/#42：三张拆分票均已合并，#34 伞票待编排者关闭）：

| 票 | 内容 | 合并提交 |
|---|---|---|
| #20 | 缺陷修复（退出图标/加载动效/自动填充/流程关闭/看板 resize） | 8b64914 |
| #25 | 管理列表通用增强（分页/搜索重置/勾选/批量删除/数据源筛选） | 9553654 |
| #31 | 条件运算符扩展（15 运算符、字段类型白名单、前端值控件、旧配置兼容） | 249a23b（+兼容修复 9f9a475） |
| #21 | 双主题与设置模块（双主题令牌/调色板、设置菜单与偏好 API、桌面偏好迁移） | e033dd4（+修复 7f87ac4） |
| #24 | 桌面待办浮窗（权限/设置门控、共享流程详情抽屉、轮询与用户隔离） | 365ebab（+修复 f638d4c、e4b10c3） |
| #23 | 文件管理（文件域本地磁盘+UUID 直链、日期归档、文件管理页、头像接入） | c2e35d8 |
| #27 | 菜单图标三来源（文字/Element 图标/上传图片，菜单表单+全站渲染） | 1cc4843 |
| #28 | 按钮定义目录、按钮管理改造与菜单按钮配置（内置标准按钮种子/配置存储/默认与级联/兼容迁移） | 2e4f0f7 |
| #29 | 角色权限树与按钮权限语义（聚合按钮配置树、有效权限码、v1 迁移、运行时校验） | b981a8b |
| #22 | 窗口模型改造（默认 1000×600、持久化规则、窗口内标签页、移除虚拟窗口） | 11b30a6（+修复 18734bb，提交审批成功后自动关闭子标签并刷新父列表） |
| #26 | 用户多部门/组织多负责人与拖拽/弹窗选择器业务组件（含身份证、在线、拼音联动） | cf3c5c4（+格式化修复 77725f4，顺带修正 #27 遗留的 menu-icons-legacy 测试格式） |
| #30 | JS 执行器、按钮业务组件与动作 API（表单/视图 api、ctx、自定义按钮执行、组件事件） | ae2f173 |
| #32 | 表单设计增强（流程绑定、草稿/合并提交、审批记录、子表单、隐藏域带出、按钮配置、自动最大化） | 80b0ec6 |
| #36 | 流程设计增强（出线按钮人工分支、退回按钮、数据源筛选、自动最大化） | 922941a |
| #38 | 工作台（流程中心改名、草稿页签、页签内搜索与草稿编辑） | 23c8c66 |
| #33 | 表单设计器复刻（一）（开源缺失字段、布局/辅助组件、组件与表单配置、公式/条件表达式、JSON 导入导出） | 8056bbb（+修复 fe02120） |
| #35 | 视图设计增强（显式 JOIN、字段全量、搜索控件、选择模式、按钮配置） | eb4ff41 |
| #40 | Pro 复刻（二A）：高级表单、数据表格与弹层组件（拆分自 #34） | e460493 |
| #41 | Pro 复刻（二B）：ECharts 10 种与 Mermaid 9 种图表组件 + 共享渲染适配器（拆分自 #34） | aef971f |
| #42 | Pro 复刻（二C）：展示/辅助/布局/模板组件（拆分自 #34） | d1f9c48 |
| #37 | 看板设计增强（新 ECharts 图表、数据卡片、Mermaid 9 种、自动最大化） | ec6bdc9 |

- 状态：进行中；下一前沿见 Spec #19。续做游标（本机）见 `F:\LingCraft-OA-wt\PROGRESS.md`。

## 已完成（全部 17 张票已合并进集成分支并关闭）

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
| #12 | 视图组合表单与自定义 API 数据源 | 1670560 |
| #13 | 流程设计器、最简审批与流程中心 | b060049 |
| #14 | 审批人类型、或签/会签与条件分支 | 42ba692 |
| #15 | 驳回与退回线、转交、撤回、重新提交 | 34260c5 |
| #16 | 抄送节点与「抄送我的」 | b0ee850 |
| #17 | 看板设计器、看板运行时与看板菜单内容类型 | 179c8cb |
| #7 | 个人中心 | 135ab36 |
| #18 | 视觉打磨（原票写液态玻璃；按新哑光方向重写 prompt） | ce50c97 |

另：`8b73417` 为用户视觉改版（**实体哑光控制台**、琥珀高亮、任务栏应用搜索、无顶栏、Dock→任务栏）——设计方向已从 spec 的液态玻璃改为哑光控制台；后续 UI（尤其 #18）按此为准。基础文档提交 `faf2ef3`（AGENTS.md / GLOSSARY.md / docs/agents / docs/adr）。

## 集成分支收尾：两轴 code-review 修复（Standards + Spec）

`/code-review`（2026-12-18）后的修复提交（均在 `feat/lingcraft-oa-v1`）：

| 提交 | 内容 |
|---|---|
| 3837af7 | 流程 DSL 规范命名：`multiMode` 为 `or`（或签，默认）/ `and`（会签）；审批人/抄送人类型 `user`（兼容旧版输入别名 `any`/`all`/`users` 并规范化为规范值；运行时同样兼容旧实例快照）；设计器新节点默认或签 |
| 4df541f | 审批引擎幂等竞态：提交审批（记录 `flow_status` 原子占位）、同意/驳回/转交（待办 CAS 认领 + 实例 CAS 推进）、撤回（实例 CAS）均改为原子条件更新，并发重复请求不会重复建实例/待办/审批历史（新增并发幂等测试） |
| d01718f | 按钮权限绕过修复：记录写接口（新增/更新/删除）必须携带 `X-Menu-Id`（admin 绕过）；表单菜单入口需该菜单权限，视图菜单入口还需对应按钮权限码且视图数据源须为该表单，入口不匹配 403；`FormRuntimeView` 写记录按窗口菜单上下文携带 `X-Menu-Id`；「提交审批」按钮按 `menu:<menuId>:submit` 按钮权限显示 |
| 203edea | 个人中心接口去掉额外的 `profile` 菜单权限断言（仅需登录且只能操作本人；菜单图标仍由 `/api/menus/mine` 按菜单权限过滤） |
| 7b73aa1 | 用户选择器改为按部门分组的树形选择（`/api/form-options/users` 新增 `userTree`，部门分组节点不可选，未归属部门的启用用户归入「未分配部门」分组；运行时改用 `el-tree-select`） |
| 本文档提交 | 更新交接文档与 README（补充跨域 X-Frame-Options 检测的已知限制） |

未在本次修复范围内（接受为已知取舍 / 限制）：Standards 评审中的若干判断性重复（judgement-call duplications，不改）；外链跨域嵌入失败检测受同源策略限制（已在 README「已知限制」说明）。

## 剩余票（历史记录：已全部完成）

以下为收尾前的剩余票清单（#12–#18、#7），均已按顺序完成、合并并关闭，保留作历史记录：

| 票 | 内容 | 依赖 | 状态 |
|---|---|---|---|
| #12 | 视图组合表单与自定义 API 数据源 | #10, #11 | 已完成（1670560） |
| #13 | 流程设计器、最简审批与流程中心 | #6, #8 | 已完成（b060049） |
| #14 | 审批人类型、或签/会签与条件分支 | #5, #6, #13 | 已完成（42ba692） |
| #15 | 驳回与退回线、转交、撤回、重新提交 | #13 | 已完成（34260c5） |
| #16 | 抄送节点与「抄送我的」 | #13 | 已完成（b0ee850） |
| #17 | 看板设计器、看板运行时与看板菜单内容类型 | #8 | 已完成（179c8cb） |
| #7 | 个人中心 | #3 | 已完成（135ab36） |
| #18 | 视觉打磨 | 多个 UI 票 | 已完成（ce50c97） |

## 每票编排流程（/implement-spec 约定，历史记录）

> 持久化经验（拆票、token 纪律、长命令规则、合并检查、worktree 清理）见 `docs/agents/orchestration-playbook.md`。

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

## 已落地约定（后续维护会用到）

- 内置 11 菜单：`content_type='builtin'` + 稳定 `code`；业务内容类型 `external | form | view | dashboard`。form/view 菜单保存时自动生成默认按钮：form → `menu:<id>:submit`；view → `menu:<id>:add|edit|delete`；dashboard 不生成默认按钮。
- 权限：`perm` 模块 `PermissionService`；`/api/auth/me`（及登录）返回 `menuIds`/`menuCodes`/`buttonCodes`；系统管理 API 按菜单 code 做 403（user-manage / org-manage / role-manage / app-manage / button-manage / form-design / view-design / dashboard-design）；业务记录写接口（新增/更新/删除）必须携带请求头 `X-Menu-Id`：表单菜单入口（目标为该表单）需该菜单权限，视图菜单入口（视图数据源为该表单）还需对应按钮权限码 `menu:<menuId>:add|edit|delete`，入口不匹配/缺失 403；流程「提交审批」需 `X-Menu-Id` 对应 `menu:<menuId>:submit` 按钮权限（普通用户缺失 403）；个人中心接口仅需登录且只能操作本人（菜单图标仍由 `/api/menus/mine` 过滤）；admin 超管绕过。
- 表单（#8/#9/#10）：`/api/forms` + `/api/forms/:id/records`；字段类型 `input|textarea|number|date|datetime|radio|checkbox|select|multiSelect|switch|userSelect|deptSelect|relation|serial`；受控 DDL（ADR-0002：可加列/改类型、不可删列、软删表单不 DROP 表）；`hidden` 隐藏/停用；运行时用自研 Element Plus 渲染器（与 form-create renderer 的等价偏差）；`serial_counter` 表生成流水号；`/api/form-options/{users,depts,records/:formId}`（其中 `/users` 同时返回扁平 `users` 与按部门分组的树形 `userTree`，用户选择器为树形选择）。
- 视图（#11/#12/#35）：`/api/views`（`view-design` 权限）+ `GET /api/views/:id/data`（分页 + 结构化筛选，白名单 + 参数化 SQL）；数据源 `single | join | api`；菜单 type=view + 目标校验 + 默认按钮；前端视图设计器/运行时；`GET /api/forms/:id` 对表单/视图菜单持有者放行。视图增强（#35）：`joins` 显式关联（`[{ alias, formId, leftField, rightField }]`，LEFT JOIN，非法 400；空数组回退旧关系字段自动 JOIN，别名寻址 `alias.field`/`relation.target`）；列与筛选白名单含业务组件派生显示字段（`<列名>Name/Names/Title`）与系统字段（id/createdAt/updatedAt/createdBy/updatedBy/flowStatus/flowInstanceId）；搜索控件 `input|number|select|multiSelect|date|datetime|switch|user|dept|relation` 按字段组件默认映射；`selectionMode: none|single|multi`（默认 multi）；视图 `buttons` 配置（默认 新增/编辑/删除/查看，位置 toolbar/row）与统一运行时按钮 `GET /api/views/:id/buttons?menuId=`（标准按钮有效码 `menu:<menuId>:<action>`，自定义按钮定义 code，兼容菜单按钮配置；admin 返回全部）；「查看」行操作经 `openFormTab(readOnly)` 只读打开表单子标签。
- 流程（#13–#16，ADR-0004 自研审批引擎 + 自有 JSON DSL + LogicFlow 画布）：节点 `start | approval | cc | condition | end`；审批人 `user | role | deptLeader | initiatorSelect`；抄送人 `user | role`；多人审批方式 `multiMode: or（或签，默认）| and（会签）`（输入兼容旧别名 `any`/`all`/`users` 并规范化为规范值）；条件运算符集合与视图筛选一致（eq/ne/contains/gt/gte/lt/lte/between）；退回线 `type: 'return'`；提交/同意/驳回/转交/撤回使用原子条件更新（CAS）保证并发幂等；业务表系统列 `flow_status`（默认 `none`）/`flow_instance_id`；元数据表 `flow_def`/`flow_instance`/`flow_task`/`flow_approval_record`/`flow_route`/`flow_cc_record`。
- 看板（#17）：`dashboard_def` + `/api/dashboards(/preview|/:id/data)`（`dashboard-design` 权限；看板菜单持有者可读 `GET /:id` 与 `/:id/data`），`echarts` + `grid-layout-plus`。
- 角色/用户（#5/#6）：sys_role / sys_user_role / sys_role_menu / sys_role_button；被用户引用的角色不可删（400）；删菜单/按钮/角色/用户级联清理授权关系；`/api/menus/mine` 按菜单权限过滤。
- 视觉主题「玄岩 · 哑光控制台」（#18）：令牌见 `web/src/styles/desktop.css`（`--desktop-*` 与 `--lc-*`）与 `web/src/styles/console.css`；不使用 `backdrop-filter`/玻璃效果。

## 已知坑/注意

- 子代理轮次上限 150。长票（#6/#8/#11）接近上限 → prompt 必须要求「每个纵向切片变绿就 commit」+ token 纪律（只跑相关测试文件；全量 Seam A / typecheck / build / Seam B 只收尾各跑一次；输出 `| tail -30`；不读整份 issue #1；不做整仓 grep）。#11 的合并子代理曾在 E2E 调试上耗尽 2 小时/150 轮 → merger prompt 加时间盒（失败先分类：测试适配 vs 产品 bug）。
- E2E/测试偶发：Seam A 高负载下偶发 `HookTimeoutError: Hook timed out in 60000ms`（Egg 启动慢）→ 单独重跑该文件即过（非产品 bug）；`roles.spec.ts` 曾有一次点击未生效 flake（复跑通过）。
- 新增 tegg 模块后 `server/.egg` 缓存不失效：`pretest` 已清；E2E 前 `pnpm --dir server run clean`。
- `pnpm install --frozen-lockfile` 若报 `ERR_PNPM_IGNORED_BUILDS`（core-js-pure）→ 已在 `pnpm-workspace.yaml` 的 allowBuilds 配 `core-js-pure: false`。
- 改版后 `form.spec.ts` 的设计器调色板用点击添加（`clickPaletteItem`）而非鼠标拖拽（任务栏改版后窗口变高、拖拽落点不稳）；`form-business.spec.ts` 仍用自带拖拽 helper；运行时用户/部门选择均为 `el-tree-select`（E2E 点击 `.el-tree-node__content`，切换两个树形弹层前先等待前一个弹层收起）。
- 若本机有 `pnpm dev` 在跑（7001/5173），测试仍用 7101/4273 与测试库，互不影响；合并/清理前留意不要杀掉用户进程。
- 外链嵌入的跨域检测限制见 README「已知限制」。

## 在新电脑继续

```bash
git clone https://github.com/xiegaojun/LingCraft-OA.git
cd LingCraft-OA && git checkout feat/lingcraft-oa-v1
pnpm install
pnpm dev   # 127.0.0.1:5173（被占用会递增），admin / 123456
```

v1 全部票（#2–#18）已完成并关闭；后续维护/增强请从新 issue 出发。
