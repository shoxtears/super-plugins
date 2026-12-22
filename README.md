# super-plugins

A shared marketplace of Claude Code mods. Add yours under `plugins/<name>/` and list it in `.claude-plugin/marketplace.json`.

## Mods

| Mod | What it does |
| --- | --- |
| `aurora-fjord` | Theme for the desktop and mobile apps: a clear night sky with soft, slowly drifting aurora blobs behind frosted panels, a pastel dawn in light mode. `/aurora [auto\|night\|dawn] [calm\|normal\|vivid\|still] [glass 0-100] [reset]` tunes it. |
| `aurora-pulse` | Splits a long prompt into requests, tracks each one, and sends Claude back once for any it left without a word. Every compaction, `/compact`, the button or automatic, carries the open requests, decisions, failed attempts and your messages word for word. A Compact button appears from 150k tokens. The row above the prompt shows 5h and 7d limits with a forecast, context, cache and cost. `/pulse [stats\|requests\|compact [what to keep]]`. |

### aurora-pulse: what it sends and keeps

- A prompt of 100 characters, three sentences or a list, and any prompt written while a request is open, is read by Haiku on your own Claude account. This counts toward your usage.
- Your messages and the request list are kept with the session and go away with `/clear`. Compaction sizes, context growth and past forecasts are kept across sessions, on your computer.
- A journal of what the mod did (sizes, counts, timings, forecasts, errors) is written on your computer, a file each time a session starts, for 180 days. It holds no text of your messages; an error may name a file. `/pulse stats` shows where it is.
- When compacting, it reads the session's own file to bring back your earlier messages.
- Background programs (`claude -p`, the SDK) keep no request list. `AURORA_CONTRACT=0` turns the list off, `AURORA_CONTRACT=1` turns it on everywhere.

## Install

At the prompt of a terminal session:

```
/plugin install aurora-fjord --marketplace shoxtears/super-plugins
/plugin install aurora-pulse --marketplace shoxtears/super-plugins
```

From a shell:

```bash
claude plugin install aurora-fjord --marketplace shoxtears/super-plugins
claude plugin install aurora-pulse --marketplace shoxtears/super-plugins
```

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `shoxtears/super-plugins`, then Add plugin.

Answer `y` to add the marketplace, then pick the user scope. This repository is private: installing needs read access on GitHub and a git credential for github.com on your machine (an SSH key, or `gh auth login` then `gh auth setup-git`).

## Adding a mod

1. Put it in `plugins/<mod-name>/` (with `.claude-plugin/plugin.json` and `hooks/hooks.json`).
2. Add an entry to `.claude-plugin/marketplace.json`.
3. Run `claude plugin validate plugins/<mod-name>` and open a PR.
