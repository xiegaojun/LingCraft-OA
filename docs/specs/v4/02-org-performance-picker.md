# 子票 2：导入库结构治理、查询与认证性能优化、部门成员模型与全局用户选择组件

Part of v4 总 Spec（`docs/specs/v4/00-spec.md` 第 9、10、11 条）。必读：`CODING_STANDARDS.md`、`GLOSSARY.md`、ADR-0014、`README.md` 中部门/用户/分页约定、`docs/specs/v4/00-spec.md` 完整性能与选择器口径。

背景实测事实（供定位，不必重查全部）：本机开发库 `LingCraft-OA` 有 551 部门 / 11,925 用户 / 17,937 条 `sys_user_dept`，这三张表物理上**无 PK、无自增、无索引**，`id int` 可空，时间列是含 `16/12/2026 17:08:22` 与 ISO 混合格式的 `varchar(50)`，`last_seen_at` 多为 `''`，`password_hash varchar(64)`，collation 有冲突日志。`SysUser.find()` 全量 Bone 实例化约 210ms；`/api/form-options/users` 一次执行 4 次全量用户查询并下发数 MB JSON；`UserService.toUserItems` 连查询 1 个人也全量拉 4 张关系表；`auth.ts` 每个受保护请求先全表扫 `SysUser.findOne` 再全表扫 `UPDATE last_seen_at`；`PermissionService` 全量拉角色/菜单/按钮授权表在 JS 里 filter；Flow 审批人 `<el-select multiple filterable>` 挂 11,925 `<el-option>` 触发 Element Plus 2.14.9 `optionsArray` O(N²) 与响应式追踪，真实浏览器实测拖出审批节点主线程卡死约 58 秒（CPU profile 确认）。

## 切片 A：核心表结构治理（先做并 commit）

1. 新增幂等结构治理模块（如 `server/app/module/bootstrap/lib/schema-hardening.ts` 或 `server/app/lib/` 合适位置）与 CLI 入口 `server/scripts/harden-schema.mjs`，并在 `server/package.json` 加脚本 `db:harden`。
   - 支持 `check`（只读预检报告：每张表 PK/auto_increment/索引/列类型/collation 现状；NULL/重复 id、重复 username、重复 `(user_id,dept_id)` 关系、同用户多条 `is_primary=1`、无法解析的时间字符串统计）与 `apply`（先调用 `mysqldump` 完整备份到指定备份目录并校验非空后才执行 DDL，报告备份路径）。
   - `apply` 规则：保留所有现存用户/部门/关系 ID 不变；`sys_user`、`sys_dept`、`sys_user_dept` 的 `id` 转 `BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY` 并调整 auto_increment 下界；`username` 加唯一索引；`sys_user_dept` `(user_id,dept_id)` 加唯一索引（仅对完全重复的关系行合并，保持该用户原有主部门标记语义，若同用户多条 `is_primary=1` 保留 `dept_id` 最小者为主并同步 `sys_user.dept_id`）；补常用查询索引（`sys_user(status,id)`、`sys_user(dept_id)`、`sys_dept(parent_id)`、`sys_dept(sort,id)`、`sys_user_dept(dept_id,user_id)`、`sys_dept_leader(dept_id,user_id)` 与 `(user_id)`、`sys_user_role(user_id,role_id)` 与 `(role_id,user_id)`、`sys_role_menu(role_id,menu_id)`、`sys_role_button(role_id,config_id)` 等，先查 `information_schema.STATISTICS` 幂等跳过已存在同名/同列索引）；`password_hash` 放宽 `VARCHAR(255)`；时间列安全迁移到 `DATETIME(3)`（先把 `DD/MM/YYYY HH:mm:ss` 解析转 ISO 临时值，再改列类型，`''`/非法空串转 NULL）；表与字符列 collation 统一 `utf8mb4_unicode_ci`。硬错误（重复 username、非空但无法解析时间、ID 冲突/为 NULL 无法安全修复）预检即中止并打印明细，绝不删用户/部门数据。
2. 在 `app.ts` `willReady` 早期（现有 `ensureLegacy*Columns` 与 `realm.sync()` 之前或与之协调的顺序，保证 Leoric 模型能正常工作）加轻量幂等检查：对缺 PK/自增的导入旧表执行上述安全治理（启动场景备份：若本机配置了可写备份目录执行备份，开发/测试配置允许显式开关；确保空库新建表正常且重复启动零重复 DDL/零报错）。不要拖慢已治理库的启动（用 1–2 次 `information_schema` 聚合检查即可快速跳过）。
3. Seam A：新增测试在测试库中通过 SQL 把相关表改回模拟导入的残缺结构（先备份/在测试库内重建临时表数据后恢复，或用隔离测试库表夹具测试纯函数/迁移 helper），验证预检识别、备份文件生成、apply 后 PK/索引/类型正确、原 ID 与行数不变、重复启动幂等，以及硬错误中止不丢数据。

