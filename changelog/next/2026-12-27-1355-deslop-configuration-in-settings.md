## New

- **Change a project's deslop settings in Settings.** Open a project and change a field or the JSON. For a repository's configuration, Othrys opens a pull request and puts it on a card.

## Improved

Nothing.

## Fixed

- **A finished review is no longer called failed.** When only GitHub's checks are missing, the card and the worker now say that the review is done.
- **Pull requests without checks are noticed.** Titan now hears once of one that GitHub runs no checks on and nobody works on.
- **No more offers of cards already in review.** Titan is no longer told that a card is ready for a worker while its pull request waits to be merged.

## Upgrade notes

Nothing.

## For agents

- A card titled "<project>: deslop … " has a pull request with a changed deslop configuration and no worker. Read it and merge it, or start a worker on it.

## Internal

Nothing.
