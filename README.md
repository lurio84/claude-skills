# claude-skills

Personal skills for Claude Code: repeatable procedures Claude runs when I invoke them with `/<name>`.

## Current skills

| Skill | What it does |
|---|---|
| [`agy-live`](./agy-live/) | Claude Code mod (plugin folder, no SKILL.md): while Claude delegates to Antigravity CLI through `delegar`, a Claude-style status line above the prompt (verb, elapsed time, generated tokens, current tool/file) and an `/agy` pane with the full log of the last run. |
| [`cerrar-chat`](./cerrar-chat/SKILL.md) | Session closing ritual: reviews what was done, saves what deserves it to the vault, updates memory, offers a continuation prompt if work was left mid-flight. |
| [`delegar`](./delegar/SKILL.md) | Delegate almost any whole or partial task (read, `write` worktrees, `vault`) to Antigravity CLI (`agy`) to share load off Claude's quota. Needs private launcher/MCP scripts (`~/.claude/tools/agy_run.py`, `agy_mcp.py`) that are not in this repo. |
| [`grill-me`](./grill-me/SKILL.md) | Intensive interview about a plan or design: a few questions per round down the decision tree, each with a recommendation. |
| [`revisar-uni`](./revisar-uni/SKILL.md) | On-demand sync of the current university term against the course platform (Blackboard) and course wiki; updates the vault calendar and hubs. |
| [`revisar-vault`](./revisar-vault/SKILL.md) | Periodic review of the Obsidian vault: closes open threads from earlier audits, processes the Inbox. Output goes to `Yo/Revision-Vault.md` (a living note, not a new dated one). |
| [`task-progress`](./task-progress/) | Claude Code mod (plugin folder, no SKILL.md): hidden until `/task-progress`, which shows or hides one row above the prompt for each background Bash/PowerShell task: description, time and the last useful line of its log (also when the command writes to a file of its own, `> build.log`). A bar only when there is real progress (`PROGRESS n/m` lines, tqdm, pytest, ninja, yt-dlp) or a past run of the same command to estimate from (`~NN%`). Plus a `/logs` pane with the live log and a toast when it ends (only while the rows are shown). |

Not versioned here (local only):
- Third-party skills (today only `jlhomelab`, from the co-admin of the server it describes) stay out because `.gitignore` is an allowlist (only the skills listed there are published); get them again from their source on a new machine.
- Private skills (`pendiente`, `poe2`, `tfg`) are directory junctions into my private vault; see `claude-config`'s README for the restore command.
- `synced/` holds the claude.ai skills Claude Code syncs automatically. They are Anthropic's (all rights reserved), so `.gitignore` keeps them out.

## Using it on another machine

```bash
git clone https://github.com/lurio84/claude-skills.git ~/.claude/skills
```

On Windows:
```powershell
git clone https://github.com/lurio84/claude-skills.git $env:USERPROFILE\.claude\skills
```

Restart Claude Code and the skills show up as slash commands.

## Adding a new skill

1. Create a `<skill-name>/` folder in this repo.
2. Inside it, a `SKILL.md` with frontmatter:
   ```markdown
   ---
   name: skill-name
   description: "One clear line; Claude uses it to decide when to invoke the skill."
   ---

   # Procedure...
   ```
   Always quote the `description` (`"..."` or `'...'`). If it contains `:` followed by a space, inner quotes, or a leading `~`, unquoted frontmatter doesn't parse on GitHub.
3. `git add . && git commit -m "feat: skill <name>" && git push`.
4. On each machine: `git pull` in `~/.claude/skills/` and restart Claude Code.

## Philosophy

- **Skill ≠ memory.** Memory holds facts about me Claude should always remember. A skill is a procedure that runs when I invoke it.
- **A skill pays off when** the procedure has non-obvious steps, I repeat it, and it has typical failure modes worth guarding against.
- **It doesn't pay off when** it's a one-off order, something I do once a year, or a vault note already covers it.

## Related

- [Obsidian vault](https://github.com/lurio84/SecondBrain) (private): the "why" behind many of these skills.
