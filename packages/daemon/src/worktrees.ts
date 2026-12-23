import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	realpathSync,
	statSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import {
	type PrInfo,
	type RunningClaude,
	type Session,
	underDir,
} from "@serenity/core";
import type { BranchState, CleanupFacts, WorktreeFacts } from "./cleanup";
import { run } from "./exec";
import { branchSha, commitsNotIn, commonDir, defaultBase } from "./git";

/** One entry of `git worktree list --porcelain`. */
export interface WorktreeEntry {
	path: string;
	branch: string | null;
	/** The lock's reason ("" when none was given), or null when not locked. */
	locked: string | null;
}

/** Commits listed by name; more than this are only counted. */
const COMMITS_LISTED = 50;

export function parseWorktreeList(out: string): WorktreeEntry[] {
	return out
		.split("\n\n")
		.map((block) => {
			const entry: WorktreeEntry = { path: "", branch: null, locked: null };
			for (const line of block.split("\n")) {
				const [key = "", ...rest] = line.split(" ");
				const value = rest.join(" ");
				if (key === "worktree") entry.path = value;
				else if (key === "branch")
					entry.branch = value.replace(/^refs\/heads\//, "");
				else if (key === "locked") entry.locked = value;
			}
			return entry;
		})
		.filter((e) => e.path);
}

/** The repo's worktrees; the main checkout is first. */
export async function listWorktrees(repo: string): Promise<WorktreeEntry[]> {
	return parseWorktreeList(
		await run(["git", "-C", repo, "worktree", "list", "--porcelain"], {
			retry: true,
		}),
	);
}

/** The real path, also of a folder that is gone (its parent's, then). */
export function real(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		const parent = dirname(path);
		return parent === path ? path : join(real(parent), basename(path));
	}
}

/** Changed and untracked files; never ignored ones, whatever the user's git config hides. */
export async function changedFiles(dir: string): Promise<string[]> {
	const out = await run(
		[
			"git",
			"--no-optional-locks",
			"-C",
			dir,
			"status",
			"--porcelain",
			"--untracked-files=normal",
			"--ignore-submodules=none",
		],
		{ retry: true, raw: true },
	);
	return out.split("\n").filter(Boolean);
}

/** `<sha> <subject>` of the commits on `ref` that none of `not` has. */
async function commitsOnlyOn(
	dir: string,
	ref: string,
	not: string[],
): Promise<string[]> {
	const args = [ref, "--not", ...not];
	const [log, total] = await Promise.all([
		run(
			[
				"git",
				"-C",
				dir,
				"log",
				"--no-show-signature",
				`--max-count=${COMMITS_LISTED}`,
				"--format=%h %s",
				...args,
			],
			{ retry: true },
		),
		run(["git", "-C", dir, "rev-list", "--count", ...args], { retry: true }),
	]);
	const lines = log ? log.split("\n") : [];
	// The rest keep their place in the count without being named.
	for (let n = lines.length; n < Number(total); n++)
		lines.push(`(older commit ${n + 1})`);
	return lines;
}

const orphanCommits = (dir: string) =>
	commitsOnlyOn(dir, "HEAD", ["--branches", "--tags", "--remotes"]);

/** What a cleanup needs to know beyond git. */
export interface CleanupContext {
	/** Every session serenity knows, in any repo. */
	sessions: Session[];
	/** Claude processes running now. */
	running: RunningClaude[];
	/** The session's own claude is serenity's to stop, so it does not count as a user of the folder. */
	alive: boolean;
	/** The branch's PR from gh, asked only when git calls the branch unmerged. */
	viewPr(branch: string): Promise<PrInfo | null>;
}

