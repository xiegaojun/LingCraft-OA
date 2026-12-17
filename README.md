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

也可分别启动：`pnpm dev:server`、`pnpm dev:web`。浏览器打开前端地址，用 `admin / 123456` 登录后进入桌面壳：哑光深色壁纸、11 个内置菜单图标（默认按菜单排序值排列）、底部任务栏（无顶栏；含菜单搜索、已打开窗口、时钟与当前用户/退出登录）、窗口层与桌面右键菜单。双击图标打开窗口（同一菜单单实例；未接入的内置菜单渲染占位页面），窗口支持拖拽移动、8 向缩放、最小化到任务栏（点击任务栏项恢复）、最大化/还原、刷新与关闭；窗口位置/大小/最大化/最小化状态与已打开窗口集合按用户持久化在 localStorage（键 `lingcraft_oa_desktop_<userId>`），刷新页面后恢复。任务栏搜索框输入即按名称/编码过滤菜单（`↑↓` 选择、`Enter` 打开、`Esc` 清空/关闭，按 `/` 快捷聚焦）。桌面空白处右键：刷新、排序方式（名称/类型）、显示方式（大图标/小图标/列表）、打开应用管理。

「应用管理」窗口为菜单管理页面：table 列出全部菜单并可按名称搜索，支持新增/编辑/删除菜单（名称、图标、排序、内容类型、目标）；内置菜单不可删除，只可修改名称/图标/排序；内容类型支持「外链」（目标为 http(s) URL）与「表单」（选择目标表单），视图/看板标为「待接入」。新建「表单」菜单时自动生成默认按钮 `menu:<menuId>:submit`（名称「提交审批」，`isDefault = true`）。新建外链菜单后桌面立即出现图标，双击在窗口内以 iframe 打开；目标站点拒绝嵌入（同源被 X-Frame-Options/CSP 拒绝）、加载失败或超时时，回退为在浏览器新标签页打开并在窗口内提示（附手动「在新标签页打开」与「重试嵌入」）。「按钮管理」窗口为按钮管理页面：可按所属菜单筛选，新增/编辑/删除按钮（名称 + 全系统唯一权限码）。

「表单设计」窗口为表单设计页面：table 列出全部未删除的表单定义并可按名称/表名搜索，支持新增、编辑与删除（删除仅软删表单定义元数据，不删除已建业务表）；新增/编辑进入内嵌 `@form-create/designer`（Vue 3）的设计器，左侧调色板提供 10 个预设原子组件（单行文本、多行文本、数字、日期、日期时间、单选、多选、下拉单选、下拉多选、开关）、3 个组合组件（分组、分栏、标签页）与 4 个业务组件（用户选择、部门选择、关联表单、流水号），右侧可编辑字段属性（中文标签、列名、必填、默认值、占位提示、选项；关联表单可配置「目标表单」，流水号可配置「流水号前缀」）；设计器 JSON 仅作为 schema 来源，保存前规范化为我方字段元数据与布局，由后端校验并建表。内容类型为「表单」的菜单双击后在窗口内打开表单运行时页面（新增录入；路由带 `recordId` 时为编辑模式），按规范化 schema 渲染分组/分栏/标签页与 Element Plus 字段控件（业务组件：用户选择下拉仅列启用用户、部门树选择、关联表单下拉列出目标表单未删除记录并显示推导标题、流水号只读展示并在保存后回填生成值；已选值不在候选项中时以服务端回显名称兜底，缺失时显示「记录不存在或已删除 #id」），保存写入业务记录并提示成功；窗口刷新按钮重新挂载组件并重置表单。

「组织架构」窗口为部门树页面：多级**部门**树，支持新增（顶级/子部门）、编辑、删除、调整上级（不可选择自身或下级部门）、排序与设置**负责人**；部门下存在子部门或用户时不可删除并提示原因。「用户管理」窗口为用户管理页面：用户列表可按账号/姓名/手机/邮箱/部门搜索，支持新增、编辑、启用/停用、重置密码、分配部门与「分配角色」（多选）；账号全局唯一；内置超管 `admin` 不可删除、不可停用、不可修改账号（前端禁用 + 服务端强制），被停用用户无法登录；用户权限为其全部角色权限的并集。「角色管理」窗口为角色管理页面：角色列表可按名称/备注搜索并显示菜单权限数、按钮权限数与引用用户数，支持新增、编辑、删除角色，勾选**菜单权限**（全部菜单）与**按钮权限**（按所属菜单分组展示、可按所属菜单筛选）并保存；角色名称唯一；被用户引用的角色不可删除并提示先取消用户的该角色。

