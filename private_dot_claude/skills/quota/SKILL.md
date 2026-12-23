---
name: quota
description: Read how much of the Claude, Codex, Google (Antigravity, `agy`) and Grok subscription allowances is used and when each resets. Use before handing work to another provider, before a long or parallel run, or when asked about usage, limits, quota or resets.
---

# Subscription usage across Claude, Codex, Google and Grok

Run all four; none starts a model request. The three `*-usage` scripts print JSON with a `windows` list of `usedPercent` and `resetsAt` (UTC); `agy` has its own shape, described below.

```bash
claude-usage --json < /dev/null
codex-usage --json < /dev/null
agy usage --json < /dev/null
grok-usage --json < /dev/null
```

Report each provider as percent used, the window it covers, and the reset in local time. The scripts read undocumented interfaces that can change with any CLI release, so a command that exits non-zero is a finding to report with its message, not a reason to guess a number.

## Claude

`claude-usage` asks the endpoint behind Claude Code's own `/usage`, using the login Claude Code keeps in the Keychain. `window` is `weekly_all` for the whole plan and `weekly_scoped` for one model, named in `model`. A window the endpoint leaves out was not reported; do not report it as zero.

When `source` is `snapshot`, the login had expired or was refused and the numbers come from the last status-line update: say so, give `snapshotAgeMinutes`, and give `fallbackReason`. Never refresh the login from a script or by hand: a refresh rotates the token and can sign Claude Code out. Any normal Claude Code request renews it.

## Codex

`codex-usage` asks Codex's own app-server, which handles the login. `durationMinutes` 300 is the 5-hour window and 10080 the weekly one; report both. `limitResetsAvailable` counts free full resets of the limit: mention them when a window is above 80%. `creditBalance` is prepaid credit: a run does not stop when a window reaches 100%, it carries on and spends this. Compare the balance before and after a long run, and stop the run before either window reaches 100%.

## Google

`agy usage` is the Antigravity CLI's own command. The numbers are in `command.data.groups[].buckets[]`: `remaining_fraction` is what is left, so percent used is `(1 - remaining_fraction) * 100`. `window` is `weekly` or `5h`, and `reset_time` is UTC, missing on an untouched bucket. The `Gemini Models` group is Google's allowance; `Claude and GPT models` is a separate allowance inside Antigravity, not the Claude or Codex plan. On a login error, ask Jason to run `agy login`.

## Grok

`grok-usage` asks Grok's own agent for billing over its stdio protocol; it creates no session. If it reports that the Grok Build version no longer answers `_x.ai/billing`, or a login error, ask Jason to run `/usage` inside an interactive `grok` session and paste the result.

## Using the numbers

- Compare percent used with how much of the window has passed, not with zero: 33% used halfway through the week is spare capacity.
- A provider above 80% of a window with more than a day to its reset is short: move work that can wait to another provider.
- A provider under 50% with a reset inside a day has allowance that will expire unused: prefer it for delegated reviews and bounded tasks.
- Agent teams and parallel subagents spend the Claude weekly window several times faster than one session; check before starting them.
