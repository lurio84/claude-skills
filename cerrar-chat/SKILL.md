---
name: cerrar-chat
description: Session closing ritual — persist to vault and memory, check wikilinks, sync the setup repos. Use only when Lucas asks to close the chat ("/cerrar-chat", "cierra el chat", "cerramos"), never on your own initiative.
---

# Cerrar Chat

Session closing ritual. Runs when Lucas asks for it, typed as `/cerrar-chat` or in prose ("cierra el chat", "y cerramos"). Never start it on your own, not even at a clean breakpoint. `disable-model-invocation` was removed 2026-11-30 (Lucas, after the 2026-11-30 audit: 27 prose requests vs 28 slash in 4 days, and the flag made Claude refuse or redo the steps by hand).

This skill is the single source for the closing ritual (`CLAUDE.md` § "Session closing" points here). The general vault/memory rules it applies live in `feedback_memoria_vault`.

## Steps

### 1. Session summary
2-4 bullets of what was actually done in this chat.

**Cost scales with what changed** (Lucas, 2026-11-18: «me gusta cerrar de forma consistente», same ritual every close but cheap when little changed; applied 2026-11-25):
- **Minimal close (Lucas, 2026-12-06, setup audit):** a chat with no file changes (Edit/Write or shell) and no decisions: an ack, a question already answered, waiting on a third party, copy-paste of something already prepared; nothing sent outside, no financial verdict. Do one check that nothing is pending to persist, say so in one line, and end. No memory, wikilink or sync passes. The "minimal" criterion lives here, not in the trigger.
- **Otherwise:** run steps 2-6, scoped as each step says.

### 2. Persist to the vault
Does anything deserve to outlive the chat? — decisions taken, commit hashes, findings, a project changing state. Save it directly in the matching note; don't ask unless where it goes is genuinely ambiguous.

