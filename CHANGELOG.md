# 📋 Changelog

Stage: Public preview (see STAGE)

All notable changes to NXTG-Forge will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [3.6.1] - 2026-12-31

forge-ui is a **Public preview**. **This is a security update, please install it.** Get the new version, run `npm install` again and restart forge-ui.

### Security

- Packages that forge-ui uses for its live connection (`ws`) and for YAML files (`js-yaml`) had known faults that can stop the server. The server of forge-ui uses fixed versions of both now: GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w, GHSA-25qv-j4h4-x525 and GHSA-2xrw-5p2q-h55j.

### Fixed

- The Vision page shows what is in `.claude/VISION.md` now, each time you open or reload it. Before, a change from a `git pull` or your editor showed only after you opened the project again or restarted forge-ui.

## [3.6.0] - 2026-12-29

forge-ui is a **Public preview**. **The Architect page saves your decisions now**, each as one small file in your project. The Terminal keeps the keys that you type while it first connects, and forge-ui ends when it is told to, also with a Terminal open. After the upgrade start forge-ui again and load every open page again.

### Added

- **The Architect page saves your decisions.** A proposal, an approval and a rejection are still there after a restart. Each decision is one small file in your project, in `.claude/decisions`, so two people who add decisions have no merge conflict. forge-ui does not hide these files from git: they are yours, commit them or not. Looking at the page writes nothing. Before, the page was a preview and saved nothing, and Reject changed only the screen.
- A decision is made once, approve or reject. The page cannot change it afterwards. If you clicked wrong, change `status` in its file by hand, to `"approved"` or `"rejected"`.
- The list of decisions stands on the page itself while the side panel is closed, and on a phone. A file that cannot be read, for example after a merge conflict, is named above the list.

### Fixed

- Keys that you type in the Terminal while it first connects are no longer lost. They go into the shell of the open project, in their order. When that connection fails, or you open another project before it is there, they are dropped and never typed somewhere else. After a lost connection it stays as before: what you type without one is dropped.
- When the folder you started forge-ui in is deleted and made again, and is not in your list of projects, the Terminal starts a new shell in the new folder. Before, it gave you the old shell in the deleted one.
- A date in `.claude/VISION.md` that forge-ui cannot read is named with its line, in plain words. Before, the page said "Connection Issues" and "Disconnected" and showed the raw text of a check. After you have repaired the file, press Retry.
- forge-ui ends when it is told to (`kill`, a service manager), also while a Terminal is open. Before, it went on running until the page was closed. Ctrl+C always ended it at once. The shells of the Terminal end with forge-ui, and so does a program that runs in one, for example Claude Code. Know this if a service manager restarts forge-ui for you: before, such a stop left them running while a Terminal was open.
- "Disconnected" in the header now means the connection to the server and nothing else.
- The Architect, Vision and Command pages could miss a message of the server when several came at once, for example when you switch the project in another window. Then the page went on showing the old state.

## [3.5.27] - 2026-12-28

forge-ui is a **Public preview**. **An open dashboard wrote to your disk all the time.** With one window that nobody touched, it saved its small state file 120 to 280 times a second. In a new project that is about 1 to 2 GB an hour. **Upgrade, start forge-ui again and load every open page again.** Now it saves when something changes, and an open window that nobody touches saves nothing.

We measured this on v3.5.25 and v3.5.26, eight times for 20 seconds, and saw no difference between the two. By reading, not by test, it is so since v3.0.0. As far as we have seen, nobody lost data by it.

### Fixed

- **The page and the server no longer keep each other busy.** The page sent your mode (CEO, Engineer and so on) after every answer of the server, and the server saved it and answered again. When two windows stand on different modes, the last change counts. Load old pages again: a page of an older version still sends its old mode, and two of them on different modes would go on like before.
- **forge-ui does not make a project folder again that you moved or deleted.** Before, it made the old path anew within a minute, with its own `.claude/state` files in it. Now a line above every page says that the folder is not there any more, and nothing is saved in it until it is back. What forge-ui keeps for itself, for example your mode, is in the folder where you started it and is still saved there.
- The Agents tab, with the worker pool on, shows how many runs of a worker worked. A task that is tried again counts for each try. Before, it said 75 % for every worker, whatever had happened, and called it confidence. It says "not measured" until a run has ended. The lines between the workers are gone: they only joined neighbours in the list, and no handoff is measured yet.
- The search (Ctrl+K) shows the name of the open project as the header does. For a folder that is not in your list, where the header says "No Project", it shows the name of the folder. Before, it said "unknown" for a project without a `package.json`.
- Two quick clicks on Reconnect in the Terminal open one connection, also when the server answers slowly. They could open two.

## [3.5.26] - 2026-12-28

forge-ui is a **Public preview**. **A command in the Terminal could run in the wrong project.** If you had the Terminal open and switched to another project, there or in another window, the header showed the new project while the shell was still the one of the old project. Now each project has its own shell. **Upgrade from v3.5.25.** Seen by clicks on v3.5.25; by reading, the code is the same since v3.0.0. If you use an older version, leave the Terminal and open it again after you switch the project.

### The Terminal

- After a switch the Terminal is in the folder of the project on screen. A line above it names the project and the folder.
- When you switch back you get the old shell with its text. A command that ran there went on, and the Terminal says so when it is a program; it cannot tell for a command of the shell itself, such as `read`, or on Windows.
- A shell stays while a window of the dashboard is open, on whatever page, and ends 5 minutes after the last one has gone, also when a command runs in it. A window on a device that sleeps or has no network counts as gone after about a minute. As when you close any terminal window, a program that was started to survive this, for example with `nohup`, goes on. Before, the shell ended 5 minutes after you left the Terminal.
- The server checks it too: a session of one project never opens under another. It compares the folders themselves. When another folder stands at the same path, for example after a new clone, you get a new shell. When a link leads to another folder than the one you added, the Terminal starts no shell there and says so. **Load the page again after the upgrade:** a window that still shows the page of the old version does not tell the server its project.
- After a lost connection the text comes back once, in the place of what stood there.
- When you end the shell with `exit` in a folder that is not in your list of projects, the next one works. Before, the Terminal stayed dead until you started forge-ui again.

### Fixed

- The Dashboard follows the mode that you choose in the header at once. It kept the old one until you left the page.
- The letters beside the commands in the search (Ctrl+K) work, together with Alt: Alt+S runs the Status Report. They did nothing.

### Changed

- **The request limits are the same however you start forge-ui:** 2,000 requests, 100 changes and 50 sign-in requests a minute. We measured up to 118 requests a minute for one tab and 770 for six tabs with constant clicks. **With `NODE_ENV=production` this is looser than before:** requests go from 300 to 2,000, changes from 30 to 100 and sign-in requests from 10 to 50 a minute. The 300 could stop the dashboard with a few open tabs. The secret for the sign-in is long and random. Without that setting only the requests change, from 5,000 to 2,000. `npm start` writes no log files, as before; they start with `NODE_ENV=production`.
- On Windows forge-ui starts npm without a shell. This is tested with a folder built like the one of the npm installer, not on a real Windows computer.
- To install, clone the branch `stable`. It always has the newest full release.

## [3.5.25] - 2026-12-25

forge-ui is a **Public preview**. **Several numbers on the screen were made up:** fixed numbers, random ones, or a full score for something that nobody had measured. Now a number is measured, or a person wrote it, or the screen says "not measured". **The health number of your project can change with this version, up or down,** although nothing in the project changed. **Upgrade from v3.5.23.** There is no release v3.5.24: its tag exists, but the last check of the package still asked for a health number where nothing can be measured, and stopped it. That check is the only change since the tag.

### What the numbers mean now

- **Health**, when forge-ui estimates it: from what it can measure of four parts, which are uncommitted files, test results, the confidence in `governance.json`, and the distance to the remote. The screen says from how many, for example "Estimate from 2 of 4 parts". Before, missing test results counted as half good, a folder without git counted as clean, and 5 % confidence gave full points.
- **Confidence:** only a number that a person wrote into `.claude/governance.json`. Our own setup wrote 100 into every new project. It writes none any more. A 100 from our setup counts as not measured, and so does the 75 of our old sample text and a number outside of 0 to 100. forge-ui does not change your file.
- **Project Progress:** the average of the workstreams in `governance.json`. It always showed 0 %.
- **Not measured** now stands where there was a fixed or random number: Velocity (always 1.2x), the progress and the state of the goals in Vision, the tokens in the panel on the left, the confidence of the Strategic Recommendation, and the impact of a decision in Architect.

### Changed

- The Strategic Recommendation comes from fixed rules. The card says so, and no longer calls it "AI-driven".
- Architect says before you write that proposals are not saved yet. The button no longer says "submitted", and your text stays in the form. The choice of MCP servers after the five steps says the same about itself.
- The alignment check in Vision says "Not checked" when the vision names no goal in progress, because it has nothing to compare with then. Before, it said "Aligned, 100%". It compares words, no AI is asked.
- In a narrow window, for example on a phone, the panels at the sides are closed at the start. They lay over the page. Two buttons in the header of each page open them.

### Fixed

- Vision shows the timeframe that you gave in the five steps, and the version and the date of the file. The Dashboard counts your goals and metrics; it always said 0. Vision lists the metrics too.
- Whatever stands in `governance.json`, the menu, the project switcher and the page stay. Some content took all of them away, for example a vision that is one text and not a list; that vision is one line now, and a `null` in a list is left out. What the Governance panel cannot show makes only the panel say so, until you open another project or the file is right.
- Counts in `test-results.json` that are no numbers count as not measured.
- A phase that was set over the API is shown, whatever word it is.
- The choice of MCP servers says that Claude read your five answers. It got only the mission and the goals; now it gets all five.
- What you type into the directive or into the alignment check of Vision is still there when its panel closes and opens again, for example when you turn a phone.
- The dot at the bottom of the Dashboard is no longer green without a connection.
- The line at the bottom of Vision, Terminal, Command and Architect can be seen, and says since when there is a connection to the server. The Terminal's dot is no longer green without a connection.
- The two buttons at the bottom right of Vision open and close the panels. They did nothing.
- A list item in `VISION.md` that begins with a number, such as "- 1. Safety first", keeps its number on the screen.
- `GET /api/compliance/report`, `/sbom` and `/conflicts` say with a 404 that a project has no `package.json`. It was a 500.
- The Intelligence view shows at most 200 notes of a `MEMORY.md` and says how many more there are.

### Known issues

- The Dashboard and the Governance panel ask for the health one after the other. For up to 30 seconds after a change the two can show different numbers.
- The state and the progress of a goal have no place in `VISION.md`, so Vision cannot show them. No agent reports to forge-ui yet, so the lists of agents and of their activity stay empty.
- With the worker pool switched on, the Agents tab still shows 75 % confidence for a worker that has done nothing, and its lines only join neighbours in the list.
- The notes reach the prompt of an agent only when the worker pool is on. The Memory card and the Intelligence view show them without that.
- The Intelligence view shows the beginning of a long section, up to 250 characters. The Memory card shows only the heading of a `###` block. The prompt of an agent gets the first 100 characters of each note, and about 500 tokens in all.
- A task of the worker pool that runs into its time limit is tried again, up to three times.
- The archive of a release (`.tar.gz`, `.zip`) is the API server only. When you run `npm start` in it and open its address, you get "Cannot GET /". For the dashboard, clone the tag as the README says.
- The worker pool works in the folder where you started forge-ui, also when you have switched to another project.
- When you open a subfolder or a git worktree of a repository, forge-ui finds no notes, because Claude Code keeps them under the main folder of the repository. It also finds none when you moved them with Claude Code's `autoMemoryDirectory` setting.
- When you type a mission or a directive in one window and open another project in a second window before you save, the text can disappear from the field. It is never saved in the other project.
- After you open another project, the project phase and its history are still those of the folder where you started forge-ui.
- Claude Code uses one notes folder for paths that differ only in signs, for example `my-shop` and `my.shop`. forge-ui cannot tell them apart either.
- Log entries that the Forge plugin's hooks write into `.claude/governance.json` stay there now, but the governance panel does not show them once it keeps a log of its own.
- In a `VISION.md` from before v3.5.15 that has a backslash in its goals or success metrics, saving one of the two also writes the other anew: "99.9%" becomes 99.9, and free text between the entries is lost. This happens only through the API; the dashboard saves the mission.
- When you open a project, forge-ui makes a copy of its `governance.json` in `.claude/governance/backups`, also when that holds our old sample text. Git does not see the copies, and the 10 newest are kept.
- When the project has a `.forge/.gitignore` that is not from forge-ui, for example from `forge init`, `.forge/governance-runtime.json` shows up in `git status`.
- When both sides changed the same field of one workstream, forge-ui keeps its own value. A workstream that the pull removed comes back when its progress here had changed.
- When git-lfs, git-crypt or another filter is set up only in the project, git is not measured. Set the filter in your own git configuration to have it measured, for git-lfs with `git lfs install`.
- This release was tested on Linux, not on macOS or Windows.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.23] - 2026-12-25

