#!/bin/bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"

supported_node() {
  [[ -x "$1" ]] && "$1" -e '
    const [major, minor] = process.versions.node.split(".").map(Number);
    process.exit((major === 22 && minor >= 12 || major === 24 || major >= 26) ? 0 : 1)
  ' >/dev/null 2>&1
}

NODE="$(command -v node || true)"
if ! supported_node "$NODE"; then
  for candidate in "$HOME"/.nvm/versions/node/*/bin/node; do
    if supported_node "$candidate"; then NODE="$candidate"; break; fi
  done
fi
report_error() {
  printf '%s\n' "$1" >&2
  if [[ "$show_dialog" = true ]]; then
    /usr/bin/osascript -e 'on run argv' -e 'display alert "Codex + HUD" message (item 1 of argv)' -e 'end run' "$1" || true
  fi
  exit 1
}

show_dialog=false
if [[ "${1:-}" = "--dialog" ]]; then show_dialog=true; fi
if ! supported_node "$NODE"; then
  report_error "Codex + HUD requires Node.js 22.12+ on the 22.x line, Node.js 24.x, or Node.js 26 or newer."
fi

cd -- "$ROOT"
if ! "$NODE" --input-type=module -e 'await import("ws")' >/dev/null 2>&1; then
  report_error "HUD runtime dependency ws is unavailable. In the HUD project, run pnpm install --frozen-lockfile --ignore-scripts."
fi
for arg in "$@"; do
  if [[ "$arg" = "--parity" ]] && ! "$NODE" --input-type=module -e 'await import("node:sqlite")' >/dev/null 2>&1; then
    report_error "Composer statistics require Node.js 22.13 or newer with the local SQLite reader."
  fi
done
for tool in /usr/bin/lockf /usr/bin/open /usr/bin/osascript /usr/bin/codesign /usr/sbin/lsof /bin/ps /usr/bin/sqlite3 /usr/bin/git; do
  [[ -x "$tool" ]] || report_error "Required macOS tool is unavailable: $tool"
done

mode="--launch"
if [[ "${1:-}" = "--launch-only" ]]; then mode="$1"; shift; fi
exec "$NODE" "$ROOT/src/injector/inject.mjs" "$mode" "$@"
