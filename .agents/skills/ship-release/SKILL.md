---
name: ship-release
description: Prepare an Othrys release or hotfix at the owner's request. Choose the version, open the version bump and release PRs, write release notes, and verify publication.
---

# Ship a release

Release only when the owner says “release”. Read [Releases](../../../docs/development.md#releases) and [release.yml](../../../.github/workflows/release.yml) before acting. Follow [write-pull-request](../write-pull-request/SKILL.md) for PRs.

## Prepare

1. Fetch origin branches and tags. Identify the last release tag and its release branch. Use `gh-axi` to review every PR merged into `main` since that tag. Read the diff when the user impact is unclear.
2. Choose a `0.MINOR.PATCH` version. Use a minor release for features and a patch release for fixes only. Bump `package.json` only for releases. Canary builds use `vX.Y.Z-canary.N`, where `X.Y.Z` is the next patch after the last release tag and `N` counts merges to `main`, including docs merges, as described in the release docs.
3. Open a version bump PR into `main` that changes `package.json`. Let it pass the repository's checks and merge before opening the release PR. Confirm the intended version is on `origin/main` and `v<version>` does not already exist.
4. Create `release/<version>` from the previous release branch and push it. For the first release only, start from `main` before the bump merges, so there is a commit to merge. Release branches carry only merges from `main`; never cherry-pick onto them.

For a hotfix, branch from `main` and merge the fix PR back into `main`. Follow the same patch release process and review all changes on `main` since the last release.

## Write the release notes

Use the release PR body as the notes. GitHub releases are the changelog; do not add `CHANGELOG.md`.

- Start with a bold line in the form `**Othrys X.Y.Z: <main change>**`.
- Use short bullets for changes users will notice. Start each with a brief bold phrase.
- End each bullet with its PR numbers in parentheses, such as `(#581, #584)`. For a group of related speed-ups only, use sub-bullets and put the PR numbers on each sub-bullet.
- Check the notes against the full PR list and omit internal-only changes such as renames, docs, refactors and tests.
- Add an `Upgrade notes` section only when the owner must do something to upgrade. Say exactly what to run and whether to stop the server first.

For example:

```markdown
**Othrys 0.2.0: task costs and a faster chat**

- **See what work costs.** Each task's Summary tab shows its cost, tokens and pull requests. (#581, #584)
- **A faster chat.**
  - Sending messages and creating tasks work again on a busy machine. (#583)
  - Scrolling up from the bottom no longer snaps back. (#582, #585, #586)
```

## Publish and check

The release PR runs CI only; its commits were each deslop-reviewed on main, so do not run deslop on it.

1. Open `release: <version>` from `main` into `release/<version>`. Use only the release notes in the body. Review the full diff and notes and confirm the required checks pass for the current `main` head. Repeat if `main` changes.
2. Leave the release PR for the owner to merge with a normal merge commit, unless the owner explicitly authorizes you to merge that PR. The merge authorizes publication.
3. Watch the `Release` workflow triggered by the push to `release/<version>`. There is no manual dispatch. Branch creation and deletion do not publish. The workflow checks the branch against `package.json`, verifies a merged PR from this repo's `main`, and requires the merge's second parent and tree to match that PR's `main` head.
4. Verify that `v<version>` points to that `main` commit and that GitHub marks the corresponding release as latest and uses the release PR body as its notes. An existing tag stops publication.
5. If the run fails, inspect the failed step. If the tag exists and the GitHub release is missing, get explicit approval under `AGENTS.md` before publishing from the existing tag and release PR body. Never move the tag.
6. Report the version and link to the release PR, workflow run, tag and GitHub release. Include any failure or action the owner still needs to take.
