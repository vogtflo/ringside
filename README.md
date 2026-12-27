# ringside

Watch your Claude Code subagents work, beside the main chat.

When Claude starts subagents, ringside opens a pane with one window for each. A window shows what the agent is doing, and its report when it is done. You can also write to an agent from its window.

![The main chat with three agent windows beside it](assets/screenshot.png)

ringside is a mod: a plugin that changes the Claude Code interface.

## Requirements

- Claude Code with mod support. Tested with 2.1.358 on Linux.
- The full-screen layout. Turn it on with `/tui fullscreen`.
- A terminal at least 144 columns wide, so that the pane opens by itself. From 110 columns, run `/ringside` once.

## Install

In Claude Code:

```
/plugin marketplace add vogtflo/ringside
/plugin install ringside@ringside
```

A mod runs with your permissions. ringside itself reads and writes no files, starts no programs and makes no network requests.

## Use

Ask Claude for something that uses subagents. The pane opens by itself.

- **Scroll:** turn the mouse wheel over a window. `↑` and `↓` count the hidden lines.
- **See everything:** click an agent's name to show its transcript in the main view. Click it again to go back.
- **Write:** click the field at the bottom of a window, type and press `Enter`.

While other agents run, a finished agent you have seen shrinks to one line. If the windows do not all fit, all finished agents shrink. What still does not fit goes on more pages.

| Mark | Meaning |
| --- | --- |
| `●` | running |
| `✓` | done |
| `✗` | failed or stopped |
| `▶` | shown in the main view |

| Command | Key in the pane | Effect |
| --- | --- | --- |
| `/ringside` | | Open the pane and move the keyboard to it |
| `/ringside next` | `n` | Next page |
| `/ringside prev` | `p` | Previous page |
| `/ringside clear` | `c` | Remove finished agents |
| `/ringside close` | | Close the pane |
| | `Tab` | Next button or field |
| | `Esc` | Back to the prompt |

In a text field, `n`, `p` and `c` type letters.

When all agents are finished, your next prompt closes the pane. `/ringside` opens it again, and then it stays. A field with unsent text also keeps it open.

A pane you close stays closed. It can open again when Claude starts new agents after your next prompt.

## Writing to an agent

There are two ways:

- **In its window.** The agent gets your text as a message from the main chat. A running agent reads it at its next step, and a finished one wakes up. The main chat gets a note of what you wrote.
- **As yourself.** Click the agent's name and type in the main prompt. If another window holds unsent text, the cursor stays in the pane; press `Esc` first.

Claude Code drops a finished agent's transcript after a while. Then only the first way works.

## Limits

- Without the full-screen layout, or in a narrow terminal, you get one line for each agent above the prompt, without windows or text fields.
- The pane takes at most 45% of the terminal width.
- ringside cannot show that an agent waits for your permission. The question appears in the chat as usual.
- Teammates and workflow agents are not tested.

## Development

Check the plugin with `claude plugin validate .` and run the tests with `claude plugin test .`

## License

MIT
