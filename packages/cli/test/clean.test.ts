import { describe, expect, test } from "bun:test";
import type { CleanupPlan, Leftover } from "@serenity/core";
import {
	chooseByName,
	formatForeign,
	formatLeftovers,
	isSafe,
	parseCleanArgs,
} from "../src/clean";

const plan = (patch: Partial<CleanupPlan> = {}): CleanupPlan => ({
	steps: ["remove worktree /r/demo-a", "delete branch a · merged into main"],
	safety: ["no uncommitted changes"],
	safe: true,
	changes: [],
	commits: [],
	canDiscard: false,
	canDeleteBranch: false,
	choices: { discardChanges: false, deleteBranch: false },
	removesWorktree: true,
	seen: "s",
	...patch,
});
const leftover = (name: string, patch: Partial<Leftover> = {}): Leftover => ({
	id: name,
	name,
	status: "archived",
	path: `/r/demo-${name}`,
	branch: name,
	bytes: 150 * 1024 * 1024,
	plan: plan(),
	...patch,
});

describe("parseCleanArgs", () => {
	test("asks by default; flags and names", () => {
		expect(parseCleanArgs([])).toEqual({
			list: false,
			yes: false,
			discard: false,
			names: [],
			help: false,
		});
		expect(parseCleanArgs(["--discard", "a"])).toMatchObject({
			discard: true,
			names: ["a"],
		});
	});

	test("deleting work needs names, and unknown options are refused", () => {
		expect(parseCleanArgs(["--discard"])).toContain("needs the names");
		expect(parseCleanArgs(["--all"])).toBe("unknown option --all");
	});
});

test("the list says the size, the path, and what is safe or would be lost", () => {
	const dirty = leftover("b", {
		status: "dead",
		plan: plan({
			steps: ["keep worktree /r/demo-b"],
			safety: ["1 uncommitted change"],
			removesWorktree: false,
			canDiscard: true,
			changes: ["?? notes.md"],
		}),
	});
	const blocked = leftover("c", {
		plan: plan({
			steps: ["keep worktree /r/demo-c · session web uses it"],
			removesWorktree: false,
		}),
	});
	expect(isSafe(dirty)).toBe(false);
	expect(formatLeftovers([leftover("a"), dirty, blocked]).split("\n")).toEqual([
		"  1. a  ·  archived · a · 150 MB",
		"     /r/demo-a",
		"     safe to remove · no uncommitted changes · delete branch a · merged into main",
		"  2. b  ·  ended · b · 150 MB",
		"     /r/demo-b",
		"     holds work · 1 uncommitted change",
		"       ?? notes.md",
		"  3. c  ·  archived · c · 150 MB",
		"     /r/demo-c",
		"     cannot be removed · session web uses it",
	]);
	expect(formatForeign([{ path: "/r/mine", branch: "x" }])).toContain(
		"git worktree remove /r/mine  # x",
	);
});

test("names match the session or the folder; one that fits several is not guessed", () => {
	const list = [
		leftover("a"),
		leftover("dup"),
		leftover("dup", { id: "dup2", path: "/r/demo-dup-2" }),
	];
	expect(chooseByName(list, ["a", "nope", "dup"])).toEqual({
		chosen: [list[0] as Leftover],
		unknown: ["nope"],
		ambiguous: ["dup"],
	});
	expect(chooseByName(list, ["demo-dup-2"]).chosen).toEqual([
		list[2] as Leftover,
	]);
});
