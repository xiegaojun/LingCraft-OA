# 按钮与权限模型 v3：移除按钮管理，内置应用固定按钮，自定义按钮内联到设计器

2026-12-20 决策（v3）：删除内置应用「按钮管理」与全局按钮目录，标准按钮改为代码常量；应用管理不再配置菜单按钮；每个内置应用拥有代码定义的固定按钮（启动时幂等同步为菜单按钮配置，不可增删改，角色管理中按应用授权，后端按 `menu:<menuId>:<动作键>` 校验、前端按权限显隐）；设置与工作台不需要按钮权限（工作台按钮由流程连线决定）。业务菜单（表单/视图）的按钮来自设计器自身配置；自定义按钮不再进入全局目录，改为在设计器（视图或表单）内联定义并随宿主保存，事件配置采用 form-create-designer 风格弹窗（点击事件 `function onClick($inject)`，`$inject = { api, ctx }`）。

## Considered Options

- **维持 ADR-0009 的「按钮定义 + 按钮配置」两层模型，仅禁止在内置应用配按钮（否决）**：与用户「去除按钮管理应用、内置应用按钮固定」的要求冲突，且全局目录失去管理入口。
- **保留全局自定义按钮目录供设计器引用（否决）**：无处维护，权限码与归属规则复杂；内联定义后随宿主导出/导入也更自然。

## Consequences

- 内置应用固定按钮清单（v3 确认）：应用管理 add/edit/delete；用户管理 add/edit/delete/resetPassword/toggleStatus；组织架构 add/edit/delete/用户（组织架构用户弹窗）；角色管理 add/edit/delete；表单设计/视图设计/流程设计/看板设计 add/edit/delete；文件管理 上传/新建文件夹/重命名/移动/删除；回收站 恢复/彻底删除；个人中心 保存资料/修改密码；设置与工作台无按钮。
- 升级迁移：已有角色若拥有某内置菜单权限，自动授予该应用全部固定按钮，避免升级后操作权限缩小；admin 绕过。
- 视图标准按钮固定为 新增、编辑、删除、查看、导入、导入模板、导出、批量删除（默认带入前 4 个）；批量删除与删除共用权限码，角色树不单列。
- 自定义按钮权限码为 `menu:<menuId>:custom:<按钮键>`；用户脚本仍在浏览器执行、保存仅做语法校验（沿用 ADR-0010 的执行口径）。
- 取代 ADR-0009；ADR-0010 的配置入口与事件形态部分由本 ADR 修订。


## 实施备注（v3 落地）

- **#47/#48 固定按钮与按钮管理移除**：内置应用固定按钮目录在 `server/app/module/perm/lib/fixed_buttons.ts`（`BUILTIN_APP_BUTTONS`，含 #55 加入的回收站 `restore`/`purge`）；启动 `syncBuiltinAppButtonConfigs` 幂等同步为 `sys_menu_button(ownerType=menu)` 固定配置（不可增删改，清理多余配置），首次同步为已有该菜单权限的角色自动授予全部固定按钮（升级不缩小权限）；`button-manage` 菜单与旧按钮管理写接口/候选项移除，启动清理旧库残留菜单及其按钮/配置/授权。
- **#61/#62 内联自定义按钮**：视图/表单一并内联定义（`view_def.buttons` / `form_def.buttons` 与 rule `lcButton`，`key` 宿主内唯一，事件仅 `click`：`function onClick($inject)`，`$inject={api,ctx}`）；为复用既有授权管线，在 `sys_button` 写入内部定义行 `custom:view:<viewId>:<key>` / `custom:form:<formId>:<key>`（不进按钮定义目录），并在 `sys_menu_button` 维护 `ownerType=view|form` 配置行供角色树聚合；有效权限码 `menu:<menuId>:custom:<按钮键>`。旧按钮目录自定义按钮引用、视图/菜单/表单旧配置行启动幂等迁移为内联按钮（旧 script 包装为 click 事件），旧授权迁移并清理旧配置行。
- **#66 旧按钮目录清理**：移除 `GET /api/buttons` 列表、`ButtonService.listButtons/listAllButtons` 与 `grant-options.buttons` v1 字段；`GET /api/buttons/catalog` 仅作按钮定义只读目录（标准按钮定义 + 旧 v1 默认按钮 + 尚未清理的旧自定义按钮，排除 `app:*` 与 `custom:view|form:*`，仅需登录）；前端 `fetchButtonDefinitions` 用于解析标准按钮与兼容旧配置。启动 `cleanupLegacyCustomButtons` 幂等删除无引用的旧自定义按钮定义（`type=custom` 且非内联/非内置），仍被 `sys_menu_button`、`sys_role_button`、视图/表单定义 JSON、流程 v2 `flow_def`/`flow_instance` 快照引用的保守保留（避免破坏历史数据/授权与在途旧流程详情）。
- **#71 发布管理固定按钮**：第 14 个内置菜单「发布管理」（`release-manage`）新增固定按钮 `publish`/`switchVersion`/`deleteVersion`/`manageSsl`/`configServer`（`BUILTIN_APP_BUTTONS` 同步为 `ownerType=menu` 配置，动作定义 code `app:<动作键>`），有效权限码仍为 `menu:<menuId>:<动作键>`；在既有菜单权限基础上由 `PermissionService.assertReleaseMenuPermission` / `assertReleaseButtonPermission` 共享入口校验，并叠加不豁免 admin 的 `LC_RUNTIME_ENV` 环境角色硬校验（`assertReleaseRuntimeRole`）。
- **验证**：Seam A（含 fixed-buttons/fixed-button-enforcement/button-permission/role-button-migration、视图与表单自定义按钮迁移/清理用例）与 Seam B（menu-button、roles、role-permission-tree、flow-buttons 等）通过；详见 `docs/agents/implementation-status.md`。
