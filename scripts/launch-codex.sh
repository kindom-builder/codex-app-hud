#!/bin/bash
# Manual debug launch for the separately invoked injector.
set -euo pipefail
# Legacy login jobs called this path without a terminal.
if [[ ! -t 0 && ! -t 1 ]]; then
  printf '%s\n' 'Open start-hud.command, or run launch-codex.sh from a Terminal window.' >&2
  exit 2
fi
DIR="$(cd -- "$(dirname -- "$0")" && pwd)"
exec "$DIR/start-hud.command" --launch-only --port "${1:-9223}"
