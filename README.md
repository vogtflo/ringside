# ringside

Watch your Claude Code subagents work, side by side with the main chat.

ringside is a mod for Claude Code. When Claude starts a subagent, a pane opens beside the chat with one window for each agent: its name, run time, tool calls, latest text, and a text field. A finished window shows the agent's report. The main chat stays where it is.

![Ringside agent windows](assets/screenshot.png)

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

The pane opens by itself with the first subagent. Windows share the pane in one column while there is room, then in two.

When they do not all fit, running agents keep their windows and finished ones become one line each. What still does not fit is split into pages.

Turn the mouse wheel over a window to scroll through its text. The arrows beside the run time count the lines above and below. With the cursor in a window's field, the scroll keys move that window.

Click a window's title to see that agent's full transcript in the main view, and click it again to go back. The cursor moves to the main prompt, so you can type at once, and text typed in that agent's window moves with it. The cursor stays in the pane if another window holds typed text, or if you go back to the main view while any window holds text. Claude Code drops a finished agent's transcript after a short time; then write in its window instead.

| Command | Effect |
| --- | --- |
| `/ringside` | Show the pane and give it the keyboard |
| `/ringside next`, `/ringside prev` | Cycle through the pages |
| `/ringside clear` | Remove finished agents |
| `/ringside close` | Close the pane |

With the keyboard in the pane: `n` next page, `p` previous page, `c` clear, `Esc` back to the prompt. Mouse clicks work too.

## Write to a subagent

Each window has a text field. Click it, or run `/ringside` and press `Tab` until the cursor is in it. Type and press `Enter`.

- A running agent reads the message at its next step.
- A finished agent wakes up and answers.
- The agent sees it as a message from its coordinator (the main chat), not as a prompt from you. To write to it as yourself, click the window's title and type in the main prompt.
- The main chat gets a short note with your message, so that it knows why the agent did something extra.
- While the cursor is in a field, `n`, `p` and `c` type letters. Press `Esc` first to use them as keys.
- While the cursor is in a field, the windows do not move. The header counts agents that started since then; press `Esc` to see them. A half-typed message keeps its window after you leave the pane.
- A finished agent shown as one line has no field. Click its title to write to it.

`●` running, `✓` done, `✗` failed or stopped, `▶` shown in the main view. A finished agent's name stays blue until you have looked.

A pane you close stays closed until your next prompt.

ringside cannot mark an agent that waits for your permission: Claude Code does not let a mod watch those questions. The question itself appears in the chat as usual.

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
