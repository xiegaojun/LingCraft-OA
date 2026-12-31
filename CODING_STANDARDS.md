# 代码约定（评审口径）

格式（缩进、引号、分号、行宽）由 Prettier / ESLint 强制（`pnpm format:check`、`pnpm lint`），本文只列需要判断力的约定，供实现与 code-review 使用。

## 服务端

- **共享辅助函数放 `server/app/lib/`，先复用再新增。** 现有：`api_response.ts`（`success`/`failure`/`ApiError`）、`jwt.ts`（令牌签发/校验）、`request_meta.ts`（请求头解析）、`validation.ts`（`isPlainObject`/`requireObject` 通用校验）、`raw_query.ts`（`rawQuery` 原始 SQL 包装、`rawQueryRows` 取结果行、`inPlaceholders` IN 占位符列表）。要沉淀的共享工具都放这里：通用校验、重复键检测（`ER_DUP_ENTRY` / errno 1062）、原始 SQL 包装（参数化 `query`）、JSON 列容错读取、筛选/条件值规范化（视图筛选、看板筛选、流程条件共用）。不要在 module 里再写一份本地副本；各 service 里已有的旧副本（如 `isDuplicateKeyError`、`readJsonArray`、私有 `query`、`resultRows`）属历史遗留，改动相关代码时优先改用/提取到 `server/app/lib/`，不要复制出第三份。
- **`X-Menu-Id` 解析与权限校验只走共享入口**：请求头解析用 `readMenuIdHeader`（`server/app/lib/request_meta.ts`）；业务写记录/提交审批的入口菜单与按钮权限校验用 `PermissionService.assertRecordActionPermission` / `assertMenuButtonPermission`。控制器不得自行解析菜单 id 或手写 `menu:<menuId>:<action>` 权限码比较。
- **原始 SQL 一律参数化**：表名/列名只能来自已校验元数据并加反引号，值走占位符；不得把用户输入拼进 SQL。接口错误用 `ApiError(status, message)`，成功响应用 `success(data)`，保持 `{ code, message, data }` 统一形状。

## 前端

- **颜色只用 `--lc-*` / `--desktop-*` 语义令牌**（定义在 `web/src/styles/desktop.css`：`html.dark` 深色「玄岩」与 `html:not(.dark)`（`html.light`）浅色各一套）；页面/组件样式与脚本里不硬编码色值；新增令牌必须同时提供深/浅两套值（`pnpm lint` 含 CSS 令牌检查与裸色棘轮：`web/src` 内引用的 `--lc-*` 须有定义、`desktop.css` 深浅令牌集合须一致、裸色不超过 `scripts/css-color-baseline.json`）。对比度契约与令牌防劣化见 ADR-0016，派生色阶梯遵循 ADR-0006 修订口径（不得用单色覆盖 `primary-light-*` 阶梯）。`web/src/styles/console.css` 以两套 `--el-*` 映射 Element Plus，组件与第三方容器（form-create designer、LogicFlow、grid-layout-plus）的重皮肤挂在 `:root` 下统一使用令牌。ECharts、LogicFlow 等画布内的 JS 调色板无法直接读 CSS 变量，须经 `web/src/utils/theme-tokens.ts` 的 `cssToken()` 读取当前主题的 `--lc-chart-*` / `--lc-flow-*` 等令牌，并在主题切换时重绘（不要写死色值）。
- **遵循 ADR-0005「玄岩 · 哑光控制台」与 ADR-0006 双主题**：深浅两套主题共用同一套令牌名与实体哑光规则（不透明表面、crisp 1px 描边、等高线壁纸），禁止 `backdrop-filter` / 玻璃拟态；琥珀 `#f5a524` 仅作交互指示（活动项、状态点、聚焦、主按钮填充），青色 `#22d3ee` 仅作品牌填充（图标/头像/登录按钮/任务栏品牌标记）。登录页品牌侧跟随当前主题，右栏固定浅色面板。
- 用户偏好（主题、桌面偏好、待办浮窗开关）以服务端 `/api/settings` 为准，统一经 `stores/settings.ts` 读写并写 localStorage 缓存（键 `lingcraft_oa_settings`）；启动前由 `index.html` 内联脚本按缓存主题应用 `html.dark`/`html.light` 避免闪烁，内联脚本的键名与主题判定须与 store 保持同步；桌面图标排序/显示方式不要再写回 localStorage。
- 全站主题与共享页面骨架集中在 `web/src/styles/console.css`；页面不要重复造已有骨架/覆盖样式。

## v2 约定