forge-ui is a **Public preview**. **The feedback form never worked:** nothing that was written into this form since 2026-02-04 was sent to us before this version, although the form said that it was submitted. It is repaired, and text of yours that is still in the browser is offered to you. **Upgrade from v3.5.22.**

### Did you write feedback in the form?

- Open the form again, in the same browser and at the same address as then. If there is text of yours, it stands at the top, and you can put it into the form or delete it. Nothing is deleted without you.
- You now post feedback yourself, in the [GitHub Discussions](https://github.com/nxtg-ai/forge-ui/discussions). Everybody can read it there, and you need a GitHub account. The form shows the whole text first. Copy it, open GitHub, and paste it there. The form adds nothing about your computer or your project.
- A screenshot cannot travel with the link. The form copies it for you, or you drag the file into the text on GitHub.

### Changed

- The worker pool is off for everybody until you switch it on, with `FORGE_BACKEND=node-worker` when you start forge-ui. Before, it started by itself when there was no `~/.claude` folder, for example with Codex alone. The Worker Pool panel and the Agents tab say that it is off and why.

### Fixed

- "Share Feedback" in the banner at the top can be pressed. The header lay over it. The banner now has its own place above the header.
- The help link on the error page leads to the issues of forge-ui. It led to an archived repository, where nobody can open an issue.
- A task of the worker pool that did not succeed is called failed. Before, it was called completed, also when its program could not start.
- The Memory card, the Intelligence view and the prompt of an agent read the notes of Claude Code in the same way. Before, each left out other notes: the view a list without a heading above it and very short sections, the card `###` headings without a `##` above them, the prompt numbered lists and plain sentences. The card also says how many notes it leaves out, and counts all rules and decisions of the file.
- `PUT /api/runspaces/:id` changes the name, the display name, tags, colour, icon, start options, vision and MCP settings of a project, and refuses anything else. Before, it could give a project any folder, past the checks of "New Project".

### Known issues

- The notes reach the prompt of an agent only when the worker pool is on. The Memory card and the Intelligence view show them without that.
- The Intelligence view shows the beginning of a long section, up to 250 characters. The Memory card shows only the heading of a `###` block. The prompt of an agent gets the first 100 characters of each note, and about 500 tokens in all.
- A task of the worker pool that runs into its time limit is tried again, up to three times.
- The archive of a release (`.tar.gz`, `.zip`) is the API server only. When you run `npm start` in it and open its address, you get "Cannot GET /". For the dashboard, clone the tag as the README says.
- The worker pool works in the folder where you started forge-ui, also when you have switched to another project.
- When you open a subfolder or a git worktree of a repository, forge-ui finds no notes, because Claude Code keeps them under the main folder of the repository. It also finds none when you moved them with Claude Code's `autoMemoryDirectory` setting.
- When you type a mission or a directive in one window and open another project in a second window before you save, the text can disappear from the field. It is never saved in the other project.
- After you open another project, the project phase and its history are still those of the folder where you started forge-ui.
- Claude Code uses one notes folder for paths that differ only in signs, for example `my-shop` and `my.shop`. forge-ui cannot tell them apart either.
- Log entries that the Forge plugin's hooks write into `.claude/governance.json` stay there now, but the governance panel does not show them once it keeps a log of its own.
- In a `VISION.md` from before v3.5.15 that has a backslash in its goals or success metrics, saving one of the two also writes the other anew: "99.9%" becomes 99.9, and free text between the entries is lost. This happens only through the API; the dashboard saves the mission.
- When you open a project, forge-ui makes a copy of its `governance.json` in `.claude/governance/backups`, also when that holds our old sample text. Git does not see the copies, and the 10 newest are kept.
- When the project has a `.forge/.gitignore` that is not from forge-ui, for example from `forge init`, `.forge/governance-runtime.json` shows up in `git status`.
- Some values on the dashboard are still fixed and not measured, for example "Velocity". We are working on them.
- When both sides changed the same field of one workstream, forge-ui keeps its own value. A workstream that the pull removed comes back when its progress here had changed.
- When git-lfs, git-crypt or another filter is set up only in the project, git is not measured. Set the filter in your own git configuration to have it measured, for git-lfs with `git lfs install`.
- This release was tested on Linux, not on macOS or Windows.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.22] - 2026-12-25

forge-ui is a **Public preview**. **Up to v3.5.21 the sign-in form, the feedback form and the messages were too narrow to read:** the forms were a strip of about 50 pixels. That began with v3.1.0, and the sign-in form had it from its first version, v3.4.1. They have their full width now. This release also makes "New Project" add a project; before, it wrote over the mission of the project that was open. **Upgrade from v3.5.21.**

### Did "New Project" write over your mission?

This can have happened to you if you used "New Project" in any version from 3.0.0 to 3.5.21 and went through its five steps. No project was added. Your answers replaced the mission and the current focus of the project that was open.

- **How to see it:** in `.claude/VISION.md` of that project, both sections begin with the word `Mission:` and go on with `Goals:`, `Constraints:`, `Metrics:` and `Timeframe:`.
- **How to get your text back:** when the file is in git, `git log -p -- .claude/VISION.md` shows the text from before. If you had saved it with forge-ui, it can also be in `.claude/vision-events.json`. forge-ui does not change such a file by itself.

If you add and switch projects through the API: after `POST /api/runspaces/:id/stop` or a delete of the open project, forge-ui went on to read and save the mission of that project, while it said that no project was open. After a crash it was the other way round. `POST /api/forge/init` always wrote into the folder where forge-ui was started. A directive or a log entry that was being saved while another project was opened could end in the other project's `.claude/governance.json` or `.forge/governance-runtime.json`, and feedback in its `data/feedback.json`. Look at these files in git, too.

### Fixed

- "New Project" asks for a folder and a name, adds the project and opens it. When the folder that is open now is not in the list yet, it offers to add that one too, so that you can come back to it.
- The five steps come after that, only for a project without a vision, and never write over one. You can leave them or skip a list. Each answer has its own place in `VISION.md`. The last answer is saved now; before, it was lost.
- The disk's root, your home folder and a folder that holds it are refused as a project, also a file, a path that is not whole, and a folder that is in the list already.
- The vision, the governance, the setup and the compliance report are always those of the project that is open, also after a stop, a delete or a crash. After a start that is the folder where you started forge-ui. Opening and saving take turns. A mission, a directive and the answers of the five steps are saved only in the project that was open when you began to write.
- One damaged entry in the list of projects no longer keeps forge-ui from starting properly.
- A project is not opened when its folder is gone, or when its path leads to another folder than before. Before, forge-ui made a missing folder anew.
- "Manage Projects" no longer takes the whole app down when there is a project in the list. Its buttons Start, Stop, Delete and Refresh did nothing; now they work.
- "Delete" takes a project off the list. It touches no file in it, and it says so before you confirm.
- A project that you just added no longer shows an error in the governance panel. Adding it does not show up in `git status`, unless the project has a `.forge/.gitignore` of its own, which stays as it is.
- The sign-in form, the feedback form, the messages, the command search, the details of an agent and the error page have their full width. The messages and the command search also fit a narrow window.

### Known issues

- When you have a `~/.claude` folder, which Claude Code makes, forge-ui switches its worker pool off and runs no agent tasks. So the notes reach the prompt of an agent only when you start forge-ui with `FORGE_BACKEND=node-worker`. The Memory card shows them without that.
- The Intelligence view leaves out a list that has no `##` or `###` heading above it, so for many projects it stays empty. The Memory card leaves out `###` headings that have no `##` heading above them.
- The worker pool works in the folder where you started forge-ui, also when you have switched to another project.
- When you open a subfolder or a git worktree of a repository, forge-ui finds no notes, because Claude Code keeps them under the main folder of the repository. It also finds none when you moved them with Claude Code's `autoMemoryDirectory` setting.
- When you type a mission or a directive in one window and open another project in a second window before you save, the text can disappear from the field. It is never saved in the other project.
- The feedback form says that your feedback was submitted, but it stays in your browser: the server refuses what the form sends. Until this is repaired, please write to us in the [GitHub Discussions](https://github.com/nxtg-ai/forge-ui/discussions).
- After you open another project, the project phase and its history are still those of the folder where you started forge-ui.
- Claude Code uses one notes folder for paths that differ only in signs, for example `my-shop` and `my.shop`. forge-ui cannot tell them apart either.
- Log entries that the Forge plugin's hooks write into `.claude/governance.json` stay there now, but the governance panel does not show them once it keeps a log of its own.
- In a `VISION.md` from before v3.5.15 that has a backslash in its goals or success metrics, saving one of the two also writes the other anew: "99.9%" becomes 99.9, and free text between the entries is lost. This happens only through the API; the dashboard saves the mission.
- When you open a project, forge-ui makes a copy of its `governance.json` in `.claude/governance/backups`, also when that holds our old sample text. Git does not see the copies, and the 10 newest are kept.
- When the project has a `.forge/.gitignore` that is not from forge-ui, for example from `forge init`, `.forge/governance-runtime.json` shows up in `git status`.
- Some values on the dashboard are still fixed and not measured, for example "Velocity". We are working on them.
- When both sides changed the same field of one workstream, forge-ui keeps its own value. A workstream that the pull removed comes back when its progress here had changed.
- When git-lfs, git-crypt or another filter is set up only in the project, git is not measured. Set the filter in your own git configuration to have it measured, for git-lfs with `git lfs install`.
- This release was tested on Linux, not on macOS or Windows.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.21] - 2026-12-25

forge-ui is a **Public preview**. This release uses the notes that Claude Code keeps for the project that is open, and never those of another project. **Upgrade from v3.5.20.**

### Fixed

- Claude Code keeps notes for each project in a `MEMORY.md`. forge-ui looked for that file in a folder of ours and in folders with a similar name, so most projects got none, and some got the notes of another project. Now the Intelligence view, the Memory card and the tasks of the worker pool use the file of the open project or none. They also follow `CLAUDE_CONFIG_DIR`.
- The Memory card and the prompt of an agent also read plain lists in `MEMORY.md`, which is how Claude Code writes most notes. Before, only `###` headings counted for a prompt. The most important lines that fit the task come first, up to about 500 tokens.
- The Memory card also works when forge-ui is installed without its development packages.
- While the Dashboard loads, it no longer says that the project has no vision.

### Known issues

- When you have a `~/.claude` folder, which Claude Code makes, forge-ui switches its worker pool off and runs no agent tasks. So the notes reach the prompt of an agent only when you start forge-ui with `FORGE_BACKEND=node-worker`. The Memory card shows them without that.
- The Intelligence view leaves out a list that has no `##` or `###` heading above it, so for many projects it stays empty. The Memory card leaves out `###` headings that have no `##` heading above them. (Corrected on 2026-12-25: these notes said that both show the notes in every case.)
- The worker pool works in the folder where you started forge-ui, also when you have switched to another project.
- When you open a subfolder or a git worktree of a repository, forge-ui finds no notes, because Claude Code keeps them under the main folder of the repository. It also finds none when you moved them with Claude Code's `autoMemoryDirectory` setting.
- Claude Code uses one notes folder for paths that differ only in signs, for example `my-shop` and `my.shop`. forge-ui cannot tell them apart either.
- "New Project" does not add a project yet. What you enter replaces the mission and the current focus of the project that is open.
- Log entries that the Forge plugin's hooks write into `.claude/governance.json` stay there now, but the governance panel does not show them once it keeps a log of its own.
- In a `VISION.md` from before v3.5.15 that has a backslash in its goals or success metrics, saving one of the two also writes the other anew: "99.9%" becomes 99.9, and free text between the entries is lost. This happens only through the API; the dashboard saves the mission.
- When you open a project, forge-ui makes a copy of its `governance.json` in `.claude/governance/backups`, also when that holds our old sample text. Git does not see the copies, and the 10 newest are kept.
- When `forge init` runs after forge-ui, it writes its own `.forge/.gitignore`, and `.forge/governance-runtime.json` shows up in `git status` again.
- Some values on the dashboard are still fixed and not measured, for example "Velocity". We are working on them.
- When both sides changed the same field of one workstream, forge-ui keeps its own value. A workstream that the pull removed comes back when its progress here had changed.
- When git-lfs, git-crypt or another filter is set up only in the project, git is not measured. Set the filter in your own git configuration to have it measured, for git-lfs with `git lfs install`.
- This release was tested on Linux, not on macOS or Windows.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.20] - 2026-12-24

