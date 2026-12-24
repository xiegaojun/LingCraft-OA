# 子票 1：主题令牌与对比度护栏、FormCreate 视觉修复、角色/视图/文件 UI 与桌面手动拖拽排序

Part of v4 总 Spec（`docs/specs/v4/00-spec.md` 第 1、8、13、14 条）。必读：`CODING_STANDARDS.md`、`GLOSSARY.md`、ADR-0005、ADR-0006、ADR-0016、`docs/design/v4-release-manage/screenshots/09-theme-board-dark.png`、`10-theme-board-light.png`。

## 范围与验收

1. **主色阶梯与状态令牌（ADR-0016）**：
   - 修复 `web/src/styles/console.css` `html.dark` 与 `html:not(.dark)` 把 `primary-light-{3,5,7,8,9}`、`dark-2` 全折叠为实心 `var(--lc-signal)` 的问题。实心 `--lc-signal` 仍为琥珀；深色 `light-9/8/7` 用如 `#312e2a/#3a332a/...` 暖暗抬升色阶，浅色 `light-9` `#fef5e6`、`light-8` `#fdecd0` 等真实浅琥珀色阶（可参考 `:root` 原有深色梯度语义并保持 hover 对比度 ≥4.5）。`dark-2` 用更亮琥珀填充色而非主色折叠。
   - 新增双主题令牌（加入 `desktop.css` 保持深/浅集合完全一致）：`--lc-signal-text`（深 `#f5a524`、浅 `#9c5800`，浅主题替代黄字）与必要的浅底选中实色令牌（如 `--lc-signal-soft-solid` 深 `#3a332a` / 浅 `#f9e8cb`）。同步检查现有使用 `--lc-signal` 当小字号文字色的全局规则（如下拉选中项 `console.css:356`）改用 `--lc-signal-text`。
   - 按钮状态契约：普通默认 `.el-button` hover 背景 `var(--lc-primary-light-9)`（或抬升色）、hover 文字 `var(--lc-text)`（禁止等于 primary 黄字）、border 浅琥珀；实心 primary/warning/success/danger 填充配 `--lc-ink`（dark 与 light 实心 primary 对比度 >8:1）；`primary` 的 `plain/dashed` hover 为琥珀实心背景配 `--lc-ink` 文字（消除白字黄底），常态 plain 文字用 `--lc-signal-text`；`text`/`link` hover 用抬升底或软琥珀底配可读文字。
   - 树状态契约：`.el-tree` 普通 hover 中性抬升底；`:focus` 节点选中与 `.is-current`（无论是否 focus）统一软琥珀底（`--lc-signal-soft-solid` 或 `--lc-signal-soft` 叠加可读前景）+ `var(--lc-text)` 高对比文字 + 可选左侧琥珀指示条；`.is-drop-inner` 取消库默认黄底白字改抬升面 + 琥珀描边/文字。重点验证文件管理树点击切换目录后失焦不再变黄闪烁。
2. **令牌检查门禁升级**：
   - `scripts/check-css-tokens.mjs` 保留现有定义/成对/未定义令牌检查，并新增「防新增裸色值」棘轮机制：对 `web/src` 内 `.vue/.css/.ts` 中的 hex/rgb 裸色统计建立基线快照（脚本内嵌基线 map 或 `scripts/css-color-baseline.json`），业务文件裸色数量不得高于基线；本次新写/修改的样式与新增组件一律用 `--lc-*` 令牌（不新增裸色，使基线只降不升）。颜色令牌引用逻辑兼容既有 `cssToken('--lc-*')`。
3. **FormCreate 设计器视觉收口**（用 `html.dark ...` / `html:not(.dark) ...` 等高特异度选择器在全局 `console.css` 收口，不依赖散落的 `!important`；库样式模块运行时 append 到 head 尾部）：
   - `._fc-r .el-form-item__label`（组件配置、表单配置 label）、`._fc-l` 左侧组件树 label/展开图标/组件项文字全部使用 `--lc-text-2`/`--lc-text`，深色对比度 ≥4.5:1。
   - 「预览」`type="primary" plain` 按钮常态与 hover 均清晰（用上面 plain 契约）。预览弹窗 `_fd-preview-dialog` 背景、label、文字、copy 提示条适配双主题。
   - 库原生「设置事件」弹窗 `_fd-event-dialog`：亮白头 `_fd-event-head`、链接蓝字、激活菜单、方法名/函数名 `#000`、图标 `#282828`、内嵌 CodeMirror（`FnEditor` `.CodeMirror`、光标/选区/关键字/字符串/注释/行号/缩进线、`_fd-fn-tip`）全部按 `--lc-*` 令牌做深浅双主题重皮肤，消除白横条与黑字看不见。自研 `EventConfigDialog.vue` 也做一轮排版与色彩打磨（两主题协调）。
   - 隐藏画布底部上游 `<a href="https://form-create.com/">`（含内嵌 base64 图片），并检查/回收其为 logo 预留的底部空白，画布内容底部贴齐自然。不在界面添加任何「已移除」说明标签。
   - 左侧调色板保留分组和每个组件独立图标；为图标与名称设置 `currentColor`/令牌颜色，保证自定义业务组件图标不在深色背景下消失（若自定义组件规则写死深色 SVG fill，在规则/样式侧统一修正为当前主题可读色）。
