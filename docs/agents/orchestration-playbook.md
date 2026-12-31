# 多票编排手册（/implement-spec 经验沉淀）

面向后续按 issue 多票实施（`/implement-spec`）的编排者、实施子代理与合并子代理。环境、命令与已知限制见 `README.md` 与 `docs/agents/implementation-status.md`；本文只记流程经验。

## 1. 循环：worktree → 实施 → 合并 → 关票

1. 建 worktree：`git worktree add <WT_ROOT>/ticket-NN -b ticket/NN-slug feat/lingcraft-oa-v1`（建完在 worktree 里跑一次 `pnpm install --frozen-lockfile`）。
2. **串行前台启动实施子代理**（fresh context；模板见 §8.1；不要后台并发——skill 默认的并发策略在本仓库不适用）：prompt 指向 `gh issue view NN` + `GLOSSARY.md` + 相关 ADR + 现有代码/README；只按该票改动；不得 push / 改 issue / 直接合并；完成前 `git merge feat/lingcraft-oa-v1` 并解决冲突。
3. **串行前台启动合并子代理**（主仓库，模板见 §8.3）：`git merge --no-ff ticket/NN-slug`，有冲突则解冲突并 `git commit` 完成合并，复跑受影响的校验（见 §4）；不改 `implementation-status.md`、不关 issue、不 push。若冲突发生在主仓工作区，处理完并提交后保证 `git status` 干净。
4. **编排者统一用 `scripts/orchestrate/merge-ticket.mjs` 收尾合并与关票**（脚本用 `execFileSync`/`execSync` 逐步失败即非零退出，SHA 只取自 `git rev-parse` 并核验双父合并提交，绝不 push）：
   - 子代理已完成 merge（无冲突或已解冲突提交）时：`node scripts/orchestrate/merge-ticket.mjs --use-current-merge --branch ticket/NN-slug --base feat/lingcraft-oa-v1 --status-note "- #NN ... 合并提交 \`<mergeSha>\`" --status-anchor "<状态表中该票行子串>" --check "<收尾快检命令>" --ticket NN --close`（`--status-note` 以 `-` 开头原样插入锚点行之后；脚本自动替换 `<mergeSha>`/`<shortSha>`）。也可不带 `--status-anchor` 改为追加到状态文档末尾。
   - 无冲突、想一次完成 merge+回填+关票时，去掉 `--use-current-merge` 让脚本自己执行 `git merge --no-ff`。
   - 脚本顺序固定为：主仓干净校验 → 合并或核验当前合并提交 → 跑全部 `--check` → 回填并**单独 commit** `implementation-status.md` → 再确认工作区干净 → 调 `gh issue comment` / `gh issue close`（自动补 `HTTPS_PROXY=http://127.0.0.1:7890`，可用环境变量覆盖；`GH_BIN` 可指定 gh 路径）。因此每次收尾后主仓工作区保持干净，不会把未提交的状态文档带进下一张票的 merge。完成后再清理该票 worktree 与已合并分支（§6）。
   - 锚点行含「待实施」时脚本会自动将该行改为「已合并 `<shortSha>`」；`gh issue comment/close` 内置 3 次重试（奇数次走默认代理、偶数次直连，规避代理偶发 `Post https://api.github.com/graphql: EOF`）。若 3 次仍失败：状态文档 commit 已生成但 issue 未关，手动补 `gh issue comment <NN> --repo xiegaojun/LingCraft-OA --body '已合并到集成分支…'` + `gh issue close <NN>`（不带代理直连通常可用），**不要**重复合并。
5. 全部票完成后：集成分支跑 `/code-review`（固定点 = 本轮 spec 的实施基线 commit），修复合并后才 `/pr` 或合入 `main` / push。

所有 worktree 共用同一个 MySQL 测试库与 E2E 端口，**票之间串行**：不要并行跑两个实施/合并子代理（编排者等当前子代理返回后再起下一个）。

### 1.1 并行实施模式（v5 起验证可用，资源隔离前提）

harness 原生支持按 worktree 隔离：Seam A 库名 `MYSQL_DATABASE_TEST`（server/config/config.unittest.ts）、E2E 端口 `E2E_SERVER_PORT`/`E2E_WEB_PORT`（e2e/playwright.config.ts）。满足以下条件可**并行实施、串行合并**：

