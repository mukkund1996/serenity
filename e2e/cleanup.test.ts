/**
 * ADR 0073 end to end: cleaning up a session on the map really removes its
 * worktree (the folder and git's entry), work is only deleted by explicit
 * choice, a removal that fails is shown, and `serenity clean` clears what
 * ended sessions left behind.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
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

const ROOT = join(import.meta.dir, "..");
const MAIN = join(ROOT, "packages/cli/src/main.ts");
const SOCKET = `serenity-cleanup-e2e-${process.pid}`;
const MAP = "serenity-demo:map";
const STEP_TIMEOUT = 40_000;

let dir = "";
let repo = "";
let env: Record<string, string> = {};

function tmux(...args: string[]): string {
	const result = spawnSync("tmux", ["-L", SOCKET, ...args], {
		encoding: "utf8",
	});
	if (result.status !== 0)
		throw new Error(`tmux ${args.join(" ")}: ${result.stderr}`);
	return result.stdout;
}
const keys = (...k: string[]) => tmux("send-keys", "-t", MAP, ...k);
const type = (text: string) => tmux("send-keys", "-t", MAP, "-l", text);
const screen = () => tmux("capture-pane", "-p", "-t", MAP);

async function until(
	check: () => boolean,
	what: string,
	timeoutMs = 15_000,
): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await Bun.sleep(100);
	}
	throw new Error(`timed out waiting for ${what}; screen was:\n${screen()}`);
}
const waitFor = (pattern: RegExp) =>
	until(() => pattern.test(screen()), String(pattern));

const git = (cwd: string, ...args: string[]) =>
	spawnSync(
		"git",
		[
			"-C",
			cwd,
			"-c",
			"user.name=e2e",
			"-c",
			"user.email=e2e@example.com",
			...args,
		],
		{ encoding: "utf8" },
	).stdout.trim();
const cli = (...args: string[]) =>
	spawnSync(process.execPath, [MAIN, ...args], {
		cwd: repo,
		env: { ...process.env, ...env },
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});

const worktree = (name: string) => join(dir, "repos", `demo-${name}`);
const registered = (name: string) =>
	git(repo, "worktree", "list", "--porcelain").includes(`demo-${name}\n`);
const windows = () =>
	tmux("list-windows", "-t", "=serenity-demo", "-F", "#{window_name}").split(
		"\n",
	);

/** Starts a session on the map; its card has the focus afterwards. */
async function newSession(name: string): Promise<void> {
	keys("N");
	await waitFor(/═ New session ═/);
	type(name);
	await waitFor(new RegExp(`Name +${name} *█`));
	keys("Enter");
	await until(() => windows().includes(name), `a window for ${name}`);
	await until(() => !screen().includes("Working dir"), "the dialog to close");
	expect(registered(name)).toBe(true);
}

async function openCleanup(name: string): Promise<void> {
	keys("x");
	await waitFor(new RegExp(`Clean up ${name}\\?`));
}
const closed = (name: string) =>
	until(() => !screen().includes(`Clean up ${name}?`), "the confirm to close");

beforeAll(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "srclean-")));
	repo = join(dir, "repos", "demo");
	const home = join(dir, "home");
	for (const d of [repo, home, join(dir, "gh"), join(dir, "config")])
		mkdirSync(d, { recursive: true });
	writeFileSync(join(home, ".doctor-ok"), "e2e\n");
	git(repo, "init", "-q", "-b", "main");
	writeFileSync(join(repo, ".gitignore"), "node_modules\n");
	git(repo, "add", ".");
	git(repo, "commit", "-q", "-m", "init");
	env = {
		SERENITY_HOME: home,
		SERENITY_TMUX_SOCKET: SOCKET,
		SERENITY_CLAUDE_BIN: join(ROOT, "e2e/fake-claude.ts"),
		SERENITY_SELF: JSON.stringify([process.execPath, MAIN]),
		SERENITY_NO_ONBOARDING: "1",
		SERENITY_STARTUP_GRACE_MS: "60000",
		SERENITY_WORKER_DEBOUNCE_MS: "100",
		SERENITY_GH_BIN: join(ROOT, "e2e/fake-gh.ts"),
		SERENITY_FAKE_GH_DIR: join(dir, "gh"),
		XDG_CONFIG_HOME: join(dir, "config"),
		CLAUDE_CONFIG_DIR: join(dir, "claude"),
	};
	tmux(
		"new-session",
		"-d",
		"-s",
		"serenity-demo",
		"-n",
		"map",
		"-x",
		"200",
		"-y",
		"50",
		"-c",
		repo,
		...Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
		"--",
		process.execPath,
		MAIN,
		"tui",
	);
	await waitFor(/No sessions yet/);
	// The first frame can show before Ink reads keys; one sent then is lost.
	const tty = tmux("display-message", "-p", "-t", MAP, "#{pane_tty}").trim();
	await until(
		() =>
			spawnSync("sh", ["-c", `stty -a < ${tty}`], {
				encoding: "utf8",
			}).stdout.includes("-icanon"),
		"the map to read keys",
	);
}, STEP_TIMEOUT);

