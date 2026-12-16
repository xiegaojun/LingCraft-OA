# 前端采用 Vue 3 + Element Plus，并复用 form-create 作为表单设计器

前端栈为 Vue 3 + TypeScript + Vite + Pinia + Vue Router + Element Plus；表单设计器复用 form-create（`@form-create/designer` + `@form-create/element-ui`，MIT），其 JSON 仅作为 schema 来源，由后端规范化后生成/变更业务表。考虑过 React（液态玻璃现成库 glisse 等更强），但表单设计器是核心：React 侧 Formily Designable 已停更、LowCodeEngine 是页面引擎；Vue 3 + Element Plus 能让设计器、渲染器与管理页统一。
