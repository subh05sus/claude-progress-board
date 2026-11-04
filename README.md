# Progress Board for Claude Code

A live progress dashboard inside the Claude Code terminal. Instead of asking Claude "how far along are you?" again and again, and getting the answer in a different format every time, you watch one panel that always looks the same and updates as Claude works.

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
- **Mission control**: the **Sessions** button (or `/sessions`) opens a panel listing every open Claude Code session on your computer: project, current task, progress, the step it's on, and whether it's working, waiting for you, done or idle. Each session shares its state through the plugin's own store, so nothing leaves your machine.
- **Step details**: click a step in the dashboard and it opens in a new tab: status, timing and effort, Claude's summary of what it did, and a timeline of its notes with times. Steps with details show a `✎`.
- **Session tabs**: click a session in Mission control and its live dashboard opens in a new tab, with its own clickable steps and a box to send that session a message. Your message reaches it as coming from another session, so Claude there may weigh it rather than simply obey it.
- **`/progress`**: opens or closes the dashboard any time, even while Claude is working.
- **Reply to selection**: select text in the conversation with the mouse and a **Reply to selection** button appears above the prompt. Press it, or run `/quote`, and the text lands in your prompt as a `> quote`, ready to reply under. It needs Claude Code's fullscreen mode (`"tui": "fullscreen"` in settings).
- **Opens by itself** when Claude starts a task with 3 or more steps, if the terminal is wide enough (about 144 columns); otherwise use the button or `/progress`.

## How the % works

The plugin gives Claude a `progress` tool and tells it to use it. Before any task with 3 or more steps, Claude posts a plan: a title and steps, each with an effort weight of 1–5. It marks each step started and done as it goes, and the next step starts by itself. The % is the share of weighted steps that are done, and a step only counts once it is actually finished, so the bar never runs ahead of the work. The ETA comes from how fast steps have been finishing so far.

If Claude goes 5 minutes without updating the board during a task, it gets a reminder to update it (at most once every 5 minutes). Quick questions and single-step tasks don't use the board.

## Install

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

Sessions that were already open pick it up after a restart.

## Requirements

A recent version of Claude Code that supports plugins with function hooks (the plugin API is early access and may change between releases).

## Turn it off

Run `/plugin` and disable `progress-board`, or remove it:

```
claude plugin uninstall progress-board
```

## License

[MIT](LICENSE) © 2026 Subhadip Saha
