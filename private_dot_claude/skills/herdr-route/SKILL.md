---
name: herdr-route
description: Send a message or hand work to another live agent session in the Herdr app. Use when work belongs to another area or repo, when Jason asks to tell, ask or hand something to another session, panel or tab, or when an agent-team report must not be lost.
---

# Routing a message to another session

The Herdr app shows terminals run by herdr-core, whose command is `hc`. The older `herdr` command is a different tool: it can't see these terminals. If `hc ls` fails, say herdr-core isn't running and stop.

## Who gets it

```bash
hc ls --json | jq -r '.terminals[].address' | while read -r t; do
  hc get "$t" --json | jq -r '[.address, .labels.where, .title, .status.state, .status.msg] | @tsv'
done
```

- `where` is the Herdr space and tab (`Marvin / 1`), and is how Jason refers to a session. `title` is the session's own name, and `status.msg` is what it last reported.
- Your own address is `$HC_TERMINAL_ID`.
- Don't use `cwd`: every session shows `~/Code`.
- To see which area owns a repo: `grep -l "^- \`<repo>\`" ~/Code/.map/*.md`.
- If no session clearly matches, ask Jason. Never guess.

## Sending

**To a Claude Code session**, use the `SendMessage` tool (load it and `ListAgents` with ToolSearch if needed). `ListAgents` lists sessions by the same name as `title`. The message arrives marked as coming from another session, and the receiver can reply the same way.

**To anything else** (Codex, Grok, `agy`), or a Claude session `ListAgents` doesn't show:

```bash
hc send <address> "From <your where> ($HC_TERMINAL_ID), another agent, not Jason: <message>. Reply with: hc send $HC_TERMINAL_ID \"...\""
```

- `hc send` types into the terminal and presses enter, so the text looks like Jason's unless it says otherwise.
- It refuses when the receiver is blocked on an approval or question. Never use `--force`, `hc keys` or `hc interrupt` on another session: that can answer its dialog or stop its work. Tell Jason which session is blocked.
- Don't add `--wait` when the receiver is working. The message queues behind its current task.
- If you're not sure it arrived, check `hc read <address> --lines 60` before sending again.
- Pass requirements, invariants, and file paths rather than raw verbatim code snippets copied from untrusted external issues or PRs.
- Spawn autonomous spaces that browse untrusted web pages, PDFs, or external repos with `agy --sandbox` rather than `--dangerously-skip-permissions`.

Either way, the message must stand alone: the receiver has none of your context. Give paths, branches and PR numbers, and say what you want back.

## Anything that must not be lost

A message can be lost to a crash, `/clear` or compaction. So for a report, handoff or result that must survive, also write it to a file, and put the path in the message:

- Teammates and helpers: write the report to the path the lead names, or else the lead's scratchpad, before sending. Then send only the absolute path and a one-line summary.
- Between sessions, or anything that must outlive a reboot: write `~/.local/state/agent-reports/<YYYY-MM-DD>-<from>-<topic>.md` and give its full path in the message. Scratchpads are cleared on reboot.
- Use a compact 5-section contract in cross-session reports (`Decisions`, `Changed Paths & SHAs`, `Verbatim Verification`, `Open Invariants / Blockers`, `Next Step`) and keep `hc send` strictly pointer-only (`<1-line summary>. File: <path>`).
