#!/bin/bash
set -euo pipefail
if [[ "${RUNNER_ENVIRONMENT:-}" != github-hosted ]]; then
  echo "allow-driver.sh runs only on a throwaway GitHub Mac" >&2
  exit 2
fi

if [[ ! -d "${1:-}" ]]; then
  echo "usage: allow-driver.sh <CuaDriver.app>" >&2
  exit 2
fi

permissions="/Library/Application Support/com.apple.TCC/TCC.db"
approvals="$HOME/Library/Group Containers/group.com.apple.replayd/ScreenCaptureApprovals.plist"
long_ahead="3024-01-01 00:00:00 +0000"
work=$(mktemp -d)

codesign -d -r- "$1" 2>/dev/null | sed -n 's/^.*designated => //p' > "$work/signer.txt"
csreq -r "$work/signer.txt" -b "$work/signer.bin"
signer=$(xxd -p "$work/signer.bin" | tr -d '\n')

for service in kTCCServiceAccessibility kTCCServiceScreenCapture; do
  sudo sqlite3 "$permissions" "insert or replace into access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, indirect_object_identifier_type, indirect_object_identifier, flags) values ('$service', 'com.trycua.driver', 0, 2, 3, 1, X'$signer', 0, 'UNUSED', 0)"
done

mkdir -p "$(dirname "$approvals")"
defaults write "$approvals" com.trycua.driver -dict kScreenCaptureApprovalLastAlerted -date "$long_ahead" kScreenCaptureApprovalLastUsed -date "$long_ahead"
sudo killall tccd || true
killall -HUP replayd || true
echo "Gave $1 the Accessibility and screen recording permissions."
