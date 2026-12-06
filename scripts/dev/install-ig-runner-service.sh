#!/usr/bin/env bash
# Renders the launchd plist into ~/Library/LaunchAgents. Does NOT load it; prints the commands.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
dest="$HOME/Library/LaunchAgents/co.plugmedia.igrunner.plist"
mkdir -p "$repo/logs" "$HOME/Library/LaunchAgents"
sed -e "s#__REPO_DIR__#$repo#g" -e "s#__PATH__#$PATH#g" "$repo/apps/ig-runner/launchd/co.plugmedia.igrunner.plist" > "$dest"
echo "Installed $dest (not loaded)."
echo "Load:   launchctl bootstrap gui/$(id -u) $dest"
echo "Unload: launchctl bootout gui/$(id -u) $dest"
