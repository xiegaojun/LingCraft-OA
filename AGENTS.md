## 导航

- 运行 / 测试 / 环境 / 常用脚本 → `README.md`
- 实现状态 / 已知限制 / 已知坑 → `docs/agents/implementation-status.md`
- 代码约定（评审口径）→ `CODING_STANDARDS.md`
- 多票编排经验（worktree、子代理、合并、清理）→ `docs/agents/orchestration-playbook.md`
- 打包发布 / 远端部署 / SSL 证书 / wrapper 运维与 Windows SSH 排错 → `docs/specs/v4/04-runtime-layout.md`（§10 wrapper 契约、§12 Windows 开发机远程运维守则）

## Agent skills

### Issue tracker

Issues and specs live as GitHub issues in `xiegaojun/LingCraft-OA`, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Standard five-role vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