## 切片 B：后端查询/认证/权限性能与基准脚本

1. `UserService.listUsers` 改为 SQL 分页：参数化 SQL（或 Leoric 参数化查询，禁止拼用户输入），`deptId` 语义保持「主部门或任一所属部门（含兼任）」，keyword 保持原有大小写不敏感模糊语义（账号/姓名/手机/邮箱/部门名）；用 SQL `COUNT(DISTINCT ...)` + `LIMIT/OFFSET` 只取当前页用户 ID 列表，再仅对当前页 ID 查询部门/角色关系组装 DTO，绝不再全量实例化 1.2 万 Bone。`toUserItems` 增加按 `userIds` 精确过滤关系的内部路径，`getUserItemOrThrow` 不再全量扫 4 表。显式不读取 `password_hash` 到 DTO（查询列裁剪）；提供 `GET /api/users/:id` 单用户详情接口（复用用户列表权限规则，返回编辑所需完整单用户字段）供编辑弹窗按需拉新数据（前端可切换使用，保留列表快照兼容）。
2. 新增轻量选择器接口（仅需登录，统一 `{ list, total, page, pageSize }` 包装）：
   - `GET /api/users/search`：参数 `keyword?`、`page`（默认 1）、`pageSize`（默认 20，支持 10/20/50/100，非法 400），只返回启用用户（选择器默认只要启用用户；如确需查看停用负责人由现有参数/单独逻辑处理）精简字段 `{ id, name, username, deptName, primaryDeptId, status }`；支持 `excludeIds`（逗号分隔数字或重复参数，过滤掉指定用户）。keyword 下推 SQL，默认按 `id` 排序分页。
   - `GET /api/users/brief?ids=1,2,...`：最多 200 个正整数 ID（超出 400），返回 `{ id, name, username, deptName, status }[]`（含停用用户以便回显已选停用负责人，或参数控制；文档写清）。
3. `DeptService.getDeptTree` 去全量用户查询：负责人姓名只查实际出现的 leaderIds 集合（SQL `IN` 参数化），`userCount` 用 SQL `GROUP BY` 聚合用户-部门关系并正确处理旧 `sys_user.dept_id` 回退逻辑（保持与现有 `dept-tree` 测试一致的口径）；`getDeptItemOrThrow` 只查单个部门的负责人与计数；`validateLeaderIds`/`validateDeptIds` 用 `IN` 精确查不拉全表。提供轻量部门树模式（如 `GET /api/depts/tree?basic=1` 或独立 `/api/depts/tree/basic` 仅需相应菜单/用户表单权限，不带全量用户扫描的负责人姓名/计数），供用户表单/部门选择使用；`/api/users/options` 改用轻量部门选项树 + 角色选项（保持原响应 `{ depts, roles }` 结构兼容）。`/api/depts/options` 为旧兼容保留但加缓存或明确调用方全部迁走，页面不再挂载即拉全量用户。
4. `FormOptionService.listUserTree`/`listEnabledUsers` 与 `/api/form-options/users`：调用方逐步迁走后，该旧接口仍需优化——用 SQL/rawQuery（`model: null` 避免 Bone 实例化）替代 4 次 `SysUser.find()`，修复负责人姓名/兼任部门口径一致性，并加进程内短 TTL（如 15s）缓存 + 用户/部门写操作主动失效。同时调整 `ViewRuntimeView`/`FlowDetailDrawer` 等不再白下载数 MB 再丢弃一半（见切片 C）。
5. 公共放大器治理：
   - `auth.ts`：`SysUser.findOne` 走 PK 且只取必要字段（id/status/lastSeenAt 等），`lastSeenAt` 仅当距上次记录 >60 秒或为 null 时才异步/节流更新（在线判断 15 分钟窗口保持正确；退出登录置离线逻辑不受影响；多并发同时请求用条件 UPDATE 或内存上次写入时间 Map 防写风暴）。保持认证失败/停用逻辑完全不变。
   - `PermissionService`：`getUserPermissions` 等改为按用户 `roleIds` SQL `WHERE IN` 精确查 `sys_user_role`/`sys_role_menu`/`sys_role_button`，按 configIds 精确查 `sys_menu_button`（不再全量拉全表在 JS 过滤）；保留角色/菜单/授权变更后立即生效（可不做跨请求权限缓存，或做显式版本号失效缓存；优先正确性）。
   - `bcrypt.hashSync` 改异步 `hash`（比较 `compare` 若同步阻塞也可异步），写用户部门/角色关系改事务内批量 SQL 插入/删除（参数化 `IN`），`batchDeleteUsers` 与 `moveDept` 排序批量更新去 N+1。
   - `FlowEngineService` 待办/已办/抄送等列表去掉逐 task `FlowInstance.findOne` N+1（改批量 `IN` 查实例）及 `loadUserNames` 全量用户查询（按出现的 userIds 精确 `IN` 查）。
