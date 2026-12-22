#!/usr/bin/env bash
# LingCraft-OA 运维脚本共享函数库（由同目录脚本 source；root wrapper 不直接经 sudo 暴露）。
# 所有路径常量与 JSON 原子写函数约定见 docs/specs/v4/04-runtime-layout.md 第 10 节。

lc_op_to_node_path() {
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -m "$1"
  else
    printf '%s' "$1"
  fi
}

lc_op_validate_env() {
  case "${1:-}" in
    test|prod) return 0 ;;
    *) return 1 ;;
  esac
}

# 校验根路径为绝对路径（POSIX /... 或 Windows C:/...）
lc_op_assert_abs_root() {
  [[ "${1:-}" =~ ^(/|[A-Za-z]:/) ]]
}

# wrapper 通用：校验唯一允许的 CLI 为 --env <test|prod>，其余一律拒绝（exit 2）
lc_op_parse_env_only() {
  if [ "$#" -ne 2 ] || [ "${1:-}" != "--env" ]; then
    echo '{"ok":false,"status":400,"error":"命令行仅允许 --env <test|prod>"}'
    exit 2
  fi
  if ! lc_op_validate_env "${2:-}"; then
    echo '{"ok":false,"status":400,"error":"env 必须为 test|prod"}'
    exit 2
  fi
}

# 从固定 fd/文件原子写 JSON（同目录 .tmp.<pid> 后 rename，权限 0660）
lc_op_fix_state_perms() {
  local state_dir="$1"
  local test_mode="${RELEASE_TEST_MODE:-false}"
  if [ "$test_mode" != "true" ] && getent group lingcraft-app >/dev/null 2>&1; then
    chown -R root:lingcraft-app "$state_dir" 2>/dev/null || true
  fi
  chmod 2770 "$state_dir" 2>/dev/null || true
  if [ -d "$state_dir/tasks" ]; then
    chmod 2770 "$state_dir/tasks" 2>/dev/null || true
  fi
  find "$state_dir" -maxdepth 2 -type f -name '*.json' -exec chmod 0660 {} + 2>/dev/null || true
}
