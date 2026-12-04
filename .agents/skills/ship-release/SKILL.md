---
name: ship-release
description: Ship an Othrys release when the owner says release. Covers version choice, the version bump PR, release branches, release notes, the release PR whose merge authorizes publication, and checking the automated tag and GitHub release. Read before preparing or shipping a release or hotfix.
---

# Ship a release

Release only when the owner says “release”. Read [Releases](../../../docs/development.md#releases) and [release.yml](../../../.github/workflows/release.yml) before acting. Follow [write-pull-request](../write-pull-request/SKILL.md) for PRs.

## Prepare

1. Fetch origin branches and tags. Identify the last release tag and its release branch. Read every merged PR since that tag through `gh-axi`, including its diff when the user impact is unclear. Account for each PR in the notes or deliberately leave it out as internal-only.
2. Choose `0.MINOR.PATCH`: a minor release adds features; a patch release contains fixes only. Versions change only for releases. Canary builds count every merge to `main`, including docs merges, and use `vX.Y.Z-canary.N`. The base is the next patch after the last release tag, as the version docs describe. Do not bump a version for a canary build or an individual change.
3. Open a version bump PR into `main` that changes `package.json`. Let it pass the repository's checks and merge before opening the release PR. Confirm the intended version is on `origin/main` and `v<version>` does not already exist.
4. Create `release/<version>` from the previous release branch and push it. For the first release only, start from `main` before the bump merges, so there is a commit to merge. Release branches carry only merges from `main`; never cherry-pick onto them.

A hotfix follows the same flow: a fix PR into `main`, then a patch release from `main`. Never start a hotfix branch from a release branch. Review everything already on `main` when choosing the version and notes, since it ships too.

## Write the release notes

Use the release PR body as the notes. GitHub releases are the changelog; do not add `CHANGELOG.md`.

- Start with one bold line: `**Othrys X.Y.Z: <what this release is about>**`.
- Follow with bullets about what users notice. Start each with a short bold phrase. Use plain, short sentences.
- End each bullet with its PR numbers in parentheses, such as `(#581, #584)`. For a group of related speed-ups only, use sub-bullets and put the PR numbers on each sub-bullet.
- Leave internal-only renames, docs, refactors and tests out. Check the complete PR list against the notes so every omission is deliberate.
- Add an `Upgrade notes` section only when the owner must do something to upgrade. Say exactly what to run and whether to stop the server first.

For example:

```markdown
**Othrys 0.2.0: faster, clearer, and ready for apps**

- **See what work costs.** Each task's Summary tab shows its cost, tokens and pull requests. (#581, #584)
- **A faster chat.**
  - Sending messages and creating tasks work again on a busy machine. (#583)
  - Scrolling up from the bottom no longer snaps back. (#582, #585, #586)
```

## Publish and check

1. Open `release: <version>` from `main` into `release/<version>`. Its body is only the release notes above, rather than the normal code PR template. Check its full diff, notes and required checks against the current `main` head. If `main` changes, check them again.
2. Leave the release PR for the owner to merge with a normal merge commit. That merge is the go to publish. Do not merge it yourself without explicit authority for that release merge.
3. Watch the `Release` workflow triggered by the push to `release/<version>`. There is no manual dispatch. Branch creation and deletion do not publish. The workflow checks the branch against `package.json`, verifies a merged PR from this repo's `main`, and requires the merge's second parent and tree to match that PR's `main` head.
4. Verify that `v<version>` points to that `main` commit and that its GitHub release is marked latest with the release PR body as its notes. The workflow creates both; it does not bump versions, create branches or open PRs. An existing tag stops publication.
5. If the run fails, read the failed step before reporting it. If the tag was created but publication failed, check whether the GitHub release exists. If it is missing, recover publication from the existing tag and release PR body under the shared-system approval rules in `AGENTS.md`. Never move the tag.
6. Report the version, release PR, workflow run, tag and GitHub release links, plus any failure or owner action still needed. A published release does not prove an installed Othrys was upgraded.
