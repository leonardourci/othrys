---
name: ship-release
description: Prepare an Othrys release or hotfix at the owner's request. Choose the version, run pnpm changelog release, write and review the release notes, open the release PR, ask the owner to tag it, and upload the Android APK.
---

# Ship a release

Release only when the owner says “release”. Read [Releases](../../../docs/development.md#releases) before acting; [release.yml](../../../.github/workflows/release.yml) builds and publishes once the owner pushes the tag. Follow [write-pull-request](../write-pull-request/SKILL.md) for the PR. For a patch release, follow the fixes-only branch and merge-back procedure in Releases; tag its exact tip after it is merged into `main` and the canary gate passes.

## Prepare

1. Fetch origin with its tags. For a minor release branch from `origin/main`; for a patch branch from the last stable tag and backport only fixes, each with its own commit and changelog note. Find the last `v*` tag and use `gh-axi` to list every PR merged into `main` since it. Read a diff when its owner impact is unclear.
2. Choose the version or accept the one the script picks: minor for features or a home format change, patch for fixes only. The compatibility rules for canaries and home formats are in [Releases](../../../docs/development.md#releases). Confirm `v<version>` does not exist.
3. Run `pnpm changelog release [<version>]`.
4. Make release films only for stable releases, mostly major and minor ones; a patch gets one only when a fix has an effect people need to see. When a film is needed, start it with [make-release-video](../make-release-video/SKILL.md) as soon as the changes are known, and give it the final candidate commit. Have the finished film ready and show it to the owner before the release. Follow [Release films](../../../docs/development.md#release-films) for the private upload, owner approval and public placements.

## Write the notes

1. Replace `{title}` in `changelog/<version>.md` with the main change in a few words and `{text}` with one or two plain sentences, in the voice of [changelog/voice.md](../../../changelog/voice.md).
2. Review the joined items against the PR list: each owner-visible change has an item that matches what its PR did, and nothing internal sits under New, Improved or Fixed. Edit items in place.
3. Check Upgrade notes: they must exist when the owner must act or the home format changes, and say exactly what to run and whether to stop the server first. For a format break, they say the next stable opens the upgraded home and that going back means asking Titan to restore the data and format marker from the backup taken before the upgrade.
4. Check For agents: it must exist when behavior, settings or agent instructions changed, in short bullets saying what agents do differently, with `Update or restart running workers` when worker instructions changed and `othrys setup hooks --titan <id>` for the owner when Claude or Codex hooks changed.
5. Run `pnpm changelog check`.

## Release

1. Open the release PR, `release: <version>` into `main`, carrying the version file and the `package.json` bump. For a patch, use the merge-back branch described in Releases, including its checked notes-only cleanup commit, as the PR head; keep the release tip unchanged. Leave the merge to the owner, with a normal merge commit, unless the owner explicitly authorizes you to merge it.
2. After it merges, check that nothing else should ship in this release, the release tree’s checks passed, and the merge commit's checks on `main` passed and `refs/othrys/canary` reached it; the workflow refuses a tag on a commit that is not on that ref yet. The release commit changes no program, so check the last commit on `main` that did: `gh run list --workflow vitals.yml --branch main --event push --limit 1` names its run, and `Vitals on macos-15` in it must be green. When GitHub had no machine for that job, ask again with `gh run rerun <run> --failed`. Then ask the owner to tag the release commit (the exact fixes-only branch tip for a patch, the merge commit for a minor release) `v<version>` and push the tag. Tagging and pushing the tag are the owner's actions.
3. Watch the `Release` workflow the tag push starts. If it fails, read the failed step: re-run a failed build or publication; if the checks refused the tag only because main's Tests had not passed yet, re-run the workflow once they have and the canary ref moved; if they refused it for anything else, tell the owner, since moving the tag or releasing the next patch is their call.
4. Get the owner's explicit approval for the Android asset upload under `AGENTS.md`. Use a dedicated checkout for the Android build and leave its revision and files alone until the upload finishes. After the release exists, on the Mac with the original `~/.android/debug.keystore`, fetch the tag from `leonardourci/othrys` and check out `v<version>` in a clean clone of that repository. The uploader checks the checkout against the published tag and pins the original signing certificate, rejecting a replaced keystore or any additional APK signer. Set `JAVA_HOME` to JDK 21 and `ANDROID_HOME` to the SDK with build-tools 36.0.0. Install dependencies with `pnpm install --frozen-lockfile`, then run `bash .agents/skills/ship-release/scripts/upload-android.sh --upload`. The script stages and verifies a private APK copy before uploading `Othrys-<version>-android.apk`. Keep the signing key on this Mac. Use `--dry-run` to build and verify locally. If the upload fails, fix the failure and retry against the same release. Inspect any existing asset before replacing it.
5. Verify the release is marked latest, shows the version file's notes, and carries both Mac DMGs, both updater zips and JSON manifests, both Linux AppImages and `Othrys-<version>-android.apk`, and that every Downloads link resolves.
6. Report the version and link to the release PR, workflow run, tag and GitHub release. Include any failure or action the owner still needs to take.