forge-ui is a **Public preview**. This release stops forge-ui from writing its own sample text into your projects. **Upgrade from v3.5.19.**

**What happened:** when you opened a project that had no vision, forge-ui wrote one for you, about forge-ui itself: "Build the Ultimate Chief of Staff for Developers", with our goals and principles. It also wrote a `governance.json` with our directive and a confidence of 75 % that nobody had measured. The dashboard showed all of it as if it were yours. Versions up to 3.5.19 did this.

**How to find and remove it:** open the project in this version. If the text is still ours, word for word, the Dashboard, the Vision view and the Constitution card say so and offer to replace it. forge-ui never changes or removes these files by itself. By hand:

- Look at `.claude/VISION.md`. If it is about "NXTG-Forge" or a "Chief of Staff" and you did not write that, delete it. Delete `.claude/vision-events.json` too, unless it has changes of your own.
- Look at `constitution` in `.claude/governance.json`. If the directive is "Build and ship NXTG-Forge" and you did not write that, replace the value of `constitution` with `{}`. Keep the rest of the file.
- If you had committed these files, commit the change.

### Fixed

- A project without a vision stays without one until you write it. The app opens on the Dashboard, and there and in the Vision view it says so and offers to write one. Saving your own mission replaces our sample as a whole, with its goals.
- Opening a project no longer shows up in `git status`. forge-ui writes `governance.json` once there is something of yours to keep in it, and `data/feedback.json` with the first feedback. The files it keeps for itself in `.claude/state`, `.claude/governance/backups` and `.forge` are hidden by a `.gitignore` beside them, unless you have one there already.
- The health estimate leaves out governance when no confidence is recorded, and scales the other parts to 100. Before, it gave our made-up 75 % full points. Your score can change.
- The Constitution card also works with the `governance.json` that `forge init` writes, which has no directive.
- "Check Alignment" no longer shows a made-up score of 75 % when the check failed.
- Saving a part of the vision changes only that part of `.claude/VISION.md`. Before, forge-ui wrote the whole file anew from memory: sections it does not know, such as "Notes", were lost, and a change from a `git pull` was undone. The history in `.claude/vision-events.json` keeps pulled entries too. A file that cannot be read, for example during a merge conflict, is left as it is.
- A `VISION.md` without front matter is read. Before, it looked empty, and saving replaced it.
- Opening a project whose `governance.json` still has the log of an older version no longer changes that file, and log entries that are added to it stay in it.

### Known issues

- "New Project" does not add a project yet. What you enter replaces the mission and the current focus of the project that is open.
- Log entries that the Forge plugin's hooks write into `.claude/governance.json` stay there now, but the governance panel does not show them once it keeps a log of its own.
- In a `VISION.md` from before v3.5.15 that has a backslash in its goals or success metrics, saving one of the two also writes the other anew: "99.9%" becomes 99.9, and free text between the entries is lost. This happens only through the API; the dashboard saves the mission.
- When you open a project, forge-ui makes a copy of its `governance.json` in `.claude/governance/backups`, also when that holds our old sample text. Git does not see the copies, and the 10 newest are kept.
- When `forge init` runs after forge-ui, it writes its own `.forge/.gitignore`, and `.forge/governance-runtime.json` shows up in `git status` again.
- Some values on the dashboard are still fixed and not measured, for example "Velocity". We are working on them.
- When both sides changed the same field of one workstream, forge-ui keeps its own value. A workstream that the pull removed comes back when its progress here had changed.
- forge-ui looks for `MEMORY.md` only in a few folders, not in that of the open project, so in most projects an agent's prompt gets no notes yet. It can also take the notes of another project of yours, when that folder has `nxtg-forge` in its name.
- When git-lfs, git-crypt or another filter is set up only in the project, git is not measured. Set the filter in your own git configuration to have it measured, for git-lfs with `git lfs install`.
- This release was tested on Linux, not on macOS or Windows.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.19] - 2026-12-24

forge-ui is a **Public preview**. This release keeps the workstreams of both sides when a pull and forge-ui changed them at the same time. **Upgrade from v3.5.18.**

### Fixed

- A workstream or a task that came with a `git pull` could disappear from `.claude/governance.json` when the progress here had changed too. Now both are put together, workstream by workstream and task by task. What one side removed stays removed when the other side did not change it.
- When forge-ui saves `governance.json`, the fields keep their order, so the difference that git shows is smaller.
- Rules written as `###` blocks in Claude Code's `MEMORY.md` are read. Thanks to @dfjskdfds (#157, #159).
- When `claude` ended right after its start while it looked for MCP suggestions, the dashboard server could stop with it. Now only the suggestions are missing.
- With no usable folder in `PATH`, the system information could start a program named `npm` from the folder that forge-ui runs in. Now it starts none.

### Known issues

- When both sides changed the same field of one workstream, forge-ui keeps its own value. A workstream that the pull removed comes back when its progress here had changed.
- When the list here was emptied and the pull changed its own, the pulled list counts as a whole.
- When both sides had already changed before this version saves for the first time, it cannot tell who changed what: removed workstreams can come back once, and in a workstream that both sides have, the values here stay. The pulled version is still in git. For a plan of more than about one million characters this holds each time.
- forge-ui looks for `MEMORY.md` only in a few folders, not in that of the open project, so in most projects an agent's prompt gets no notes yet. It can also take the notes of another project of yours, when that folder has `nxtg-forge` in its name.
- An edit inside a git submodule that is not committed there is not shown. A new commit in it is.
- When git-lfs, git-crypt or another filter is set up only in the project, git is not measured. Set the filter in your own git configuration to have it measured, for git-lfs with `git lfs install`.
- This release was tested on Linux, not on macOS or Windows.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.18] - 2026-12-24

forge-ui is a **Public preview**. This is a security release with two fixes. **Upgrade from v3.5.17.**

**Who should upgrade first:** anyone who opens projects that came from someone else. The first point below needs a project that arrived as an archive or a copied folder; the second one also works with a plain `git clone`. We found both ourselves and know of no case where they were used.

### Security

- Opening a project could run a program named in its git settings, without a click (GHSA-52r2-phwh-f7pm, high). forge-ui asks git for the state of a project when it starts and again while it runs, and git starts programs that the project's own `.git` folder names. A plain `git clone` does not bring such settings; an archive or a copied folder can. Now git runs with these settings switched off. Where that is not possible, forge-ui does not run git and shows "Not measured: this project's git settings start programs". The settings in your own git configuration still count. All versions from 3.0.0 to 3.5.17 are affected.
- "Outdated Dependencies" and the compliance report could send a value of the server's environment, for example a key or a token, to a server named by the project (GHSA-wfvf-5465-9qw8). npm read the project's own `.npmrc` for the first, and for the second it looked for a newer npm at the registry named there. The commands for tests, type check, lint, build and "Gap Analysis" did the same when the project had not installed the tool, because `npx` then asked that registry for it. Now "Outdated Dependencies" uses only your own npm settings and lists packages for which the project names its own registry as not checked, the compliance report asks no registry, and a tool that is not installed is not fetched. All versions from 3.0.0 to 3.5.17 are affected.

**If you cannot upgrade yet:** do not open a folder from someone else that brings its own `.git` folder; clone the project instead. Do not use "Outdated Dependencies", the compliance report or the commands named above in a project from someone else. If you used one of them in such a project, replace the keys and tokens that were in the environment of the forge-ui server.

### Changed

- git, npm and the governance server that forge-ui starts by itself get only the few environment variables they need, not the dashboard's secret, keys or tokens. The orchestrator and your project's own tools get all but the dashboard's secret.
- The commands that run your project's tools (tests, type check, lint, build) use only tools installed in the project or in a folder above it. They no longer download a missing tool, and a tool installed for the whole machine is not used.
- "Gap Analysis" now says that it runs the project's tests.
- A staged rename counts as a change, and a repository without a commit shows its branch.

### Fixed

- "Test Coverage" and "Bundle Size" counted as passed when the run had failed. Now they read as failed, and "Gap Analysis" says when the tests failed. All three still show the last lines of the output.
- When the orchestrator or the governance server ended right after its start, the dashboard server could stop with it. Now only that health score is missing.

### Known issues

- An edit inside a git submodule that is not committed there is not shown. A new commit in it is.
- When git-lfs, git-crypt or another filter is set up only in the project, git is not measured. Set the filter in your own git configuration to have it measured, for git-lfs with `git lfs install`.
- This release was tested on Linux, not on macOS or Windows.
- When the hook has recorded progress and a pull changes the workstreams before forge-ui saves again, forge-ui keeps its own copy. A workstream that came with the pull then disappears from your working copy of `governance.json`; git still has it.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.17] - 2026-12-24

forge-ui is a **Public preview**. This release extends the size limits of v3.5.15 to the other parts of forge-ui that read a project's files. Tools that forge-ui starts for you, such as `tsc` or `eslint`, still read the project in their own way. **Upgrade from v3.5.16.**

**Who should upgrade first:** anyone who opens repositories written by someone else. We found this ourselves and know of no use of it.

### Security

- The compliance report, the vision service, the setup, the health check, the pattern scanner, the diagnostics, the error and alert stores, the agent marketplace, the parts that read `MEMORY.md`, and the API document read only ordinary files and stop at a size limit. Before, a very large file, or a link to a device or a pipe, could fill the server's memory or hang it.
- The compliance report runs `npm ls` beside the server and stops it after 60 seconds. Before, the whole server waited for it.

### Fixed

- A `VISION.md` that could not be loaded is no longer replaced by the default one, and a partial update is refused until it loads again.
- An error or alert file in `.claude/monitoring/` that could not be loaded is kept beside the new one, as `errors.json.unreadable-<time>-<random>` or `alerts.json.unreadable-<time>-<random>`, and the server log says where.

### Changed

- The limits are 64 MiB for a single file, 16 MiB for the error and alert files and the API document, and 1 MiB for each file of a folder that is read as a whole (agents, vision captures, task history, a dependency's `package.json`).

### Known issues

- When the hook has recorded progress and a pull changes the workstreams before forge-ui saves again, forge-ui keeps its own copy. A workstream that came with the pull then disappears from your working copy of `governance.json`; git still has it.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.16] - 2026-12-24

forge-ui is a **Public preview**. This release fixes a loss of data: the first start in a fresh clone could replace a project's own governance file with the default one. **Upgrade from v3.5.15.**

**Who should upgrade first:** teams that commit `.claude/governance.json`. Every new clone could lose the project's directive and vision on its first start, if the file had no workstreams in it.

**If it happened to you:** stop forge-ui, run `git restore .claude/governance.json` (this works if the file was committed), upgrade, and start forge-ui again.

### Fixed

- The first start in a fresh clone keeps the project's `.claude/governance.json` exactly as it is and creates only the local file that is missing, `.forge/governance-runtime.json` (#153, #155).
- A `governance.json` that cannot be read whole is never written over, for example one with a merge conflict or one that was cut off. forge-ui runs with what it can read, says so in the server log, and saves to the file again once it is repaired. Log entries are still saved meanwhile.
- A `.forge/governance-runtime.json` that cannot be read whole is kept beside the new one, as `governance-runtime.json.unreadable-<time>-<random>`, and the server log says where. The log entries that can be read are carried over.
- When `governance.json` is missing, the log and the workstreams in the local file are kept.
- Workstreams that arrive in `governance.json` with a pull, a repair or a restore are no longer replaced by an older or empty list from the local file. One case is left, see Known issues.

### Changed

- When both files hold the same field, `governance.json` decides. The local file decides only the log and the session fields. Workstreams are in both files: the copy that changed since the two were last in step counts, and if both changed, the local one does, because it has the progress.
- A field that `governance.json` does not have, such as `workstreams`, is no longer added to it empty.

### Known issues

- When the hook has recorded progress and a pull changes the workstreams before forge-ui saves again, forge-ui keeps its own copy. A workstream that came with the pull then disappears from your working copy of `governance.json`; git still has it. v3.5.15 does the same.
- If the local file is from before v3.5.16 and has an empty list of workstreams, and `governance.json` has some, the list in `governance.json` is used the first time. forge-ui cannot tell whether that old list was emptied on purpose.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.15] - 2026-12-24

forge-ui is a **Public preview**. This release hardens how forge-ui reads and writes the files of the project it opens, and fixes vision goals that lost their priority. **Upgrade from v3.5.14.**

**Who should upgrade first:** anyone who opens repositories written by someone else. We found these points ourselves while following up on v3.5.10 and know of no use of any of them.

### Security

