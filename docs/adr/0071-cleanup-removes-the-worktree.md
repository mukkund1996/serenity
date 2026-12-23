# 0071 · A cleanup really removes the worktree; `serenity clean` clears what is left

**Status:** Accepted · 2026-12-23 · Amends [0008](0008-master-proposes-via-mcp.md), [0010](0010-worktrees-beside-repo.md), [0045](0045-daemon-supervisor-crash-reports-recovery.md)

## Context
Worktrees piled up beside the repo, about 150 MB each. The leftovers on one machine showed why:

- **Any uncommitted or untracked file kept the folder**, and the cleanup still archived the session and logged "cleaned up". Three of five leftovers were this. The confirm said "keep worktree", but not which files, and offered no way to delete them.
- **An archived session can't be cleaned up again.** `x` works on a card, and archived sessions have none. So a worktree kept once, or left by `K` (which keeps it by design), had no way out in serenity. `K` even said "`x` cleans those up".
- **Some were never serenity's.** An agent ran `git worktree add` itself.
- **Failures were easy to miss or hit half way.** The session was archived before the removal, so an error left it off the map with its folder on disk. git drops a worktree's entry even when it can't delete every file, and then refuses to try again. `git branch -d` compares with the main checkout's HEAD, not the session's base, so it could refuse a merged branch after the folder was gone.

## Decision
- **Confirming a cleanup removes the folder and git's entry**, checked afterwards. If git leaves files behind (a process still writing, a read-only folder), serenity deletes the rest. Ignored files (`node_modules`, build output) never count as work and never keep a folder.
- **Work is kept by default and named.** The confirm lists the changed and untracked files, commits only a detached HEAD holds, and the same for worktrees inside this one. Files hidden by the user's `status.showUntrackedFiles` count too. `d` chooses to delete the worktree with that work and `b` to delete an unmerged branch. Each is its own key, the dialog then says what is deleted for good, and `y` confirms.
- **Commits live on the branch, not in the folder.** Unmerged commits keep the branch, and the folder goes. The confirm lists the ones on no remote. A branch switched to inside the worktree always stays.
- **A merged PR counts as merged** when the branch's commit is its head or an ancestor of it (0011). For a branch git calls unmerged, gh is asked at that moment, since an archived session's PR is no longer refreshed.
- **A choice to delete holds only for the work that was shown.** The plan carries a fingerprint (`seen`). It is checked when the choice arrives and again once the agent has stopped. If anything changed, nothing is deleted and the user is asked to look again.
- **Never removed, whatever was chosen:** the main checkout; a folder another session that isn't archived, or another running claude, uses; a worktree locked in git; and one serenity did not make. A session records only worktrees serenity made. If the `.git` file there is newer than the session's last change, or points at another repo, something else took the path.
- **A failed removal is shown** in the confirm with the reason and the path. The session stays on the map, ended, with the same reason on its card, so `x` can try again.
- **`serenity clean`** lists the worktrees of this repo's archived and ended sessions with their size, whether they are safe to remove, and the work they hold. Then it asks which to remove. One that holds work needs a typed `yes`, or `--discard` with its name. Pinned, live and interrupted (0070) sessions are left out. Worktrees serenity did not make are shown apart, with git's own command for them. A command is the smallest surface that fits: it lists before it acts, needs no new screen, and works in a script (`--list`, `--yes`).
- **`K` and `H` point at it.** `K` still keeps the worktree, and says `serenity clean` removes it. `H` marks the archived sessions whose worktree is still on disk.
- **Nothing is deleted in the background.**

## Consequences
- After its worktree is removed, a session forgets it (`worktree: null`), so a later session can use the path without being mistaken for the old one.
- A session with no folder can't resume, and says so. 0045 and 0070 already handle that: a pinned one refuses with the path, and one lost to a restart stays ended with "its folder … is gone". A failed cleanup drops the interrupted mark, so a restart doesn't bring the session back.
- Submodules checked out in a worktree count as work, because their commits live in the worktree's git folder.
- An ignored file the user wanted, such as a local `.env`, goes with the folder, as with `git worktree remove`.
- `git stash` entries belong to the repo, so they survive.