- **按钮定义/配置与权限码（v3，ADR-0011 取代 ADR-0009）**：无按钮管理应用与全局按钮目录管理接口；`sys_button` 仅作按钮定义存储（16 个标准按钮常量 `action:*`、内置应用固定按钮专属定义 `app:*`、v1 兼容默认按钮 `menu:<menuId>:<action>`、视图/表单内联自定义按钮内部定义行 `custom:view|form:*`）与各处配置 `sys_menu_button`（`ownerType = menu | form | view | flow`）分离；内置应用固定按钮目录集中在 `server/app/module/perm/lib/fixed_buttons.ts`（启动幂等同步为 `ownerType=menu` 配置、不可增删改）；标准/固定按钮有效权限码 `menu:<menuId>:<动作键>`（批量删除映射 `delete`），视图/表单内联自定义按钮有效权限码 `menu:<menuId>:custom:<按钮键>`，兼容旧自定义按钮定义 code 与 v1 `menu:<menuId>:<action>`；`GET /api/buttons/catalog` 仅作按钮定义只读目录（不得新增对 `sys_button` 的写依赖或另造按钮清单）；权限码拼装统一走共享 helper（服务端 `server/app/module/perm/service/button_grants.ts` 的 `menuButtonCode`/`permissionActionOf`/`effectiveButtonCode`/`customButtonCode`/`standardButtonAction`，前端单一实现 `web/src/utils/button.ts` 的同名 helper（`menuButtonCode` 批量删除映射 `delete`、`effectiveButtonCode` 含内联自定义定义行分支），`web/src/views/form/form-buttons.ts` 仅 re-export 供表单运行时使用），不得手写拼接；前端按 `/api/auth/me` 的 `buttonCodes` 显隐，后端校验只走 `PermissionService` 共享入口（`assertMenuButtonPermission` / `assertRecordActionPermission`），不得手写权限码比较或另造按钮清单。
- **文件域与 UUID 直链（ADR-0007）**：表单上传、头像、菜单图标、文件管理均经 `POST /api/files/upload` 进入文件域（`source = system | business | file`），响应 `url` 为免登录直链 `/files/<uuid>`；不把文件内容入库、不另建上传目录；引用文件须校验存在且未软删；软删仅改元数据（物理文件暂不清理）；前端复制完整地址时用当前 `location.origin` 拼接；文件管理 API（除 `system`/`business` 上传）需 `file-manage` 权限。
- **子表单/表格表单 JSON 列（ADR-0008）**：`subform` 与表格表单族（`tableForm`/`tableFormPro`/`nestedTableForm`/`nestedSubTableForm`/`infiniteTableForm`）单字段存一列 JSON 行数组，服务端按 `subFields`（嵌套 `nestedSubFields`，仅一层）逐行校验；子表单不可嵌套；`server/app/lib/condition_value.ts` 对子表单/表格表单返回空运算符，不参与视图筛选/JOIN、看板维度/指标/筛选与流程条件。
- **用户脚本执行器（ADR-0010）**：v3 事件/按钮脚本统一为 `$FNX:` 函数（按钮 `function onClick($inject)`、`$inject={api,ctx}`；表单事件 `$inject` 另含 `self`/`args`，允许 async；旧 v2 `AsyncFunction('api', 'ctx', code)` 脚本由迁移/打开转换包装）；后端只保存并经 `server/app/lib/script.ts` 的 `parseEventScripts`（及 rule 事件校验）做函数形式与语法校验（错误 400），永不执行用户脚本；运行错误必须捕获并提示、不阻塞页面；`api`/`ctx` 为脚本唯一稳定上下文（见 README）；脚本 `openForm(target, params?)` 的入口菜单上下文统一经 `web/src/views/form/action-menu-context.ts` 按目标表单解析（表单菜单或具备 add/edit 按钮权限的视图菜单，无则 null 由服务端拒绝），`openView(target, params?)` 的 `recordId`/`readOnly` 经视图窗口参数传递；脚本配置入口仅对拥有表单/视图/按钮设计权限的管理员开放，界面必须提示「脚本在用户浏览器执行」。
- **共享图表/Mermaid 与安全渲染**：图表统一复用 `web/src/utils/chart-adapter.ts`（`readChartPalette()`、`useEChartRenderer()`）与 `chart-options.ts`（`buildChartOption()`、`isChartDataEmpty()`），不各自初始化 ECharts；Mermaid 只经 `mermaid-adapter.ts` / `MermaidChart.vue` 渲染，固定 `securityLevel: 'strict'`、`suppressErrorRendering: true`，`config` 不得覆盖安全级别/主题，非法源码显示错误态；Markdown 用 `marked` + `DOMPurify`；HTML 节点与富文本字段（`richText`）回显统一经 `DOMPurify` 清洗（禁止用正则过滤 script/事件属性/`javascript:`）；`iframe` 仅允许 http/https 绝对地址，外链走协议白名单。
- **统一列表分页/批量删除与条件运算符**：管理列表统一 `{ list, total, page, pageSize }`（`pageSize` 仅 10/20/50/100，默认 10；例外：文件管理「资源管理器」页签前端初始 `pageSize` 默认 50，接口未传参默认 10 不变）与 `keyword`；批量删除走 `POST /api/<resource>/batch-delete`，整批原子（先全量校验再删除，失败不部分删除）。视图筛选/搜索项、看板筛选、流程条件与组件联动共用 `server/app/lib/condition_value.ts` 的 15 种运算符与 `operatorsForFieldType` 字段类型白名单（`time` 与 `number/date/datetime` 同属数字/日期类；文本类保留并允许新配置 v1 比较运算符 gt/gte/lt/lte/between，是 v1 的超集）；新模块不得复制运算符表，前端规则表保持与服务端一致。

