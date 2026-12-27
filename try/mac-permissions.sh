#!/bin/bash
# Says what this machine allows, then grants the two permissions to the helper. Only on GitHub's own throwaway Mac.
set -uo pipefail
[[ "${RUNNER_ENVIRONMENT:-}" == github-hosted ]] || { echo "only on a throwaway machine"; exit 2; }
mkdir -p "$OUT"
DB="/Library/Application Support/com.apple.TCC/TCC.db"
DRIVER=/Applications/CuaDriver.app/Contents/MacOS/cua-driver
{
  echo "macOS $(sw_vers -productVersion) $(uname -m) model $(sysctl -n hw.model) memory $(( $(sysctl -n hw.memsize) / 1073741824 )) GB"
  echo "user $(id -un), console $(stat -f %Su /dev/console), $(csrutil status)"
  echo "--- granted before:"
  sudo sqlite3 "$DB" "select service, client, auth_value from access where service in ('kTCCServiceAccessibility','kTCCServiceScreenCapture','kTCCServicePostEvent','kTCCServiceListenEvent')"
  echo "--- the helper's own word, before:"
  "$DRIVER" permissions status --json 2>&1 | head -40
  echo "--- agent-desktop, before:"
  agent-desktop status 2>&1 | head -c 1500
} | tee "$OUT/permissions.txt"
REQ=$(codesign -d -r- /Applications/CuaDriver.app 2>/dev/null | sed -n 's/^.*designated => //p')
echo "$REQ" > /tmp/req.txt && csreq -r /tmp/req.txt -b /tmp/req.bin
HEX=$(xxd -p /tmp/req.bin | tr -d '\n')
sudo sqlite3 "$DB" ".schema access" | tee -a "$OUT/permissions.txt"
for service in kTCCServiceAccessibility kTCCServiceScreenCapture; do
  sudo sqlite3 "$DB" "insert or replace into access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, indirect_object_identifier_type, indirect_object_identifier, flags) values ('$service','com.trycua.driver',0,2,3,1,X'$HEX',0,'UNUSED',0)" 2>&1 | tee -a "$OUT/permissions.txt"
done
sudo killall tccd 2>/dev/null; sleep 1
echo "--- after granting:" | tee -a "$OUT/permissions.txt"
sudo sqlite3 "$DB" "select service, client, auth_value from access where client like '%cua%'" | tee -a "$OUT/permissions.txt"

# macOS 15 and later ask a third question of their own before an app may take pictures of the screen.
PLIST="$HOME/Library/Group Containers/group.com.apple.replayd/ScreenCaptureApprovals.plist"
mkdir -p "$(dirname "$PLIST")"
defaults write "$PLIST" com.trycua.driver -dict kScreenCaptureApprovalLastAlerted -date "3024-01-01 00:00:00 +0000" kScreenCaptureApprovalLastUsed -date "3024-01-01 00:00:00 +0000"
killall -HUP replayd 2>/dev/null
echo "--- the third question answered: $(defaults read "$PLIST" com.trycua.driver | tr -d '\n')" | tee -a "$OUT/permissions.txt"
