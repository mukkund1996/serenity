import { describe, expect, test } from "bun:test";
import { makeSession } from "@serenity/core/testing";
import {
	type BranchState,
	type CleanupFacts,
	cleanupPlan,
	plannedRemovals,
	type WorktreeFacts,
} from "../src/cleanup";

const session = makeSession({
	name: "studio-editor",
	topic: "studio",
	worktree: "/r/demo-studio-editor",
	branch: "studio-editor",
	ownsBranch: true,
});

function facts(
	worktree: Partial<WorktreeFacts> = {},
	branch: Partial<BranchState> = {},
	alive = false,
): CleanupFacts {
	return {
		alive,
		worktree: {
			path: "/r/demo-studio-editor",
			onDisk: true,
			registered: true,
			blocked: null,
			changes: [],
			orphans: [],
			unreadable: null,
			submodules: false,
			otherBranch: null,
			...worktree,
		},
		branch: {
			unmerged: 0,
			unpushed: [],
			base: "main",
			prMerged: null,
			elsewhere: null,
			...branch,
		},
		seen: "s1",
	};
}

const removals = (f: CleanupFacts, choices = {}) => {
	const { removeWorktree, deleteBranch } = plannedRemovals(session, f, choices);
	return { removeWorktree, deleteBranch };
};

describe("cleanupPlan", () => {
	test("a clean, merged session is stopped, its worktree removed and branch deleted", () => {
		expect(cleanupPlan(session, facts({}, {}, true))).toEqual({
			steps: [
				"stop the session studio-editor",
				"remove worktree /r/demo-studio-editor",
				"delete branch studio-editor · merged into main",
				"keep it in the archive under studio · H lists it",
			],
			safety: ["no uncommitted changes", "no commits missing from main"],
			safe: true,
			changes: [],
			commits: [],
			canDiscard: false,
			canDeleteBranch: false,
			choices: { discardChanges: false, deleteBranch: false },
			removesWorktree: true,
			seen: "s1",
		});
	});

	test("uncommitted work keeps the worktree, named line by line, until the user chooses to delete it", () => {
		const f = facts({ changes: [" M src/a.ts", "?? notes.md"] });
		const plan = cleanupPlan(session, f);
		expect(plan).toMatchObject({
			safe: false,
			removesWorktree: false,
			canDiscard: true,
			changes: [" M src/a.ts", "?? notes.md"],
			safety: ["2 uncommitted changes", "no commits missing from main"],
		});
		expect(plan.steps).toEqual([
			"keep worktree /r/demo-studio-editor",
			"keep branch studio-editor",
			"keep it in the archive under studio · H lists it",
		]);
		const chosen = cleanupPlan(session, f, { discardChanges: true });
		expect(chosen.steps).toContain("remove worktree /r/demo-studio-editor");
		// Deleting work is never "safe": it always goes through the confirm.
		expect(chosen.safe).toBe(false);
	});

	test("unpushed commits keep the branch, not the folder; deleting them is a choice of its own", () => {
		const f = facts({}, { unmerged: 2, unpushed: ["abc fix", "def more"] });
		expect(removals(f)).toEqual({ removeWorktree: true, deleteBranch: false });
		expect(removals(f, { discardChanges: true }).deleteBranch).toBe(false);
		const plan = cleanupPlan(session, f);
		expect(plan).toMatchObject({
			safe: false,
			canDeleteBranch: true,
			commits: ["abc fix", "def more"],
		});
		expect(plan.safety).toContain("2 commits not in main, 2 on no remote");
		expect(removals(f, { deleteBranch: true }).deleteBranch).toBe(true);
		expect(cleanupPlan(session, f, { deleteBranch: true }).steps).toContain(
			"delete branch studio-editor · not merged",
		);
	});

	test("a squash-merged PR counts as merged", () => {
		const f = facts({}, { unmerged: 4, prMerged: 503 });
		const plan = cleanupPlan(session, f);
		expect(plan.safe).toBe(true);
		expect(plan.steps).toContain(
			"delete branch studio-editor · PR #503 merged",
		);
		expect(plan.safety).toEqual(["no uncommitted changes", "PR #503 merged"]);
	});

	test("a blocked worktree stays, whatever was chosen, and says why", () => {
		const f = facts({ blocked: "session web uses it" });
		const all = { discardChanges: true, deleteBranch: true };
		expect(removals(f, all)).toEqual({
			removeWorktree: false,
			deleteBranch: false,
		});
		const plan = cleanupPlan(session, f, all);
		expect(plan.canDiscard).toBe(false);
		expect(plan.steps).toContain(
			"keep worktree /r/demo-studio-editor · session web uses it",
		);
	});

	test("what cannot be checked is kept; only a folder git forgot can be deleted by choice", () => {
		const unread = facts({ unreadable: "could not check its files: x" });
		expect(removals(unread, { discardChanges: true }).removeWorktree).toBe(
			false,
		);
		const forgotten = facts({ registered: false, unreadable: "not tracked" });
		expect(removals(forgotten).removeWorktree).toBe(false);
		expect(removals(forgotten, { discardChanges: true }).removeWorktree).toBe(
			true,
		);
		// Git could not compare the branch: never deleted.
		const unknown = facts({}, { unmerged: null });
		expect(removals(unknown, { deleteBranch: true }).deleteBranch).toBe(false);
	});

	test("a branch switched inside the worktree stays, and its unpushed commits are named", () => {
		const plan = cleanupPlan(
			session,
			facts({ otherBranch: { name: "fix/x", unpushed: 1 } }),
		);
		expect(plan.removesWorktree).toBe(true);
		expect(plan.steps).toContain("keep branch fix/x");
		expect(plan.safety).toContain("1 commit of fix/x on no remote");
		expect(plan.safe).toBe(false);
	});

	test("a branch serenity did not create, or checked out elsewhere, is not deleted", () => {
		const none = { ...facts(), branch: null };
		expect(removals(none).deleteBranch).toBe(false);
		expect(
			cleanupPlan(session, none).steps.some((s) => s.includes("branch")),
		).toBe(false);
		expect(removals(facts({}, { elsewhere: "/r/demo" })).deleteBranch).toBe(
			false,
		);
	});
});