- On Linux, a folder that is swapped for a symlink while forge-ui is using it no longer leads a read, a write or a removal outside the project, because forge-ui now works through the folder it checked. On macOS and Windows it has no way to do that. There it checks the opened file before it reads or writes, which makes the risk smaller but does not close it.
- Vision files with more than one hard link are no longer read, because the other name can be a file outside the project. Writes already refused them.
- State, configuration and status files are read with a size limit, and a link to a device or a pipe is refused. Such a file could fill the server's memory or hang it. A governance file that is refused is left as it is and never replaced with a new one.
- The text of a goal description or the name of a success metric can no longer add or change a goal or a metric when `.claude/VISION.md` is loaded again.
- Characters that show nothing (zero-width and tag characters) are removed from vision fields, since text can be hidden in them. Joiners and variation selectors that Persian, Indic and Mongolian text and emoji need stay.
- One very large vision update no longer pushes the earlier entries out of `.claude/vision-events.json`. When the file is full, the largest entries lose their data first, the newest one included, and only then the oldest entries go.

### Fixed

- A vision goal keeps its priority. Every goal used to load as `medium`.

### Changed

- `.claude/VISION.md` gets a line `escaped: true` at the top when forge-ui saves it. It says that backslashes in goal descriptions and metric names are escapes. A file without that line loads as it always did.
- Governance state and config files over 16 MiB are refused instead of loaded. forge-ui then saves no governance state until the file is smaller.
- Each release carries a `counts.json` with the number of tests that passed on the released code, written by a script, so no page has to type it by hand. The README no longer states the Forge plugin's numbers.

### Known issues

- The first start in a fresh clone can replace the project's own `.claude/governance.json` with the default one, if the file has no workstreams in it ([#153](https://github.com/nxtg-ai/forge-ui/issues/153)). A fix is planned for v3.5.16.
  - To get the file back: stop forge-ui, run `git restore .claude/governance.json` (this works if it was committed), and start forge-ui again.
  - To avoid it: before the first start in a fresh clone, copy `.forge/governance-runtime.json` from a working copy where forge-ui already ran.