1. 每票先 `CREATE DATABASE` 独立测试库（utf8mb4，Windows MySQL 库名小写），并分配互不重叠的 E2E 端口对（如 7111/4281、7112/4282、7113/4283）。
2. 实施子代理 prompt 强制：**一切测试/服务命令带本票 env 前缀**；**禁止 `pnpm dev`**（scripts/kill-dev-ports.mjs 杀共享固定端口会误杀兄弟 worktree 服务），UI 验证一律带 env 的 `pnpm test:e2e <spec>`。
3. 合并仍串行：子代理只把集成分支 merge 进自己分支；主仓 merge + `merge-ticket.mjs` 收尾由编排者逐票执行（收尾校验跑默认端口，须等并行波次全部返回后再跑）。
4. 并行波次选**互不依赖**的票；有 blocked-by 的票等前置票合并后再起。
5. **v6（Spec #102）实测补充**：5 个 implementer 并行（20 逻辑核 / 32GB / 1.3TB 盘）可行；独立库名用 `lingcraft-oa-v<N>-t<NN>`（匹配 reset 脚本白名单），E2E 端口从 7111/4281 起按票顺排。4 个 worktree 同时 `pnpm install --frozen-lockfile` 约 13–19 分钟（单票约 4.7 分钟），务必在波次启动前**后台预装**下一批 worktree。
6. **冲突热点**：同波次两票若同改核心大文件/大对象（`FlowEngineService.ts`、`FlowActionCapabilities`、`FormRuntimeView.vue`、`LcComponentExt.vue` 等），合并冲突会明显增多（#107 + #108 解 11 个文件）。实施 prompt 要列出并发票共享文件与「保留两边意图」清单（字段/动作/用例共存）；合并子代理 prompt 要写清两边必须共存的字段、接口、文案与测试，解完通读关键 diff。
7. **评审修复复用 worktree**：全部票合并后的 code-review 修复无需新建 worktree，可在任一已完成票的 worktree 里 `git checkout -B review/v<N>-fixes feat/lingcraft-oa-v1`（node_modules 仍在），省一次 `pnpm install`。

## 2. 拆票与子代理预算

- 子代理轮次上限 **300**（本环境实测；旧记录 150 已过时）。**检查点必须写进实施子代理 prompt**：
  - 约前 30 轮内完成首个纵向切片并 commit（先跑通一条端到端再铺开）；
  - 累计约 200 轮前必须跑过一次 `pnpm typecheck` + 受影响测试并 commit（保证任何时刻被截断都可续做）；
  - 预留最后 ~40 轮做收尾校验与 `git merge feat/lingcraft-oa-v1`。
- **单票预估 > 80–100 轮就拆票**（按纵向切片拆，每票可独立验收）；跨多领域的「审计修复 / 文档收尾」大票（如 #62）也要拆。
- prompt 必须要求：**每个纵向切片变绿就 commit**（不要攒一个大提交）；收尾只做一次全量校验。
- **续做**：实施子代理若触达轮次上限被截断（留下未提交改动、未做收尾校验），在同一 worktree 起「续做实施子代理」（模板见 §8.2）：prompt 给出已有提交、`git status` / `git diff` 的未提交改动与尚未跑的验证，要求先提交/修复/验证再继续；不要重做或 amend 已有提交。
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
- **Node 版本隔离（重要）**：用户全局可能固定用 Node 16（自用，**禁止**执行 `nvm use 22` 改全局）；本仓库要求 Node ≥ 22.18，所有 shell 命令同一行最前面把 Node 22 安装目录前置进 PATH：`$env:Path = "<Node22 安装目录>;" + $env:Path;`。路径按本机实际安装位置确定（不要写死固定路径；可用 `nvm root` 查看其下 `v22.x` 目录），运行前用 `node -v` 确认是 v22.x。调用 `node scripts/orchestrate/merge-ticket.mjs` 时也要先前置，`--check` 子进程继承该 PATH。
- **PowerShell 5 引号坑**：`gh` 的复杂 `--jq '...'` 表达式会被拆成多个参数报错；取 issue 用简单 `gh issue view NN`，或写临时 node 脚本用 `execFileSync('gh', [...])`。
- **偶发环境失败**：并行高负载下 E2E webServer 启动（已从 120s 上调至 240s）与 Seam A Egg `hookTimeout`（已从 60s 上调至 120s）偶发超时；先单独重跑该文件确认，不要误判产品 bug。`pnpm test:file` 每次触发 `pretest`（tsc clean + 清 `.egg`）；同一 vitest 调用传多个文件会并发重置同库，单文件逐个跑更稳。

## 5. 合并子代理检查清单

- worktree 工作区干净（无未提交改动）且分支已合并到目标分支最新 tip；`git status` 干净。
- 新增依赖时：`pnpm-lock.yaml` 已随实现提交、`pnpm install --frozen-lockfile` 通过；lockfile 冲突时以 `pnpm install` 重新生成后提交，不要手改。
- 涉及补丁/构建配置时留意 `pnpm-workspace.yaml`：`patchedDependencies`（`patches/leoric@2.16.0.patch`，mysql2 选项透传）、`allowBuilds`（`core-js-pure: false` 防 `ERR_PNPM_IGNORED_BUILDS`）、`minimumReleaseAgeExclude`。
- 合并后复跑：`pnpm typecheck`、`pnpm lint`（含 CSS 令牌检查）、`pnpm format:check`、`pnpm build`、受影响的 Seam A area、Seam B（有 UI 改动时）。
- 合并提交用 `--no-ff`；合并提交号回填 `implementation-status.md` 与关票由编排者经 `node scripts/orchestrate/merge-ticket.mjs`（必要时 `--use-current-merge`）一次完成，不手工拼多行 bash 串联 `merge` 与 `gh issue close`（防止 merge 中止后后续行仍继续执行误关票）。

