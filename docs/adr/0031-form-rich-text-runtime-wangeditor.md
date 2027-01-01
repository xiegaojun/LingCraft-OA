# 表单富文本运行时接入 wangEditor v4，图片上传复用平台文件接口

2027-01-01 决策：表单设计态的 `fcEditor` 底层为 `@form-create/component-wangeditor@3.3.0` → `wangeditor@4.7.15`，运行时不再使用轻量 `contenteditable` 纯文本框，改为直接接入同版本 wangEditor v4（在 `web/package.json` 声明为直接依赖），保证工具栏与输出格式一致；设计态与运行时的图片上传均接到平台已有 `POST /api/files/upload`，并在运行时用 DOMPurify 白名单覆盖 wangEditor 输出。服务端仍按 ADR-0010 的可信配置者模型原样保存富文本 HTML，不新增服务端清洗契约。

## Considered Options

- **运行时保持轻量 contenteditable，仅在设计器标注纯文本限制（否决）**：设计态与运行时能力不一致，用户在设计态加粗/插图的内容在提交后无法继续编辑。
- **两端隐藏图片/视频菜单，只保留文字格式（否决）**：牺牲平台已有上传能力，且与设计态默认工具栏不一致。
- **运行时接入 wangEditor v5（否决）**：与设计态 v4 的 HTML 输出结构不同，需双版本兼容。
- **服务端同步增加 HTML 净化白名单（否决）**：与 ADR-0010 的可信配置者模型重复，且会增加既有表单数据的迁移风险。

## Consequences

- `web` 需要直接依赖 `wangeditor@4.7.15`，构建体积增加；DOMPurify 白名单须随 wangEditor 输出标签调整（表格、样式、图片、链接等）。
- 用户脚本与表单配置仍由可信管理员配置，富文本 HTML 的显示层防护由 DOMPurify 承担。