**权限生效**：桌面图标来自 `GET /api/menus/mine`，只返回当前用户拥有**菜单权限**的菜单（所有角色菜单权限的并集，按菜单排序值升序；`个人中心` 同样受菜单权限控制），未分配角色的普通用户桌面无图标；系统管理类 API 校验对应的系统菜单权限，缺失时返回 403 统一响应（`{ code: 403, message: '无权限访问「…」', data: null }`）：用户管理 API → `user-manage`、组织架构（部门）API → `org-manage`、角色管理 API → `role-manage`、应用管理（菜单 CRUD）API → `app-manage`、按钮管理 API → `button-manage`、表单设计（表单定义 CRUD）API → `form-design`；内置超管 `admin` 绕过所有权限校验（始终可见全部菜单并通过全部校验，不受角色限制）；`/api/auth/me` 与登录响应返回 `menuIds`（可访问菜单 id）、`menuCodes`（可访问内置菜单 code）、`buttonCodes`（按钮权限码并集，admin 为全部按钮权限码）；授权变更后用户刷新页面或重新调用 `/api/auth/me`、`/api/menus/mine` 即可见菜单变化（无需重新登录）。各系统管理页面所需的跨模块下拉数据改由各自 modules 的 options 接口提供（均要求对应菜单权限）：`GET /api/roles/grant-options`（全部菜单 + 全部按钮）、`GET /api/users/options`（部门树 + 角色列表）、`GET /api/depts/options`（用户列表）、`GET /api/buttons/options`（全部菜单）、`GET /api/menus/options`（表单列表）。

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
- 鉴权中间件保护 `/api` 下除 `config.default.ts` 中 `auth.publicPaths`（登录、登出）外的全部接口，并把当前用户挂到 `ctx.currentUser`；`/api/auth/me` 仅需登录并返回当前用户权限（`menuIds`/`menuCodes`/`buttonCodes`）；系统管理接口的菜单级权限校验由各 Controller 调用 `PermissionService.assertMenuCode` 完成（无权限 403；`admin` 绕过）。
- 启动引导（`server/app.ts`）：`willReady` 时先为旧库的 `sys_user` 幂等补齐新增列（`dept_id`/`phone`/`email`，`realm.sync()` 不改动已存在的表），再 `realm.sync()` 自动创建缺失的元数据表；`sys_user` 为空时种子内置超管 `admin/123456`（bcryptjs 哈希，`is_builtin = 1`）；`sys_dept` 为空时种子默认根部门「总部」（`sort = 10`），且 admin 未分配部门时归属「总部」；按内置 `code` 幂等补齐 11 个内置菜单（缺失才创建，不覆盖已有名称/图标/排序），重复启动不重复种子。
- 部门（组织架构）：`GET /api/depts/tree` 返回部门树（根部门数组，子部门按 `sort` 升序、同值按 id 升序；节点含 `leaderId`/`leaderName`/`userCount` 直属用户数/`children`）；`POST /api/depts`、`PUT /api/depts/:id`、`DELETE /api/depts/:id` 为部门增删改。字段：`name`（必填，≤64）、`parentId`（`null` 为根部门；须存在）、`sort`（整数，默认 0）、`leaderId`（用户 id，须存在，可为 `null`）。调整上级时禁止选择自身（`非法的上级部门：不能将部门设置为自己的上级`）或自身下级（`非法的上级部门：不能将部门移动到其下级部门`）；删除时存在子部门返回 400「该部门下存在子部门，无法删除」，存在用户返回 400「该部门下存在用户，无法删除」。
- 用户：`GET /api/users`（可选 `?keyword=` 按账号/姓名/手机/邮箱模糊搜索）、`GET /api/users/options`（部门树 + 角色候选项）、`POST /api/users`、`PUT /api/users/:id`（编辑/启用停用/分配部门/分配角色）、`POST /api/users/:id/reset-password`（`{ password }`）、`DELETE /api/users/:id`；以上均需 `user-manage` 菜单权限。字段：`username`（必填、全局唯一、≤64、不可含空白）、`name`（必填、≤64）、`password`（仅新增/重置密码，6-64 字符，bcryptjs 哈希存储）、`phone`（≤32）、`email`（≤128，格式校验）、`deptId`（须存在，可为 `null`）、`status`（`enabled | disabled`，默认 `enabled`）、`roleIds`（角色 id 数组，可多选，元素须存在且去重；新增缺省为空、编辑时提交即整体替换所分配角色）；响应不含密码哈希，含 `roleIds` 与 `roleNames`（按角色 id 升序）。重复账号返回 400「账号「xxx」已存在」；角色不存在返回 400「角色不存在」；内置超管 `admin` 不可删除（400「内置超管 admin 不可删除」）、不可停用（400「内置超管 admin 不可停用」）、不可修改账号（400「内置超管 admin 不可修改账号」）；删除用户会清理其担任的部门负责人引用与角色关联；停用用户登录返回 403「账号已停用，请联系管理员」，其已签发令牌再访问受保护接口返回 401。
- 角色：`GET /api/roles`（角色列表，含 `menuIds`/`buttonIds`/`userCount`）、`GET /api/roles/:id`、`GET /api/roles/grant-options`（授权候选项：全部菜单与全部按钮）、`POST /api/roles`、`PUT /api/roles/:id`、`DELETE /api/roles/:id`；以上均需 `role-manage` 菜单权限。字段：`name`（必填、≤64、全局唯一，重复返回 400「角色名称「xxx」已存在」）、`remark`（可选、≤255，空串视为 `null`）、`menuIds`（菜单权限 id 数组，须均存在）、`buttonIds`（按钮权限 id 数组，须均存在）；创建可同时保存授权，编辑时 `menuIds`/`buttonIds` 提交即整体替换该集合（未提交的保持不变）。删除被用户引用的角色返回 400「角色「xxx」已分配给用户，无法删除，请先取消用户的该角色」；删除角色、删除按钮或删除菜单时级联清理相应的角色-按钮/角色-菜单授权关联（角色本身保留）。用户权限 = 全部角色菜单权限与按钮权限的并集；`admin` 绕过角色限制。
- 菜单：`GET /api/menus` 返回全部菜单（菜单管理列表）、`GET /api/menus/options` 返回 `{ forms }` 表单候选项；`GET /api/menus/mine` 返回当前用户可见的菜单（桌面图标数据源，仅需登录，按用户菜单权限过滤；admin 返回全部菜单），均按排序值升序；`POST /api/menus`、`PUT /api/menus/:id`、`DELETE /api/menus/:id` 为菜单增删改（除 `/mine` 外均需 `app-manage` 菜单权限）。内置菜单 `content_type = 'builtin'`、带稳定 `code`（如 `app-manage`），不可删除，只可修改名称/图标/排序；自定义菜单支持 `external`（`target` 必须是合法 http(s) URL）与 `form`（`target` 为目标表单 id，须存在且未软删，响应附 `targetName` 表单名称）；视图/看板内容类型返回 400「待接入」。新建表单类菜单（或表单类菜单保存时）幂等生成默认按钮 `menu:<菜单id>:submit`（名称「提交审批」、`isDefault = true`）；删除菜单级联清理其按钮及角色对该菜单与这些按钮的授权关系，不删除被引用的表单/视图/看板定义。
- 按钮：`GET /api/buttons`（可选 `?menuId=` 按所属菜单筛选）、`GET /api/buttons/options`（`{ menus }` 全部菜单候选项）、`POST /api/buttons`、`PUT /api/buttons/:id`、`DELETE /api/buttons/:id`；均需 `button-manage` 菜单权限。权限码全系统唯一（重复返回 400 明确报错），自定义权限码格式为 `<模块>:<动作>`（如 `order:export`）；`sys_button` 表随启动自动创建；表单类菜单自动生成默认按钮 `menu:<menuId>:submit`；删除按钮级联清理角色对该按钮的授权关系。
- 表单定义：`GET /api/forms`（可选 `?keyword=` 按名称/表名模糊搜索，排除已软删）、`GET /api/forms/:id`、`POST /api/forms`、`PUT /api/forms/:id`、`DELETE /api/forms/:id`。表单定义 CRUD 需 `form-design` 菜单权限；`GET /api/forms/:id` 额外允许拥有指向该表单的表单类菜单权限的用户读取（表单运行时按定义渲染）。保存字段 `name`（列名 `[a-z][a-z0-9_]*`、表单内唯一、非系统列、非 MySQL 保留字）、`label`（中文标签，必填）、`type`（白名单：`input | textarea | number | date | datetime | radio | checkbox | select | multiSelect | switch | userSelect | deptSelect | relation | serial`）、`required`、`defaultValue`、`placeholder`、`options`（选项类字段必填，`{ label, value }` 且 value 不重复）；业务组件字段额外属性：`relation` 必填 `targetFormId`（须指向存在且未软删的表单，否则 400「关联表单字段「…」的目标表单不存在」或「…必须选择目标表单」）、`serial` 可选 `serialPrefix`（去首尾空白、最长 32 字符，默认空串），业务组件不支持默认值（入参忽略）；布局 `layout` 为节点数组（`field` / `group` / `grid`（`cols` 1-6 与 `cells`） / `tabs`），要求每个字段被引用且仅一次，省略时按字段顺序生成；设计器未知属性一律忽略。表名默认 `lc_form_<id>` 或手填（`[a-z][a-z0-9_]*`、非保留字、全局唯一且不得与已有物理表重名）；新建表单保存后执行受控 `CREATE TABLE`，自动带系统列 `id`（自增主键）、`created_by`、`created_at`、`updated_by`、`updated_at`、`is_deleted`、`flow_status`（默认 `none`）、`flow_instance_id`（可空）；字段列类型映射：`input` VARCHAR(255)、`textarea` TEXT、`number` DECIMAL(18,4)、`date` DATE、`datetime` DATETIME、`radio`/`select` VARCHAR(64)、`checkbox`/`multiSelect` JSON、`switch` TINYINT(1)、`userSelect`/`deptSelect`/`relation` BIGINT、`serial` VARCHAR(64)，物理列均可空、必填由应用层校验；字段元数据含 `hidden`（默认 `false`）。编辑表单可改名称、布局与字段属性（标签/必填/默认值/占位提示/选项/隐藏），表名不可修改；字段演进（ADR-0002）：新增字段执行 `ADD COLUMN`（旧记录该列为空且可继续读写）；修改字段类型执行 `MODIFY COLUMN`（成功时旧数据按新类型读回；转换失败返回 400「字段「xxx」类型转换失败：…」，先执行单条原子 `ALTER TABLE` 成功后才落库元数据，失败时字段定义、布局与物理列保持原状）；不允许删除字段列——请求字段列表缺少既有列返回 400「字段「xxx」不可删除，只能隐藏/停用」，不提供删除列接口；字段只能设为 `hidden: true` 隐藏/停用（不删列、不删数据，`hidden: false` 可恢复），隐藏字段运行时不显示、新增/更新记录忽略其输入（新增该列为 NULL、不套用默认值、不参与必填校验），物理列与历史数据保留，记录详情/列表仍返回历史值。删除表单仅软删元数据，永不 DROP 业务表，表名仍被占用。
- 表单记录：`GET /api/forms/:id/records`（`?page=` 默认 1、`?pageSize=` 默认 20 最大 100，返回 `{ list, total, page, pageSize }`，排除 `is_deleted = 1`，按创建时间与 id 倒序）、`GET /api/forms/:id/records/:recordId`、`POST /api/forms/:id/records`、`PUT /api/forms/:id/records/:recordId`（部分字段更新）、`DELETE /api/forms/:id/records/:recordId`（软删）。入参按字段元数据校验（必填、类型、选项、长度、数字范围），缺省字段使用字段默认值；隐藏字段的新增/更新入参被忽略（不校验、不写库），响应仍返回其历史值；记录响应包含所有字段值（按列名）与系统字段 `id`/`createdBy`/`createdAt`/`updatedBy`/`updatedAt`/`flowStatus`/`flowInstanceId`，新增/更新/软删写入 JWT 当前用户的 `created_by`/`updated_by` 与时间；已软删表单的记录接口返回 404；表单记录运行时接口仅需登录（业务动作的按钮级权限校验在后续票接入，用户按钮权限码已由 `/api/auth/me` 下发）。
- 表单业务组件：`userSelect`（用户选择）存用户 ID（BIGINT），仅接受存在且启用的用户（更新时与库中现值相同则跳过校验，避免用户停用后阻塞其它字段更新），记录响应附 `<列名>Name` 用户姓名（用户已删除为 null）；`deptSelect`（部门选择）存部门 ID（BIGINT），部门须存在，响应附 `<列名>Name` 部门名称（部门已删除为 null）；`relation`（关联表单）存目标记录 ID（BIGINT），新增/更新须目标表单未软删且目标记录未软删（否则 400「字段「…」关联的记录不存在」或「字段「…」关联的目标表单不存在」），响应附 `<列名>Title` 目标记录标题（目标记录或目标表单之后被软删时标题为 null，即空展示，不阻塞其它字段更新）；**目标记录标题推导规则**（统一用于记录响应与关联选项）：按目标表单字段顺序取第一个非空的单行文本/多行文本字段值 → 否则第一个有值的单选/下拉单选字段取选项显示文本（无匹配取原值）→ 否则第一个有值的数字/日期/日期时间/流水号字段的格式化值 → 以上皆无时回退为「记录 #<记录id>」；`serial`（流水号）列为 VARCHAR(64)，新增记录时由后端生成「前缀 + 日期(YYYYMMDD，本地时区) + 当日补零序号（至少 4 位）」，客户端传入值及更新提交的流水号一律忽略；同表单内唯一（按表单+字段+日期独立计数），序号计数器存元数据表 `serial_counter`（主键 `form_id` + `field_name` + `counter_date`），以 `INSERT ... ON DUPLICATE KEY UPDATE current_value = LAST_INSERT_ID(current_value + 1)` 单语句原子自增保证并发安全，删除记录不回收序号；保存含流水号字段的表单时幂等创建 `serial_counter`。业务组件运行时选项接口（仅需登录，无管理菜单权限的普通用户亦可访问）：`GET /api/form-options/users` 返回 `{ users: [{ id, name }] }` 启用用户（按 id 升序）、`GET /api/form-options/depts` 返回 `{ depts: DeptTreeNode[] }` 部门树、`GET /api/form-options/records/:formId` 返回 `{ records: [{ id, title }] }` 目标表单未软删记录（按 id 倒序最多 100 条，标题按上述规则推导；表单不存在返回 404）。
- 前端表单设计器与运行时：`web/src/views/form/` 下 `FormManageView`（列表/搜索/新增/编辑/删除）、`FormDesigner`（内嵌 `@form-create/designer`，调色板仅暴露约定组件（原子/组合/业务组件；业务组件可配置目标表单与流水号前缀）并扩展「默认值」属性；编辑已保存表单时拖入组件即新增字段，右侧「字段演进」面板可修改已保存字段的类型与隐藏/停用，改类型保存前弹出数据转换风险确认）、`form-schema.ts`（设计器 JSON ↔ 我方规范化字段/布局，支持已保存字段的类型/隐藏覆盖与业务属性 targetFormId/serialPrefix 往返）、`FormRuntimeView` + `RuntimeLayoutNode`（按规范化 schema 用 Element Plus 渲染录入/编辑表单，跳过隐藏字段：不渲染、不参与必填校验、不提交；业务组件按需加载 `/api/form-options/*` 候选项，用户/部门/关联表单存 ID 并回显名称/标题，流水号只读并在保存后回填）；设计器与运行时依赖 `@form-create/designer`、`@form-create/element-ui`（自签 `pnpm-lock.yaml` 已更新）。
- Seam A 的 `pretest` 会清理 `server/.egg` 缓存：tegg 的模块清单缓存只在配置/锁文件变化时失效，新增 `app/module/*` 后不清理会漏加载新模块。