/** Why the worktree at `path` is not to be removed, or null. */
function blockedBy(
	session: Session,
	path: string,
	list: WorktreeEntry[],
	common: string | null,
	ctx: CleanupContext,
): string | null {
	const main = list[0]?.path;
	const here = (p: string) => underDir(real(p), path);
	if (here(session.repo) || (main && here(main)))
		return "it holds the main checkout";
	if (!isSerenitys(session, path, common))
		return "serenity did not create what is there now";
	const user = ctx.sessions.find(
		(s) =>
			s.id !== session.id &&
			s.status !== "archived" &&
			(here(s.cwd) || (!!s.worktree && here(s.worktree))),
	);
	if (user) return `session ${user.name} uses it`;
	const claude = ctx.running.find(
		(c) =>
			here(c.cwd) &&
			!(
				ctx.alive &&
				// Without an id yet it has not said hello: this one is it.
				(!session.claudeSessionId ||
					c.sessionId === session.claudeSessionId ||
					c.pid === session.claudePid)
			),
	);
	if (claude) return `a claude runs in it (pid ${claude.pid})`;
	const locked = list.find((e) => e.locked !== null && here(e.path));
	if (locked)
		return `${real(locked.path) === path ? "it is" : `${relative(path, real(locked.path))} in it is`} locked in git${locked.locked ? ` (${locked.locked})` : ""}`;
	return null;
}

/**
 * Whether the folder is the worktree serenity made for the session, not one
 * put at the same path later. git writes a worktree's `.git` file once, when
 * it is created, so one newer than the session's last change is another's.
 */
function isSerenitys(
	session: Session,
	path: string,
	common: string | null,
): boolean {
	if (!existsSync(path)) return true;
	const link = join(path, ".git");
	try {
		const st = lstatSync(link);
		if (!st.isFile() || !common) return false;
		const dir = readFileSync(link, "utf8").match(/^gitdir: (.+)$/m)?.[1];
		return (
			!!dir &&
			underDir(real(resolve(path, dir)), join(common, "worktrees")) &&
			st.mtimeMs <= session.updatedAt + 1000
		);
	} catch {
		// What a removal cut short leaves has no .git any more.
		return !existsSync(link) && birth(path) <= session.updatedAt + 1000;
	}
}

/** When a folder was made; 0 where the file system does not say. */
const birth = (path: string) => statSync(path).birthtimeMs || 0;

/** Submodules checked out in the worktree keep their commits in its git dir. */
async function submodulesIn(
	dir: string,
): Promise<{ any: boolean; loaded: boolean }> {
	if (!existsSync(join(dir, ".gitmodules")))
		return { any: false, loaded: false };
	const modules = await run(
		["git", "-C", dir, "rev-parse", "--git-path", "modules"],
		{ retry: true },
	);
	const path = resolve(dir, modules);
	return {
		any: true,
		loaded: existsSync(path) && readdirSync(path).length > 0,
	};
}

async function worktreeFacts(
	session: Session,
	list: WorktreeEntry[],
	common: string | null,
	base: string,
	ctx: CleanupContext,
): Promise<WorktreeFacts | null> {
	if (!session.worktree) return null;
	const path = real(session.worktree);
	const entry = list.find((e) => real(e.path) === path);
	const facts: WorktreeFacts = {
		path: session.worktree,
		onDisk: existsSync(path),
		registered: !!entry,
		blocked: blockedBy(session, path, list, common, ctx),
		changes: [],
		orphans: [],
		unreadable: null,
		submodules: false,
		otherBranch: null,
	};
	// Contents matter only if serenity may remove it at all.
	if (!facts.onDisk || facts.blocked) return facts;
	if (!entry) {
		facts.unreadable =
			"git no longer tracks this folder, so its files can't be checked";
		return facts;
	}
	try {
		facts.changes = await changedFiles(path);
		if (!entry.branch) facts.orphans = await orphanCommits(path);
		const submodules = await submodulesIn(path);
		facts.submodules = submodules.any;
		if (submodules.loaded)
			facts.changes.push("submodules: commits in them that you did not push");
		// Worktrees made inside this one (Claude Code's .claude/worktrees) go too.
		for (const inner of insideOf(path, list)) {
			const at = relative(path, real(inner.path));
			for (const line of await changedFiles(inner.path))
				facts.changes.push(`${line} (in ${at})`);
			if (!inner.branch)
				for (const line of await orphanCommits(inner.path))
					facts.orphans.push(`${line} (in ${at})`);
		}
		if (entry.branch && entry.branch !== session.branch)
			facts.otherBranch = {
				name: entry.branch,
				unpushed: (await unpushed(session, path, entry.branch, base, ctx))
					.length,
			};
	} catch (e) {
		facts.unreadable = `could not check its files: ${(e as Error).message}`;
	}
	return facts;
}

