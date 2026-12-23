import { spawnSync } from "node:child_process";
import { basename, dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import {
	type CleanupChoices,
	ensureDaemon,
	type Leftover,
	type Leftovers,
	sizeLabel,
} from "@serenity/core";
import { notInRepo, printError } from "./errors";
import { pickNumbers } from "./import";

/**
 * `serenity clean` (ADR 0073): lists the worktrees that archived and ended
 * sessions left on disk, and removes the ones the user picks. Nothing is
 * removed before the list is shown and answered (or --yes was given).
 */

export const CLEAN_USAGE = `usage: serenity clean [options] [name…]

Lists the worktrees this repo's archived and ended sessions left on disk, with
their size and whether they are safe to remove, and asks which to remove. A
branch goes too when serenity made it and it is merged; any other branch stays.
Pinned and live sessions, and worktrees serenity did not make, are left alone.

  --list      only list them
  --yes       remove the safe ones without asking
  --discard   with names: also delete their uncommitted work, without asking
  name…       only these (the session's name or the folder's)`;

export interface CleanArgs {
	list: boolean;
	yes: boolean;
	discard: boolean;
	names: string[];
	help: boolean;
}

/** Parses `serenity clean`'s arguments; a string is the error to show. */
export function parseCleanArgs(argv: string[]): CleanArgs | string {
	const out: CleanArgs = {
		list: false,
		yes: false,
		discard: false,
		names: [],
		help: false,
	};
	for (const arg of argv) {
		if (arg === "--list") out.list = true;
		else if (arg === "--yes" || arg === "-y") out.yes = true;
		else if (arg === "--discard") out.discard = true;
		else if (arg === "--help" || arg === "-h") out.help = true;
		else if (arg.startsWith("-")) return `unknown option ${arg}`;
		else out.names.push(arg);
	}
	if (out.discard && !out.names.length)
		return "--discard needs the names of the worktrees to delete";
	return out;
}

/** Safe to remove: the folder goes and nothing in it is lost. */
export const isSafe = (l: Leftover) => l.plan.removesWorktree;

/** Why a leftover is kept, or what happens to its branch, from the plan's own steps. */
function verdict(l: Leftover): string {
	const branches = l.plan.steps
		.filter((s) => /^(keep|delete) branch /.test(s))
		.join(" · ");
	const facts = l.plan.safety.join(" · ");
	if (isSafe(l))
		return `safe to remove · ${facts}${branches ? ` · ${branches}` : ""}`;
	if (l.plan.canDiscard) return `holds work · ${facts}`;
	const kept = l.plan.steps.find((s) => s.startsWith("keep worktree "));
	const why = kept?.split(`${l.path} · `)[1];
	return `cannot be removed · ${why ?? facts}`;
}

/** The numbered list of leftovers; numbers follow `list`. */
export function formatLeftovers(list: Leftover[]): string {
	const width = String(list.length).length;
	const indent = " ".repeat(width + 4);
	const lines: string[] = [];
	for (const [i, l] of list.entries()) {
		const facts = [
			l.status === "dead" ? "ended" : "archived",
			l.branch ?? "no branch",
			sizeLabel(l.bytes),
		];
		lines.push(
			`  ${String(i + 1).padStart(width)}. ${l.name}  ·  ${facts.join(" · ")}`,
			`${indent}${l.path}`,
			`${indent}${verdict(l)}`,
		);
		if (l.plan.canDiscard)
			for (const line of l.plan.changes) lines.push(`${indent}  ${line}`);
	}
	return lines.join("\n");
}

/** Worktrees serenity will not touch, with git's own command for each. */
export function formatForeign(foreign: Leftovers["foreign"]): string {
	return [
		"Not made by serenity, so left alone. To remove one yourself:",
		...foreign.map(
			(f) =>
				`  git worktree remove ${f.path}${f.branch ? `  # ${f.branch}` : ""}`,
		),
	].join("\n");
}

/** The leftovers `names` ask for, by session or folder name, and the names that match none or several. */
export function chooseByName(
	list: Leftover[],
	names: string[],
): { chosen: Leftover[]; unknown: string[]; ambiguous: string[] } {
	const chosen = new Set<Leftover>();
	const unknown: string[] = [];
	const ambiguous: string[] = [];
	for (const name of names) {
		const folder = list.filter((l) => basename(l.path) === name);
		const hits = folder.length ? folder : list.filter((l) => l.name === name);
		if (!hits.length) unknown.push(name);
		else if (hits.length > 1) ambiguous.push(name);
		else chosen.add(hits[0] as Leftover);
	}
	return { chosen: [...chosen], unknown, ambiguous };
}

/** The repo's main checkout, also from inside one of its worktrees; null outside git. */
function hereRepo(): string | null {
	const git = (...args: string[]) => {
		const r = spawnSync("git", ["rev-parse", ...args], { encoding: "utf8" });
		return r.status === 0 ? r.stdout.trim() : null;
	};
	const common = git("--path-format=absolute", "--git-common-dir");
	if (common && basename(common) === ".git") return dirname(common);
	return git("--show-toplevel");
}

export async function runClean(home: string, argv: string[]): Promise<number> {
	const args = parseCleanArgs(argv);
	if (typeof args === "string") {
		printError({ prefix: "serenity clean", title: args });
		console.error(`\n${CLEAN_USAGE}`);
		return 2;
	}
	if (args.help) {
		console.log(CLEAN_USAGE);
		return 0;
	}
	const repo = hereRepo();
	if (!repo) {
		printError(
			notInRepo(process.cwd(), "serenity clean", { prefix: "serenity clean" }),
		);
		return 1;
	}
	const peer = await ensureDaemon(home);
	const tty = !!process.stdin.isTTY;
	const rl = tty
		? createInterface({ input: process.stdin, output: process.stdout })
		: null;
	try {
		const found = await peer.request("worktrees.leftovers", { repo });
		let list = found.leftovers;
		if (args.names.length) {
			const { chosen, unknown, ambiguous } = chooseByName(list, args.names);
			for (const name of unknown)
				console.error(
					`no leftover worktree ${name} (live and pinned sessions are left out)`,
				);
			for (const name of ambiguous)
				console.error(`${name} names several; use the folder's name`);
			if (unknown.length || ambiguous.length) return 1;
			list = chosen;
		}
		if (list.length) {
			const total = list.reduce((n, l) => n + l.bytes, 0);
			console.log(
				`Worktrees left by ended sessions in ${basename(repo)} (${sizeLabel(total)}):\n`,
			);
			console.log(formatLeftovers(list));
		} else
			console.log(`No worktrees left by ended sessions in ${basename(repo)}.`);
		if (found.inUse)
			console.log(
				`\n${found.inUse} in use by live or pinned sessions, not listed.`,
			);
		if (found.foreign.length && !args.names.length)
			console.log(`\n${formatForeign(found.foreign)}`);
		if (!list.length || args.list) return 0;
		console.log("");

		const safe = list.filter(isSafe);
		let chosen = args.discard ? list : safe;
		if (!args.yes && !args.discard) {
			if (!rl) {
				console.log("Pass --yes to remove the safe ones.");
				return 0;
			}
			const all = safe.length
				? `Enter for the ${safe.length} safe ${safe.length === 1 ? "one" : "ones"}, `
				: "";
			for (;;) {
				const answer = (
					await rl.question(
						`Remove which? ${all}numbers like 1 3 5-7, n for none: `,
					)
				).trim();
				if (answer === "") break;
				const picked = /^(a|all|y)$/i.test(answer)
					? null
					: pickNumbers(answer, list.length);
				if (picked) {
					chosen = picked.map((n) => list[n - 1] as Leftover);
					break;
				}
				console.log("Didn't get that.");
			}
		}

		let freed = 0;
		let failed = 0;
		for (const l of chosen) {
			let choices: CleanupChoices | undefined;
			if (!isSafe(l)) {
				if (!l.plan.canDiscard) {
					console.error(`kept ${l.path}: ${verdict(l)}`);
					failed++;
					continue;
				}
				if (!args.discard) {
					console.log(
						`\n${l.name} holds work that is nowhere else:\n${l.plan.changes.map((c) => `  ${c}`).join("\n") || `  ${l.plan.safety.join(" · ")}`}`,
					);
					const answer = await rl?.question(
						`Delete it for good with ${l.path}? Type yes to delete, Enter to keep: `,
					);
					if (answer?.trim().toLowerCase() !== "yes") {
						console.log(`kept ${l.path}`);
						continue;
					}
				}
				choices = { discardChanges: true, seen: l.plan.seen };
			}
			try {
				await peer.request("worktrees.clean", { id: l.id, choices });
				freed += l.bytes;
				console.log(`removed ${l.path}`);
			} catch (e) {
				failed++;
				console.error(`${l.name}: ${(e as Error).message}`);
			}
		}
		if (freed) console.log(`Freed about ${sizeLabel(freed)}.`);
		else if (!failed) console.log("Nothing removed.");
		return failed ? 1 : 0;
	} finally {
		rl?.close();
		peer.close();
	}
}
