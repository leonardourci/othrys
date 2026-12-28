---
name: make-release-video
description: Make the short video that comes with an Othrys release and compares it with the release before, from real footage of both versions. Choose the changes, film both on the same made-up home, measure speed fairly, draw the storyboard, write the captions, play the Othrys theme to it, render and prepare the upload. Read when a release is being prepared or the owner asks for a release video.
---

# Make a release video

Release films are only for stable releases, mostly major and minor ones; a patch gets one only when a fix has an effect people need to see. Each film shows what changed since the release before. The owner's two rules decide how each change is shown:

1. **Something improved:** both versions side by side, how it was and how it is now.
2. **Something new:** how a person managed without it, then with it. Simply show it when the "without" says nothing.

Have the finished film ready and show it to the owner before the release.

The sources are no part of this repository. There is one local Git repository per video, beside the music's own repository; ask the owner where they are. Copy the newest video for the next release and change it there. Never push the sources. Follow [Release films](../../../docs/development.md#release-films) for uploading privately, the steps only the owner can do, approval to make it public and where its link goes.

## Choose

- [ ] Start from `changelog/next/` and run both versions yourself. A note can compare with a canary, so check that the "before" is really what the last release does.
- [ ] Pick the changes a person feels every day, the best first, one idea each. Smaller ones go into fast shots near the end. A big release may take two and a half minutes; most need half of that.
- [ ] Go through every note under New and Improved, and write down what is in the film, what stays out and why.

## Film

- [ ] `./use-versions.sh v<last> <commit>` gets both versions as GitHub built them. Film the final candidate, so run it again when that commit changes.
- [ ] `film/home.ts` makes the same projects, tasks and chats on both sides with each version's own `tests/setup/`. Adjust it where that setup changed. Never use a real home, account, name or project, and never draw a screen that the app does not have.
- [ ] Each `film/<name>.scene.ts` plays one change. Both sides follow one clock, so the same thing happens at the same second.
- [ ] `./film-all.sh [scene]` films in a hidden browser, and `film/strip.sh` puts moments of both versions on one picture. Look at every scene. A fault you see in the candidate goes to whoever prepares the release, not into a better take.

## Show speed

- [ ] Run both sides in real time with the measured seconds on screen, and never speed up one side.
- [ ] Measure at least ten times per version, in turns, on the same computer with nothing else running. Prove that each round was a fresh start.
- [ ] Film a take near the median and name the condition on screen, such as "first dictation after a start".
- [ ] Leave the change out when it only shows on a home built to look slow.

## Put it together

- [ ] Show the storyboard as a drawing on the task before the film: a real still of both versions per scene, its caption and why it is shown that way.
- [ ] Every word on screen is in `captions.en.json`, so another language is only another file. Use short, simple words and one idea at a time.
- [ ] `build.mjs` holds the scenes, their length and the part of the page each side zooms to. Fill each half with the place that differs, and hold a result long enough to read it once.
- [ ] The first picture alone says what the film is, since a page shows it before anybody presses play.
- [ ] The end names the version, the repository's address and the one step to upgrade. That step must agree with the release's Upgrade notes.
- [ ] It works without sound.
- [ ] Check it with `npx hyperframes check` and look at it at phone size. `./render.sh delivery` renders 1080p at 60 frames a second, on another computer when there is one. Look through the finished file, also for names and paths of the computer it was filmed on.

## Give it sound

- [ ] Every Othrys film plays the same theme, written anew for its pictures. The README of the music's repository explains the timeline that `build.mjs` writes: a scene is a number of bars, and the second where the new version shows its result falls on a beat.
- [ ] Say per scene what the music does. With the old version the theme starts and gets stuck; with the new one it goes through.
- [ ] Small sounds sit where something really happens, such as a key, a press or a card that arrives.
- [ ] Use a voice only where somebody dictates in the film, recorded by a real person who agreed. The music makes room for it.
- [ ] `check.py` measures what nobody here can hear, and `./finish.sh both` joins picture and sound at -16 LUFS. Give the owner two versions to choose from.
- [ ] Everything is made here or CC0. Keep each source and licence text beside the files.

## Hand it over

- [ ] Show each draft on one page that says it is a draft. A page the owner was given stays up until they say it may go.
- [ ] `node youtube.mjs <film>` makes the folder to upload: the film, its thumbnail, subtitles, title and a description with chapters.
- [ ] Tell the owner what in the film is made up, measured or cut. Prepare the trailer too, then follow [Release films](../../../docs/development.md#release-films) to upload privately and place the link after the owner approves making it public.
