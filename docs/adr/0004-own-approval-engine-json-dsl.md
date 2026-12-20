# 审批流程采用自有 JSON DSL + 自研 Egg 运行时，画布用 LogicFlow

流程定义保存为自有 JSON DSL，由 Egg 中自研的审批引擎执行（实例、任务、审批记录、或签/会签、退回、撤回、转交、结构化条件求值）；设计器画布用 LogicFlow（Apache-2.0）加自定义节点与退回线。不采用 BPMN 2.0（bpmn-js + bpmn-engine：语义不贴合 OA 审批，退回/审批人/或签会签仍需大量自写），也不用 Java 引擎（Flowable / Camunda / FlowLong 需要 JVM 旁路，与 Node + Egg 技术栈不符）。

**v3 备注（2026-12-20）**：流程设计整块重做——节点仅开始/审批/结束，删除抄送与条件分支节点及退回线，连线即审批按钮、抄送配置在连线上；见 ADR-0013。自研引擎 + 自有 JSON DSL + LogicFlow 画布方向不变。
