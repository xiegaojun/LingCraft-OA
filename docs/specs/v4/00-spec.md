# v4 总 Spec：主题锁定、组织人员性能与全局用户选择、流程画布、发布管理与阿里云部署

本规格由 `/grill-with-docs` 三轮拷问与用户逐轮确认（设计稿已通过）。领域词汇以 `GLOSSARY.md` 为准，关键决策见：

- ADR-0014：平台代码版本发布边界、环境角色、隔离与数据库不回滚
- ADR-0015：本地预装纯生产依赖的自包含版本包、服务器留存所有版本+硬链接去重、物理删除与脱离业务进程的切换任务
- ADR-0016：主色派生阶梯、组件对比度契约与主题防劣化门禁（修正 ADR-0006 中 light-* 全折叠口径）

高保真设计稿基线：`docs/design/v4-release-manage/index.html` 及 `screenshots/*.png`（交互原型已通过用户验收；原型内的讲解标签已全部去除，左侧组件库保留分组与独立图标样例）。

## 硬约束与已确认决策

1. **发布对象**：平台自身全栈代码版本（前端静态 `dist` + 后端编译代码与 tegg `package.json` + 本地预装纯生产依赖），不发布/不覆盖目标环境的表单、视图、流程定义及业务数据。不做低代码元数据跨库发布，不做换服务器数据迁移功能。
2. **环境角色**：显式 `LC_RUNTIME_ENV=development|test|production`（默认本地为 `development`；不等于 Egg `appInfo.env` 或 Vite mode）。
   - 仅开发环境角色可：本地构建新包发布、已有版本包跨机转推、SSH/服务器连接与端口配置、环境初始化、数据库快照恢复（高危独立入口，恢复须输入域名二次确认）。硬限制不豁免 admin。
   - 测试/生产本机可做：查看本机版本与部署台账、切换本机已留存版本包（含回退）、物理删除本机非当前版本包、配置本机 SSL 证书与绑定域名。全部受固定按钮权限码校验（admin 按按钮权限模型绕过权限码但不绕过环境角色）。
   - 开发机可看测试+生产服务器实时并集版本与台账（从各服务器本地 `/var/lib/lingcraft/<env>/` 读取事实，不以开发机 DB 台账为唯一事实）。
