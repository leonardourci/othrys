---
name: ship-release
description: Prepare an Othrys release or hotfix at the owner's request. Choose the version, open the version bump and release PRs, write release notes, and verify publication.
---

# Ship a release

Release only when the owner says “release”. Read [Releases](../../../docs/development.md#releases) and [release.yml](../../../.github/workflows/release.yml) before acting. Follow [write-pull-request](../write-pull-request/SKILL.md) for PRs.

## Prepare

1. Fetch origin branches and tags. Identify the last release tag and its release branch. Use `gh-axi` to review every PR merged into `main` since that tag. Read the diff when the user impact is unclear.
2. Choose a `0.MINOR.PATCH` version. Use a minor release for features and a patch release for fixes only. The next canary must work with the last stable’s home and preserve unknown settings and stored fields. Additive fields are compatible. For a format break, use a minor bump before 1.0 and bump the supported version in `server/store/home-format.json`. Back up the home data and its `home-format.json` before migrating. Update the home’s format marker only after migration succeeds. Never publish an incompatible canary on the previous stable’s patch line. Bump `package.json` only for releases. Canary builds use `vX.Y.Z-canary.N`, where `X.Y.Z` is the next patch after the last release tag and `N` counts merges to `main`, including docs merges, as described in the release docs.
3. Open a version bump PR into `main` that changes `package.json`. Let it pass the repository's checks and merge before opening the release PR. Confirm the intended version is on `origin/main` and `v<version>` does not already exist.
4. Create `release/<version>` from the previous release branch and push it. For the first release only, start from `main` before the bump merges, so there is a commit to merge. Release branches carry only merges from `main`; never cherry-pick onto them.

For a hotfix, branch from `main` and merge the fix PR back into `main`. Follow the same patch release process and review all changes on `main` since the last release.

## Write the release notes

Use the release PR body as the notes. GitHub releases are the changelog; do not add `CHANGELOG.md`.

- Start with a bold line in the form `**Othrys X.Y.Z: <main change>**`.
- Use short bullets for changes users will notice. Start each with a brief bold phrase, in the voice of [changelog/voice.md](../../../changelog/voice.md).
- End each bullet with its PR numbers in parentheses, such as `(#581, #584)`. For a group of related speed-ups only, use sub-bullets and put the PR numbers on each sub-bullet.
- Check the notes against the full PR list and omit internal-only changes such as renames, docs, refactors and tests.
- Add a `### For agents` section before Downloads only when behavior, settings or agent instructions changed. Use short bullets that tell agents what to do differently. When worker instructions changed, include a bullet that starts `Update or restart running workers`. Agents read these items from the changelog notes, not the release body: after an upgrade Othrys posts the new ones in each Titan's chat, and `othrys changelog --agents` prints them. When the release changes Othrys's Claude or Codex hooks, the section says so and tells the owner to run `othrys setup hooks --titan <id>`.
- Include the Downloads and first-launch block below, replacing `X.Y.Z` with the release version.
- Add an `Upgrade notes` section when the owner must do something to upgrade or the home format changes. Say exactly what to run and whether to stop the server first. For a format break, say that the next stable can open the upgraded home. To return to the previous stable, ask Titan to restore both data and the format marker from the backup taken before the upgrade.

For example:

```markdown
**Othrys X.Y.Z: task costs and a faster chat**

- **See what work costs.** Each task's Summary tab shows its cost, tokens and pull requests. (#581, #584)
- **A faster chat.**
  - Sending messages and creating tasks work again on a busy machine. (#583)
  - Scrolling up from the bottom no longer snaps back. (#582, #585, #586)

### Downloads

- [Mac Apple silicon DMG](https://github.com/leonardourci/othrys/releases/download/vX.Y.Z/Othrys-X.Y.Z-mac-arm64.dmg)
- [Mac Intel DMG](https://github.com/leonardourci/othrys/releases/download/vX.Y.Z/Othrys-X.Y.Z-mac-x64.dmg)
- Linux AppImage: [x64](https://github.com/leonardourci/othrys/releases/download/vX.Y.Z/Othrys-X.Y.Z-linux-x64.AppImage), [arm64](https://github.com/leonardourci/othrys/releases/download/vX.Y.Z/Othrys-X.Y.Z-linux-arm64.AppImage)
- [Android APK](https://github.com/leonardourci/othrys/releases/download/vX.Y.Z/Othrys-X.Y.Z-android.apk)

On Mac, drag Othrys into Applications and open it once. If macOS blocks it, go to System Settings → Privacy & Security → Open Anyway, then confirm Open. On Linux, make the AppImage executable before opening it. On Android, allow installs from the browser when opening the downloaded APK. Keep the existing app installed to preserve its data.
```

## Publish and check

Use CI only for the release PR. Its changes go through deslop before they merge into `main`.

Get the owner's explicit approval for the Android asset upload under `AGENTS.md`. Use a dedicated checkout for the Android build and leave its revision and files alone until the upload finishes.

1. Open `release: <version>` from `main` into `release/<version>`. Use only the release notes in the body. Review the full diff and notes and confirm the required checks pass for the current `main` head. Repeat if `main` changes.
2. Leave the release PR for the owner to merge with a normal merge commit, unless the owner explicitly authorizes you to merge that PR. The merge authorizes publication.
3. Watch the `Release` workflow triggered by the push to `release/<version>`. There is no manual dispatch. Branch creation and deletion do not publish. The workflow checks the branch against `package.json`, verifies a merged PR from this repo's `main`, and requires the merge's second parent and tree to match that PR's `main` head.
4. Verify that `v<version>` points to that `main` commit and that GitHub marks the corresponding release as latest and uses the release PR body as its notes. An existing tag stops publication.
5. If the run fails, inspect the failed step. If the tag exists and the GitHub release is missing, get explicit approval under `AGENTS.md` before publishing from the existing tag and release PR body. Never move the tag.
6. After the release exists, on the Mac with the original `~/.android/debug.keystore`, fetch the tag from `leonardourci/othrys` and check out `v<version>` in a clean clone of that repository. The uploader checks the checkout against the published tag and pins the original signing certificate, rejecting a replaced keystore or any additional APK signer. Set `JAVA_HOME` to JDK 21 and `ANDROID_HOME` to the SDK with build-tools 36.0.0. Install dependencies with `pnpm install --frozen-lockfile`, then run `bash .agents/skills/ship-release/scripts/upload-android.sh --upload`. The script stages and verifies a private APK copy before uploading `Othrys-<version>-android.apk`. Keep the signing key on this Mac. Use `--dry-run` to build and verify locally. If the upload fails, fix the failure and retry against the same release. Inspect any existing asset before replacing it.
7. Verify the release carries both Mac DMGs, both updater zips and JSON manifests, both Linux AppImages, and `Othrys-<version>-android.apk`. Check that every Downloads link resolves.
8. Report the version and link to the release PR, workflow run, tag and GitHub release. Include any failure or action the owner still needs to take.
