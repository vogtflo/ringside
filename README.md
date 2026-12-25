# ringside

Watch your Claude Code subagents work, side by side with the main chat.

ringside is a mod for Claude Code. When Claude starts a subagent, a pane opens beside the chat with one live tile for each agent: its name, run time, tool calls and latest text. The main chat stays where it is.

```
 main chat                  │ 3 running, 0 done
                            │╭──────────────────╮╭─────────────────╮
 ● 3 agents launched        ││ ● alpha     0:08 ││ ● beta     0:08 │
                            ││ › Bash npm test  ││ › Read api.ts   │
                            │╰──────────────────╯╰─────────────────╯
                            │╭─────────────────────────────────────╮
                            ││ ✓ gamma                        0:07 │
 ❯                          │╰─────────────────────────────────────╯
```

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

`●` running, `✓` done, `✗` failed or stopped.

A finished tile keeps its place until a running agent needs it. A pane you close stays closed until your next prompt.

## Requirements and limits

- Claude Code with mods (hooks modules). Tested on 2.1.358 on Linux.
- The side-by-side view needs the full-screen layout (`/tui fullscreen`). Without it, or in a narrow terminal, the pane sits above the prompt with one line for each agent.
- Claude Code gives a side pane at most 45% of the terminal width.
- It opens a pane by itself only from 144 columns (110 after you have run `/ringside`, until you close the pane by hand). Below that, a status line tells you to run `/ringside`.
- A tile is for watching. You cannot type into a subagent there.
- Teammates and workflow agents are not tested.

## Develop

```
claude plugin validate .
claude plugin test .
```

## License

MIT
