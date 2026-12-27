## New

- **Ubuntu desktop package.** Install Othrys with a .deb on x64 or arm64 Ubuntu, with Electron's sandbox on.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

- On Ubuntu 23.10 and later, use the .deb. Before updating an app-installed server, run `othrys setup --remove`, quit Othrys, install the new .deb and reopen it; your home stays intact.

## For agents

Nothing.

## Internal

- **Linux package proof.** GitHub checks install, sandboxed launch and removal on Ubuntu 24.04 x64 and arm64, plus Ubuntu 22.04 compatibility.