## 6. Windows worktree 清理快速路径

`git worktree remove` 在 Windows 上常因文件句柄/长路径失败；先确保没有进程占用（dev server/测试已退出），用仓库脚本清理目录（命令前加 Node 22 PATH 前缀）：

```powershell
node scripts/orchestrate/clean-worktrees.mjs --root F:\LingCraft-OA-wt --tickets 103,104,105
git worktree prune
git branch -D ticket/103-xxx ticket/104-xxx   # 已合并的票分支
```

- 脚本会校验 `--root` 不是盘符根、只删除 root 下匹配 `ticket-<数字>` / `review-*` 的直接子目录。Windows 上每票目录（含 node_modules）删除约需 2–3 分钟（杀毒扫描）；PowerShell `Remove-Item -Recurse` 更慢且动态路径删除会被工具安全审查拦截，不要用。

## 7. 评审与修复

- 全部票完成后对集成分支做两轴评审（Standards：对照 `CODING_STANDARDS.md`；Spec：对照各 issue）。
- 评审发现按主题分批修复、每批一个提交并复跑受影响测试；判断性重复（不违反 `CODING_STANDARDS.md` 的历史遗留）可记为已知取舍，不强行重构。
- 修复、已知限制与交接信息统一写入 `docs/agents/implementation-status.md` 与 `README.md`。

## 8. Prompt 模板（编排者复制，按票替换 `<...>`）

### 8.1 实施子代理

你是 LingCraft-OA 票 #<NN> 的**实施子代理**。只做这一张票，完成后向编排者报告。

- 工作区：`<WT_ROOT>/ticket-<NN>`（分支 `ticket/<NN>-<slug>`，基于集成分支 `feat/lingcraft-oa-v1`，node_modules 已装好）。开始先 `git status` / `git log --oneline -1` 确认基于集成分支；若不是，`git reset --hard feat/lingcraft-oa-v1`。所有改动只在此 worktree；**不得** push、改/关 GitHub issue、直接合并到 `feat/lingcraft-oa-v1`、动 worktree 之外的文件。
- 先读（按需，不要整读 spec）：票 #<NN> 全文（`gh issue view <NN>` 或快照文件）、`GLOSSARY.md`、`CODING_STANDARDS.md`（必读）、相关 ADR（<列出>）、`README.md` 相关段落、`docs/agents/implementation-status.md` 中本票所属版本的段落（默认最新版本段，不要回退已完成票）。相关代码/测试：<列出 3–6 个文件/目录>。
- 工作方式：动手前调用 Skill 工具 `tdd`；按纵向切片推进，每片变绿即 commit（conventional commit：`feat(<area>): ...` / `test(e2e): ...` 等）；只改本票范围。Token 纪律与长命令规则见 `docs/agents/orchestration-playbook.md` §3–§4；预算与检查点见 §2（约 30 轮内首片提交；约 200 轮前跑一次 `pnpm typecheck` + 受影响测试并提交；预留约 40 轮收尾）。
- 收尾（只做一次）：`pnpm typecheck`、`pnpm lint`（含 CSS 令牌检查）、`pnpm format:check`、`pnpm build`、受影响 Seam A area 与 Seam B 定向 spec；完成前 `git merge feat/lingcraft-oa-v1`；`git status` 干净且所有改动已提交。
- 报告（≤250 字，中文）：提交列表（hash + 一句话）、跑了哪些测试及结果、已知偏差/未覆盖点。

### 8.2 续做实施子代理（同一 worktree）

你是票 #<NN> 的**续做实施子代理**（前一实施子代理触达轮次上限被截断）。工作区不变：`<WT_ROOT>/ticket-<NN>`（分支 `ticket/<NN>-<slug>`）。先 `git log --oneline feat/lingcraft-oa-v1..HEAD` 看已有提交、`git status` / `git diff` 看未提交改动；**不要重做或 amend 已有提交**。剩余工作是收尾验证并修复暴露的问题：<列出尚未跑的校验 / 已知失败>。规则同 §8.1。

### 8.3 合并子代理

你是票 #<NN> 的**合并子代理**。主仓库 `<REPO>`，分支 `feat/lingcraft-oa-v1`（应干净）。合并 `ticket/<NN>-<slug>`（提交 <hash 列表>）：`git merge --no-ff ticket/<NN>-<slug> -m "Merge branch 'ticket/<NN>-<slug>' into feat/lingcraft-oa-v1"`，有冲突则解冲突；复跑 `pnpm typecheck` / `lint` / `build` / `format:check`、受影响 Seam A area、受影响 Seam B spec（见 §4–§5；失败先分类 测试适配 vs 产品 bug）；**不得** push、改/关 issue、删分支/worktree；**不要**更新 `implementation-status.md`（由编排者用 `merge-ticket.mjs --use-current-merge` 回填并单独提交），**不要**关 issue；结束时保证主仓 `git status` 干净，并用 `git rev-parse HEAD` 取真实合并提交号。报告（≤200 字）：真实合并提交 hash（`git rev-parse HEAD` 原值）、是否解冲突、复跑命令与结果、遗留问题。