4. **角色管理 `RoleEditor.vue`**：「菜单与按钮权限」表单项 label 固定宽度且 `white-space: nowrap` 不换行（如 label-width 或局部宽度方案不挤压右侧）；`.grant-section` 去掉 `max-height: 420px` 与内部纵向滚动限制，树自然铺开、宽 100%；按钮节点把 label、原名、code 徽标、类型整理为清晰布局（允许节点内 flex-wrap 换行，不出现横向溢出裁切）。更新受影响 `role-permission-tree` E2E（如有选择器变化）。
5. **视图操作列**：`ViewRuntimeView.vue` 操作列去掉固定 `width="180"`，按可见 `rowButtons`（考虑 `button.label` 长度、图标、按钮数、上下间距）计算贴合宽度（合理 min-width，如不小于各按钮文字宽度之和+间距+单元格 padding），加 scoped/全局样式让 `.row-actions` 内的相邻 `.el-button` 清除默认 `margin-left: 12px`（统一用 `gap`）并允许内容完整显示不被 `.cell` 裁掉；若按钮总宽超过窗口宽度则由 `el-table` 自身横向滚动处理。`ViewManageView.vue` 固定 `width="130"` 也按实际行按钮自适应。新增/更新 Seam B 验证多行按钮 + 自定义长 label 按钮不被裁切且按钮 bounding box 在列宽内。
6. **文件管理**：
   - 仅资源管理器页签（`FileExplorerPanel.vue` 对应独立 `useFileBrowser` 实例）默认 `pageSize=50`（`ListPagination` 选项仍为 10/20/50/100，「文件管理」页签默认 10 保持不变；切换目录/搜索重置回第 1 页）。同步 README/约定中资源管理器默认 50 的说明（如果全局分页文档提及默认 10 之处，注明 Explorer 例外）。
   - 图片文件（`mime` 以 `image/` 开头或扩展名 jpg/jpeg/png/webp/gif/avif/bmp）在网格图标位直接渲染懒加载缩略图 `<img loading="lazy">`（用其 `/files/<uuid>` URL，失败 `@error` 回退原类型图标；大图可适当 `object-fit: cover` 美观裁切，保留 `data-file-icon` 等 testid 兼容）。
   - 双击图片文件或右键菜单新增「预览」打开大图预览浮层（深色遮罩 + 居中图片 `object-fit: contain`，支持缩放放大/缩小/重置、在当前页已加载图片列表内上一张/下一张、下载当前图片、Esc/关闭按钮退出），单击图片仍仅选中（不破坏工具栏选择/右键操作）。非图片文件双击/行为保持现状或明确打开下载（不强制新增非图片预览）。
7. **桌面手动拖拽排序**：
   - 服务端 `SettingsService.ts` 与模型偏好支持 `desktopPrefs.sortBy` 新增 `'custom'`，并支持 `desktopPrefs.customOrder`（字符串数组，元素仅允许 `menu:<正整数>` 或 `group:<合法id>`，去重，非法值 400，PUT 部分更新兼容）。旧偏好读取容错。
   - 前端 `desktop.ts`：`desktopItems` 在 `sortBy==='custom'` 时按 `customOrder` 排序（未列入的新可见菜单/分组追加在后按默认 sort 排）；拖动顶层项到两个图标之间显示插入指示线并落点重排（写入 `customOrder` 并自动把 `sortBy` 设为 `'custom'` 持久化 `/api/settings`）；拖到分组图标正上方/中部仍执行原有「加入分组」（明确落点区域区分，避免互相抢事件）；组内已存在归属不变。手动重排失败时回滚并提示（不要静默吞错后 UI 与服务端不一致）。
   - 桌面右键 `DesktopContextMenu.vue` 排序子菜单补全「默认排序 / 手动排序 / 名称 / 类型」，`SettingsView` 排序下拉同步支持 custom/手动；切回「默认」恢复后端菜单 `sort` 顺序且保留 `customOrder` 记录。
   - `DesktopGroupPanel.vue` 组内图标支持拖拽重排并更新对应 `group.menuIds` 持久化（跨组拖动与拖到组外既有功能保持可用）。
8. **测试（Seam A + Seam B）**：
   - 新增 `e2e/tests/theme-contrast.spec.ts`（或扩展 `theme.spec.ts`）：深浅两主题下验证普通按钮 hover、primary plain 预览按钮 hover、文件树 `is-current` 失焦态计算样式背景与文字对比度 ≥4.5:1（在测试中用 JS 相对亮度函数算 contrast，断言不为同色）。
   - Seam A `test/settings` 覆盖 `custom`/`customOrder` 合法持久化与非法值 400；Seam B `desktop.spec.ts`（或新 spec）用 Playwright 鼠标模拟拖拽桌面图标重排，刷新后顺序保持，拖入分组与右键恢复默认正常；文件 Explorer 默认 50、图片缩略图与双击预览弹层可打开/切换/关闭；角色 label 与树铺开、视图操作列按钮不溢出断言。
