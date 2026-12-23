# Architecture decisions

Each file records one decision: the context, what we chose, and what follows from it. A later ADR can supersede an earlier one; mark the old one `Superseded by NNNN` rather than editing history.

The screen specs live on the design canvas ([source](https://claude.ai/artifact/8c7QCT22YmUoADtsrzU6i7)) and are copied into [`docs/design/handover.md`](../design/handover.md). Where an ADR and the handover disagree, the ADR wins.

| # | Decision | Status |
|---|----------|--------|
| [0001](0001-product-scope-v1.md) | Product scope for v1 | Accepted |
| [0002](0002-typescript-ink-on-bun.md) | TypeScript + Ink on Bun, shipped as a compiled binary | Accepted |
| [0003](0003-hybrid-rendering.md) | Hybrid rendering: cell canvas for the map, Ink for panels | Accepted |
| [0004](0004-sessions-in-tmux-panes.md) | Claude Code sessions run in tmux panes | Amended by 0051, 0053 |
| [0005](0005-daemon-and-json-rpc.md) | Background daemon, JSON-RPC over a unix socket, scoped per repo | Amended by 0043, 0045 |
| [0006](0006-status-from-hooks.md) | Session status from Claude Code hooks, plus an exit report | Amended by 0044, 0060 |
| [0007](0007-master-roles-and-models.md) | Master = Opus stream + Haiku/Sonnet one-shot workers via the claude CLI | Amended by 0046, 0047 |
| [0008](0008-master-proposes-via-mcp.md) | Master only proposes; MCP tools for the Opus chat only | Amended by 0046, 0060, 0073 |
| [0009](0009-storage-interface-sqlite.md) | SQLite behind a swappable storage interface | Accepted |
| [0010](0010-worktrees-beside-repo.md) | New worktrees live beside the repo | Amended by 0058, 0073 |
| [0011](0011-pr-status-via-gh.md) | PR status via `gh`, refreshed on events | Amended by 0043, 0055, 0061, 0071 |
| [0012](0012-ux-decisions.md) | UX decisions not covered by the canvas | Amended by 0058, 0071 |
| [0013](0013-testing-strategy.md) | Testing strategy | Accepted |
| [0014](0014-distribution-and-release.md) | Distribution, release, licence, telemetry | Amended by 0068 |
| [0015](0015-workflow-and-milestones.md) | Workflow and milestones | Accepted |
| [0016](0016-importing-running-sessions.md) | Importing Claude sessions already running in tmux | Amended by 0064 |
| [0017](0017-topics-zoom-shows-every-topic.md) | The topics zoom shows every topic; "topic" replaces "category" | Accepted |
| [0018](0018-map-zoom-and-navigation.md) | Map zoom layout; `z` `Z` `Esc` `c` `/` `r` | Accepted |
| [0019](0019-topic-focus-shelves-and-topic-cap.md) | WASD between topics on the map; `z` out, `Z` in; shelves in the topics zoom; at most 10 topics; roomier master and cards | Amended by 0047 |
| [0020](0020-usage-bar.md) | Usage bar in the header: session and weekly plan limits from the status line, average wait on you | Accepted |
| [0021](0021-z-into-session-counts-in-header.md) | `Z` on a card attaches; session counts in the header, no SESSIONS section; roomier topics zoom | Accepted |
| [0022](0022-pinned-sessions.md) | `p` pins a session for reuse: a `pinned` topic, never done or cleaned up, resumed on attach | Amended by 0044, 0064, 0070 |
| [0023](0023-slack-for-the-master.md) | Slack for the master: threads and mentions waiting on you, per repo, read through Slack's MCP server; `[` `]` cycle them | Amended by 0031, 0065 |
| [0024](0024-slack-reply-suggestions.md) | Slack suggestions: a reply from sessions, PRs and reviews, or ask a session first; `y` posts it in the thread | Amended by 0050 |
| [0025](0025-install-script-and-homebrew.md) | Installer and Homebrew formula install tmux, git, gh and Claude Code too; release-please and the release workflow | Amended by 0056, 0069 |
| [0026](0026-arrows-between-nodes-enter-into-ctrl-m-master.md) | Arrow keys between nodes, Enter into a node and `w` `s` inside it, Esc out; `Ctrl+m` focuses the master from every view | Amended by 0051, 0053 |
| [0027](0027-master-centred-in-topics-zoom.md) | The master sits in the centre of the topics zoom, topics on both sides; docks left when too narrow | Amended by 0059 |
| [0028](0028-enter-attaches-enter-into-master-only.md) | Enter attaches a card and `i` messages it; only the master is gone into; WASD back beside the arrows; dim card frames; Slack keeps its place; MY PRS off | Accepted |
| [0029](0029-website-on-github-pages.md) | The website: static page on GitHub Pages at getserenity.dev, release version filled in at deploy | Amended by 0068 |
| [0030](0030-master-skill-auto-mode-confirmed-slack.md) | The master's skill, auto mode, and Slack messages sent once confirmed in the chat | Accepted |
| [0031](0031-slack-joins-needs-you.md) | Slack joins NEEDS YOU: only mentions and DMs that need an action, at most three; no SLACK section, `[` `]` back to topics | Amended by 0050, 0071 |
| [0032](0032-master-watches-sessions.md) | The master reads status on demand and watches sessions; hook status is checked against Claude's own | Amended by 0046 |
| [0033](0033-master-starts-sessions-from-a-brief.md) | The master starts sessions from a brief with `create_session` | Accepted |
| [0034](0034-dismiss-slack-items.md) | `x` dismisses a Slack item from NEEDS YOU for good, by message; a newer message in its thread shows again | Amended by 0050, 0057, 0072 |
| [0035](0035-master-sends-replies-the-user-asked-for.md) | The master sends replies the user asked for with `send_reply` | Accepted |
| [0036](0036-master-input-i-and-session-mentions.md) | `i` opens the master chat input and it stays open; `@session` tells the master to act on that session at once | Amended by 0037, 0048, 0067 |
| [0037](0037-mentions-relay-to-the-session.md) | An `@session` message is relayed to the session, questions answered by it; the master never looks into it | Accepted |
| [0038](0038-shift-enter-new-line-in-master-input.md) | Shift+Enter starts a new line in the master input (Alt+Enter, Ctrl+J as fallbacks); Enter sends | Accepted |
| [0039](0039-pulse-on-master-session-messages.md) | A card pulses magenta when the master messages it, the master when the session answers; `RepoState.pings` | Amended by 0042 |
| [0040](0040-master-queue.md) | The master's queue: replies its chat wants to send wait under NEEDS YOU, one line each, Enter shows one in full; Slack drafts stay in NEEDS YOU, marked `slack` | Amended by 0050, 0057 |
| [0041](0041-master-chat-scrolls.md) | The topics zoom's master shows four messages; `PgUp` `PgDn` (`Shift+↑↓`) scroll back and on; leaving resets it | Amended by 0042 |
| [0042](0042-master-shows-three-eased-pulse-text-fields-edit.md) | The master shows three messages, its scroll hints grey; the pulse is one eased swell, not three blinks; text fields edit at a cursor like a terminal line | Accepted |
| [0043](0043-dependency-retries-and-health.md) | gh, git and tmux calls retry with backoff and jitter, transient errors only, never anything unsafe twice; the map reconnects on its own (yellow, red after 15 s); dependencies failing call after call show as header badges | Amended by 0055 |
| [0044](0044-claude-restarts-in-its-pane.md) | Any claude exit serenity did not cause restarts it in the same pane with `--resume`, backing off 1–16 s; a sixth exit in 10 min, or one before it started, leaves the session dead with the reason | Amended by 0070 |
| [0045](0045-daemon-supervisor-crash-reports-recovery.md) | A supervisor restarts the daemon, crashes become deduped GitHub issues, and state survives a restart | Amended by 0070, 0073 |
| [0046](0046-master-survives-crashes-hangs-and-restarts.md) | The master survives crashes, hangs and daemon restarts: an outbox per repo, a 3-minute watchdog (5 until #106), restart with `--resume` and re-send, its state in SQLite, tools that answer within 2 minutes | Accepted, revised 2026-11-05 |
| [0047](0047-finer-topics-moves-wait.md) | Finer topics: named for a feature or area, a new one for clearly distinct work; near-duplicate names join their topic; a topic move waits while the session works or the user types; `set_topic` stays immediate | Amended by 0063 |
| [0048](0048-at-new-starts-sessions-from-a-brief.md) | `@new <brief>` starts sessions at once, the master choosing the split, names and prompts; command words are never session names and lead the `@` list | Amended by 0063 |
| [0049](0049-copy-and-handover-docs.md) | `@copy @session` and `@handover @session`: the session writes a handover doc in its worktree, serenity copies it to its state; `@copy` starts a follow-up session carrying it, `@handover` gives its path, and it can go to Slack as a file once confirmed | Accepted |
| [0050](0050-needs-you-seen-and-explicit-actions.md) | NEEDS YOU: Enter marks an item seen (a Slack item dismissed and opened; a session hidden until it changes, never one waiting on you); ◆ says what `y` does to whom; Slack items you wrote after are read; Slack follow-ups reply, tell a session, or start one | Amended by 0057 |
| [0051](0051-ctrl-g-always-reaches-serenity.md) | Ctrl+g in an agent pane always reaches serenity: Ctrl+G and Ctrl+M (Caps Lock) bound too; the daemon puts back a lost pane marker or binding every 5 s and logs it; detach by pane prefers the live session | Amended by 0053, 0054 |
| [0052](0052-mention-colours.md) | `@` mentions are coloured where they resolve: a live session `blueBright`, `@new` green, `@copy` and `@handover` yellow; unknown `@word`s stay plain; in the input, the `@` list and the user's messages | Amended by 0063, 0067 |
| [0053](0053-ctrl-q-and-ctrl-w.md) | `Ctrl+q` leaves a session for the map and `Ctrl+w` focuses the master, replacing `Ctrl+g` and `Ctrl+m`; plain control bytes, no extended keys needed; serenity's old bindings are removed | Amended by 0054 |
| [0054](0054-agent-pane-test-compares-marker.md) | The agent-pane test in the `Ctrl+q` / `Ctrl+w` bindings compares the marker with empty (tmux reads an id starting with `0` as false); the binding check reads tmux 3.4's folded `C-q`/`C-Q` and keeps trying instead of giving up | Accepted |
| [0055](0055-session-prs-found-kept-and-polled.md) | A session's PR is found under the head it was pushed as (worktree branch, renamed upstream, `owner:branch` for forks, else the known number); no failure blanks a known PR; rate limits back off; pushes and `gh pr` refresh it; open PRs are polled while a map is open; `PR #n` is bright blue | Amended by 0071 |
| [0056](0056-ci-installs-out-of-download-counts.md) | install-smoke installs from a copy of the release taken from the release run's artifacts and checked against the release's digests (`SERENITY_DOWNLOAD_BASE`), so release download counts are people; `scripts/stats/downloads.ts` takes the older CI downloads out | Amended by 0068 |
| [0057](0057-x-only-dismisses-needs-you-items.md) | `x` on any NEEDS YOU item only dismisses it: a session is hidden (a waiting one too, until it asks something new) with its ◆ suggestion declined, the master's permission request hidden but left pending; a card's `x` still cleans up | Amended by 0071 |
| [0058](0058-settings-panel-and-base-branch.md) | A settings panel (`Ctrl+,`, or `,` on the map) saves a few config.json options through the daemon, applied live where it can; new worktrees branch off a per-repo or global base (repo default, the main checkout's branch, or a named one), with a fallback notice and a per-session override in the New session dialog | Accepted |
| [0059](0059-topics-cards-fill-their-lanes.md) | Topic cards stretch to fill their side's lanes: a side holds as many lanes as fit a 36-column card, cards share one width up to 56, one-card bubbles share a shelf; padding tightened, so the master centres from about 164 columns | Accepted |
| [0060](0060-agent-sessions-fan-out.md) | An agent session asks for new sessions with its own `request_sessions` MCP tool: they start at once when the user's latest prompt asked, otherwise as a fanout in NEEDS YOU; children nest under their parent on the map, follow its topic, report their turns to it and cannot fan out themselves | Accepted |
| [0061](0061-master-pr-overview.md) | The master's `pr_overview` tool: every open PR in the repo, sessions or not, grouped into needs you, yours and others, one line each (number, title, author, session, checks, review, why it waits on you); with a number, one PR in depth; one cached `gh pr list`, and it says when gh is not logged in | Amended by 0071 |
| [0062](0062-first-boot-tutorial.md) | The installer opens the docs (not in CI, without a display or with `SERENITY_NO_OPEN=1`); the first map on a machine gets a `learn-serenity` session, run once in the repo itself with the learn-serenity skill (also published as a plugin); `onboarding: false` or `SERENITY_NO_ONBOARDING=1` skips it | Amended by 0065, 0066 |
| [0063](0063-rename-checks-and-at-move.md) | Session names are checked by one rule set in core (pattern, command words, clashes in any case) in the rename dialog and the daemon; a rename keeps the branch and worktree; `@move @session… <topic>` (cyan) has serenity add a note naming the sessions and topic so the master calls `set_topic` at once, creating the topic only under `maxTopics`; `set_topic` now waits while a session works or the user types | Amended by 0067 |
| [0064](0064-import-past-sessions.md) | Past Claude Code sessions from any repo, no tmux needed: `I` lists them from Claude's history (read-only), `serenity import` for the terminal, the master's `import_sessions` by date or folder; they arrive ended and Enter resumes them with `claude --resume`, never while still open elsewhere; an empty first map points at them | Amended by 0066 |
| [0065](0065-setup-logins.md) | GitHub and Slack logins as setup steps (`SETUP_STEPS`): a Setup panel on the first map, before the tutorial, runs `serenity setup github|slack` in a tmux popup (gh's device flow, `claude mcp login`) and shows who is connected; Slack's login turns it on for the repo; the same logins in the settings panel and `serenity doctor`; no tokens handled | Amended by 0066 |
| [0066](0066-welcome-panel-import-step.md) | The Setup panel becomes "Welcome to serenity": an import step for this repo's past sessions first (count and newest three; Enter imports all, `p` picks, hidden when none), then GitHub and Slack, then "You're set" onto the tutorial; one line per step, the same key hints and statuses throughout, docs linked for the rest | Accepted |
| [0067](0067-command-completion.md) | `@copy`, `@handover` and `@move` lead on in the `@` list: a space after the command lists live sessions without another `@`; `@move @a ` then space or Tab writes `to ` and lists the map's topics (bare, sand, labelled "topic"); `@copy @a ` hints for the brief; one state machine in core (`completionAt`); no syntax change | Accepted |
| [0068](0068-release-gated-on-ci.md) | release.yml runs after ci passes on main's head (`workflow_run` + `scripts/release-gate.sh`), so a red main never tags, builds or bumps the tap; ci is dispatched on release-please's PR; publish dispatches install-smoke (mirrored assets) and the website; the website deploys once per reason and retries a busy Pages deploy; a red main opens a `main-red` issue; failing e2e files retry once and are reported as flaky; duplicate ADR numbers fail ci | Accepted |
| [0069](0069-installer-adds-to-path.md) | The install script adds `~/.local/bin` to the login shell's profile (zsh, bash, fish or `~/.profile`) when it isn't on PATH, once, and says so; `SERENITY_NO_MODIFY_PATH=1` opts out | Accepted |
| [0070](0070-restore-sessions-after-a-restart.md) | Sessions lost with the tmux server (a reboot, a shutdown, `tmux kill-server`), told apart from closed panes by the server's recorded pid and start time, come back with `claude --resume` in their folder when their map opens, staggered, idempotent; `restoreSessions` (settings panel) turns it off | Accepted |
| [0071](0071-github-review-requests-in-needs-you.md) | PRs that ask for your review are NEEDS YOU items read from GitHub every minute (who asks, when; `o` opens, `x` dismisses until asked again); no REVIEW section; a Slack message that only asks for a review GitHub already lists in this repo is left out | Accepted |
| [0072](0072-closing-a-slack-item-closes-its-conversation.md) | Closing a Slack item in NEEDS YOU closes its thread, or its whole DM, up to that moment; only a message sent later shows | Accepted |
| [0073](0073-cleanup-removes-the-worktree.md) | Confirming a cleanup removes the worktree folder and git's entry, ignored files and all, and checks it; uncommitted work and unmerged commits are listed and kept unless `d` / `b` choose to delete exactly what was shown; a failed removal shows its reason and path and keeps the session on the map; `serenity clean` lists and removes what ended sessions left; nothing is deleted in the background | Accepted |

## System at a glance

All `claude` processes run on the user's own Claude login (0007).

```
 terminal ── tmux session "serenity-<repo>"
             ├─ pane: serenity TUI (Ink) ─────────┐
             └─ panes: claude (one per session)   │ JSON-RPC over
                  │ hooks: `serenity hook <event>`│ unix socket
                  ▼                               ▼
             ┌──────────────── serenityd (one per machine, state keyed by repo) ───────────────┐
             │ session registry · status reducer · tmux driver · git/worktree driver · gh driver │
             │ storage (interface) ── SQLite                                                    │
             │ MCP server for the chat (suggest / reply / topic / archive / open / watch …)    │
             │ master supervisor                                                                │
             │   ├─ Opus: long-lived `claude -p` stream-json  (chat; uses the MCP tools)       │
             │   ├─ Haiku: one-shot per event → JSON (summary, ask, finished, topic)        │
             │   └─ Sonnet: one-shot per event → JSON (one suggestion)                         │
             └──────────────────────────────────────────────────────────────────────────────────┘
```