afterAll(() => {
	cli("stop");
	spawnSync("tmux", ["-L", SOCKET, "kill-server"]);
	if (process.env.SERENITY_E2E_KEEP) console.log(`kept ${dir}`);
	else if (dir) rmSync(dir, { recursive: true, force: true });
});

test(
	"x, y removes the worktree folder and its git entry, node_modules and all",
	async () => {
		await newSession("tidy");
		mkdirSync(join(worktree("tidy"), "node_modules", "dep"), {
			recursive: true,
		});
		writeFileSync(join(worktree("tidy"), "node_modules/dep/i.js"), "1");
		await openCleanup("tidy");
		expect(screen()).toMatch(/✕ remove worktree/);
		keys("y");
		await closed("tidy");
		expect(existsSync(worktree("tidy"))).toBe(false);
		expect(registered("tidy")).toBe(false);
		expect(git(repo, "branch", "--list", "tidy")).toBe("");
	},
	STEP_TIMEOUT,
);

test(
	"uncommitted work is listed and kept by y; d, then y, deletes it",
	async () => {
		await newSession("draft");
		writeFileSync(join(worktree("draft"), "notes.md"), "mine");
		await openCleanup("draft");
		expect(screen()).toMatch(/– keep worktree/);
		expect(screen()).toContain("?? notes.md");
		keys("d");
		await waitFor(/Deleted for good with the worktree/);
		expect(screen()).toMatch(/✕ remove worktree/);
		// d again goes back to keeping it.
		keys("d");
		await waitFor(/Kept with the worktree/);
		expect(existsSync(join(worktree("draft"), "notes.md"))).toBe(true);
		keys("d");
		await waitFor(/Deleted for good with the worktree/);
		keys("y");
		await closed("draft");
		expect(existsSync(worktree("draft"))).toBe(false);
		expect(registered("draft")).toBe(false);
	},
	STEP_TIMEOUT,
);

test(
	"a removal that fails shows the error and the path, and the session stays on the map",
	async () => {
		await newSession("stuck");
		await openCleanup("stuck");
		chmodSync(join(dir, "repos"), 0o555);
		try {
			keys("y");
			await waitFor(/could not remove worktree/);
		} finally {
			chmodSync(join(dir, "repos"), 0o755);
		}
		// The path wraps in the dialog.
		const dialog = screen()
			.split("\n")
			.map((line) => line.split("║")[1]?.trim() ?? "")
			.join("");
		expect(dialog).toContain(worktree("stuck"));
		keys("Escape");
		await closed("stuck");
		await waitFor(/cleanup failed/);
	},
	STEP_TIMEOUT,
);

test(
	"serenity clean lists what killed and kept sessions left, and removes it after confirmation",
	async () => {
		await newSession("killed");
		keys("K");
		await waitFor(/Kill killed\?/);
		expect(screen()).toContain("serenity clean");
		keys("y");
		await until(() => !windows().includes("killed"), "killed to stop");
		await newSession("wip");
		writeFileSync(join(worktree("wip"), "wip.txt"), "wip");
		await openCleanup("wip");
		keys("y");
		await closed("wip");
		await newSession("alive");
		keys("H");
		await waitFor(/worktrees are still on disk · serenity clean/);
		keys("Escape");

		const list = cli("clean", "--list");
		expect(list.stdout).toContain(worktree("killed"));
		expect(list.stdout).toContain("?? wip.txt");
		expect(list.stdout).not.toContain(worktree("alive"));
		// With no terminal to answer on, nothing goes without --yes.
		expect(cli("clean").stdout).toContain("Pass --yes");
		expect(existsSync(worktree("killed"))).toBe(true);

		const yes = cli("clean", "--yes");
		expect(yes.stdout).toContain(`removed ${worktree("killed")}`);
		expect(existsSync(worktree("killed"))).toBe(false);
		expect(registered("killed")).toBe(false);
		expect(existsSync(join(worktree("wip"), "wip.txt"))).toBe(true);

		expect(cli("clean", "wip", "--discard").status).toBe(0);
		expect(existsSync(worktree("wip"))).toBe(false);
		expect(registered("wip")).toBe(false);
		expect(existsSync(worktree("alive"))).toBe(true);
		expect(cli("clean", "alive").status).toBe(1);
	},
	STEP_TIMEOUT * 2,
);
