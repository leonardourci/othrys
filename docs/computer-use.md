# Computer use

[Back to Othrys](../README.md)

An agent on a task can control windows on your Mac: read a page, fill in a form, press a button. It works behind the window you are using and does not move your mouse. Othrys uses [Cua Driver](https://github.com/trycua/cua) for this, an open source program by Cua. It is off until you switch it on.

## Switch it on

Open Settings → Computer use and switch on a Titan. That one press does the rest: it downloads the driver (61 MB), checks it and starts it. The driver's own window then leads you to two switches in the Mac's System Settings, Accessibility and Screen recording. Othrys notices when both are on. `othrys computer --on` does the same from a terminal, and `--off` takes the computer away from the Titan's tasks at once.

Agents that start from then on have it. It works for tasks on Claude Code, on Codex and on ACP agents that take MCP servers by address. Titan itself and Pi do not have it.

## What an agent may do

The agent gets four tools from an MCP server named `computer`: `apps` and `computer`, which are Cua's, and `window` and `owner_said`, which are Othrys's. It reads Othrys's rules first and then Cua's own instructions, word for word as the installed version gives them. Cua's `browser` tool and the clipboard are switched off.

Every call passes through Othrys, which checks it with fixed rules and no AI:

- **You decide** about paying, sending to people, deleting, creating accounts and accepting terms. Othrys refuses such a press until the agent quotes your own words, and it looks for the quote in what you wrote. A press on a point of the picture is yours too, since nobody can tell what it does. A control without a name is refused and you are not asked about it, unless your yes already covers all the buttons.
- **Your words count when they answer.** A short yes counts only in the task, after the agent asked. Older words, or words to Titan, count only when they speak of such a press. Each message allows a press once. "Later", "skip it" or "cancel that" is a no, also with a "please" or an "ok" in it.
- **Your words say how far a yes goes.** "Yes, book it" is one press. "Yes to all the buttons" covers the task, "yes to all up to payment" covers it until something is about paying, and "you can delete all of them" covers deleting and nothing else. Othrys reads that end from your words; when it cannot, the yes covers one press. Only words in the task itself can go that far. The page shows such a yes for as long as it stands, and you can take it back there.
- **Passwords, codes and card numbers** are yours to type.
- **Enter, Space and Delete** work in a text the agent is typing. Elsewhere they press or delete whatever the window has in focus, so the agent has to press the button itself. Enter is also free in a search and in the browser's address field, and yours in a chat, where it sends. An address an agent types replaces what it left in that field. When the browser's list of suggestions stops the call, Othrys sends the rest of the typing itself, unless you work in that app, and after Enter it waits up to four seconds for the new page.
- **Othrys's own page and app** count as a chat. What arrives from the page while an agent works in it never counts as your words, since the agent may have typed it.
- **Never open** in Settings lists apps and sites that agents leave alone. It starts with password managers and banks. The driver hides those apps. A site is told by the address the browser window shows, and a browser window without a readable address stays closed while the list holds a site. In a new tab the agent gets only the address field and the buttons of the window.
- Two tasks never act in the same window at once: the second waits. A task keeps its window while you decide.

The rules read what the window lists. Cua writes that list as text, and a page can hold a line that looks like a row of it. In a full list such a line does not fit the numbers and is refused. When the agent asked for a part of the list, or the driver cut a long one, Othrys first checks each row it presses or types into against the window's own elements. The press goes out only when the same control still has that number; after a new message or one more line the agent has to look again. What stays open is what the agent reads: it can still take a line of a page for a control, and Othrys then refuses the press.

The rules know English and Portuguese. They stop mistakes, not every trick. Other languages are not covered, and an agent that sets out to go around them could do so with its shell. A terminal window is your own shell: text and Enter are free there, and an `othrys` command typed into it counts as yours. Put Terminal on the never-open list if no agent should have it.

When your windows cover the agent's completely, macOS lets the app stop drawing, and its page or table would stay empty. So Othrys moves the agent's window behind a round corner of one of yours, where a few points of it are seen. It does this only with a window the agent opened, never with one of yours. When the covered window is yours, or no corner is free, as behind an app in full screen, the agent is told so and may ask you to leave a bit of it free.

An agent's window stays behind yours. macOS gives menus, hovering and the scroll wheel only to the window in front, so an agent moves through a page with the keys and presses what the window lists.

macOS also gives an app's keys to the app's front window. While you work in another window of the same app, such as a second Chrome window, Othrys refuses Enter and every other key that names no field, since it would land in yours. Filling a field and pressing a button still work. If you switch to that app in the middle of a call, a key of that call can still reach your window.

A hook in Claude Code also refuses a command that calls `cua-driver` directly.

## Which windows an agent sees

An agent sees a window only when it is the agent's. Of all others Othrys tells it which app they belong to and how many there are, and never a title, an address or a picture.

A window is the agent's when

- it opened it with the tool `window`. In a browser, a terminal, Finder and TextEdit that one comes up behind yours, and the agent keeps it over its turns;
- its task is about an open window and it named that one by words of its title;
- the app has only that one and opens no second, such as Calculator or Activity Monitor.

An app that is running is never opened again, since macOS would then bring back the windows you hid. When all its windows are hidden, the agent is told so and uses another app. While you work in an app, no new window opens in it, since it would take your keyboard.

For about half a second after an agent typed or pressed a key, the driver keeps the app in front where it is. An app you open in that moment by typing its name and pressing Enter can stay behind the others: open it once more. In the checks, a click or a shortcut with a modifier key never left it behind.

In a browser with several profiles the agent opens its window in the one it names: the one you said in the task, or the one your saved preferences name, such as “open browser windows in my work profile”. When it names none, Othrys tells it which there are and to ask you when you have not said. When the profile has no window yet, Othrys chooses it in the browser's Profiles menu, which brings the browser up for a moment. A key you press then would land there, so Othrys does it only after three seconds without a key or mouse, and until then the agent hears to try again. A window of that profile that you minimized or left on another desktop stays as it is: the agent asks you to show it. Where the browser's menu bar has no menu that begins like “Profiles”, as in Japanese, the agent asks you to open the first window. Othrys tells the profile by what the browser writes behind the title of its window. This covers Chrome, Edge, Brave, Vivaldi and Chromium. Safari, Firefox and Arc keep their profiles in ways Othrys does not read, so there an agent gets the profile that is in use.

Your bookmarks bar stays yours, like a browser's start page. In every browser window an agent looks at, its own or one of yours, Othrys takes the bar's entries out of the list and paints a grey strip over its place in the agent's picture. Nothing changes on your screen, and no picture is saved for it. When the bar cannot be painted over, that look has no picture. This is checked with Chrome, Edge and Safari. In Firefox and browsers built on it the bar is looked for as in Chromium, which is untried. A sidebar of bookmarks you open in one of your own windows is not covered.

Selecting or launching an app opens no window. The agent opens its own with the tool `window`, and Othrys counts it as the agent's only when nobody can doubt it: exactly one window came up, none of yours went away, and you do not work in that app. A window that a step brings up, such as one a link opens, is nobody's until the agent names it by its title.

In a tab bar of macOS, as Terminal, Finder and TextEdit have it, each tab is a window of its own and the bar shows the names of all. So of a window you named that shares its tab bar with others the agent gets nothing, until you move it out with Window → Move Tab to New Window. The tabs of a browser window belong to that window, and an agent whose task is about one sees their titles.

What the driver says passes one place before an agent gets it. There the driver's list of windows, the menu bar with its Window menu, the name of the window that has the keyboard and a picture without a view of the agent's own window are taken out.

An agent closes, minimizes and sizes only a window it opened. Closing or minimizing one of yours, and making any window full screen, needs your own words.

## Watch, stop and take over

A card shows what its agent does with the computer. Press that line to watch. You see the newest picture of the window, one line in words and which task has which window.

- **Stop** ends the agent's connection at once, also in the middle of a text. It stays stopped, also after a restart, until you press "Let it go on". A yes from before a Stop no longer counts.
- **Take over** gives you the window. You press and type in the picture, or bring the real window up with "Open on the Mac". While another window of the same app is in front, macOS would give that one your keys, so Othrys asks you to bring yours up first. Neither this agent nor another one sees the window until you give it back, also after a restart of Othrys. Until then the agent can still list the open apps, by name, and afterwards it goes on in that window.

`othrys computer` prints the same state, and `othrys computer --task <task> --do stop` stops a task from a terminal.

## What is saved

Othrys writes no picture and no typed text to disk. The pictures an agent looks at stay in its own session history, as with every other tool it uses.

What you decide is kept with the task: a Stop, a yes and what it covered are lines in its Activity. Othrys keeps the driver and its rules in `computer/<version>/` of its home. Its log holds which tool was called, for which task and how long it took, never what was in the window.

When computer use is switched on or the never-open list gets shorter anywhere but in Settings, Othrys says so in Titan's chat.

Othrys switches the driver's usage reports off, both when it starts it and in the driver's own settings at `~/.cua-driver/config.json`. There it also gives the driver up to ten seconds to read a window, since one second leaves rows out of a long list such as Activity Monitor's. A limit you set there yourself stays. The driver starts with the first use, stops when nobody has used it for a while or when Othrys stops, and never starts at login. While computer use is off for every Titan nothing starts it: `othrys computer` then says `off`, and cannot tell what the Mac allows.

## The driver's version

Othrys installs one version, with its size, SHA-256 and signer written in `apps/server/computer/driver.ts`. A download that differs is not installed. When a new Othrys knows a newer version and computer use is on, it installs that by itself; the two switches in System Settings stay on. A new version changes what agents read and what the rules see, so [try it on a throwaway Mac](testing.md#computer-use-on-a-real-mac) before changing it there, and record the stand-in's answers in `tests/setup/fixtures/computer/recorded.json` again.

`OTHRYS_COMPUTER_DRIVER` names another driver program in place of the installed one. The tests use it for their stand-in.

## Remove it

Switch it off for every Titan, delete `computer/` in the Othrys home and remove "CuaDriver" from the two lists in System Settings → Privacy & Security.