6. 基准脚本 `server/scripts/perf-bench.mjs`（+ `package.json` 可选 script `perf:bench`）：强制校验目标 DB 名以 `-bench` 或 `-test` 结尾（拒绝碰 `LingCraft-OA` 开发库）；支持用快速预生成 bcrypt 哈希批量 SQL 造 2 万用户/2000 部门/角色授权夹具，或从指定快照灌入；测量目标端点 P50/P95、平均 SQL 次数（或 `performance_schema` 差值 `rows_examined`）与响应字节数，输出对照表。在票内独立 bench 库跑出基线 vs 优化数据摘要并写入交接报告（不污染开发库）。

## 切片 C：部门成员模型、全局用户选择组件与前端接入

1. 后端部门成员接口（放在 `dept` 模块或合适模块，路由与权限清晰）：
   - `POST /api/depts/:id/members`：body `{ userIds: number[] }`（非空正整数数组、存在性校验），把用户加入当前部门；已是成员幂等跳过；只新增关系，不改已有主部门，若用户原本无任何部门则设本部门为主部门（同步 `sys_user.dept_id` 与 `sys_user_dept.is_primary`）。事务执行。
   - `POST /api/depts/:id/members/remove`：body `{ userIds: number[] }`，只解除用户与该部门的成员关系，绝不删除用户账号；若移除主部门，把剩余所属部门按 `sort,id` 第一个升为主部门（同步 `dept_id` 与 `is_primary`），无剩余部门则 `dept_id=null`、无主部门；若用户还残留旧 `sys_user.dept_id` 等于被移除部门须一并清空/纠正。
   - 权限：两个写接口与部门用户读取统一走组织架构菜单 `org-manage` + 固定按钮 `menu:<orgMenuId>:user`（复用/扩展现有 `assertUserManageOrOrgUserPermission` 的部门成员口径，提供明确的成员写权限断言；不再要求用户管理 `add`/`delete` 固定按钮）。接口返回受影响部门当前 `userCount` 或成功数据。
2. 全局用户选择组件（共享，不另起第三套）：
   - 升级 `web/src/components/pickers/UserPickerDialog.vue`（底层 `ListPickerDialog.vue` 增强或让 `UserPickerDialog` 支持远程数据模式，保持旧 props 调用兼容）：新增 `excludeIds?: number[]`（真正从候选排除，且若 `selectedIds` 含被排除 id 不自动带进结果——注意部门添加场景初始 selectedIds 传 `[]`、负责人编辑传已有 `leaderIds` 不传 exclude 已选冲突）、远程服务端分页搜索（默认 `pageSize=20`，防抖 300ms，分页器可选 10/20/50/100）、`selectedIds` 默认选中与跨页多选保留、右侧已选标签列表可单个点 × 移除、通过 `/api/users/brief` 按 ID 回填不在当前页已选项的名称；`confirm` 返回所选 id/对象（保持现有 emit 契约兼容，新增清晰回调或复用现有事件格式，检查全部现有调用方同步适配）。
   - 新增内联虚拟下拉组件 `web/src/components/pickers/RemoteUserSelect.vue`：基于 `el-select-v2`（Element Plus 已内置），props `modelValue`（number 或 number[]）、`multiple`、`placeholder`、`disabled`、`excludeIds`，支持 `filterable` + `remote` + `remote-method`（防抖）+ `loading`，每次只渲染当次返回的 ≤20–50 个 option（label 显示「姓名（部门 / 账号）」），回显已选 ID 名称走 `/api/users/brief` 合并进 options 不重复；保持值格式（单选 number/null、多选 number[]）。保证下拉打开 DOM option 数 <300。