3. **服务器留存与删除**：目标服务器保留所有已部署版本（不按数量自动淘汰），开发机不留归档库；跨版本相同依赖文件由服务器做文件级硬链接去重。物理删除提供单删/批量删，硬拦截当前运行版本与部署/切换中版本，强二次确认，路径经 `realpath` 限制在对应环境 `releases/` 直下且非符号链接；绝不删数据库、上传文件、证书或备份，历史台账保留并标记「包已物理删除」。磁盘剩余 <3GB 拦截新发布。
4. **打包**：本地 `tsc` 编译后端 JS + 补齐各 `app/module/*/package.json` 与运行非 TS 资源 + 本地干净暂存目录按 lockfile 预装纯生产 `node_modules`（实测后端生产依赖 72.7MB、0 个 `.node` 原生二进制，纯 JS）+ 前端 `web/dist`（内嵌 releaseId 并输出 `version.json`）。排除本地 `.egg`、devDependencies、上传目录、日志。服务器零 `pnpm install`、零编译。不采用实验性 `@eggjs/egg-bundler` 单文件打包。
5. **版本切换安全**：任何重启目标业务进程的动作（远端发布/切换由开发端经 SSH 发起；测试/生产本机界面发起的切换由后端经受限 sudo 调起 `systemd-run` 临时单元）都必须由脱离业务进程生命周期的任务执行：备份数据库 → 原子切 `current` → 重启 → 健康检查 → 失败自动切回原版本并写终态到 `/var/lib/lingcraft/<env>/`。前端轮询任务状态，重启期间短暂连不上静默重试。
6. **发布后刷新提示**：构建时注入 `__APP_RELEASE_ID__` 并生成 `version.json`；Nginx 配 `index.html` 与 `/version.json` `no-cache, no-store, must-revalidate`、`/assets/` `public, max-age=31536000, immutable`、SPA `try_files`、同源 `/api`/`/files` 反代与 `client_max_body_size 50m`；带哈希静态资源在共享累加目录增量合并防旧页面懒加载 404。前端每 30s + 页面重新可见/聚焦时 `fetch('/version.json', { cache: 'no-store' })`；检测到不一致时界面下方（52px 任务栏上方居中）浮出非打扰条：文案严格为「新版本发布，请刷新」，带「刷新」按钮与小字提示，可收起（10 分钟后仍未刷新再提示）；点击刷新直接更新 URL `_v=<新releaseId>` 并整页重载（token 存 localStorage 不掉登录，不弹二次确认）。回退/切换版本同样触发提示。
7. **SSL 与域名**：每环境支持 Certbot 自动证书与手动上传证书（无密码短语 PEM crt/pem + key）两模式；应用前 openssl 校验公私钥匹配、SAN 覆盖域名、有效期；写服务器版本目录外 `/etc/nginx/ssl/<env>/`（0600 root），私钥不落业务数据库（库内只存证书模式、域名、颁发者、到期日、指纹元数据）；Nginx 改配置先备份、`nginx -t`、reload、外网 HTTPS 校验，失败自动还原。修改域名后自动查公网 DNS A 记录与目标 IP 一致性并提醒（DNS 变更由用户在阿里云控制台手动做）。初始引导部署用 Certbot 免费证书并自动续期。
8. **桌面拖拽排序**：个人服务端偏好 `desktopPrefs` 新增 `sortBy='custom'` 与 `customOrder`（稳定 key：`menu:<id>`、`group:<id>`）；拖到图标间隙重排、拖到分组图标上加入分组（落点区分）；手动排序自动切 `custom`；右键排序菜单补全「默认/手动/名称/类型」，切回默认不删除手动顺序；分组面板内支持拖拽调整 `group.menuIds` 顺序并持久化。
9. **组织与人员**：
   - 部门用户弹窗推翻 v3 #49 的「删账号/建账号」行为：顶部「添加用户」打开全局用户选择组件（多选、排除已属本部门用户），把已有用户加入部门只加关系、不改其主部门（原无部门则设本部门为主部门）；行按钮改「移除」，只解除部门成员关系，绝不删除账号；若移除的是主部门，自动把其余所属部门中 sort/id 最前者升为主部门，无其他部门则主部门置空并同步 `sys_user.dept_id` 与关系表 `is_primary`。读写/移除统一由组织架构菜单权限 + 固定按钮 `user`（`menu:<orgMenuId>:user`）控制，不再要求用户管理增/删权限。新增部门成员批量接口，事务安全。
   - 部门新建/编辑负责人使用同一全局用户选择弹窗（默认回显已选负责人、排除停用候选新增选择但已选停用可标注保留），已选标签可单个移除；组织架构首屏与保存后不再拉全量 1.2 万用户 `/api/depts/options`。
   - 全局用户选择组件：弹窗版升级 `UserPickerDialog`（支持 `excludeIds`、默认选中/跨页保留、服务端分页远程搜索默认 20 条/页、已选标签可移除），内联版用虚拟化 `el-select-v2` 远程搜索防抖（新组件如 `RemoteUserSelect`）。后端新增 `GET /api/users/search`（分页精简字段）与 `GET /api/users/brief?ids=`（上限 200，登录即可）。应用到部门负责人、部门添加用户，并替换流程审批人/抄送人/转交选人、表单运行时 userSelect/lcUserSelect、视图搜索 user 控件（保持原字段值格式不变；下拉项显示姓名+部门/账号便于识别）。原 `/api/form-options/users` 为兼容保留但须 SQL 化瘦身+短 TTL 缓存或迁移调用方，不再每次 4 次全表 Bone 实例化。