/** Other worktrees on disk inside `path`, deepest first. */
const insideOf = (path: string, list: WorktreeEntry[]) =>
	list
		.filter((e) => {
			const p = real(e.path);
			return p !== path && underDir(p, path) && existsSync(p);
		})
		.sort((a, b) => b.path.length - a.path.length);

async function unpushed(
	session: Session,
	dir: string,
	branch: string,
	base: string,
	ctx: CleanupContext,
): Promise<string[]> {
	const commits = await commitsOnlyOn(dir, `refs/heads/${branch}`, [
		base,
		"--remotes",
	]);
	if (!commits.length) return [];
	return (await mergedPr(session, branch, ctx)) === null ? commits : [];
}

/** The merged PR that contains the branch's current commit, or null (ADR 0011). */
async function mergedPr(
	session: Session,
	branch: string,
	ctx: CleanupContext,
): Promise<number | null> {
	const sha = await branchSha(session.repo, branch);
	if (!sha) return null;
	const holds = async (pr: PrInfo | null) =>
		pr?.state === "MERGED" &&
		!!pr.headRefOid &&
		(pr.headRefOid === sha ||
			// Its head moved on past the local branch, e.g. by "Update branch".
			(await run([
				"git",
				"-C",
				session.repo,
				"merge-base",
				"--is-ancestor",
				sha,
				pr.headRefOid,
			]).then(
				() => true,
				() => false,
			)));
	if (await holds(session.pr)) return (session.pr as PrInfo).number;
	// An archived session's PR is no longer refreshed, so ask now.
	const pr = await ctx.viewPr(branch).catch(() => null);
	return (await holds(pr)) ? (pr as PrInfo).number : null;
}

async function branchState(
	session: Session,
	list: WorktreeEntry[],
	base: string,
	ctx: CleanupContext,
): Promise<BranchState | null> {
	const { repo, branch } = session;
	if (!branch || !session.ownsBranch || !(await branchSha(repo, branch)))
		return null;
	const own = session.worktree && real(session.worktree);
	const state: BranchState = {
		unmerged: null,
		unpushed: [],
		base,
		prMerged: null,
		elsewhere:
			list.find(
				(e) =>
					e.branch === branch && real(e.path) !== own && existsSync(e.path),
			)?.path ?? null,
	};
	try {
		state.unmerged = await commitsNotIn(repo, base, `refs/heads/${branch}`);
		// Also for a branch git calls merged: the PR is the better reason to show.
		const known = session.pr;
		if (state.unmerged > 0)
			state.prMerged = await mergedPr(session, branch, ctx);
		else if (
			known?.state === "MERGED" &&
			known.headRefOid === (await branchSha(repo, branch))
		)
			state.prMerged = known.number;
		if (state.unmerged > 0 && state.prMerged === null)
			state.unpushed = await commitsOnlyOn(repo, `refs/heads/${branch}`, [
				base,
				"--remotes",
			]);
	} catch {
		state.unmerged = null;
	}
	return state;
}

/** What the session's branch is compared with: the base it started from, while that exists. */
async function baseOf(session: Session): Promise<string> {
	const ref = session.base?.ref;
	if (ref) {
		const known = await run(
			["git", "-C", session.repo, "rev-parse", "--verify", "--quiet", ref],
			{ retry: true },
		).catch(() => "");
		if (known) return ref;
	}
	return defaultBase(session.repo).catch(() => "HEAD");
}

