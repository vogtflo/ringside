# ringside

Watch your Claude Code subagents work, side by side with the main chat.

ringside is a mod for Claude Code. When Claude starts a subagent, a pane opens beside the chat with one live tile for each agent: its name, run time, tool calls and latest text. The main chat stays where it is.

![Four ringside agent windows](assets/screenshot.png)

## Install

In Claude Code:

```
/plugin install ringside --marketplace vogtflo/ringside
```

Or run it from a clone, without installing:

```
claude --plugin-dir /path/to/ringside
```

## Use

The pane opens by itself with the first subagent. Tiles get smaller as more agents start. When they do not all fit at a readable size, they are split into pages.

| Command | Effect |
| --- | --- |
| `/ringside` | Show the pane and give it the keyboard |
| `/ringside next`, `/ringside prev` | Cycle through the pages |
| `/ringside clear` | Remove finished agents |
| `/ringside close` | Close the pane |

With the keyboard in the pane: `n` next page, `p` previous page, `c` clear, `Esc` back to the prompt. Mouse clicks work too.

## Write to a subagent

Each tile has a text field. Click it, or run `/ringside` and press `Tab` until the cursor is in it. Type and press `Enter`.

- A running agent reads the message at its next step.
- A finished agent wakes up and answers.
- The agent sees it as a message from its coordinator (the main chat), not as a prompt from you.
- The main chat gets a short note with your message, so that it knows why the agent did something extra.
- While the cursor is in a field, `n`, `p` and `c` type letters. Press `Esc` first to use them as keys.
- A window with a half-typed message stays where it is until you send it or turn the page.

`●` running, `✓` done, `✗` failed or stopped.

A finished tile keeps its place until a running agent needs it. A pane you close stays closed until your next prompt.

## Requirements and limits

- Claude Code with mods (hooks modules). Tested on 2.1.358 on Linux.
- The side-by-side view needs the full-screen layout (`/tui fullscreen`). Without it, or in a narrow terminal, the pane sits above the prompt with one line for each agent.
- Claude Code gives a side pane at most 45% of the terminal width.
- It opens a pane by itself only from 144 columns (110 after you have run `/ringside`, until you close the pane by hand). Below that, a status line tells you to run `/ringside`.
- The one-line view has no text fields.
- Teammates and workflow agents are not tested.

## Develop

```
claude plugin validate .
claude plugin test .
```

## License

MIT
