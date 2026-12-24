# 自定义按钮与组件事件执行用户配置的 JS 脚本

2026-12-18 决策（v2）：自定义按钮的点击行为与表单组件事件采用 Form-Create 风格的用户配置 JS 脚本，在用户浏览器端执行（`new Function` 传入运行时 API 上下文），后端只保存脚本并做语法校验，不执行脚本。可执行操作通过运行时 API 对象暴露（表单值读写、提交/保存草稿/重置、打开表单/视图、调用 API、消息与确认等）；配置入口仅对拥有表单/视图/按钮设计权限的管理员开放，界面明确提示脚本在用户浏览器运行。

## Considered Options

- **白名单声明式动作（曾为推荐，否决）**：更安全可控，但用户明确要求像 Form-Create 的 `on.click` 一样执行任意 JS，以获得最大灵活性。
- **服务端或沙箱执行脚本（否决）**：需要 Node 沙箱或 Worker 隔离，复杂且无法直接操作前端表单运行时。

## Consequences

- 拥有表单/视图/按钮设计权限的配置者被视为可信，脚本安全由配置者负责。
- 脚本运行错误会被捕获并提示，不阻塞表单其它功能；保存前做语法检查。

## 实现备注（#30/#33 落地）

- 前端统一以 `AsyncFunction('api', 'ctx', code)` 执行（语法与 `new Function` 一致并支持 async/await）；后端以同一签名仅做语法编译校验（`server/app/lib/script.ts` 的 `parseEventScripts`），保存错误返回 400，运行错误由前端捕获提示。
- 适用范围：自定义按钮（按钮定义 `script` 与按钮节点 `events.click`）、组件事件（`change`/`click`）、表单事件（`onSubmit`/`onReset`）、辅助按钮/下拉菜单项点击事件与视图自定义按钮；`api`/`ctx` 上下文见 README「用户脚本执行器与按钮业务组件/组件事件」。

**v3 备注（2026-12-20）**：随 ADR-0011/0012，自定义按钮改为在设计器内联定义并随宿主保存；配置入口改为设计器内的「事件配置」弹窗（form-create-designer 风格事件列表 + 代码编辑器），按钮只支持 `click` 事件，代码写作 `function onClick($inject)`，`$inject` 注入 `{ api, ctx }`。执行仍在用户浏览器端、保存仅做语法校验的口径不变。

**实施备注（v3 落地，票 #57/#59/#61/#62）**：事件/按钮脚本统一为 `$FNX:` 函数格式（按钮 `function onClick($inject)`，`$inject = { api, ctx }`；表单事件 `$inject` 另含 `self`/`args`），共享事件配置弹窗 `web/src/components/EventConfigDialog.vue`；v2 `AsyncFunction('api', 'ctx', code)` 旧脚本由启动迁移/打开转换包装为 click 事件（保留 `api`/`ctx` 与 `await` 语义）；执行在浏览器端、保存仅语法校验不变。
