/** Cleanups against real git repos: what is found, what goes, what stays (ADR 0071). */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createMemoryStorage,
	type PrInfo,
	type Session,
	type Storage,
} from "@serenity/core";
import { makeSession } from "@serenity/core/testing";
import { cleanupPlan } from "../src/cleanup";
import { Daemon } from "../src/daemon";
import { cleanupFacts, parseWorktreeList } from "../src/worktrees";

const root = realpathSync(mkdtempSync(join(tmpdir(), "swt-")));
// No real gh, and no claude of the developer's, takes part.
const saved = {
	SERENITY_GH_BIN: process.env.SERENITY_GH_BIN,
	CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
};
process.env.SERENITY_GH_BIN = join(root, "no-gh");
process.env.CLAUDE_CONFIG_DIR = join(root, "claude");
afterAll(() => {
	for (const [k, v] of Object.entries(saved))
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	rmSync(root, { recursive: true, force: true });
});

let n = 0;
let dir = "";
let repo = "";
let storage: Storage;
let daemon: Daemon;

function git(cwd: string, ...args: string[]): string {
	const r = spawnSync(
		"git",
		["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
		{ encoding: "utf8" },
	);
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
	return r.stdout.trim();
}

function commit(cwd: string, file: string): string {
	writeFileSync(join(cwd, file), `${file}\n`);
	git(cwd, "add", file);
	git(cwd, "commit", "-q", "-m", `add ${file}`);
	return git(cwd, "rev-parse", "HEAD");
}

/** A session with its worktree, as createSession leaves it. */
function session(name: string, patch: Partial<Session> = {}): Session {
	const worktree = join(dir, `demo-${name}`);
	git(repo, "worktree", "add", "-q", "-b", name, worktree, "main");
	const at = Date.now();
	const s = makeSession({
		id: name,
		name,
		repo,
		cwd: worktree,
		worktree,
		branch: name,
		ownsBranch: true,
		base: { ref: "main", branch: "main" },
		status: "idle",
		createdAt: at,
		updatedAt: at,
		...patch,
	});
	storage.sessions.put(s);
	return s;
}

type Call = (params: unknown) => Promise<unknown>;
const call = (method: string, params: unknown) =>
	(
		(daemon as unknown as { handlers: Record<string, Call> }).handlers[
			method
		] as Call
	)(params);
const cleanup = (id: string, choices?: unknown) =>
	call("session.cleanup", { id, choices });
const planOf = (id: string, choices?: unknown) =>
	call("session.cleanupPlan", { id, choices }) as Promise<
		ReturnType<typeof cleanupPlan>
	>;
const listed = () => git(repo, "worktree", "list");
const hasBranch = (b: string) => git(repo, "branch", "--list", b) !== "";
const stored = (id: string) => storage.sessions.get(id) as Session;

/** The folder and git's entry are both gone. */
function expectGone(s: Session): void {
	expect(existsSync(s.cwd)).toBe(false);
	expect(listed()).not.toContain(`demo-${s.name}`);
}

beforeEach(() => {
	dir = join(root, `t${++n}`);
	repo = join(dir, "demo");
	mkdirSync(repo, { recursive: true });
	git(repo, "init", "-q", "-b", "main");
	writeFileSync(join(repo, ".gitignore"), "node_modules\ndist\n.claude\n");
	git(repo, "add", ".");
	git(repo, "commit", "-q", "-m", "init");
	storage = createMemoryStorage();
	daemon = new Daemon({ home: join(dir, "home"), storage, log: () => {} });
});

describe("session.cleanup", () => {
	test("a clean worktree goes: folder, git entry and merged branch", async () => {
		const s = session("tidy");
		await cleanup("tidy");
		expectGone(s);
		expect(hasBranch("tidy")).toBe(false);
		expect(stored("tidy")).toMatchObject({
			status: "archived",
			worktree: null,
		});
	});

	test("ignored files never keep it, read-only folders among them", async () => {
		const s = session("built");
		const cache = join(s.cwd, "node_modules", "cache");
		mkdirSync(cache, { recursive: true });
		writeFileSync(join(cache, "x.js"), "x");
		chmodSync(cache, 0o555);
		expect((await planOf("built")).safe).toBe(true);
		await cleanup("built");
		expectGone(s);
	});

	test("untracked and modified files keep it, are listed, and go only by choice", async () => {
		const s = session("dirty");
		writeFileSync(join(s.cwd, "notes.md"), "mine");
		writeFileSync(join(s.cwd, ".gitignore"), "changed\n");
		// A config that hides untracked files must not hide them from this.
		git(repo, "config", "status.showUntrackedFiles", "no");
		const plan = await planOf("dirty");
		expect(plan.changes).toEqual([" M .gitignore", "?? notes.md"]);
		await cleanup("dirty");
		expect(existsSync(join(s.cwd, "notes.md"))).toBe(true);
		expect(stored("dirty")).toMatchObject({
			status: "archived",
			worktree: s.cwd,
		});
		await cleanup("dirty", { discardChanges: true, seen: plan.seen });
		expectGone(s);
	});

	test("a choice to delete is refused once there is other work than was shown", async () => {
		const s = session("moving");
		writeFileSync(join(s.cwd, "a.md"), "a");
		const { seen } = await planOf("moving");
		writeFileSync(join(s.cwd, "b.md"), "b");
		await expect(
			cleanup("moving", { discardChanges: true, seen }),
		).rejects.toThrow("look again");
		await expect(cleanup("moving", { discardChanges: true })).rejects.toThrow(
			"look again",
		);
		expect(existsSync(join(s.cwd, "b.md"))).toBe(true);
		expect(stored("moving").status).toBe("idle");
	});

	test("unpushed commits stay on the branch while the folder goes", async () => {
		const s = session("ahead");
		commit(s.cwd, "feature.txt");
		const plan = await planOf("ahead");
		expect(plan.commits).toHaveLength(1);
		expect(plan.commits[0]).toContain("add feature.txt");
		await cleanup("ahead");
		expectGone(s);
		expect(hasBranch("ahead")).toBe(true);
	});

	test("the unmerged branch goes only by its own choice", async () => {
		const s = session("drop");
		commit(s.cwd, "feature.txt");
		const { seen } = await planOf("drop");
		await cleanup("drop", { deleteBranch: true, seen });
		expectGone(s);
		expect(hasBranch("drop")).toBe(false);
	});

	test("a squash-merged PR lets the branch go; one merged at another commit does not", async () => {
		const s = session("squashed");
		const head = commit(s.cwd, "feature.txt");
		const pr = { number: 9, state: "MERGED", headRefOid: head } as PrInfo;
		storage.sessions.put({ ...stored("squashed"), pr });
		expect((await planOf("squashed")).safe).toBe(true);
		commit(s.cwd, "later.txt");
		expect((await planOf("squashed")).safe).toBe(false);
		git(s.cwd, "reset", "-q", "--hard", head);
		await cleanup("squashed");
		expectGone(s);
		expect(hasBranch("squashed")).toBe(false);
	});

	test("commits on a detached HEAD count as work in the folder", async () => {
		const s = session("detached");
		git(s.cwd, "checkout", "-q", "--detach");
		commit(s.cwd, "lost.txt");
		const plan = await planOf("detached");
		expect(plan.removesWorktree).toBe(false);
		expect(plan.changes[0]).toContain("add lost.txt");
	});

	test("a branch switched inside the worktree does not keep the folder", async () => {
		const s = session("switched");
		git(s.cwd, "switch", "-q", "-c", "fix/other");
		commit(s.cwd, "other.txt");
		await cleanup("switched");
		expectGone(s);
		expect(hasBranch("switched")).toBe(false);
		expect(hasBranch("fix/other")).toBe(true);
	});

	test("work in a worktree inside it counts; a clean one goes along", async () => {
		const s = session("outer");
		const inner = join(s.cwd, ".claude", "worktrees", "inner");
		git(s.cwd, "worktree", "add", "-q", "-b", "inner", inner, "main");
		writeFileSync(join(inner, "wip.txt"), "wip");
		expect((await planOf("outer")).changes).toEqual([
			"?? wip.txt (in .claude/worktrees/inner)",
		]);
		rmSync(join(inner, "wip.txt"));
		await cleanup("outer");
		expectGone(s);
		expect(listed()).not.toContain("inner");
		expect(hasBranch("inner")).toBe(true);
	});

	test("a worktree another session uses stays until that one is over", async () => {
		const s = session("shared");
		storage.sessions.put(
			makeSession({
				id: "web",
				name: "web",
				repo,
				cwd: s.cwd,
				status: "working",
			}),
		);
		const plan = await planOf("shared", { discardChanges: true });
		expect(plan.canDiscard).toBe(false);
		expect(plan.steps).toContain(
			`keep worktree ${s.cwd} · session web uses it`,
		);
		await cleanup("shared");
		expect(existsSync(s.cwd)).toBe(true);
		expect(stored("shared").worktree).toBe(s.cwd);
	});

	test("never the main checkout, a locked worktree, or one serenity did not make", async () => {
		const main = session("main-one");
		storage.sessions.put({ ...main, worktree: repo });
		expect((await planOf("main-one")).steps.join()).toContain(
			"holds the main checkout",
		);

		const locked = session("locked");
		git(repo, "worktree", "lock", "--reason", "mine", locked.cwd);
		expect((await planOf("locked")).steps.join()).toContain(
			"locked in git (mine)",
		);

		// The user's own worktree, made at the path long after the session ended.
		const old = session("old", { createdAt: 1, updatedAt: 2 });
		expect((await planOf("old")).steps.join()).toContain(
			"serenity did not create",
		);
		await cleanup("old");
		expect(existsSync(old.cwd)).toBe(true);

		// A clone at the path.
		const clone = session("clone");
		git(repo, "worktree", "remove", clone.cwd);
		git(dir, "clone", "-q", repo, clone.cwd);
		expect((await planOf("clone")).steps.join()).toContain(
			"serenity did not create",
		);
	});

	test("a folder deleted by hand: its git entry and merged branch still go", async () => {
		const s = session("vanished");
		rmSync(s.cwd, { recursive: true });
		await cleanup("vanished");
		expectGone(s);
		expect(hasBranch("vanished")).toBe(false);

		// Recovery forgets such a worktree (ADR 0045); the branch still goes.
		const forgotten = session("forgotten");
		rmSync(forgotten.cwd, { recursive: true });
		storage.sessions.put({ ...stored("forgotten"), worktree: null });
		await cleanup("forgotten");
		expectGone(forgotten);
		expect(hasBranch("forgotten")).toBe(false);
	});

	test("a removal that fails says so with the path, and keeps the session on the map", async () => {
		const s = session("stuck");
		// The folder's parent refuses the delete.
		chmodSync(dir, 0o555);
		try {
			await expect(cleanup("stuck")).rejects.toThrow(
				`could not remove worktree ${s.cwd}`,
			);
		} finally {
			chmodSync(dir, 0o755);
		}
		expect(stored("stuck").status).toBe("dead");
		expect(stored("stuck").exitNote).toContain(s.cwd);
		// What is left can still be cleared from the same dialog.
		const plan = await planOf("stuck");
		if (existsSync(s.cwd) && plan.canDiscard)
			await cleanup("stuck", { discardChanges: true, seen: plan.seen });
		else await cleanup("stuck");
		expectGone(s);
	});
});

describe("worktrees.leftovers", () => {
	test("lists ended and archived sessions' worktrees, not live, pinned or foreign ones", async () => {
		session("arch", { status: "archived" });
		const ended = session("ended", { status: "dead" });
		writeFileSync(join(ended.cwd, "wip.txt"), "wip");
		session("live");
		session("kept", { status: "dead", pinned: true });
		session("rebooted", {
			status: "dead",
			interrupted: { status: "idle", waitingOn: null, at: 1 },
		});
		git(repo, "worktree", "add", "-q", "-b", "mine", join(dir, "mine"));
		// Asked from one of the repo's worktrees, it is the same repo.
		const found = (await call("worktrees.leftovers", {
			repo: ended.cwd,
		})) as {
			leftovers: {
				name: string;
				bytes: number;
				plan: { removesWorktree: boolean };
			}[];
			foreign: unknown;
			inUse: number;
		};
		expect(
			found.leftovers
				.map((l) => [l.name, l.plan.removesWorktree])
				.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
		).toEqual([
			["arch", true],
			["ended", false],
		]);
		expect(found.leftovers.every((l) => l.bytes > 0)).toBe(true);
		expect(found.foreign).toEqual([
			{ path: join(dir, "mine"), branch: "mine" },
		]);
		expect(found.inUse).toBe(3);
	});

	test("clean removes a leftover, and refuses live and pinned sessions", async () => {
		const arch = session("arch", { status: "archived" });
		const live = session("live");
		await call("worktrees.clean", { id: "arch" });
		expectGone(arch);
		await expect(call("worktrees.clean", { id: "live" })).rejects.toThrow(
			"live again",
		);
		expect(existsSync(live.cwd)).toBe(true);
	});
});

test("an unmerged branch is looked up in gh, for sessions whose PR is no longer refreshed", async () => {
	const s = session("late");
	const head = commit(s.cwd, "feature.txt");
	const asked: string[] = [];
	const facts = await cleanupFacts(s, {
		sessions: [s],
		running: [],
		alive: false,
		viewPr: async (branch) => {
			asked.push(branch);
			return { number: 12, state: "MERGED", headRefOid: head } as PrInfo;
		},
	});
	expect(asked).toEqual(["late"]);
	expect(cleanupPlan(s, facts).safe).toBe(true);
});

test("another claude running in the folder keeps it; the session's own does not", async () => {
	const s = session("busy", { claudeSessionId: "c1" });
	const blocked = async (sessionId: string) =>
		(
			await cleanupFacts(s, {
				sessions: [s],
				running: [{ pid: 1, sessionId, cwd: s.cwd, inTmux: true }],
				alive: true,
				viewPr: async () => null,
			})
		).worktree?.blocked;
	expect(await blocked("c1")).toBeNull();
	expect(await blocked("c2")).toBe("a claude runs in it (pid 1)");
});

test("parseWorktreeList reads branches, detached heads and locks", () => {
	expect(
		parseWorktreeList(
			"worktree /r/a b\nHEAD 1\nbranch refs/heads/fix/x\n\nworktree /r/c\nHEAD 2\ndetached\nlocked on a disk\n\nworktree /r/d\nHEAD 3\ndetached\nlocked\n",
		),
	).toEqual([
		{ path: "/r/a b", branch: "fix/x", locked: null },
		{ path: "/r/c", branch: null, locked: "on a disk" },
		{ path: "/r/d", branch: null, locked: "" },
	]);
});
