# 子表单以 JSON 数组列存储

2026-12-18 决策（v2）：表单新增「子表单」业务组件，将一组嵌套子字段的重复行整体保存为该字段的一列 JSON 数组，运行时以可新增/编辑/删除行的列表呈现。v1 中子表单内部字段不参与视图关联、看板聚合与流程条件。

## Considered Options

- **独立子表 + 主子关联（否决）**：可被视图 JOIN 与看板统计，但需引入主子表元数据、关联列、级联删除、权限与运行时联动，成本与风险显著更高。
- **复用另一张表单作为子表（否决）**：同上，且交互不贴合 Form-Create 的子表单模型。

## Consequences

- 子表单字段是单个 JSON 列，后端按子字段元数据逐行校验；不可作为视图列/筛选、看板维度或流程条件。
- 子表单内不再嵌套子表单。

## 实现备注

- 子字段类型白名单：`input | textarea | number | date | datetime | radio | checkbox | select | multiSelect | switch`；`condition_value.ts` 对 `subform` 返回空运算符白名单，确保其不进入视图筛选/看板/流程条件。
- Pro 复刻的表格表单族（`tableForm`/`tableFormPro`/`nestedTableForm`/`nestedSubTableForm`/`infiniteTableForm`，自定 schema）同样以单列 JSON 行数组存储并复用子字段列元数据（嵌套 `nestedSubFields` 仅一层），运算符白名单同样为空。
