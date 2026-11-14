# super-plugins

A shared marketplace of Claude Code mods. Add yours under `plugins/<name>/` and list it in `.claude-plugin/marketplace.json`.

## Mods

| Mod | What it does |
| --- | --- |
| `aurora-fjord` | Theme for the desktop and mobile apps: a clear night sky with soft, slowly drifting aurora blobs behind frosted panels, a pastel dawn in light mode. `/aurora [auto\|night\|dawn] [calm\|normal\|vivid\|still] [glass 0-100] [reset]` tunes it. |
| `aurora-pulse` | One clean row above the prompt: 5h and 7d limits (used, elapsed tick, forecast at reset), context, prompt-cache warmth and hit rate, cost and burn rate, plus a live "what Claude is doing" line while a turn runs. `/pulse [stats\|compact [what to keep]]` — stats, or a focused compaction. Also advises when compacting pays off (cold cache, a limit running dry, context near auto-compact). |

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