## 远程发布与运行时边界（ADR-0014 / ADR-0015）

- **远端执行传脚本与打包路径隔离**：含正则/反斜杠的远端 Node 脚本一律经 SSH stdin 或远端 0600 临时文件传输（复用 `ssh_executor.ts` 的 `runSshNode`），不走命令行 argv（Windows/MSYS 会吃掉反斜杠）；本地 `tar` 使用 `cwd` + 纯文件名，传给远端脚本的路径与 `REMOTE_RELEASE_BASE_DIR` / `REMOTE_RELEASE_STATE_ROOT` 只来自远端配置项，禁止把本机 `releaseBaseDir` 或 `D:/...` 盘符路径传给远端。`server/app/**` 不得静态 import `scripts/**` 或 `tar`（已由 `pnpm lint` 的 ESLint 规则强制），打包器在开发任务内经源码绝对路径动态 `import`，类型引用用 `import type`。
- **服务器事实零假兜底**：`overview` 的服务运行状态（`systemctl is-active` 原样输出或 `unreachable`/`unknown`）、域名与证书元数据、可达性必须来自目标机实时读取（或目标机 `<stateRoot>/<env>/ssl-meta.json`），读取失败如实返回不可达/未知，禁止 fallback 写死 `'active'` 或固定天数。
- **生命周期与环境角色**：重启业务进程的动作（发布/切换/恢复）必须交由脱离业务进程生命周期的任务（远端守护脚本或本机 `systemd-run --collect`）执行，业务进程被停掉后任务仍能写终态；前端轮询对短暂断连重试至超时。环境角色（`LC_RUNTIME_ENV`）硬限制不豁免 admin；`RELEASE_TEST_MODE` 在非测试运行器下的 `production` 角色直接拒绝启动。`metadataOnly` 生成 manifest 跳过所有 DB `willReady` 钩子，保证无库/冷启动生成产物可用。

## 测试

- **只在约定的两个 seam 写测试**：Seam A（`server/test/**`：Vitest + 真实 MySQL 测试库的 HTTP API 集成测试，经 `app.httpRequest()` 调 `/api/*`）、Seam B（`e2e/tests/**`：Playwright 驱动真实后端与前端构建产物）。不要 mock 数据库或内部模块，不要为私有函数写单测；断言走公开接口与真实数据。不经 HTTP 的部署/打包/CLI 黑盒脚本测试统一放 `scripts/test/**`，走专用入口 `pnpm test:scripts`（数据库只用自建自删的 `LingCraft-OA-scripts-test` 专用临时库，与 Seam A/B 分开，绝不放进 `server/test/**`）。
- 涉及发布打包、启动脚本或部署配置的改动，报完成前至少做一次真实干净打包（非 `--skip-build`）+ 解包到独立空目录冷启动冒烟；测试代码内禁止调用会触发真实 `pnpm build` 的 `/api/release/publish` 接口，自动化测试走 `test:scripts` 注入构建命令或 `--skip-build` 核验路径。
- 服务端测试复用 `server/test/helpers/`（`loginAs`/`loginAsAdmin`、测试库清理）；测试数据优先经 HTTP API 创建和清理，保持基线（admin、总部、内置菜单）不被破坏。
- **E2E 共享辅助函数统一放 `e2e/helpers.ts`**（登录、按图标开窗、下拉选择、API 会话与清理等）：新用例从该文件 import，不要复制到各个 spec；各 spec 里已有的本地副本属历史遗留，在改动该 spec 时顺带改用共享版本，不要求在无关变更里统一重构。

## 领域与文档

- **领域词汇以 `GLOSSARY.md` 为准**（窗口、任务栏、菜单、表单、视图、看板、流程、按钮等；避免 `_Avoid_` 列出的同义词），代码命名、接口字段、报错文案与文档保持一致。
- **尊重 ADR（`docs/adr/`）**：与既有决策冲突的改动须显式说明理由，必要时新增 ADR（短小：决策、考虑过的选项、后果）；用户可见行为、接口或已知限制变化同步更新 `README.md`。
