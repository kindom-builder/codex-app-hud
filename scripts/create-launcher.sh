#!/bin/bash
# Generate a Dock launcher without starting Codex or changing login items.
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
case "${1:-}" in
  "") NAME="Codex + HUD"; BUNDLE_ID="local.codex-app-hud.launcher"; PARITY=false ;;
  --parity) NAME="Codex 会话统计"; BUNDLE_ID="local.codex-app-hud.composer-launcher"; PARITY=true ;;
  *) printf 'Usage: %s [--parity]\n' "$0" >&2; exit 2 ;;
esac
umask 077
TARGET="$ROOT/dist/$NAME.app"
APP="$TARGET"
if [[ "$PARITY" == true ]]; then
  mkdir -p "$ROOT/dist"
  BUILD="$(mktemp -d "$ROOT/dist/.composer-build.XXXXXXXX")"
  cleanup_build() {
    if [[ -d "$BUILD/previous.app" && ! -e "$TARGET" ]]; then
      mv -- "$BUILD/previous.app" "$TARGET" || return
    fi
    rm -rf -- "$BUILD"
  }
  trap cleanup_build EXIT
  APP="$BUILD/$NAME.app"
fi
mkdir -p "$APP/Contents/MacOS"
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>$NAME</string>
  <key>CFBundleDisplayName</key><string>$NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>start-hud</string>
  <key>LSUIElement</key><true/>
</dict></plist>
PLIST
if [[ "$PARITY" == true ]]; then
  RUNTIME="$APP/Contents/Resources/hud"
  mkdir -p "$RUNTIME/scripts" "$RUNTIME/src/follow-hud" "$RUNTIME/node_modules/ws"
  cp "$ROOT/scripts/start-hud.command" "$RUNTIME/scripts/"
  cp "$ROOT/LICENSE" "$RUNTIME/"
  cp -R "$ROOT/src/injector" "$ROOT/src/shared" "$RUNTIME/src/"
  cp "$ROOT/src/follow-hud/"*.mjs "$RUNTIME/src/follow-hud/"
  cp -R "$ROOT/node_modules/ws/." "$RUNTIME/node_modules/ws/"
  /usr/bin/swiftc -parse-as-library -module-cache-path "$BUILD/cache" \
    "$ROOT/src/injector/ComposerLauncher.swift" -o "$APP/Contents/MacOS/start-hud"
  /usr/bin/codesign --force --sign - "$APP"
  /usr/bin/codesign --verify --strict "$APP"
  if [[ -d "$TARGET" ]]; then mv -- "$TARGET" "$BUILD/previous.app"; fi
  mv -- "$APP" "$TARGET"
else
  printf '#!/bin/bash\nexec %q --dialog\n' "$ROOT/scripts/start-hud.command" > "$APP/Contents/MacOS/start-hud"
  chmod u+x "$APP/Contents/MacOS/start-hud"
fi
printf '%s\n' "$TARGET"