3. 部门「用户」弹窗重做（推翻 #49 旧口径并同步 README/文档/测试）：
   - `DeptUsersDialog.vue` 与 `UserTable.vue`（`mode='dept'`）改为：顶部按钮文案「**添加用户**」，点击打开全局 `UserPickerDialog`（多选、`excludeIds` 传当前部门已知成员或弹窗内服务端排除已属该部门用户——可给 `/api/users/search` 增加可选 `excludeDeptId` 参数由 SQL `NOT EXISTS` 排除该部门成员，最准确！加上这个参数并在契约注明），确认后调用 `POST /api/depts/:id/members` 批量加入并刷新当前页用户表格（仅局部 emit 一次计数刷新给父页）。
   - 行操作只保留「**移除**」（文案移除，不再显示「删除」账号按钮，也不要求用户管理 delete 权限）：确认「将用户移出本部门（不会删除用户账号）」后调用 `members/remove`。整个部门用户弹窗可见/可用只按组织 `user` 固定按钮权限（与用户管理权限解耦）。保留搜索与分页（`UserTable` `usePagedList` 加 `AbortController` + 递增请求序号防快速切部门乱序覆盖）。
   - `OrgManageView.vue`：去掉 `load()` 里的 `fetchDeptOptions()`（不再首屏/保存部门后拉全量用户 options），负责人编辑改用升级后的远程 `UserPickerDialog`（`selectedIds=form.leaderIds` 默认回显），负责人表单的已选 `el-tag` 加 `closable` 可单个移除；负责人弹窗只列启用用户可选（停用已选标注保留可移除，`UserPickerDialog` 支持 `disableDisabled` 或搜索接口 `status` 参数配合禁用）。保存部门、拖拽移动部门后只刷新部门树（或局部更新），部门用户弹窗 `@changed` 只刷新部门树计数，不再冒泡连发全量用户请求。
4. 其他万级选人入口全部切换到 `RemoteUserSelect` 或升级后 `UserPickerDialog`（保持值格式）：
   - `FlowDesigner.vue` 审批人「指定成员」`approverUserIds`（**这是拖出审批卡死 58 秒的根因修复点**）与抄送人成员选择、角色下拉如有大量角色也可虚拟化。
   - `FlowDetailDrawer.vue` 转交选人改用 `RemoteUserSelect`（不再调 `fetchFormUserOptions` 拉全量再丢树）。
   - 表单运行时 `RuntimeFieldControl.vue` 的 `lcUserSelect` / `userSelect` 与 `RuntimeLayoutNode.vue` 对应 `userSelect`：改为 `RemoteUserSelect`（单选/多选与原组件 props 一致），废弃 `default-expand-all :render-after-expand="false"` 万级树；表单字段原存值格式（单选 id / 多选数组）保持 100% 兼容。`userPicker` 弹窗走升级后远程 `UserPickerDialog`。去除 `FormRuntimeView.vue` 对不再需要的全量用户树下载（若还有其他组件需要则按字段实际需要最小加载）。
   - `ViewRuntimeView.vue` 搜索区 `user` 控件改用 `RemoteUserSelect`（不再下载 `userTree` 全量树并挂载万级树节点）。
   - `UserFormDialog.vue` 部门选项改用轻量部门树并做会话级缓存（部门变更时失效），不再每次打开请求重型 `/api/users/options` 后丢弃 roles。
5. 测试与验收：
   - Seam A：覆盖 `/api/users/search`（分页、excludeIds、excludeDeptId、精简字段无 password_hash）、`/api/users/brief`（上限/回显）、`/api/users` 大数据 SQL 分页与 deptId 含兼任语义、部门成员批量添加/移除（兼任保留原主部门、移除主部门自动递补、无部门清空、账号仍存在、仅 `org:user` 权限即可调用无需用户管理增删权限、无 `org:user` 权限 403）。
   - 调整受影响既有 Seam A/B 用例（旧 #49 断言「弹窗内删除用户/新增用户预填」与全量 `userTree` DOM 的用例要更新为新成员语义与新选择器交互；更新 README 对应段落，保持文档与行为一致）。
   - Seam B：部门负责人默认选中与排除/标签删除；部门「用户」弹窗添加已有用户不新建账号、移除只移出部门且用户管理列表仍能搜到该用户；选人弹窗跨页选择保留、排除已选；流程添加审批节点/拖出审批节点后页面 2 秒内响应、审批人下拉可见 option 数 <300、可选择成员并保存流程。
