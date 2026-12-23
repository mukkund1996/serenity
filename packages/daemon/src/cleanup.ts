import type { CleanupChoices, CleanupPlan, Session } from "@serenity/core";

/** What git says about the worktree of a session being cleaned up. */
export interface WorktreeFacts {
	path: string;
	/** Its folder exists. */
	onDisk: boolean;
	/** `git worktree list` has it. */
	registered: boolean;
	/** Why it must never be removed (in use, locked, not serenity's), or null. */
	blocked: string | null;
	/** `git status` lines, ignored files left out; those of worktrees inside it too. */
	changes: string[];
	/** Commits only its detached HEAD holds: they go with the folder. */
	orphans: string[];
	/** Why its contents could not be checked, or null. */
	unreadable: string | null;
	/** Has submodules, which git removes only by force. */
	submodules: boolean;
	/** A branch checked out in it other than the session's; it always stays. */
	otherBranch: { name: string; unpushed: number } | null;
}

/** What git and gh say about the session's own branch. */
export interface BranchState {
	/** Commits the base lacks; null when git could not say. */
	unmerged: number | null;
	/** Those of them that are on no remote either, newest first. */
	unpushed: string[];
	base: string;
	/**
	 * The merged PR that holds the branch's current commit. Squash and rebase
	 * merges leave such a branch "unmerged" to git, yet nothing on it is lost
	 * (ADR 0011).
	 */
	prMerged: number | null;
	/** Another folder that has the branch checked out, so it cannot go. */
	elsewhere: string | null;
}

export interface CleanupFacts {
	/** The agent's pane still exists. */
	alive: boolean;
	worktree: WorktreeFacts | null;
	/** Null without a branch serenity created, or once it is gone. */
	branch: BranchState | null;
	/** Identifies the work found, to notice it changed since the user looked. */
	seen: string;
}

const count = (n: number, one: string, many = `${one}s`) =>
	`${n} ${n === 1 ? one : many}`;

/**
 * Whether the worktree goes and the branch goes. By default nothing that
 * holds work does: a worktree with uncommitted work and an unmerged branch
 * are kept unless the user chose to delete them (ADR 0008, 0071). Ignored
 * files never count as work. A blocked worktree stays whatever was chosen.
 */
export function plannedRemovals(
	session: Session,
	facts: CleanupFacts,
	choices: CleanupChoices = {},
) {
	const w = facts.worktree;
	const removeWorktree =
		!!w &&
		(w.onDisk || w.registered) &&
		!w.blocked &&
		(!holdsWork(w) || (discardable(w) && !!choices.discardChanges));
	const b = facts.branch;
	// A branch cannot go while the session's kept worktree may have it checked out.
	const branchFree = !w || removeWorktree || (!w.onDisk && !w.registered);
	const deleteBranch =
		!!session.branch &&
		!!b &&
		branchFree &&
		!b.elsewhere &&
		(isMerged(b) || (b.unmerged !== null && !!choices.deleteBranch));
	return { removeWorktree, deleteBranch, branchFree };
}

const isMerged = (b: BranchState) => b.unmerged === 0 || b.prMerged !== null;

const holdsWork = (w: WorktreeFacts) =>
	w.changes.length > 0 || w.orphans.length > 0 || w.unreadable !== null;

/** Deleting it is the user's to choose, unless git failed to say what is in it. */
const discardable = (w: WorktreeFacts) =>
	!w.blocked && holdsWork(w) && (w.unreadable === null || !w.registered);

/**
 * The Confirm overlay's content (design 4b), decided by serenity from git
 * and gh facts, never by the model (ADR 0008).
 */
export function cleanupPlan(
	session: Session,
	facts: CleanupFacts,
	choices: CleanupChoices = {},
): CleanupPlan {
	const { removeWorktree, deleteBranch, branchFree } = plannedRemovals(
		session,
		facts,
		choices,
	);
	const steps: string[] = [];
	const safety: string[] = [];
	if (facts.alive)
		steps.push(
			session.tracking === "observed"
				? `stop claude in ${session.name} · its tmux window stays`
				: `stop the session ${session.name}`,
		);

	const w = facts.worktree;
	if (w && (w.onDisk || w.registered)) {
		steps.push(
			removeWorktree
				? `remove worktree ${w.path}`
				: `keep worktree ${w.path}${w.blocked ? ` · ${w.blocked}` : ""}`,
		);
		if (w.changes.length)
			safety.push(count(w.changes.length, "uncommitted change"));
		if (w.orphans.length)
			safety.push(`${count(w.orphans.length, "commit")} on no branch`);
		if (w.unreadable) safety.push(w.unreadable);
		if (!holdsWork(w)) safety.push("no uncommitted changes");
		if (w.otherBranch) {
			steps.push(`keep branch ${w.otherBranch.name}`);
			if (w.otherBranch.unpushed)
				safety.push(
					`${count(w.otherBranch.unpushed, "commit")} of ${w.otherBranch.name} on no remote`,
				);
		}
	}

	const b = facts.branch;
	if (session.branch && b) {
		const merged = b.prMerged !== null ? `PR #${b.prMerged} merged` : null;
		if (deleteBranch)
			steps.push(
				`delete branch ${session.branch} · ${isMerged(b) ? (merged ?? `merged into ${b.base}`) : "not merged"}`,
			);
		else
			steps.push(
				`keep branch ${session.branch}${b.elsewhere ? ` · checked out in ${b.elsewhere}` : ""}`,
			);
		if (merged) safety.push(merged);
		else if (b.unmerged === null)
			safety.push(`could not compare ${session.branch} with ${b.base}`);
		else if (b.unmerged === 0) safety.push(`no commits missing from ${b.base}`);
		else
			safety.push(
				`${count(b.unmerged, "commit")} not in ${b.base}${b.unpushed.length ? `, ${b.unpushed.length} on no remote` : ""}`,
			);
	}

	steps.push(
		`keep it in the archive${session.topic ? ` under ${session.topic}` : ""} · H lists it`,
	);
	const keepsWorktree = !!w && w.onDisk && !removeWorktree;
	const deletesWork =
		(removeWorktree && !!w && holdsWork(w)) ||
		(deleteBranch && !!b && !isMerged(b));
	return {
		steps,
		safety,
		safe:
			!keepsWorktree &&
			!deletesWork &&
			(!b || isMerged(b)) &&
			!w?.otherBranch?.unpushed,
		changes: w ? [...w.changes, ...w.orphans] : [],
		commits: b && !isMerged(b) ? b.unpushed : [],
		canDiscard: !!w && discardable(w),
		canDeleteBranch:
			!!b && branchFree && b.unmerged !== null && !isMerged(b) && !b.elsewhere,
		choices: {
			discardChanges: !!choices.discardChanges,
			deleteBranch: !!choices.deleteBranch,
		},
		removesWorktree: removeWorktree,
		seen: facts.seen,
	};
}