10. **结构治理（Q4）**：本地导入产生的 `sys_user`/`sys_dept`/`sys_user_dept` 当前无 PK/自增/索引、时间列为含 `DD/MM/YYYY` 的 varchar。提供**先自动 `mysqldump` 全量备份再执行**的幂等结构治理工具与预检报告（保留现有 ID 不变，补 `BIGINT AUTO_INCREMENT PRIMARY KEY`、`username` 唯一、`(user_id,dept_id)` 唯一、外键/关系索引、`password_hash VARCHAR(255)`、时间转 `DATETIME(3)`（`''`→NULL）、collation 统一 `utf8mb4_unicode_ci`；仅完全重复的用户-部门关系可去重合并；遇重复 username/无法解析时间/ID 冲突先备份并中止列出明细，绝不静默删业务数据）。启动 `willReady` 对已存在库做幂等检查/安全补齐，空库新模型正常建表。注意 `sys_user.created_at` 等为字符串时模型映射兼容。
11. **性能验收（Q3）**：独立压测库（库名必须含 `-bench` 或 `-test`，禁止对开发库 `LingCraft-OA` 压测/清库）复制真实 1.19 万用户并补角色授权夹具，做优化前后同负载对照：默认分页/部门过滤 `rows_examined` 降 ≥100 倍、目标接口 P95 <50ms（任意子串 LIKE 单列实测说明）、新分页用户搜索响应字节数与处理行数较原全量接口降 ≥100 倍、下拉可见 option DOM <300（原 >10000）、下拉打开 P95 <150ms。治理 `auth.ts` 每请求全表 UPDATE `last_seen_at`（PK + 60s 节流）、权限查询全表扫（按 roleIds SQL 过滤）、同步 `bcrypt.hashSync` 阻塞事件循环（改异步）、用户增删改/单人详情关联查询拉全表、流程列表 N+1、`usePagedList` 竞态（AbortController + 请求序号）。不承诺主键查询也 100 倍，报告拆阶段贡献。
12. **流程设计器**：左侧面板删除「连线」分组标题与「连线/连线中…」切换按钮及 `edgeMode` 死逻辑；保留并打磨节点锚点拖拽连线（dragover 显式设 `dropEffect='move'`，drop 正确 preventDefault）。在画布激活且焦点不在 input/textarea/select/contenteditable 时，按 `Delete` 或 `Backspace` 删除当前选中节点或连线（与「删除选中」按钮同一逻辑，阻止 Backspace 浏览器后退，删节点连带边但不自动跨接，删线即删审批按钮，保存前仍按 DSL v3 校验结构）。审批节点拖出落点卡顿根因（右侧 1.19 万个 `<el-option>` 触发 EP O(N²) optionsArray）随第 10 条远程虚拟选择替换根除，须补真实拖拽 E2E 验证秒级完成。
13. **其余 UI 修复**：角色「菜单与按钮权限」label 不换行，权限树去固定 max-height 与内部滚动直接铺开，按钮节点长内容允许节点内换行不横向溢出；视图运行时操作列按可见 rowButtons 数量/文字/图标自适应宽度并清掉相邻按钮默认 margin-left（用 gap），操作过多由表格自身横滚不裁剪，`ViewManageView` 固定 130 也处理；表单设计器暗色 label 用 `html.dark ._fc-r ...` 等高特异度令牌覆盖、左侧树 label、预览 plain 按钮 hover、原生 `_fd-event-dialog`（含 CodeMirror 与函数提示）及自研 `EventConfigDialog` 双主题重皮肤、隐藏上游 powered-by `<a>` 并回收占位、预览弹窗底色文字适配；左侧调色板分组与各独立图标保留且图标用 `currentColor` 跟随主题；文件管理点树无黄色闪烁，**仅资源管理器页签**分页默认 50（仍可选 10/20/50/100，「文件管理」页签默认 10 不变），图片文件图标位直接渲染懒加载缩略图（失败回退类型图标），双击图片或右键「预览」打开大图预览浮层（缩放、当前页图片上一张/下一张、下载），单击保持选中。
14. **阿里云目标环境（实测只读结果）**：`139.224.240.11`，Ubuntu 24.04.2 LTS x86_64，2 vCPU / **1.6 GiB 内存**（已有 4GB Swap）/ 40GB 系统盘剩约 31GB；初始仅有 SSH 22，无 Node/MySQL/Nginx/pnpm。域名 `lingcraft.xiegaojun.cn`（生产）与 `test.lingcraft.xiegaojun.cn`（测试）A 记录均已解析到该 IP。裸机部署（不引入 Docker）：官方 apt `mysql-server`（MySQL 8.0）+ Nginx + Certbot + systemd；MySQL 低内存调优（`innodb_buffer_pool_size=128M`、`max_connections=50`、关闭重型 `performance_schema`、关闭 binlog、utf8mb4/unicode_ci）、后端每环境**单进程**（test `127.0.0.1:7002`、prod `127.0.0.1:7001`，Node `--max-old-space-size=384`、systemd 保护）、独立 DB/最小权限账号、`FILE_STORAGE_DIR` 持久绝对路径（在版本目录外）、独立强随机 `JWT_SECRET`、`vm.swappiness=10`；UFW 先放行 22 再开 80/443。初始数据库导入**测试和生产各一份**本地部门树（含负责人）与全部用户（保留 ID、主/兼任关系与密码哈希），本地 3 个测试表单/视图/测试记录/测试附件默认不导入；两个环境 `admin` 初始密码改为各自强随机密码（私下交付），JWT secret 各自随机。安装 `lingcraft-deploy` 低权限部署账号（SSH 密钥 + 受限 sudoers 白名单脚本）；不自动改 root 密码（验证后交用户确认轮换）。

## 流程与测试纪律

- 5 张 GitHub 子票串行实施、串行合并回本地 `feat/lingcraft-oa-v1`；每票在独立 worktree（`D:/workbench/OA/LingCraft-OA-wt/ticket-NN`）内工作，大票分纵向切片子代理在同一 worktree 顺序推进、每片变绿 commit，不并行抢测试库/E2E 端口。
- 只在约定 Seam 写测试：Seam A（真实 MySQL 测试库 HTTP API，不 mock DB/内部模块）与 Seam B（Playwright 驱动真实后端+前端构建产物，不 mock `/api` 内部接口）。不改非测试目标库。
- 授权边界：允许本地 commit、合并回 `feat/lingcraft-oa-v1`、创建/评论/关闭 GitHub issues、对 `139.224.240.11` 安装环境与部署；**禁止** `git push`、合并 `main`、创建 PR。敏感凭据绝不写入仓库、文档、日志或命令回显。
