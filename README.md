# Progress Board for Claude Code

A live progress dashboard inside the Claude Code terminal. Instead of asking Claude "how far along are you?" again and again, and getting the answer in a different format every time, you watch one panel that always looks the same and updates as Claude works. Click a step to read what Claude did in it, click another session to watch it live and send it a message, and select any text in the conversation to reply to it.

**The bar under the prompt**: task, progress, steps done and elapsed time, with buttons to open the dashboard or Mission control. Below it, a status HUD: model and effort, folder and git branch, session name, time, cost, context and plan usage.

![Progress bar under the Claude Code prompt](docs/progress-bar.png)

**The dashboard panel**: a step-by-step timeline with progress, time per step, what Claude is running right now, and the last 3 events.

<p align="center">
  <img src="docs/dashboard.png" alt="Progress dashboard panel in the Claude Code terminal" width="560">
</p>

## What you get

- **Dashboard panel**: progress bar and %, steps done, elapsed time and time left, then a vertical timeline of the steps with the time each took. Under the step in progress it shows what Claude is running or editing right now. Below that, the last 3 events (notes, step changes, commands, edits), each kept to one short line, with ✘ on a failed command, and a count of files changed and commands run.
- **Bar under the prompt**, just above Claude Code's own hint line: task title, progress bar, %, steps done and elapsed time, with **Open/Close** and **Sessions** buttons. It shows whenever there's a task, and a finished task's bar stays until the next task starts.
- **Status HUD**, under the bar (no status line setup needed):
  - `[Opus 5.5 ◑ high] │ my-app git:(main*) │ <session name> │ ⏱️  48m │ Cost $16.68`: model and effort, folder (plus folders added with `/add-dir`), git branch with `*` when there are changes, the session's name, time and cost.
  - `Context ████░░░░░░ 42% │ Usage ░░░░░░░░░░ 2% (resets in 4h 51m) | Weekly ██░░░░░░░░ 23% (resets in 6d 6h)`: context used (yellow from 70%, red from 85%, with the token count shown from 85%), and your plan's 5-hour and weekly limits with their reset times (a spend limit too, on a gateway). At a limit it reads `⚠ Limit reached`.
  - Running subagents (`◐ Explore [haiku-4.5]: Find the auth routes (12s)`) and the todo in progress (`▸ Fix the table (1/3)`) when there are any.
- **Mission control**: the **Sessions** button (or `/sessions`) opens a panel listing every open Claude Code session on your computer: project, current task, progress, the step it's on, and whether it's working, waiting for you, done or idle.
- **Step tabs**: click a step to read its summary, timing and notes in a new tab.
- **Session tabs**: click a session in Mission control to watch it live in a new tab and send it a message.
- **Edit the plan**: the ✎ button under the dashboard opens the plan to rename, reorder, add, remove or skip steps; Claude follows it from its next step.
- **Reply to selection**: select text in the conversation to quote it into your prompt.
- **Opens by itself** when Claude starts a task with 3 or more steps, if the terminal is wide enough (about 144 columns); otherwise use the button or `/progress`.

## Commands

| Command | What it does |
| --- | --- |
| `/progress` | Opens or closes the dashboard, even while Claude is working |
| `/sessions` | Opens or closes Mission control |
| `/quote` | Quotes the text selected in the conversation into your prompt |

## Step tabs

Click a step in the dashboard and it opens in a new tab beside the dashboard. Steps with a summary or notes show a `✎`.

```
Step 1 of 3: Build
✔ done · 4m 12s · 10:32 → 10:36 · effort 2/5

Summary
Built the feature and kept the old route so existing links still work.

Timeline
10:32  Start Step started
10:35  Note  Chose the small refactor because the types were already there
10:36  Done  Step finished
```

Claude writes the summary when it marks a step done, and each note is saved with its time on the step in progress. A step keeps its latest 20 notes. Starting a new task closes the tabs of the old task's steps.

## Editing the plan

While a task runs, the dashboard has a **✎ Edit plan** button in its bottom-right corner (or press `e`). It opens the
plan in a tab as one field, one step a line, its status in brackets:

```
[x] Build
[>] Test
[ ] Write the docs
[-] Benchmarks
```

Rename, reorder, add or delete lines, or change a bracket (`[x]` done, `[>]` in progress, `[ ]` to do, `[-]` skip),
then press Enter. The board shows the new plan at once; a step whose title is unchanged keeps its times, notes and
summary. Claude gets the new plan and what changed: while it works, with the result of its next tool call, so it
changes course without being stopped; when it's idle, as your prompt.

