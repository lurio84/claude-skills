# Health snapshot for revisar-vault Phase 0b. Read-only.
import glob, json, os, re, subprocess
H = os.path.expanduser("~/.claude")
MEM = f"{H}/projects/C--Users-lucas-SecondBrain/memory"
TR = f"{H}/projects/C--Users-lucas-SecondBrain"
hook = subprocess.run(["powershell", "-ExecutionPolicy", "Bypass", "-File", f"{H}/hooks/session-start.ps1"],
                      capture_output=True, input=json.dumps({"cwd": "C:\\Users\\lucas\\SecondBrain"}), text=True, encoding="utf-8").stdout
# SecondBrain/.claude/CLAUDE.md was merged into SecondBrain/CLAUDE.md on 2026-11-03 (audit F07).
sizes = {p: os.path.getsize(p) for p in [f"{MEM}/MEMORY.md", "C:/Users/lucas/SecondBrain/CLAUDE.md"]}
total = sum(sizes.values()) + len(hook.encode())
mems = sorted(os.path.basename(p) for p in glob.glob(f"{MEM}/*.md") if not os.path.basename(p).startswith("MEMORY"))
hot = sum(1 for l in open(f"{MEM}/MEMORY.md", encoding="utf-8") if l.startswith("- ["))
# Cap (audit F08, 2026-11-03): the index regrew 6.8k -> 9.4k chars in 6 days after a trim.
mem_lines = sum(1 for _ in open(f"{MEM}/MEMORY.md", encoding="utf-8"))
if sizes[f"{MEM}/MEMORY.md"] > 10 * 1024 or mem_lines > 55:
    print(f"WARN MEMORY.md over cap (10 KB / 55 lines): {sizes[f'{MEM}/MEMORY.md']/1024:.1f} KB, {mem_lines} lines; rewrite or archive lines")
read, sessions, dates = set(), 0, []
MEM_NAME = re.compile(r"[\w-]+\.md")   # shell reads (cat, sed, head...) count too: 39 of 53 "never read" ones were (2026-12-24)
for f in glob.glob(f"{TR}/*.jsonl"):
    sessions += 1
    for line in open(f, encoding="utf-8", errors="ignore"):
        try: e = json.loads(line)
        except ValueError: continue
        if e.get("timestamp"): dates.append(e["timestamp"][:10])
        c = (e.get("message") or {}).get("content")
        if e.get("type") == "assistant" and isinstance(c, list):
            for b in c:
                if b.get("type") != "tool_use": continue
                if b.get("name") == "Read":
                    read.add(os.path.basename(b.get("input", {}).get("file_path", "").replace("\\", "/")))
                elif b.get("name") in ("Bash", "PowerShell"):
                    read.update(MEM_NAME.findall(b.get("input", {}).get("command", "")))
unused = [m for m in mems if m not in read]
print(f"window: {min(dates)} -> {max(dates)}, sessions {sessions}")
print(f"always-loaded: {total/1024:.1f} KB (hook {len(hook.encode())/1024:.1f} KB; " + ", ".join(f"{os.path.basename(os.path.dirname(p))}/{os.path.basename(p)} {s/1024:.1f}" for p, s in sizes.items()) + ")")
print(f"memories: {len(mems)}, hot-index lines: {hot}, never opened in window: {len(unused)}")
print("never opened:", " ".join(m[:-3] for m in unused))
# Live notes over 40 KB (threshold is intuition): usually a hub accumulating dated logs that belong in its -Historico note.
V = "C:/Users/lucas/SecondBrain"
big = sorted((os.path.getsize(p), os.path.relpath(p, V)) for p in glob.glob(f"{V}/**/*.md", recursive=True)
             if "_archivo" not in p.replace("\\", "/") and "Historico" not in os.path.basename(p) and os.path.getsize(p) > 40_000)
print("live notes > 40 KB:", ", ".join(f"{n} {s/1024:.0f} KB" for s, n in reversed(big)) or "none")