- The Codex backend still gets no workers (#148), and three older worker pool defects are open (#150).

## [3.5.14] - 2026-12-23

forge-ui is a **Public preview**. This release fixes a server startup that could stall for up to an hour, and puts the current changelog into the app's build. **Upgrade from v3.5.13.**

**Who was affected by the startup stall:** anyone whose worker backend exits before it is ready, for example the Codex backend. The server never finished starting: the worker pool stayed at `starting` with no workers, and the entry the server logs at the end of startup was missing. The API still answered, and live updates were not lost. With Claude Code the worker pool is off, so that setup was not affected.

### Fixed

- A worker that exits before it reports ready no longer holds up server startup for up to an hour. The worker pool now reports it at once and reads as `degraded` instead of `starting`, and the server finishes starting without waiting for the pool (#130, #149).
- A worker that fails again while it is being restarted is dropped, with one replacement try if the pool is below its minimum. It used to be retried without end.
- Stopping the worker pool or the server also stops workers that are still starting or restarting; none is started or left running afterwards (#149).
- `/CHANGELOG.md`, which the in-app changelog dialog reads, now serves the repository's own changelog in dev and in the build. It was a separate copy that stopped at 3.0.0. No button opens that dialog yet (#146). Thank you to @MikeiasYuri for this fix (#142, #145).

### Known issues

- The Codex backend still gets no workers, because `codex --agent` exits at once (#148). The server now finishes starting and reports the pool as `degraded`. To get working workers, set `FORGE_BACKEND=node-worker`.
- Three older worker pool defects are open in #150: a worker can be restarted twice at once, a task sent while the pool is starting can wait beside an idle worker, and scaling up reports success when no worker started.

## [3.5.13] - 2026-12-22

forge-ui is a **Public preview**. This release updates two dependencies with published advisories and fixes the worker pool's start-up path. **Upgrade from v3.5.12.**

### Security

- **Who should upgrade first:** anyone who sets `FORGE_UI_HOST` to open the dashboard from another device (LAN or WSL2 access). The Vite advisory applies to dev servers exposed to the network. The default setup listens on `127.0.0.1` only and does not meet that condition. If you cannot upgrade yet, unset `FORGE_UI_HOST`.
- Dependencies: `vite` 7.3.7 → 7.3.8 ([GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7), critical) and `semver` 6.3.1 → 6.3.2 ([GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6), moderate).

### Fixed

- Workers start from an ES module build: the worker script is found through `import.meta.url` instead of `__dirname`, by @Hashemsharaf90 (#125, #127). In development the worker's script path and its `tsx` loader now resolve from forge-ui, not from the project folder.
- Docs: the README and the port guide now say which requests need the access token. Every API and WebSocket request does; the dev server's own page and source files do not.

## [3.5.12] - 2026-12-08

forge-ui is a **Public preview**. The only change to the shipped app is a security update to `ws`, which serves the dashboard's WebSocket and terminal connections; the other changes are tests. **Upgrade from v3.5.11.**

### Security

- Dependencies: `ws` 8.21.1 → 8.23.1 (GHSA-37g9-w4hg-h9qr, a memory-exhaustion DoS in automatic pong replies; `ws` serves the dashboard's WebSocket and terminal connections) and the dev-only `minimatch` 11.0.4 → 11.0.10 (GHSA-cf2h-pxjq-68xw).

### Changed

- The test that fails the build on a direct file write outside `src/services/contained-fs.ts` now also catches loading a module by a name it cannot read, `createRequire` under another name, `(0, require)`, `module.require` and `process.mainModule.require`, `process["binding"]`, readFile or createReadStream options held in a variable, and winston's File transport imported or destructured by name. No shipped file needed a change.

## [3.5.11] - 2026-11-30

forge-ui is a **Public preview**. This release stops project status from running a command named in a project's `.mcp.json`, moves the production log files out of the project folder, and widens the test that fails the build on a direct file write. **Upgrade from v3.5.10.**

### Security

- In production mode the server writes its log files to `~/.forge/logs` (or an absolute `FORGE_LOG_DIR`) instead of a `logs/` folder in the working folder, so a project's own `logs/` entries are never written. Without an absolute home folder the log goes to the console only, and new log files are created readable by their owner only (0600) (GHSA-mf79-4w78-hr8j).
- The test that fails the build on a direct file write outside `src/services/contained-fs.ts` now also covers `createRequire`, re-exports, `process.binding`, casts, read calls with a write flag, fs objects passed around as values, and winston file transports.
- Project status no longer runs a command from the project's `.mcp.json`. Governance health comes from the governance server of the Forge plugin installed in Claude Code (`installed_plugins.json`), or from an absolute server file path the user names in `FORGE_GOVERNANCE_MCP`; without either, the dashboard shows the labeled estimate. Only the Forge plugin from its own marketplace is used, a relative `CLAUDE_CONFIG_DIR` or home folder is ignored, and the server still starts only for a project whose `.mcp.json` names a governance server (the name is read, never the command) (GHSA-jmcp-cmq9-5h5m).

### Changed

- Dependencies: `cross-spawn` 7.0.6 → 7.1.2 (GHSA-ghv9-86vm-4v8m). forge-ui does not run Windows `.bat` or `.cmd` files with arguments from a user or a project.
- Contributing: the CLA is retired (`CLA.md` and `.github/cla-signatures.json` removed). Commits are now signed off under the Developer Certificate of Origin (`git commit -s`), and a `DCO` check fails a pull request with an unsigned commit (bot authors exempt).
- CONTRIBUTING.md adds an AI-assisted contributions policy and a "Your first PR" path; the PR template asks for DCO sign-off, AI tools used and tests run; the issue chooser links Discussions.

### Fixed

- CI: the `pr-summary` check no longer fails on pull requests from forks. A fork's token cannot post comments, so the summary table goes to the run summary instead.

## [3.5.10] - 2026-11-30

forge-ui is a **Public preview**. This release keeps the files forge-ui writes, creates and deletes inside the project folder, even when the project contains symlinks or hard links, and adds a test that fails the build on a direct file write outside the shared helper. **Upgrade from v3.5.9.**

### Security

- Project init (`POST /api/forge/init`) and vision saves (`PUT /api/vision`, `POST /api/vision/capture`) now read and write their files only inside the project folder (GHSA-c6cm-5wpm-gx44).
  - Every write goes through one helper (`src/services/contained-fs.ts`). It refuses a symlinked folder on the way to the file, a symlinked or hard-linked file, and a path outside the project, and it caps each file's size.
  - This covers `.claude/forge/config.yml`, `.claude/governance.json`, the starter agent files, `CLAUDE.md`, `.claude/VISION.md` and `.claude/vision-events.json`.
  - It also covers the files the server writes at startup and on governance and state updates: `.claude/governance.json` and `.forge/governance-runtime.json` (with their temp files and `.claude/governance/backups`), `.claude/state/*` and `.forge/checkpoints/*`. Their temp files are replaced inside the checked folder, never written through.
  - It also covers the SBOM copy from `GET /api/compliance/sbom` (`.claude/reports/`), a new runspace's `.forge` files (`POST /api/runspaces`) and their removal, the feedback file (`data/feedback.json`), agent worker folders (`.claude/agent-workers/`), bootstrap's `.claude` files and rollbacks, and the monitoring, maintenance, adapter and vision-service files.
  - A test now fails the build if any shipped file under `src/` calls Node's file functions to write, create, move, link or delete a file without the helper. Four named exceptions write only outside any project: the helper itself, the dashboard login secret, `~/.forge`, and a private temp folder.
- The server starts even when the project's `.claude` or `.forge` files cannot be read or written safely. It logs a warning and serves without them.
- Every vision field is cleaned before it is saved: control, C1 and bidi characters are removed, fields other than mission and current focus are kept to one line, and lines that would read as a heading or a frontmatter fence are escaped.
- Vision history stores only the validated update fields, and `vision-events.json` keeps the newest events up to 1 MiB and 1,000 events. An existing larger file loads its newest events, and history is loaded before a default vision is created, so it is kept. A file that cannot be loaded is never overwritten. A vision that is too large to save no longer replaces the one in memory.
- A goal title containing `]` now survives a save and reload.
- Switching runspaces (`POST /api/runspaces/:id/switch`) has the same rate limit as other writes.

### Fixed

- A WebSocket message whose handler fails, such as a state update that cannot be saved, is logged instead of stopping the server. Two saves of the same file at once no longer collide.

## [3.5.9] - 2026-11-27

forge-ui is a **Public preview**.

### Fixed

- Corrected the legal entity name in NOTICE to NXTG.AI LLC.

## [3.5.8] - 2026-11-27

forge-ui is a **Public preview**; interfaces may change. This release relicenses forge-ui to **Apache-2.0** (with standard `NOTICE` attribution), hardens HTTP-to-file writes across `InitService` and `VisionManager`, and overhauls onboarding documentation, issue templates, and live screenshots. **Upgrade from v3.5.7.**

Includes #113, #115, #116, #117 and #118.

### Changed

- Relicensed `forge-ui` from `FSL-1.1-ALv2` to **Apache License, Version 2.0** (`LICENSE.md` + root `NOTICE` file, `package.json`, `package-lock.json`, `claude.json`, `docs/api/openapi.yaml`, `SECURITY.md`, and docs). Release archives now bundle and smoke-verify `NOTICE` alongside `LICENSE.md` (#118).
- Overhauled `README.md`, `CONTRIBUTING.md`, `.github/ISSUE_TEMPLATE/` forms, and `scripts/dev-start.sh` with clean-container verified OS prerequisites (`python3`/`make`/`g++` for `node-pty`), `npm run auth:login-link` onboarding, and fresh `1440x900` live screenshots (#117).
- Release-protocol drift check now runs after `Deploy & Release` rather than on every push to `main` (#113).

### Fixed

- Fixed a `SIGPIPE` flake in `release-notes.sh` by reading `CHANGELOG.md` without a pipe that can terminate early (#115).

### Security

- Hardened HTTP-to-file writes in `InitService` and `VisionManager` against CodeQL `js/http-to-file-access` alerts with strict path containment, symlink refusal, control-character sanitization, and route-level rate limiting, covered by 9 new security tests (#116).

## [3.5.7] - 2026-11-23

forge-ui is a **Public preview**; interfaces may change. This is a security fix release: one-time sign-in codes now work only on the machine running forge-ui. It also removes a broken npm script and pins the browser test runner. **Upgrade from v3.5.6.**

Includes #108, #109 and #110.

### Changed

- The terminal browser test (`terminal-e2e` workflow) runs on `ubuntu-24.04`. `ubuntu-latest` moved to 26.04, where Playwright 1.58.2 cannot install Chromium (#109).
- The Gemini CLI framework note (`.claude/skills/gemini/gemini-framework.md`) is marked as reference for the old client. Google is moving Gemini CLI users to Antigravity CLI; the note is not a setup guide (#110).

### Fixed

- Removed the `status` npm script. It ran `scripts/status.ts`, which was never committed, so `npm run status` always failed. Use `npm run maintain:check` for health checks. A new test checks that every file an npm script runs exists (#91).

### Security

- One-time sign-in codes (`POST /api/auth/login-code` and `POST /api/auth/redeem`) now work only from the machine running forge-ui. A request from another machine is refused with 403, including one that reaches the API through the `npm run dev` proxy, which now records the client address in `X-Forwarded-For`. Use `npm run auth:login-link` on that machine as before (GHSA-r49v-8jjx-w5f9).

## [3.5.6] - 2026-11-05

forge-ui is a **Public preview**; interfaces may change. This is a security fix release: two server fixes for crafted names such as `__proto__` and `constructor`, a hardened release workflow, development dependency updates, and code scanning restored for Semgrep and Gitleaks. Checksums remain release assets (`.sha256`). **Upgrade from v3.5.5.**

Includes #97, #98, #99, #101, #102, #103 and #104.

### Changed

- Semgrep and Gitleaks results publish to GitHub code scanning again (categories `semgrep` and `gitleaks`). From 2026-04-13 they were kept only as workflow artifacts, so their alerts never opened or closed. The Gitleaks download is pinned to v8.30.1 instead of `releases/latest` (tested by `src/test/quality/security-scan-upload.test.ts`).
- The release-protocol drift check (`.github/workflows/release-protocol-check.yml`) is re-copied from its updated shared template: values reach its scripts through `env:`, and it also runs on pushes to main (tested by `src/test/quality/release-protocol-workflow.test.ts`).

### Fixed

- `POST /api/mcp/configure` returned 500 when `selectedServers` held `constructor` (or `__proto__`), and put a stray `constructor` entry in the generated config. Those names resolve to Object built-ins, so the registry lookup treated them as servers. Only the registry's own keys count now, and the route answers 400 unless `selectedServers` is an array of strings (code scanning #138; tested in `mcp-suggestion-engine.test.ts` and `features.test.ts`).
- Two more lookups treated `__proto__` and `constructor` as real keys. MCP suggestions now keep only model-returned ids that are registry servers. Feedback statistics count a `__proto__` category instead of dropping it (`GET /api/feedback/stats`). Tested in `mcp-suggestion-engine.test.ts` and `forge.test.ts`.
- A maintenance test (`learning-database.test.ts`) failed on and off: its 1000-event case took longer than its timeout, and the timed-out body then wrote into the next test's database. It now seeds the events directly (#100).

### Security

- The release workflow (`.github/workflows/deploy.yml`) no longer pastes `${{ }}` values, such as the `workflow_dispatch` version input or the version derived from the tag, into its shell scripts. They reach the scripts through `env:`, and a version that is not semver stops the build. Only users with write access can trigger the workflow (code scanning #388; tested by `src/test/quality/deploy-workflow.test.ts`).
- Development dependencies only; nothing that ships changes. vitest, @vitest/ui and @vitest/coverage-v8 4.1.10 to 4.1.12 (GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8). minimatch 9.0.9 and 10.2.4 to 11.0.4 through an override (GHSA-g3hv-75wg-m249). glob 13 to 14.0.3 (GHSA-3g3m-2fjr-6pw4). The unused `c8` package is removed. `npm audit` reports 0 vulnerabilities.

## [3.5.5] - 2026-11-05

forge-ui is a **Public preview**; interfaces may change. This is a fix release. The command center now lists only the commands it can run, three other bugs are fixed, and the docs describe what forge-ui ships. Dependencies are unchanged from v3.5.4. Checksums remain release assets (`.sha256`). **Upgrade from v3.5.4.**

Includes #87, #88, #89, #92, #94 and #95.

### Changed

- The stale bot no longer marks an outside author's issue or PR stale. Before `actions/stale` runs, `.github/scripts/community-label.mjs` labels them `community`, which it exempts (tested by `src/test/quality/stale-community.test.ts`).
- The GitHub release body is now the CHANGELOG section for the tagged version (`.github/scripts/release-notes.sh`), not a git log with an install footer. The release fails if the section is missing. Tested by `src/test/quality/release-notes.test.ts`.

### Fixed

- The command center listed 19 commands, but only 5 of them ran; the other 14 returned 404, and 9 commands that run were not listed. `GET /api/commands` now lists exactly the 14 commands `POST /api/commands/execute` runs. Each listed command now also shows its icon; before, the list sent no icon name, so every command showed the fallback icon. `frg-deploy` is now labelled **Build Check**, because it type-checks and builds and does not deploy. Tested by `src/server/routes/__tests__/commands-list-matches-execute.test.ts`.
- `npm run init` and three other shell scripts (`check-testids.sh`, `start-integrated.sh`, `test-governance-websocket.sh`) failed on their second line because they were committed with CRLF line endings. They are LF now, and `.gitattributes` keeps `*.sh` LF (tested by `src/test/quality/shell-line-endings.test.ts`).
- The terminal no longer sends a made-up diff event when its output contains a git diff. Any chunk with `diff --git` used to trigger a fixed placeholder (`example.ts`, `// old code`) that the terminal passed to the diff view. The diff text still shows in the terminal; no diff event is sent.

### Documentation

- README and docs now describe what forge-ui ships. The README states that the terminal replays up to about 100 KB of recent output on reconnect, and no longer lists planned features. The OpenAPI spec has the real authentication, version, license and request schemas. Docs that described unbuilt designs, other repos, or internal plans and status reports were moved to `docs/archive/` (with a README saying they are historical) or, for roadmap and strategy notes, removed. New short pages for testing, ports and commands are written from the code. `docs/README.md` is the index.

## [3.5.4] - 2026-11-05

forge-ui is a **Public preview**; interfaces may change. This is a dependency security release: it updates four packages with published advisories, and nothing else. **Upgrade from v3.5.3.**

Includes #83.

### Security

- **vite 7.3.6 to 7.3.7** (the dev server that serves the dashboard): GHSA-rq7h-c2jc-7f22 (medium), where files outside `server.fs.allow` could be served when project paths match system paths on non-Windows machines; and GHSA-9jrq-w75r-8gcw (low), cross-origin script execution through Vite custom middleware. forge-ui relies on `server.fs.allow` to keep project files off the dev server.
- **body-parser 2.3.0 to 2.4.0** (used by the API server): GHSA-27r3-jxmh-p828 (high), denial of service through trailing bytes after a compressed request body.
- **qs 6.16.0 to 6.17.1**: GHSA-6pq8-jhm2-2vcw (moderate), an uncaught TypeError in `qs.stringify` with `arrayFormat: 'comma'` (denial of service).
- **zod 4.3.6 to 4.6.7**: GHSA-mrhx-c7xc-m3w5 (high), memory exhaustion while validating oversized constrained collections.
- iconv-lite 0.7.2 to 0.7.3 comes with body-parser.

`npm audit --omit=dev` reports 0 vulnerabilities at this release.

## [3.5.3] - 2026-10-15

forge-ui is a **Public preview**; interfaces may change. This release hardens the worker task API and project init, and `/api/diffs/apply` now reports what it does. **Upgrade from v3.5.2.**

Includes #73, #74, #75, #76, #77 and #78.

### Security

- **Worker tasks submitted over HTTP carry no arguments.** `POST /api/workers/tasks` refuses `args` (400 "args are not accepted for tasks submitted over HTTP") and refuses a `claude-code`/`agent` prompt that starts with `-` or is a single word. Before, only the command was checked. The worker re-checks both before it spawns. The worker task example in docs/infinity-terminal/README.md now uses a request the API accepts.
- **Worker tasks submitted over HTTP must be prompt tasks.** `POST /api/workers/tasks` refuses `shell` and `script` tasks (400). With `args` refused, they could only start a bare CLI with no input. Submit a `claude-code` or `agent` task with a prompt instead. The worker still runs those types for in-process callers, under the CLI allowlist.
- **Project init leaves CLAUDE.md alone unless asked.** `POST /api/forge/init` no longer writes CLAUDE.md unless the request asks for it (`claudeMdOption` now defaults to `skip`). `generate` refuses with `CLAUDE_MD_EXISTS` when a CLAUDE.md is already there, unless `forceOverwrite` is set; the refusal happens before init writes anything. `merge` appends the Forge section to the file on disk and keeps its text. The request's `directive` is no longer copied into CLAUDE.md, which coding agents read as instructions; it stays in `.claude/governance.json`. A CLAUDE.md that is a symlink or a folder is refused in every mode (`CLAUDE_MD_NOT_A_FILE`), and the writes open with `O_NOFOLLOW`, so a cloned repo whose CLAUDE.md links to a file outside the project cannot have that file written.

### Changed

- `POST /api/diffs/apply` now says what it does. It changes no file, and the response used to claim "Successfully applied changes". It now returns `applied: false` with the message "No file was changed", and broadcasts `diff.accepted` instead of `diff.applied`. The client `applyDiff()` passes the server's message on instead of its own success text.
- The public repo no longer tracks internal governance files: `.asif/`, `.claude/settings.json`, `.claude/governance.json`, session state, plans, archives and the root `.mcp.json`. They stay on disk and are listed in `.gitignore`. Product and contributor files under `.claude/` (agents, templates, prompts, skills, workflows, hooks, product config) are still tracked. Machine addresses and home-directory paths in docs, tests and `CLAUDE.md` are replaced with `192.0.2.10`, `<your-lan-ip>` or `~`; behaviour is unchanged.
- The README's install step clones the current release tag (`git clone --branch v<version>`), and the stage check fails if that tag and the package version disagree. The stage check also verifies the README stage text word for word and, where the governance registry is readable, that `STAGE` matches forge-ui's own registry row.

### Fixed

- The stage check no longer fails intermittently when the text it looks for is near the top of a long file (#77).

## [3.5.2] - 2026-10-15

forge-ui is a **Public preview**; interfaces may change. This is a security release for two advisories: GHSA-fmh9-88rc-jwh3 (High: the default origin allowlist trusted another local dev server's port) and GHSA-q5hx-8rpm-fq48 (Medium: the dev server served project files). **Upgrade from v3.5.1.**

Includes #68 and #70.

### Security

- **The API and both WebSockets accept only origins forge-ui serves** (GHSA-fmh9-88rc-jwh3). The default origin allowlist also contained `http://localhost:5173`, the default port of any other project's Vite dev server. It now holds only forge-ui's UI (:5050) and API (:5051) origins on `localhost` and `127.0.0.1`, and the API, `/ws` and `/terminal` share one allowlist. `ALLOWED_ORIGINS` still replaces the defaults.
- **The dev server no longer serves project files** (GHSA-q5hx-8rpm-fq48). `npm run dev` serves only the app (`index.html`, `src/`, `public/`, `node_modules/`) and refuses project state, logs, build output, docs and server code inside it; the app itself is unchanged.

### Fixed

- A worker that has already exited no longer causes an uncaught `write EPIPE` in the API server when the pool shuts down or restarts it (#70).

## [3.5.1] - 2026-10-14

forge-ui is a **Public preview**; interfaces may change. This release fixes the Infinity Terminal, which never connected in a new browser session in v3.4.1 and v3.5.0. **Upgrade from v3.5.0.**

Includes #65.

### Fixed

- **The Infinity Terminal connects in a new browser session.** The terminal bridge checked a reconnect token before checking whether the session existed, so every first visit was refused (also in v3.4.1). A new session now takes the sign-in token the page already fetches. A token for another session is still refused, and each sign-in token opens one terminal connection.
- **The terminal no longer dies 5 minutes after a page reload.** Sessions share one shell, and cleaning up the abandoned session killed it for the open tab too.
- When the terminal refuses a connection, the page shows the reason and no longer tells you to restart the server.
- The Worker Pool panel no longer reports "healthy" while workers crash and restart, or when no worker is running.
- Removing idle workers and stopping the pool no longer count as worker crashes, so a healthy pool that scales down reads healthy.
- Terminal sessions that time out now release their memory (including up to 100 KB of scrollback) while other tabs keep the shared shell. A session whose connection failed with an error now times out too, instead of staying open forever.
- The floating feedback button no longer covers the right-hand panel; feedback opens from a button in the header.

### Changed

- The banner and feedback form say "public preview" instead of "Beta".
- The Command Center's floating ⌘ button moved into its quick-actions bar, so it no longer sits in the same corner as other controls.
- The README and the header stage tooltip describe the stage without maturity wording.

### Added

- A browser test in CI (Terminal E2E) opens the Infinity Terminal, types a command and checks the shell's output.

## [3.5.0] - 2026-10-14

forge-ui is a **Public preview**; interfaces may change. This release carries the browser-client and terminal origin hardening on top of the v3.4.1 security fix, one-time sign-in links for automated browser sessions, a security gate that blocks again, and hardening of the MCP suggestion feature. **Upgrade from v3.4.1.**

Includes #53, #54, #56, #57, #58, #59, #60, #62 and #63.

### Added

- **One-time sign-in links for automated browser sessions** (#56). `print-login-link.ts` reads the access token locally, sends it only in a request header, and prints a link carrying a single-use code that expires in 60 seconds. An agent driving a browser through tool calls can sign in without the token ever reaching a URL, a tool call, argv or a log. See `docs/api/LOCAL-CLIENT-AUTH.md`. Existing sign-in paths and token semantics are unchanged.
- `npm run auth:login-link` (#57): the one-time sign-in link, runnable by tools that may only use `npm run`.
- `docs/api/LOCAL-CLIENT-AUTH.md` (#53): how local tools, harnesses and CI authenticate to the API.
- **Release stage on every surface** (#54, #60). The app header badge, `/api/health` and the README show the stage from one `STAGE` constant, and a CI check fails if any surface disagrees. The label shown is **Public preview**.

### Changed

- **`/api/health` stage fields** (#60). `stage` is now the displayed label (`"Public preview"`), and new `distribution` and `maturity` fields carry the two axes. Clients that compared `stage` with `"internal"` need updating.
- **Vercel Web Analytics is off in local installs** (#57). forge-ui is a local-first tool, and Vercel Analytics only reports on a Vercel deployment. A hosted build opts in with `VITE_VERCEL_ANALYTICS=1`. It was also being injected twice (`inject()` plus `<Analytics />`); it is now injected once.
- `.env.example` no longer sets `VITE_API_URL` / `VITE_WS_URL`, and the port, deployment, architecture and command docs no longer show cross-origin values for them (#59). Both now accept only a path on the same origin.
- `InfinityTerminal` and `MobileTerminalView` drop their `ttydHost` / `ttydPort` props, and `useSessionPersistence`'s config drops `wsHost` / `wsPort` (#59): the terminal always connects to `/terminal` on the page's own origin.
- **The security scanner is calibrated and blocks again** (#63). It was report-only because its rules flagged hundreds of non-issues. It now reports command injection only where a shell or interpreter can parse a string that is not a literal, groups its SQL pattern, and skips its own file. The release workflow fails on any critical finding. The few functions whose contract is to run a shell command, none reachable from the server, are waived by name with a reason and printed on every run, and a test fails if one of them becomes reachable.

### Security

- **The browser talks only to the origin that served it** (#58). A production build called `http://<host>:5051/api` with `credentials: "include"`, so its requests, and the session cookie (cookies are not port-scoped), went to whatever process held port 5051 on that machine. All API clients now call the relative `/api`, which the serving origin proxies, with `credentials: "same-origin"`. An absolute `VITE_API_URL` is ignored.
- **WebSockets too** (#59). `/ws` and `/terminal` open on the page's own host and port, and an absolute `VITE_WS_URL` (as `.env.example` used to ship) is ignored. With that value, the `/ws` bootstrap token went to port 5051 in the URL. The terminal no longer falls back to port 5050 on a page served from a default port.
- **Referrer policy `strict-origin`** (#58, #59). It is set in `index.html` ahead of every asset, and as a header from the dev and preview servers, so a sign-in URL's query no longer appears in the `Referer` of the page's own asset requests.
- **Sign-in values stay out of analytics** (#57). The page takes `?forge_token=` / `?forge_login_code=` out of the URL before analytics or the app load, and analytics events (when enabled) are scrubbed of both. On a Vercel-hosted build, the token could otherwise have reached Vercel in the analytics script request's `Referer` and in its pageview URL.
- **MCP suggestions: request text no longer reaches a shell or an agent with tools** (#63). The suggestion feature now runs the Claude CLI without a shell, with the prompt on standard input, with no tools, no permission bypass, and no hooks, plugins or settings files, in an empty temporary directory. The route already required this install's access token.
- **Disk checks run `df` without a shell** (#63). The project path is passed as an argument, not inside a shell string.

### Fixed

- The sign-in screen no longer checks the session before its own sign-in request finishes, under React StrictMode's double effect run (#56). That race produced a stray 401 and could show the sign-in form despite a valid session.

### Internal

- The repository's `/alignment` identity is `forge-ui` (#62).

## [3.4.1] - 2026-10-07

Security release. **Upgrade if you run the dashboard on a machine reachable from a network.** Details are in the GitHub security advisory for this release.

### Security

- **The API and terminal now require authentication.** A per-install access token is created on first run (`~/.config/nxtg-forge/ui-secret`, mode 0600, never logged). Every `/api` route and every WebSocket upgrade (`/ws`, `/terminal`) requires it, either as a header or as an `HttpOnly`, `SameSite=Strict` session cookie set by the new sign-in screen. Requests from origins outside `ALLOWED_ORIGINS` are refused.
- **The dashboard and API bind `127.0.0.1` by default.** Network access is opt-in with `FORGE_UI_HOST` (used by both the Vite dev server and the API, which prints a warning). The Vite proxy now targets `127.0.0.1`.
- **Worker tasks no longer accept free-form commands.** `shell`/`script` tasks may run only `claude`, `codex` or `gemini`; `env` is not accepted over HTTP; the worker spawns without a shell and re-checks the allowlist itself.
- **Production audit clean** (`npm audit --omit=dev` → 0).
  - `simple-git` 3 → 4.0.2 (GHSA-v5rq-49vh-5v5c; v4 drops the default export, so one import changed).
  - `argparse` overridden to `^2.0.1` (GHSA-hp3w-g68c-fv3c via `gray-matter` → `js-yaml@3`, whose library code does not import argparse).
  - `concurrently` moved to devDependencies (only `dev:raw` uses it), and `shell-quote` overridden to `^1.12.0` (GHSA-pqg4-j6r4-53mv).
  - Remaining dev-only advisory: `@vitest/mocker` ≤ 4.1.10, left for a test-runner upgrade.
- `package.json` is now `"private": true`. forge-ui ships through GitHub Releases only, and without the flag the release-drift check expected an npm publish (#27).
- **esbuild bumped 0.27.3 → 0.28.1** to clear GHSA-g7r4-m6w7-qqqr (low — dev-server arbitrary file read on Windows), which the CI production audit flags. This is the same advisory 3.3.1 *accepted* as unfixable-without-a-major at the time; 0.28.1 is now published, so it is resolved rather than accepted. Pinned via an `overrides` entry because it reaches the production tree transitively through `tsx` and `vite`; the lockfile change is esbuild-only, and `tsx`/`vite` run unchanged against it. `npm audit --omit=dev` is now clean (0 vulnerabilities).

### Changed

- New sign-in screen; `npx tsx src/server/auth/print-auth-url.ts` prints a one-click sign-in link. Tools that call the API directly must send `Authorization: Bearer <token>`.
- A CORS origin outside the allowlist now gets a 403 from the API instead of a 500.
- **`main` is PR-only.** Direct pushes are blocked for everyone, admins included (`enforce_admins`). A PR merges only when the required checks are green: `quality-gates`, `quality-gate`, `build-check`, `dependency-audit`, `security-scan`, `staging-build`, `cla-assistant` and `Analyze (javascript-typescript)`. No approval is required, because the repository has one human code owner, who cannot approve their own PR. Independent review is required before a release tag instead. Every `main` commit is therefore a squash merge with Quality Gates green on the PR, and Quality Gates runs again on the push.

### Fixed

- **Release workflow (`deploy.yml`)** — no tag since v3.1.3 produced a release with assets.
  - v3.3.1, v3.3.2 and v3.4.0 never started (account billing lock). v3.3.0 failed at the security step, which re-read the scanner's JSON and blocked on criticals, overriding the scanner's own report-only decision. That step now relies on the scanner's exit code.
  - The archive put the server at `dist-server/` while `npm start` runs `dist/server/api-server.js`, so an extracted archive could not start. It now ships `dist/`.
  - The post-release smoke test was `timeout 5 npm start || true`, which passed whether or not the server booted. It now runs before release: it installs production deps from the archive, boots it with `scripts/smoke-built-server.mjs`, and requires a shaped `/api/forge/status`.
  - Added a `dry_run` dispatch input that builds and smoke-tests the archives without creating a release; removed the no-op rollback job; `softprops/action-gh-release` v1 (node16) → v2; the tag gate now also runs `npm audit --omit=dev`.
- **Always-red PR checks**:
  - `cla-assistant` pins `contributor-assistant/github-action@v2.6.1` (the floating `@v2` ref no longer resolves) and allowlists the repository owner.
  - `quality-gate` strips ANSI before reading the vitest count (it read 0), fails on a failing test run (`pipefail`; `tee` masked it), and raises the baseline to 4513.
  - `staging-build` no longer runs `src/test/performance/` and `src/test/integration/`, neither of which exists; the full suite already runs in the same job.
  - CLA signatures are committed to a dedicated `cla-signatures` branch, because the PR-only `main` rejects the action's direct commit.
  - `pr-summary` posts with `GITHUB_TOKEN` (the `NXTG_SENTINEL_TOKEN` secret returns "Bad credentials").
  - PR jobs run on Node 22 like the rest of CI.
- **License** — Removed the stale MIT `LICENSE` left over from the 3.1.3 transition, so `LICENSE.md` (FSL-1.1-ALv2) is the repo's single license file. The `claude.json` manifest and `SECURITY.md` still claimed MIT and now say FSL-1.1-ALv2. The release workflow copied `LICENSE`, not `LICENSE.md`, into the release archive and skipped it silently if missing; it now copies `LICENSE.md` and fails if the file is missing. Versions up to and including v3.1.2 were published under the MIT License; FSL-1.1-ALv2 applies from v3.1.3 onward.

## [3.4.0] - 2026-07-19

Health and identity now come from the canonical MCP surfaces, the shipped server artifact runs again, and both are held there by instruments rather than by review.

MINOR rather than PATCH because health gained a second canonical source. `HealthSource` is now `"orchestrator" | "governance" | "estimate"` — additive at runtime, but a TypeScript consumer that narrows exhaustively on that union must handle `"governance"`. Nothing else in the served payload changed shape.

### Added

- **Governance-MCP health tier for plugin-only (L1) projects.** Precedence is now **orchestrator → governance-mcp → labeled estimate**. Previously a project with no orchestrator binary fell straight to a local estimate even when a canonical governance surface was available — the dashboard was showing an approximation while the real number was one MCP call away.
  - The server is **discovered from the project's own `.mcp.json`**, the same file Claude Code reads, and its declared command is spawned verbatim. forge-ui keeps no path dependency on forge-plugin; MCP remains the only integration layer.
  - A declared command still carrying an unexpanded `${...}` placeholder is treated as unavailable rather than spawned.
  - In-flight calls are coalesced per project root and children are reaped with SIGTERM→SIGKILL, so the new tier cannot reintroduce the subprocess fan-out or zombie classes fixed in 3.3.2.
- **Build-artifact smoke gate** (`npm run smoke:built`, wired into `quality:gates`) — boots the real `dist/server/api-server.js` on an ephemeral port and requires a *shaped* `/api/forge/status`, then tears it down. Verified to exit non-zero against a seeded extensionless import.

### Fixed

- **The shipped server could not start.** `npm start` died with `ERR_MODULE_NOT_FOUND` and had done so since the ESM migration, shipping that way in 3.3.2. The package is `"type": "module"` and the server compiled with `module: ES2022` but `moduleResolution: "node"` — a combination TypeScript accepts and emits verbatim, while Node's ESM loader does not probe extensions or `index` files. `tsc` exited 0 throughout. `build:server` now rewrites emitted relative specifiers (109 across 42 files), and an unresolvable specifier fails the build instead of producing another artifact that cannot boot. Dev (tsx) and built output are verified to serve identical routes and health payloads.
- **Project identity was invisible to non-Node projects.** The dashboard read the project name from `package.json` only, so a bare `forge init` project — or any Rust/Python one — reported `"unknown"`. Identity now comes from `.forge/state.json:project_name` first, falling back to `package.json`.
- **Health and identity could describe the wrong project.** The status service was constructed once with the startup working directory while every other route followed the active runspace, and nothing ever moved it. After a runspace switch the dashboard reported the *previous* project's health and name. It now resolves the root on each read.
- **Test isolation.** Suites that built temp directories from `Date.now()` — or from fixed repo-relative paths like `.forge-test-learning/` — could collide when Vitest workers started in the same millisecond or shared a directory across files. All such paths now use `mkdtemp`. This was a real intermittent failure (2 of 6 full runs before; 0 of 10 after), not a theoretical one.
- **The MCP handshake reported a stale version.** `clientInfo.version` was a hardcoded literal that had already drifted a full release — a 3.3.2 client announced itself as 3.3.1. It now derives from `package.json` through a single version module, with a coupling test that fails if a literal reappears.
- **Neither audit script in `quality:gates` was working.** `audit:quality` crashed at module scope (`require.main` in an ES module) and `audit:security` exited 0 having scanned nothing — it passed a `(pattern, options, callback)` call to glob v13, whose callback API was removed in v9, so the wrapping promise never settled and Node exited cleanly with no output. Both now run. See "Known issues" for what the security scanner reports.

### Changed

- The estimate label no longer says "orchestrator unavailable" — with a second canonical tier, an estimate means *no* MCP source answered.
- `HealthSource` is exported and consumed by the components that previously redeclared the union inline, so the set of valid sources has one definition.

### Known issues

- **The security scanner is uncalibrated and its score is not meaningful — it runs REPORT-ONLY.** Its first working run reports ~40 critical / ~627 high, but the findings do not survive inspection: 606 of the "high" are "SQL injection via string concatenation" in a project with **no SQL dependency at all** — one such line is `updatedAt?: string;`, a TypeScript interface field — and every "critical" is a `spawn()` call flagged regardless of whether it uses `shell` (none do; all pass an argument array, which is the form that *prevents* injection). The scanner was never triaged because it never ran. Its 0/100 also drags the quality dashboard's overall grade to D.
  - It prints a loud `SECURITY SCAN: REPORT-ONLY (uncalibrated)` banner on every run, naming the finding count and the calibration directive, so the state cannot pass unnoticed and the numbers cannot travel as a posture.
  - **The report-only window expires by version**: the scanner returns to blocking at **v3.5.0** whether or not calibration has landed, and sooner if it lands first. Treat the current numbers as noise until then.

## [3.3.2] - 2026-07-18

Completes the anti-fabrication work started in 3.3.1, splits runtime state out of versioned config, and closes three governance-state defects that could silently stop the dashboard updating. Cleared by independent cross-vendor adversarial review (Codex re-gate round 4) on `7abaa63`.

### Fixed

- **The last fabricated metrics are gone** (DIRECTIVE-NXTG-20260718-04 items 1-2). 3.3.1 removed the fabricated *health score*; this release removes the rest. Four paths rendered invented numbers to users as if measured:
  - `command-view.tsx` — six hardcoded literals (health 87, 3 active agents, 12 pending tasks, project name, phase) surfaced through `CommandPalette`. All five fields turned out to have real sources and are now read from `/api/forge/status` via `useDashboardData`.
  - `state-bridge.ts` — seeded `healthScore: 100`, a perfect score nobody had measured, on every load.
  - `dashboard-live.tsx` — hardcoded project name.
  - `useDashboardData` — coerced a missing score to `0`, so a backend outage rendered "0% — Attention required" **and** made every downstream "unavailable" branch unreachable. Fixed at the data layer: `null`, not `0`.
  - `ProjectContext.healthScore` is now `number | null`, so "we don't know" is representable and cannot be faked. All three health render sites carry an unavailable path and a provenance label; `CommandCenter` previously had neither.
- **Health lookups no longer fan out one subprocess per caller.** `getOrchestratorHealth` consulted only the settled value cache, so its 15s TTL throttled sequential callers while the dashboard's real load shape is concurrent — 20 parallel callers spawned 20 `forge mcp` processes. Concurrent callers now join a single in-flight promise keyed by project root.
- **Health subprocesses are guaranteed to be reaped.** The timeout path called bare `child.kill()` (SIGTERM) and resolved in the same tick, so a child that ignored or never received the signal survived — multiplied by the fan-out above. Now SIGTERM, then SIGKILL after a 1s grace, settling on `close`. Reaping runs in the background so process teardown never taxes the request path.
- **Governance watchers survive atomic writes** — the dashboard could go permanently stale. Both state files are written by staging a `.tmp` and renaming over the target, which replaces the inode; `fs.watch(file)` binds to the inode, so the watcher went deaf after the first write, and the startup sentinel performs exactly such a write moments after attachment. Watchers now bind to the containing directory, filter by basename, and coalesce the multi-event rename burst so one write still means one broadcast.
- **Governance watchers survive the upgrade from a pre-3.3.2 layout.** On a legacy single-file project, state loaded from the versioned file alone, so the runtime file did not exist when its watcher attached; the resulting `ENOENT` escaped past the sibling watcher into a non-fatal catch, leaving a healthy-looking server with *neither* watcher active. Runtime state is now materialized before attachment, and each watcher attaches inside its own try/catch so one failure can never disable the other. Each logs its own "watcher active" line.
- **`sync_governance_progress` could destroy the committed constitution.** After `workstreams` moved to runtime state, the hook kept `jq`-editing `.claude/governance.json`; `jq` failed, the result was empty, and `echo "$updated" > f.tmp && mv` truncated the tracked file to one byte — while logging success, because `echo` succeeds on empty input. Observed live: 326 bytes to 1 on a routine post-task fire. The writer and its three readers now follow the data to the runtime file, and a write requires a zero `jq` exit **and** non-empty output **and** a non-empty temp file before the rename.
- **`.mcp.json` pointed the forge server at a project path that does not exist**, through a stale v1.5.0 binary. Repointed to the forge-ui root using the binary on `PATH`. The failure mode is worth noting: the old config never errored, because `forge mcp` starts happily against a nonexistent project and serves it.
- **`post-task.sh` overwrote a real test count with `0`** — it counted only Python `test_*.py` in a TypeScript repo. Aligned to the correct multi-language logic already upstream in forge-plugin; it now also refuses to write a zero, since 0 means "counted nothing", not "no tests".

### Changed

- **Runtime state is split from versioned config, so running the project no longer dirties the git tree.** `.claude/governance.json` keeps the human-authored version and constitution; `sentinelLog`, timestamps, workstreams, and metadata move to the gitignored `.forge/governance-runtime.json`. `.claude/project.json` gets the same treatment. Existing content is migrated, not discarded, and a project with no runtime file still reads from the legacy single-file layout. The uncapped shell writer now caps the sentinel log at 100 entries. Mechanism documented in `docs/architecture/RUNTIME-STATE-SPLIT.md`.

### Tests

- **4466 tests** (up from 4176), 119 files.
- **Branch coverage threshold raised 75% → 80%**, honoured by real tests rather than tuned: 75.11% → 81.32%. Twelve modules covered, nine reaching 100% branches. The threshold is set ~1.3pp below measured and verified to bite — at 82 the run exits non-zero.
- Coverage: 89.03% lines / 88.61% statements / 88.22% functions / 81.32% branches.
- **Legacy `any` allowances retired to 0.** The 54/93 thresholds measured 0 actual — an allowance nothing uses is a gate that cannot fail. The detector also matched only `: any`, letting `as any` and `<any>` through with a `Record<string, any>` carve-out on top; broadened to all three forms with the carve-out removed, then mutation-tested to confirm each form fires the gate. Type assertions ratcheted <50 → 46.
- New regression tests were each verified to **fail against the unfixed code**, not merely to pass — including the watcher liveness tests, which required two spaced write rounds per file to discriminate a live watcher from the single spurious event a dying one still emits.

### Chore

- Removed six `eslint-disable` directives naming `@typescript-eslint/no-throw-literal`, renamed to `only-throw-error` in typescript-eslint v8. An unresolvable rule name is an ESLint *error*, so these broke the lint gate; neither rule is enabled, so the directives suppressed nothing.

## [3.3.1] - 2026-07-18

Security + health-contract remediation (DIRECTIVE-NXTG-20260718-02, P0).

### Security

- **npm audit: 18 vulnerabilities → 1 low** (was 5 critical / 3 high / 8 moderate / 2 low). All fixes stayed within existing majors; no breaking upgrades required.
  - `vitest` → 4.1.10 (CRITICAL — UI server arbitrary file read/exec), plus `@vitest/ui` and `@vitest/coverage-v8`
  - `shell-quote` → 1.9.0 and `concurrently` → 9.2.4 (CRITICAL — newline escaping in `quote()`)
  - `ws` → 8.21.1 (HIGH — memory-exhaustion DoS; the only critical/high reachable from the network-exposed Express+WS server)
  - `vite` → 7.3.6 (HIGH — `server.fs.deny` bypass)
  - `form-data` → 4.0.6 (HIGH — CRLF injection)
- **Accepted**: `esbuild` 0.27.3 (LOW, GHSA-g7r4-m6w7-qqqr) — dev-server-only arbitrary file read on Windows, pinned transitively by `tsx` and `vite` with no non-major fix published. Not reachable in production.

### Fixed

- **Health-score contract violation** (open since March) — the dashboard fabricated its own health number with hardcoded weights, an anti-pattern named in `contracts/dx-journeys.md`. There were two independent fabrications: one client-side, one server-side, using different formulas.
  - Added `src/services/orchestrator-health.ts`, which sources the canonical score from forge-orchestrator's `forge_get_health` over stdio JSON-RPC 2.0. MCP is the only integration layer — no code dependency on forge-orchestrator.
  - `ForgeStatus` now carries `health`, tagged with `source` (`orchestrator` | `estimate`).
  - The local calculation is retained only as a last-resort fallback and is labeled **"Estimate — orchestrator unavailable"** in the UI, so a non-canonical number can never be mistaken for the real one.
  - Verified end-to-end: `forge_get_health` → 95, and `GET /api/forge/status` → `{"score":95,"source":"orchestrator"}`.

### Changed

- Health degrades gracefully: a 5s timeout and 15s memoization keep the dashboard responsive when the orchestrator is absent.

### Chore

- Removed dead files (`draw-terminal-view.txt`, `dashboard-live.tsx.backup`, `.pytest_cache/`, test-checkpoint/state scratch dirs); ignored `.stryker-tmp/` and `reports/`.
- Committed ASIF alignment wiring; discarded two runtime-state files that were dirtying the tree.

### Tests

- **4176 tests** (up from 4166) — 10 new tests drive the real spawn + JSON-RPC parse path against a stub binary rather than mocking `child_process`.
- Coverage: 87.32% lines / 75.18% branches — both above threshold; branch coverage up from 74.8%.

## [3.3.0] - 2026-05-06

### Security

- **simple-git RCE** — Bumped `simple-git` past GHSA-hffm-xvc3-vprc (RCE in versions < 3.36.0).
- **Vite path traversal** — Bumped `vite` past GHSA-4w7w/v2wj/p9ff (path traversal, `fs.deny` bypass, WS file read).
- **uuid + postcss dep bumps** — `uuid` 13→14 and `postcss` 8.5.6→8.5.10 to clear npm audit (DIRECTIVE-NXTG-20260427-02).
- **npm audit clean** — 0 production vulnerabilities remaining.

### CI

- **Defense-in-depth security scanning** — Semgrep SAST + Gitleaks secrets detection added alongside CodeQL on all PRs.
- **Security scan hardening (v2→v5.1)** — Added Bandit (Python SAST) + Bearer (data privacy), PR annotations + job summary, YAML parse fixes, guarded missing-location edge cases.
- **ADR-036 release-protocol-check workflow** — Layer 0 Release Protocol Enforcement; daily drift check + pre-push gate catches unreleased commit accumulation.

### Fixed

- **Hook settings path** — Corrected `settings.json` path from `NXTG-Forge/v3` → `NXTG-Forge/forge-ui` (stale path after repo rename).

### Governance

- **Voice identity** — Claimed `af_sarah` as forge-ui team voice in portfolio voice registry (DIRECTIVE-NXTG-20260418-03).
- **24 NEXUS reflections** — Continuous FPL check-ins and directive tracking (2026-04-03 → 2026-05-23).

---

## [3.2.0] - 2026-03-29

### Fixed

- **WebSocket connection flapping (P0)** — Removed `rewriteWsOrigin: true` from Vite `/ws` proxy that rewrote origin to `ws://localhost:5051`, rejected by server's allowed origins list. Dashboard no longer shows "Connection lost" toast spam.
- **Architect text rendering (P0)** — Replaced Tailwind `max-w-md` (resolving to 16px instead of 28rem) with inline `style={{ maxWidth: '28rem' }}` in `architect-view.tsx`. Text no longer renders as stacked single characters.
- **BetaBanner z-index test mismatch** — Updated test to match component's intended `z-40` (was asserting `z-50`).
- **Dashboard analytics import (P0)** — Restored missing Analytics import that broke dashboard rendering for 9 days.
- **3 launch blockers** — Fixed navigation, ws-token, and architect overflow issues.
- **picomatch ReDoS vulnerability** — Resolved via `npm audit fix`.
- **Sentry beforeSend types** — Added explicit parameter types to unblock CI.
- **Dependabot CLA noise** — Skip CLA check for Dependabot PRs.

### Changed

- **Coverage enforcement hardened** — CI now fails with `::error` + `exit 1` when `coverage-summary.json` is missing (was silent warning).
- **vitest reporters** — Added `json-summary` reporter so CI coverage gate works correctly.
- **Build script** — Added `tsc --noEmit` to prevent type errors from shipping.

### Added

- **PR protection workflow** — Security, quality, build, and dependency audit checks on pull requests.
- **Phase 3 UAT report** — Full visual UAT of all 5 dashboard pages with screenshots (`.asif/uat/`).
- **Dx3 Brain Integration** — Standing instructions for cross-project intelligence in CLAUDE.md.

### Documentation

- **docs/README.md** — Rewritten, removed 24 broken links, deleted empty directories.
- **Prerequisites section** — Added to docs for new users.

---

## [3.1.3] - 2026-03-18

### Changed

- **License** — Transitioned from MIT to FSL-1.1-ALv2 (Functional Source License 1.1). Converts automatically to Apache License 2.0 on 2028-03-18. See `LICENSE.md`.
- **README** — License section updated to describe FSL terms and the Apache 2.0 conversion date.
- **package.json** — `license` field updated to `"FSL-1.1-ALv2"`.

### Added

- **LICENSE.md** — Full FSL-1.1-ALv2 license text (copyright 2026 NXTG AI Pty Ltd).
- **CLA enforcement** — `contributor-assistant/github-action@v2` workflow in `.github/workflows/cla.yml`. All PR contributors must sign before merge. Bots and Dependabot auto-allowlisted.
- **CLA.md** — Contributor License Agreement document (Apache ICLA terms). Signatures stored in `.github/cla-signatures.json`.
- **CONTRIBUTING.md** — Updated with CLA signing instructions and requirement notice.

### Notes

- `CLA_PERSONAL_ACCESS_TOKEN` repository secret must be set for the CLA bot to commit signatures back to the repo.

---

## [3.1.2] - 2026-03-16

### Documentation

- **JSDoc coverage** — Added JSDoc to 23 previously undocumented components and hooks across `src/components/` and `src/hooks/`.
- **Broken link fixes** — Repaired broken internal links in `CHANGELOG.md`, `PORT-CONFIGURATION.md`, and multiple guides.
- **Stale docs archive** — Archived 47 stale reports, specs, and architecture docs that no longer reflected the current codebase.
- **gitignore** — Added `.asif/**/node_modules/` to `.gitignore` to prevent ASIF tooling artifacts from being tracked.

---

## [3.1.1] - 2026-03-14

### Security

- **flatted DoS fix** — Upgraded flatted 3.3.3 → 3.4.1 to resolve GHSA-25h7-pfq9-p65f (unbounded recursion DoS in parse() revive phase).
- **simple-git CVE-2026-28292** — Verified v3.33.0 already patched (fix was in v3.32.3). No action required.

### Fixed

- **Node 18 → 22 upgrade** — Migrated from EOL Node 18 (EOL April 2025) to Node 22 LTS. Updated CI, Dockerfile, and engine constraints.
- **11 TypeScript lint violations** — Resolved ESLint warnings blocking CI (unused vars, argsIgnorePattern).
- **CI coverage report** — Fixed missing coverage report in Quality Gates workflow.

## [3.1.0] - 2026-02-22

### Added

- **CRUCIBLE Protocol integration** — 8-gate test quality system enforced in CI.
- **Getting Started card** — ChiefOfStaffDashboard shows guided onboarding for new users.
- **Launch readiness gates** — 31/31 gates passing.

### Fixed

- **GovernanceHUD test failures** — All 27 tests green.
- **npm audit** — 0 production vulnerabilities.
- **tsc errors** — 0 TypeScript compilation errors.

## [3.0.0] - 2026-01-24

### 🎉 Major Release: Production-Ready Architecture Restoration

This release represents a MASSIVE architectural evolution, restoring the full production-grade capabilities from ThreeDB v2 while maintaining the clean developer experience of v3. We've migrated from a simplified proof-of-concept to a battle-tested, enterprise-ready development orchestration system.

### 🏆 Headline Achievement

**Restored 81% of Lost Capabilities** - 1,886+ lines of production code restored from archived v2.0 system, bringing back the sophisticated multi-agent orchestration, state management, and automation that made the original system powerful.

### ✨ Added

#### NXTG AI Forge Production Agents ([AFRG]- Prefix)
Six specialized production-grade agents for enterprise development:

- **[AFRG]-orchestrator**: Master workflow coordinator with advanced task delegation and strategic planning
- **[AFRG]-planner**: Strategic feature planner with dependency management and resource allocation
- **[AFRG]-builder**: Implementation powerhouse for rapid feature development
- **[AFRG]-detective**: Problem-solving expert for debugging and root cause analysis
- **[AFRG]-guardian**: Quality and security sentinel with comprehensive auditing
- **[AFRG]-release-sentinel**: Documentation manager for changelog generation and release coordination

#### Standard Development Agents (5 Agents)
Clean, focused agents for everyday development:

- **orchestrator**: Project coordination and workflow management
- **architect**: System design and architecture decisions
- **developer**: Clean code implementation
- **qa**: Quality assurance and testing
- **devops**: Deployment and operations

#### Comprehensive Command System (19 Commands with [FRG]- Prefix)

**Core Commands:**
- `/[FRG]-init`: Smart project initialization with stack detection
- `/[FRG]-status`: Real-time project health and status reporting
- `/[FRG]-status-enhanced`: Advanced dashboard with live metrics
- `/[FRG]-feature`: AI-powered feature development workflow
- `/[FRG]-test`: Automated test generation and execution
- `/[FRG]-deploy`: Safe deployment with rollback capability
- `/[FRG]-optimize`: Performance analysis and optimization

**Production Commands:**
- `/[FRG]-enable-forge`: Activate full command center orchestration
- `/[FRG]-report`: Comprehensive session activity reporting
- `/[FRG]-agent-assign`: Intelligent agent assignment and coordination
- `/[FRG]-checkpoint`: State checkpoint management
- `/[FRG]-restore`: State restoration from checkpoints

**Documentation Commands:**
- `/[FRG]-docs-audit`: Documentation coverage and staleness audit
- `/[FRG]-docs-status`: Current documentation health report
- `/[FRG]-docs-update`: Automated documentation updates

**Analysis & Integration:**
- `/[FRG]-gap-analysis`: Capability gap analysis
- `/[FRG]-spec`: Specification generation
- `/[FRG]-integrate`: System integration tools
- `/[FRG]-upgrade`: System upgrade management

#### Automation Hooks (12 Hooks)
Comprehensive event-driven automation:

- **session-start.md**: Enhanced session initialization with capability messaging
- **error-handler.md**: Intelligent error recovery with context-aware guidance
- **post-tool-use.md**: Post-execution validation and cleanup
- **pre-tool-use.md**: Pre-execution validation and preparation
- And 8 additional hooks for complete lifecycle management

#### Domain Skills (10+ Skills)
Deep expertise modules:

- **architecture.md**: System design patterns and best practices
- **testing.md**: Comprehensive test strategies
- **security.md**: Security auditing and vulnerability management
- **optimization.md**: Performance tuning and profiling
- **agent-development.md**: Agent creation and customization
- **[FRG]-skill-development.md**: Skill module development
- And additional specialized skills

### 🔄 Changed

#### Branding & Naming
- Rebranded all production agents with **[AFRG]- prefix** (NXTG AI Forge)
- Standardized all commands with **[FRG]- prefix** for consistency
- Clear separation between production ([AFRG]-) and standard agents

#### Architecture
- Restored production-grade state management system
- Re-implemented checkpoint and recovery mechanisms
- Enhanced multi-agent coordination protocols
- Integrated advanced analytics and reporting
- Restored comprehensive error handling and recovery

#### Developer Experience
- Improved command discoverability with consistent prefixing
- Enhanced session start messaging for capability awareness
- Better error messages with actionable recovery steps
- Real-time status dashboards for live monitoring

### 🚀 Improved

**Capability Restoration:**
- **11 specialized agents** (6 production + 5 standard) vs 5 basic agents
- **19 powerful commands** vs 9 simple commands
- **12 automation hooks** vs 5 basic hooks
- **10+ domain skills** vs 4 basic skills
- **Full state management** with checkpoints and recovery
- **Comprehensive analytics** and reporting

**Production Readiness:**
- Enterprise-grade multi-agent orchestration
- Advanced state checkpoint and recovery system
- Comprehensive documentation management
- Real-time monitoring and dashboards
- Professional error handling and recovery
- Complete gap analysis and upgrade tooling

**Performance:**
- Intelligent agent selection and coordination
- Optimized state persistence and loading
- Efficient multi-agent parallel execution
- Advanced caching and memoization

### 🔧 Fixed

- Restored missing production features from v2.0 archive
- Fixed agent coordination and handoff protocols
- Corrected state management and persistence issues
- Improved cross-platform path handling
- Enhanced error recovery mechanisms
- Fixed documentation sync and generation

### 🗑️ Removed

Legacy and experimental code cleaned up:

- Removed 70+ obsolete files from failed experiments
- Cleaned up v2.0 archive files (moved to `forge-v2.0-archive/`)
- Removed duplicate and conflicting configuration files
- Eliminated stale checkpoint and state files
- Removed experimental UI components

### 🚨 Breaking Changes

**Command Prefix Changes:**
- Old: `/nxtg-*` commands → New: `/[FRG]-*` commands
- Old: `agent-forge-*` agents → New: `[AFRG]-*` agents

**Migration Path:**
- All commands now use `[FRG]-` prefix for consistency
- Production agents use `[AFRG]-` prefix for clarity
- Standard agents remain unprefixed (orchestrator, architect, etc.)
- See MIGRATION-COMPLETE.md for detailed upgrade guide

**System Requirements:**
- Node.js 18+ now required
- Git repository required for full functionality
- Claude Desktop or CLI for agent orchestration

### 📦 Repository Information

- **GitHub**: https://github.com/nxtg-ai/forge.git
- **Brand**: NXTG AI Forge
- **Version**: 3.0.0
- **Status**: Production Ready

### 🎯 What This Means

NXTG-Forge v3.0 is now a **production-ready development orchestration system** combining:

1. **Enterprise Capabilities**: Full v2.0 production features restored
2. **Clean Architecture**: Maintained v3.0 developer experience improvements
3. **Professional Polish**: Comprehensive documentation and branding
4. **Battle-Tested**: Built on proven v2.0 production architecture
5. **Future-Ready**: Extensible plugin and skill system

This is the system that was always intended - powerful, professional, and production-ready.

---

## [2.0.0] - 2023-12-01

### Added
- Initial multi-agent support
- Basic command system
- Simple hook implementation
- Documentation framework

### Changed
- Migrated from JavaScript to TypeScript
- Improved error handling
- Better test coverage

### Fixed
- Various bug fixes and performance improvements

---

## [1.0.0] - 2023-06-01

### Added
- Initial release
- Basic orchestration capabilities
- Simple command execution
- Basic documentation

---

## Migration Guide

### From v2 to v3

1. **Update Directory Structure**
   ```bash
   # Old structure
   .forge/

   # New structure
   .claude/
   ```

2. **Update Commands**
   ```bash
   # Old
   forge init

   # New
   /init
   ```

3. **Update Configuration**
   - Configuration now in `claude.json`
   - Auto-detection reduces manual config needs

4. **Update Dependencies**
   - Node.js 18+ required
   - TypeScript 5.0+ recommended

See the Migration Guide above for detailed instructions.

---

## Upcoming Features (v3.1.0)

- 🌍 Cloud synchronization
- 🤝 Team collaboration features
- 📊 Advanced analytics dashboard
- 🔌 Plugin marketplace
- 🎨 UI customization options

---

## Support

For questions or issues:
- GitHub: [github.com/nxtg-ai/forge](https://github.com/nxtg-ai/forge)
- Discord: [discord.gg/nxtg-forge](https://discord.gg/nxtg-forge)
- Email: forge@nxtg.ai

---

<div align="center">
  <p><strong>Thank you for using NXTG-Forge!</strong></p>
  <p>We're committed to making development faster, better, and more enjoyable.</p>
</div>