Vault rules (`C:\Users\lucas\SecondBrain`):
- Follow the vault/memory persistence and language rules in `CLAUDE.md` (§ "Vault", § "Language & style") and `[[feedback_memoria_vault]]`.
- Don't save what the repo or the vault already records by itself.
- Did a snippet or recipe work against an external site (WhatsApp Web, SharePoint, EV…)? Save it as a file (e.g. in the relevant skill's `scripts/`) and link it from the note; don't leave it only as prose.

### 3. Update memory
Only if an active project changed state or new feedback came up. Edit the existing file in `memory/` (don't duplicate) and adjust its pointer in `MEMORY.md`. If nothing changed at that level, don't touch memory.
- **Replace, don't append.** Rewrite the file's current-state lines. Never add a dated "Update …" section: the session log goes to the vault. Vault hubs work the same way: a hub holds current state, and dated logs go to the topic's `-Historico` note (or a dated `_archivo/` note). Index lines get the same treatment: rewrite the line, don't chain dated clauses onto it. (2026-10-24: a project memory grew from 13 to 39 KB through appended updates.)
- **One home per changing fact.** A fact that changes (a tool's on/off state, a setting, a project's status) lives in one file; other files link to it and never restate it. When it changes, edit only that file and its index line.
- **Hot-index cap (one in, one out).** If a new or longer `MEMORY.md` line would push the index over its cap (stated at the top of `MEMORY.md`; check the file's bytes and line count), first shorten long lines. If it is still over, move one entry to `MEMORY-archivo.md` in this order: (1) paused or finished projects, (2) memories whose domain `CLAUDE.md` or an active project already links, (3) the least-read entry. The cap stays fixed; any change to it is discussed with Lucas.
- A new memory goes to the hot index only if it passes the split rule at the top of `MEMORY.md`. Domain-gated references go to `MEMORY-archivo.md`.

### 4. Wikilink check (notes touched today)
Run `python -I ~/.claude/tools/refcheck.py --vault --changed`. It checks the vault notes uncommitted or committed today for broken wikilinks and broken YAML frontmatter (memory links, path links, attachments and code are already handled). Fix what it reports. If you edited a note this session that it didn't list, check that one too.

Then one judgment pass on those notes only: if a note literally mentions the exact title of another existing vault note, wrap it in `[[]]` (body only, never frontmatter or code blocks). Nothing to fix → one line, move on.

### 4b. Re-read pass
Do this pass yourself.
- **Fresh review, only when it applies:** the session shipped code that Lucas cannot judge by using it and that is costly if it fails (calculations, money, network, saved data; Lucas, 2026-12-28; a repo whose `CLAUDE.md` sets its own review rule follows that one), a deploy, a publish, text sent to an external system (form, email, platform post), a financial action or verdict, and nothing has reviewed it yet. In that case have the diff, the verdict or the sent text reviewed first, per [[feedback_autonomia_advisor]] (ask Lucas the family), and triage its findings. Otherwise no subagent.
- **Re-read scope:** only the files that hold rules or state, i.e. memory files, `MEMORY.md`, hubs and state sections, skills, `CLAUDE.md`/`AGENTS.md`, hooks and settings. Take them from your own Edit/Write calls and shell edits this session, not only from `git status`, because a sync earlier in the session already committed some of them. Add the hub of every topic whose state changed this session, even if you didn't edit that hub. Plain content notes (study material, research write-ups) skip the state-section check, but the **Claims** bullet below still applies to them.
- Re-read the files from disk; don't rely on what you remember writing.
- **State sections.** Read each hub's "Estado" or current-state section and each edited memory's state lines. Every line must be true *now*, and its date or "as of" header must be updated. If a memory and its hub both state the same thing, the hub is the source: cut the memory line down to a pointer.
- **Temporary source files.** Grep those notes for `Downloads`, `AppData\Local\Temp` and `scratchpad`. If a note cites a file there as a source, copy it to a permanent place (the subject's OneDrive folder or the vault) and repoint the note.
- **Claims written this session**, in files or in text sent to external systems. Each claim needs the source it was read from. If you saw it only in a search-result summary or recalled it from memory, mark it as unconfirmed.

Why this step exists: stale hub/memory state was the most common close miss in the 2026-10 transcript sweep (unmeasured since).

### 5. Continuation prompt (CONDITIONAL)
Offer it **only** if non-trivial work was left mid-flight — complex mental state (half-done debugging, decision in progress, long reasoning thread) that would be lost in a clean chat. If everything is closed and already in memory/vault, **don't** offer a prompt: it's noise.

### 6. Commit + push (manual sync)
As the final step, persist to remote by running the sync script (no hook does this automatically):

```powershell
powershell -ExecutionPolicy Bypass -File C:/Users/lucas/.claude/hooks/sync.ps1 -Label "<chat topic>" -Paths "<abs path>;<abs path>"
```

`-Label`: 2-5 words naming this chat's topic (no quotes inside). `-Paths`: absolute Windows paths of every file this chat created or edited, from your own Edit/Write calls and shell edits (vault notes, memory files, skills, hooks), `;`-separated. Files already committed or unchanged are skipped. The script commits them first as `[label]`, then everything else (other open chats) as `[other chats]`, so the history shows which chat did what. Exception: `claude-skills` is public, so there only the `-Paths` files are committed (Lucas, 2026-12-24).

Show the result per repo. `LEFT UNCOMMITTED` lists files of the public repo that no `-Paths` entry named: if this chat edited one, run the script again with it; otherwise tell Lucas in one line, it belongs to another chat. `ONLY ON THIS PC` lists other repos with no remote or with old unpushed commits, and uncommitted thesis files: tell Lucas in one line, don't commit or push them. If any repo reports `PUSH FAILED` or `sin pushear`, tell Lucas (probably `gh` not logged in as `lurio84`). `COMMIT FAILED` usually means another chat was closing at the same time (`index.lock`): wait a few seconds and run the script again. Don't close declaring success if any repo didn't reach `pushed` / `up to date`.

## Limits (what this skill doesn't do)
- Don't chain `/revisar-vault`: it's the heavy whole-vault review, costs far more than a close, and Lucas runs it on his own schedule.
- Don't move, rename, archive or merge notes: that breaks wikilinks across the vault and is a structural call Lucas makes. Don't create wikilinks to notes that don't exist: they read as real links and rot into broken ones.
- The step-6 sync is the only commit this skill makes. Code repos are committed and pushed when their work ends, with tests passed and a clean tree, never forced (`feedback_workflow_secondbrain`; a repo's own rule wins), not as part of the close. If this chat left finished code unpushed, tell Lucas.
