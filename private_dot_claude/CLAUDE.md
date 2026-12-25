@~/.codex/AGENTS.md

# Claude Code only
- Helpers are agent-team teammates: give each a `name`. Use the `researcher`, `implementer` and `reviewer` agent types, which carry their own model and effort; pass `model: opus` to `implementer` when the build is hard or unclear. On any other subagent set `model`, with Haiku for search and reading. The shared rules on splitting up work are the go-ahead that the Agent tool's "when in doubt, don't spawn" asks for.
- Which provider gets the work follows plan size. Verify what comes back before building on it.
  - Claude (largest plan): the default for building and for judgment. Don't set your own cap on Claude use below the shared 80% rule, and don't move a build elsewhere to save Claude allowance while it is under that.
  - Google (`agy -p`): first choice outside Claude for second opinions, research, bulk text generation and large read-only reviews. Not for unsupervised builds: its changes pass public merge-quality checks less often than Opus or Sonnet.
    - Run it in the background with a 30-minute limit: the old 10-minute one cut off 15 runs.
    - It cuts a prompt off at about 192,000 characters without saying so, which voided 3 reviews: give it file paths to read, not pasted text.
    - For a large review or research job that splits into parts, start the prompt with `/swarm`, name one worker per part plus a verifier that tries to disprove each finding, and allow 60 minutes (a 4-worker review took 24 minutes and about 4% of the week's Gemini allowance). The process exits when the coordinator's turn ends, killing its workers, so tell it to stay in the turn with `swarm_wait` until every worker has reported, then finish with one report that says how many did.
  - Codex (small plan): short reviews and stuck investigations (`/codex:rescue`), not large builds. Read the `quota` skill first: past 100% of its 5-hour window it carries on into prepaid credits, which is spending money.
  - Grok (small plan): an occasional extra reviewer, or a bounded task with `/grok-build:delegate`.
- Other providers review through their own harnesses: Codex with `/codex:review` or `/codex:adversarial-review`, Grok with `/grok-build:review` or `/grok-build:critique`, Google (no plugin) with `agy -p "<prompt>" --mode plan --sandbox --print-timeout 30m < /dev/null` from the folder to review, which reads without editing. Treat their findings as comments to verify, not as edits to apply.
- Web search: prefer the Parallel MCP server (`mcp__parallel__*`) over the built-in WebSearch; fall back to WebSearch only if Parallel is down or returns nothing useful.
- When a flow needs commands the auto-mode classifier gates (chezmoi apply, installs, service restarts), name those exact commands in the up-front plan question rather than adding allow rules; naming them lets the classifier decide better.
- A detached job started from a Bash tool call dies with the call on macOS (no setsid): start anything that must outlive it with `start_new_session=True`.
