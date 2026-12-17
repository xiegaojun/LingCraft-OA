# 多票编排手册（/implement-spec 经验沉淀）

面向后续按 issue 多票实施（`/implement-spec`）的编排者、实施子代理与合并子代理。环境、命令与已知限制见 `README.md` 与 `docs/agents/implementation-status.md`；本文只记流程经验。

## 1. 循环：worktree → 实施 → 合并 → 关票

1. 建 worktree：`git worktree add <WT_ROOT>/ticket-NN -b ticket/NN-slug feat/lingcraft-oa-v1`。
2. 后台启动**实施子代理**（fresh context）：prompt 指向 `gh issue view NN` + `GLOSSARY.md` + 相关 ADR + 现有代码/README；只按该票改动；不得 push / 改 issue / 直接合并；完成前 `git merge feat/lingcraft-oa-v1` 并解决冲突。
3. 后台启动**合并子代理**（主仓库，串行）：`git merge --no-ff ticket/NN-slug`，解冲突，复跑受影响的校验（见 §4）；不得 push。
4. 编排者 `gh issue comment` + `gh issue close` → 推进到下一个 frontier。
5. 全部票完成后：集成分支跑 `/code-review`，修复后才 `/pr` 或合入 `main`。

所有 worktree 共用同一个 MySQL 测试库与 E2E 端口，**票之间串行**，不要并行跑两个实施/合并子代理。

## 2. 拆票与子代理预算

- 子代理轮次上限 **150**；长票（如角色权限、表单设计器、视图）接近上限。**单票预估 > 60–80 轮就拆票**（按纵向切片拆，每票可独立验收）。
- prompt 必须要求：**每个纵向切片变绿就 commit**（不要攒一个大提交）；收尾只做一次全量校验。
- 改 UI/流程类大票时给子代理时间盒；合并阶段若卡在 E2E，先分类（测试适配 还是 产品 bug）再动手，避免耗尽预算。

## 3. Token 纪律（实施子代理 prompt 必写）

- 只跑与改动相关的测试文件：`pnpm test:file test/<area>` 或 `pnpm test:flows` 等按 area 别名；全量 Seam A / Seam B 只在收尾各跑一次。
- 命令输出截断（如 `| tail -30`）；不整读 issue #1（spec 太大，按票的 issue 与 README 相关段落即可）；不做全仓 grep/整文件打印。
- 先读 `CODING_STANDARDS.md` 与相关 ADR，避免实现完再被评审打回。

## 4. 长命令规则（所有子代理）

- **不要在还有后台命令未结束时结束回合**（例如把长测试丢后台后直接回复完成）。
- 优先用**按 area 的前台命令**完成测试：每个 area 通常远小于 600s 前台上限；`pnpm test:file <path>` / `pnpm test:flows` 等别名已配置。确需长命令时用前台 `timeout` 上限 600000ms，分多次串行跑。
- **不要同时跑 `pnpm build` 与 server 测试**（历史上 server `build` 曾就地输出 `.js`，与 egg 测试互相污染；现已改为输出 `server/dist`，仍避免并发占用资源/端口）。
- E2E 约 5 分钟，`pnpm test:e2e` 默认使用系统 Chrome（无需 `PLAYWRIGHT_CHANNEL=chrome`）。

## 5. 合并子代理检查清单

- worktree 工作区干净（无未提交改动）且分支已合并到目标分支最新 tip；`git status` 干净。
- 新增依赖时：`pnpm-lock.yaml` 已随实现提交、`pnpm install --frozen-lockfile` 通过；lockfile 冲突时以 `pnpm install` 重新生成后提交，不要手改。
- 涉及补丁/构建配置时留意 `pnpm-workspace.yaml`：`patchedDependencies`（`patches/leoric@2.16.0.patch`，mysql2 选项透传）、`allowBuilds`（`core-js-pure: false` 防 `ERR_PNPM_IGNORED_BUILDS`）、`minimumReleaseAgeExclude`。
- 合并后复跑：`pnpm typecheck`、`pnpm lint`、`pnpm build`、受影响的 Seam A area、Seam B（有 UI 改动时）。
- 合并提交用 `--no-ff`，把合并提交号回填 `docs/agents/implementation-status.md`。

## 6. Windows worktree 清理快速路径

`git worktree remove` 在 Windows 上常因文件句柄/长路径失败；先确保没有进程占用（dev server/测试已退出），直接：

```bash
rm -rf <WT_ROOT>/ticket-*
git worktree prune
git branch -D ticket/NN-slug   # 已合并的票分支
```

## 7. 评审与修复

- 全部票完成后对集成分支做两轴评审（Standards：对照 `CODING_STANDARDS.md`；Spec：对照各 issue）。
- 评审发现按主题分批修复、每批一个提交并复跑受影响测试；判断性重复（不违反 `CODING_STANDARDS.md` 的历史遗留）可记为已知取舍，不强行重构。
- 修复、已知限制与交接信息统一写入 `docs/agents/implementation-status.md` 与 `README.md`。
