# v4 规格与子票索引

- 总 Spec：GitHub Issue [#67](https://github.com/xiegaojun/LingCraft-OA/issues/67)（本地快照 `00-spec.md`）
- 子票 1（主题/UI/桌面拖拽）：[#68](https://github.com/xiegaojun/LingCraft-OA/issues/68)（`01-theme-and-ui.md`）
- 子票 2（结构治理/性能/部门成员与全局用户选择）：[#69](https://github.com/xiegaojun/LingCraft-OA/issues/69)（`02-org-performance-picker.md`）
- 子票 3（流程设计器，被 #69 阻塞）：[#70](https://github.com/xiegaojun/LingCraft-OA/issues/70)（`03-flow-designer.md`）
- 子票 4（生产运行基座与发布管理内置应用）：[#71](https://github.com/xiegaojun/LingCraft-OA/issues/71)（`04-release-manage.md`）
- 子票 5（阿里云上线与端到端验收，被 #68–#71 阻塞）：[#72](https://github.com/xiegaojun/LingCraft-OA/issues/72)（`05-aliyun-deploy.md`）

实施基线 commit：`76ef559`（本地 `feat/lingcraft-oa-v1`）。所有 worktree 串行实施与合并；子代理跑 `gh` 命令须带环境变量 `HTTPS_PROXY=http://127.0.0.1:7890`（离线时直接读本目录快照）。严禁 `git push`、合并 `main`、创建 PR。
