#!/bin/bash
set -e

# LaunchServices strips PATH. Prepend the usual Node install locations.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.volta/bin:$HOME/.fnm/aliases/default/bin:$PATH"

CONFIG="$HOME/.sp-dev/config"
[ -f "$CONFIG" ] && source "$CONFIG"

TARGET="${SP_WORKTREE:-/Users/sarsenk/Code/super-productivity}"

if [ ! -d "$TARGET" ]; then
    /usr/bin/osascript -e "display alert \"Super Productivity\" message \"Worktree not found at:\n$TARGET\n\nEdit ~/.sp-dev/config and set SP_WORKTREE.\" as critical"
    exit 1
fi

cd "$TARGET"

notify() {
    /usr/bin/osascript -e "display notification \"$1\" with title \"Super Productivity\"" >/dev/null 2>&1 || true
}

fatal() {
    /usr/bin/osascript -e "display alert \"Super Productivity\" message \"$1\" as critical" >/dev/null 2>&1 || true
    exit 1
}

if ! command -v npm >/dev/null 2>&1; then
    fatal "npm not found on PATH. Current PATH: $PATH"
fi

FRONTEND_ART="$TARGET/.tmp/angular-dist/browser/index.html"
ELECTRON_ART="$TARGET/electron/main.js"

first_newer() {
    local art="$1"; shift
    [ ! -f "$art" ] && { echo "MISSING"; return 0; }
    find "$@" -type f \( -name '*.ts' -o -name '*.scss' -o -name '*.html' -o -name '*.json' \) \
        ! -path '*/node_modules/*' ! -path '*/dist/*' ! -path '*/.tmp/*' \
        -newer "$art" -print -quit 2>/dev/null
}

FRONTEND_SRC_STALE=""
PACKAGES_STALE=""
[ -n "$(first_newer "$FRONTEND_ART" src)" ] && FRONTEND_SRC_STALE=1
[ -n "$(first_newer "$FRONTEND_ART" packages)" ] && PACKAGES_STALE=1

if [ -n "$PACKAGES_STALE" ]; then
    notify "Rebuilding packages + frontend (packages/* changed, ~5 min)…"
    if ! npm run buildFrontend:prod:es6 > /tmp/sp-launcher-frontend.log 2>&1; then
        fatal "Frontend build failed. Log: /tmp/sp-launcher-frontend.log"
    fi
elif [ -n "$FRONTEND_SRC_STALE" ]; then
    notify "Rebuilding frontend (~70 s)…"
    if ! (
        npm run env \
        && node ./tools/git-version.js \
        && BROWSERSLIST_ENV=modern npx --no-install ng build --configuration production \
        && npm run removeWOFF1
    ) > /tmp/sp-launcher-frontend.log 2>&1; then
        fatal "Frontend build failed. Log: /tmp/sp-launcher-frontend.log"
    fi
fi

if [ -n "$(first_newer "$ELECTRON_ART" electron)" ]; then
    notify "Rebuilding Electron main…"
    if ! npm run electron:build > /tmp/sp-launcher-electron.log 2>&1; then
        fatal "Electron build failed. Log: /tmp/sp-launcher-electron.log"
    fi
fi

# Branded Electron.app has our CFBundleName so the menu bar shows "Super
# Productivity" instead of "Electron". Electron's distributed files use
# normalized timestamps, so mtime comparison cannot detect a runtime update.
# Compare the actual bundle versions and refresh whenever they differ.
BRANDED="$HOME/.sp-dev/Electron.app"
VENDOR="$TARGET/node_modules/electron/dist/Electron.app"
VENDOR_BIN="$VENDOR/Contents/MacOS/Electron"
BRANDED_BIN="$BRANDED/Contents/MacOS/Electron"

bundle_version() {
    /usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$1/Contents/Info.plist" 2>/dev/null || true
}

[ -x "$VENDOR_BIN" ] || fatal "Electron runtime not found. Run npm install in $TARGET."
VENDOR_VERSION="$(bundle_version "$VENDOR")"
[ -n "$VENDOR_VERSION" ] || fatal "Could not read the vendor Electron version."

BRANDED_VERSION=""
[ -x "$BRANDED_BIN" ] && BRANDED_VERSION="$(bundle_version "$BRANDED")"
if [ "$VENDOR_VERSION" != "$BRANDED_VERSION" ]; then
    notify "Refreshing branded Electron bundle ($BRANDED_VERSION → $VENDOR_VERSION)…"
    STAGED="$HOME/.sp-dev/Electron.app.new"
    rm -rf "$STAGED"
    cp -R "$VENDOR" "$STAGED"
    INFO="$STAGED/Contents/Info.plist"
    plutil -replace CFBundleName -string "Super Productivity" "$INFO"
    plutil -replace CFBundleDisplayName -string "Super Productivity" "$INFO"
    if [ -f "$TARGET/build/icon.icns" ]; then
        cp "$TARGET/build/icon.icns" "$STAGED/Contents/Resources/superproductivity.icns"
        plutil -replace CFBundleIconFile -string "superproductivity" "$INFO"
    fi
    codesign --force --sign - --timestamp=none "$STAGED" >/dev/null 2>&1 || fatal "Failed to sign branded Electron bundle."
    rm -rf "$BRANDED"
    mv "$STAGED" "$BRANDED"
fi

unset ELECTRON_RUN_AS_NODE
export NODE_ENV=PROD
exec "$BRANDED_BIN" .