## Session tabs

Click a session in Mission control and its live dashboard opens in a new tab, with its own clickable steps. Clicking your own session opens your normal dashboard. If a session closes, its tab says so and can be closed.

Each session tab has a message box: type and press Enter, and it shows `Sent at…` or the reason the message wasn't sent.

- **Claude weighs your message.** It reaches the other session as coming from another session, starting with a line that says you typed it in Mission control. Claude there may treat it as information rather than simply obey it.
- **It may not arrive straight away.** A session that is busy gets it when it can, and Claude Code's `crossSessionInbound` setting can hold or refuse messages from other sessions.
- **Both sessions need this version** for steps to show. A session on an older version shows a hint to restart it.

## Reply to selection

Select text in the conversation with the mouse and a **Reply to selection** button appears above the prompt, showing the first line of what you selected. Press it, or run `/quote`, and the text lands in your prompt as a `> quote`, ready to reply under. Press **Clear selection** to hide the button until you select something else.

The button sits above the prompt, not next to the selected text, because plugins can't draw at the selection. It can take up to a second to appear, since the plugin checks for a selection once a second. It needs Claude Code's fullscreen mode (`"tui": "fullscreen"` in settings). On other surfaces, use `/quote` where the selection is available.

## Using the keyboard

Press `ctrl+x tab` to move into the panel, `Tab` to move between steps or sessions, `Enter` to open one, and `Esc` to go back to the prompt.

## How the % works

The plugin gives Claude a `progress` tool and tells it to use it. Before any task with 3 or more steps, Claude posts a plan: a title and steps, each with an effort weight of 1–5. It marks each step started and done as it goes, and the next step starts by itself. The % is the share of weighted steps that are done, and a step only counts once it is actually finished, so the bar never runs ahead of the work. The ETA comes from how fast steps have been finishing so far.

If Claude goes 5 minutes without updating the board during a task, it gets a reminder to update it (at most once every 5 minutes). Quick questions and single-step tasks don't use the board.

## Your data

Everything stays on your computer. So that Mission control and session tabs can show them, each session saves its task, steps, notes and summaries, and its last 3 events, to the plugin's own store. Those events can include a shortened copy of a command Claude ran (up to 160 characters). An entry is removed when its session ends, or after 24 hours if the session stopped without ending cleanly. Messages you send go through Claude Code's own messaging between sessions.

## Install

### Install with an agent

Paste this into Claude Code and it does the install for you. You only step in to answer its question and reload at the end.

```text
Install the Progress Board plugin for me from https://github.com/subh05sus/claude-progress-board. Read its README first.

1. Check that `claude --version` works. If it doesn't, tell me how to get Claude Code and stop.
2. Run `claude plugin list`. If progress-board is already installed, run `claude plugin update` on it instead of
   installing it again. Otherwise run:
   claude plugin install progress-board --marketplace subh05sus/claude-progress-board --scope user
3. Run `claude plugin list` again and confirm that progress-board is enabled.
4. Ask me whether I want Reply to selection, which needs Claude Code's fullscreen mode. Only if I say yes, set
   "tui": "fullscreen" in ~/.claude/settings.json and leave everything else in that file as it is.
5. Finish by telling me to run /reload-plugins, then what to try: /progress opens the dashboard, /sessions opens
   Mission control, and the bar appears under the prompt on any task with 3 or more steps.
```

### Install by hand

At the prompt of a Claude Code terminal session:

```
/plugin install progress-board --marketplace subh05sus/claude-progress-board
```

Answer `y` to add the marketplace, then press Enter to install for your user (all your sessions).

From a shell instead:

```
claude plugin install progress-board --marketplace subh05sus/claude-progress-board
```

In the Claude desktop app, where `/plugin` doesn't run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `subh05sus/claude-progress-board`, then **Add plugin**.

Sessions that were already open pick it up after `/reload-plugins` or a restart.

## Requirements

A recent version of Claude Code that supports plugins with function hooks (the plugin API is early access and may change between releases). Developed against Claude Code 2.1.318.

Reply to selection also needs fullscreen mode. The panel docks beside the conversation in fullscreen from 110 columns wide, and sits above the prompt otherwise.

## Turn it off

Run `/plugin` and disable `progress-board`, or remove it:

```
claude plugin uninstall progress-board
```

## License

[MIT](LICENSE) © 2026 Subhadip Saha