/** Everything a cleanup of `session` is decided on, read from git now. */
export async function cleanupFacts(
	session: Session,
	ctx: CleanupContext,
): Promise<CleanupFacts> {
	const base = await baseOf(session);
	const common = await commonDir(session.repo);
	let list: WorktreeEntry[] = [];
	let failed: string | null = null;
	try {
		list = await listWorktrees(session.repo);
	} catch (e) {
		failed = (e as Error).message;
	}
	const [worktree, branch] = await Promise.all([
		worktreeFacts(session, list, common, base, ctx),
		branchState(session, list, base, ctx),
	]);
	if (worktree && failed) worktree.blocked ??= `git failed: ${failed}`;
	const seen = createHash("sha256")
		.update(
			JSON.stringify([
				worktree && [worktree.changes, worktree.orphans, worktree.unreadable],
				branch && (await branchSha(session.repo, session.branch as string)),
			]),
		)
		.digest("hex")
		.slice(0, 16);
	return { alive: ctx.alive, worktree, branch, seen };
}

const RM_TRIES = 5;

/**
 * Deletes a folder. A process on its way out may still write into it, so it
 * tries a few times; folders made read-only (a Go module cache) are opened
 * up first. Only folders are: files may be hard links into a shared store.
 */
async function removeFolder(path: string): Promise<void> {
	for (let i = 1; ; i++) {
		try {
			await rm(path, { recursive: true, force: true });
			if (!existsSync(path)) return;
		} catch (e) {
			if (i >= RM_TRIES) throw e;
		}
		if (i >= RM_TRIES) throw new Error("the folder is still there");
		await run([
			"find",
			path,
			"-type",
			"d",
			"!",
			"-perm",
			"-u+rwx",
			"-exec",
			"chmod",
			"u+rwx",
			"{}",
			"+",
		]).catch(() => {});
		await Bun.sleep(200);
	}
}

/**
 * Removes a worktree: its folder, ignored files and all, and its entry in
 * `git worktree list`. git itself refuses changed files unless `discard`,
 * which only the user's explicit choice sets. Throws, naming the path, when
 * either is still there afterwards.
 */
export async function removeWorktree(
	repo: string,
	worktree: Pick<WorktreeFacts, "path" | "submodules">,
	discard = false,
): Promise<void> {
	const path = real(worktree.path);
	const entries = async () =>
		(await listWorktrees(repo)).filter((e) => real(e.path) === path);
	try {
		const list = await listWorktrees(repo);
		for (const inner of insideOf(path, list))
			await removeWorktree(
				repo,
				{ path: inner.path, submodules: false },
				discard,
			);
		let problem: unknown = null;
		if ((await entries()).length)
			await run([
				"git",
				"-C",
				repo,
				"worktree",
				"remove",
				...(discard || worktree.submodules ? ["--force"] : []),
				path,
			]).catch((e) => {
				problem = e;
			});
		else if (existsSync(path) && !discard)
			throw new Error("git no longer tracks it");
		// Still listed: git refused, and the folder is as it was.
		if ((await entries()).length)
			throw problem ?? new Error("git still lists it");
		// git drops the entry even when it could not delete every file.
		if (existsSync(path)) await removeFolder(path);
	} catch (e) {
		throw new Error(
			`could not remove worktree ${worktree.path}: ${(e as Error).message}`,
		);
	}
}

/**
 * Deletes a branch whose loss was ruled out, or chosen: `git branch -d`
 * would compare it with the main checkout's HEAD instead of its base. An
 * entry for a worktree whose folder is gone would keep it, so that goes first.
 */
export async function deleteBranch(
	repo: string,
	branch: string,
): Promise<void> {
	for (const e of await listWorktrees(repo))
		if (e.branch === branch && !existsSync(e.path) && e.locked === null)
			await run(["git", "-C", repo, "worktree", "remove", e.path]);
	await run(["git", "-C", repo, "branch", "-D", branch]);
}

/** A folder's size on disk, in bytes; 0 when it cannot be read. */
export async function folderBytes(path: string): Promise<number> {
	const proc = Bun.spawn(["du", "-sk", path], {
		stdout: "pipe",
		stderr: "ignore",
		stdin: "ignore",
	});
	// du reports what it could read even when it exits non-zero.
	const out = await new Response(proc.stdout).text();
	await proc.exited;
	return (Number.parseInt(out, 10) || 0) * 1024;
}
