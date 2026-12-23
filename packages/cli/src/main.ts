#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import {
	BUILD_ID,
	connectDaemon,
	daemonCrashPath,
	doctorMarkerPath,
	ensureDaemon,
	ensurePrivateDir,
	isHookKind,
	selfCommand,
	serenityHome,
	tmuxSessionName,
	VERSION,
	waitForDaemonGone,
} from "@serenity/core";
import { runClean } from "./clean";
import { printChecks, runChecks } from "./doctor";
import { type ErrorLine, notInRepo, printError } from "./errors";
import { runImport } from "./import";
import { accountLines, setupGithub, setupSlack } from "./setup";
import { gitRoot, runSlackCommand, SLACK_USAGE } from "./slack";
import {
	runUserStatusLine,
	type StatusLineInput,
	userStatusLineCommand,
} from "./statusline";

const USAGE = `serenity ${VERSION} · a mind map of your Claude Code sessions

usage:
  serenity            open the map for the git repo you are in
  serenity import     bring in the Claude Code sessions you already have
                      (serenity import --help for options)
  serenity clean      list the worktrees ended sessions left on disk, and
                      remove the ones you pick (serenity clean --help)
  serenity doctor     check tmux, claude, git, and the GitHub and Slack logins
  serenity setup github  log in to GitHub with gh (PRs, reviewers)
  serenity setup slack   log in to Slack and show it on this repo's map
  serenity slack on|off|status [repo]
                      show Slack on a repo's map (default: the repo you are in)
  serenity stop       stop the background daemon
  serenity restart    restart it (sessions keep running)
  serenity version

internal:
  serenity daemon [--worker] | tui | hook <Event> | statusline | exited <code> | detach <pane> [master] | mcp <repo> | mcp-agent`;

const home = serenityHome();

/** Records that the first-run doctor passed, so `serenity` skips it next time. */
function markDoctorOk(): void {
	ensurePrivateDir(home);
	writeFileSync(doctorMarkerPath(home), `${new Date().toISOString()}\n`);
}

function fail(title: string, lines?: ErrorLine[]): never {
	printError({ title, lines });
	process.exit(1);
}

function repoRoot(): string {
	const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
		encoding: "utf8",
	});
	if (result.status !== 0) {
		const gitMissing =
			(result.error as NodeJS.ErrnoException)?.code === "ENOENT";
		printError(notInRepo(process.cwd(), "serenity", { gitMissing }));
		process.exit(1);
	}
	return result.stdout.trim();
}

function tmux(args: string[], stdio: "inherit" | "pipe" = "pipe") {
	const socket = process.env.SERENITY_TMUX_SOCKET;
	return spawnSync("tmux", socket ? ["-L", socket, ...args] : args, {
		stdio,
		encoding: "utf8",
	});
}

/** `serenity`: doctor on first run, daemon up, then the map inside the repo's tmux session (ADR 0012). */
async function launch(): Promise<void> {
	const repo = repoRoot();
	if (!existsSync(doctorMarkerPath(home))) {
		if (!printChecks(runChecks()))
			fail("some requirements are missing", [
				"Fix the items marked above, then run serenity again.",
			]);
		markDoctorOk();
	}
	(await ensureDaemon(home)).close();

	if (process.env.TMUX) return runTuiHere(repo);

	const session = tmuxSessionName(repo);
	const tui = [...selfCommand(), "tui"];
	if (tmux(["has-session", "-t", `=${session}`]).status !== 0) {
		tmux(["new-session", "-d", "-s", session, "-n", "map", "-c", repo, ...tui]);
	} else if (
		!tmux(["list-windows", "-t", `=${session}`, "-F", "#{window_name}"])
			.stdout.split("\n")
			.includes("map")
	) {
		tmux(["new-window", "-t", `=${session}:`, "-n", "map", "-c", repo, ...tui]);
	}
	tmux(["select-window", "-t", `=${session}:map`]);
	// The map is the whole screen; parked agent windows stay out of sight.
	tmux(["set-option", "-t", `=${session}:`, "status", "off"]);
	// tmux reads a client's terminal features when it attaches, so `extkeys`
	// has to be in place before this attach for Shift+Enter to reach Claude.
	const { Tmux } = await import("@serenity/daemon");
	await new Tmux().enableClaudeKeys().catch(() => {});
	const attached = tmux(
		["-u", "attach-session", "-t", `=${session}`],
		"inherit",
	);
	process.exit(attached.status ?? 0);
}

async function runTuiHere(repo: string): Promise<void> {
	const { runTui } = await import("@serenity/tui");
	await runTui({ home, repo });
	process.exit(0);
}

/** `serenity hook <Event>`: forward Claude Code's hook JSON to the daemon. Never blocks or fails Claude. */
async function hook(kind: string | undefined): Promise<void> {
	const sessionId = process.env.SERENITY_SESSION_ID;
	const raw = await Bun.stdin.text().catch(() => "");
	if (!sessionId || !kind || !isHookKind(kind)) process.exit(0);
	let payload = {};
	try {
		payload = JSON.parse(raw);
	} catch {}
	// Start the daemon if it is down (a restart, a new build), so no event is lost.
	const peer = await ensureDaemon(home, 3000).catch(() => null);
	await peer
		?.request("hook.event", { sessionId, kind, payload }, { timeoutMs: 1000 })
		.catch(() => {});
	peer?.close();
	process.exit(0);
}

/**
 * `serenity statusline`: Claude Code's status line in spawned sessions.
 * Reports plan usage to a running daemon and prints the user's own status
 * line, if they have one (ADR 0020). Never starts the daemon: it runs often.
 */
async function statusline(): Promise<void> {
	const raw = await Bun.stdin.text().catch(() => "");
	let input: StatusLineInput = {};
	try {
		input = JSON.parse(raw);
	} catch {}
	const report = async () => {
		if (!input.rate_limits) return;
		const peer = await connectDaemon(home).catch(() => null);
		await peer
			?.request(
				"usage.report",
				{ rateLimits: input.rate_limits },
				{ timeoutMs: 1000 },
			)
			.catch(() => {});
		peer?.close();
	};
	const command = userStatusLineCommand(input);
	const [, line] = await Promise.all([
		report(),
		command ? runUserStatusLine(command, raw, input.cwd) : "",
	]);
	process.stdout.write(line);
	process.exit(0);
}

/** `serenity exited <code>`: run by the agent's wrapper shell when claude exits. */
async function exited(code: string | undefined): Promise<void> {
	const sessionId = process.env.SERENITY_SESSION_ID;
	if (!sessionId) process.exit(0);
	const parsed = Number(code);
	const peer = await ensureDaemon(home, 3000).catch(() => null);
	await peer
		?.request(
			"session.exited",
			{ sessionId, code: Number.isInteger(parsed) ? parsed : null },
			{ timeoutMs: 1000 },
		)
		.catch(() => {});
	peer?.close();
	process.exit(0);
}

async function detach(
	pane: string | undefined,
	then: string | undefined,
): Promise<void> {
	const peer = await connectDaemon(home);
	if (!peer)
		fail("the daemon is not running", [
			{ cmd: "serenity restart", note: "start it" },
		]);
	await peer.request(
		"session.detach",
		{ pane, master: then === "master" },
		{ timeoutMs: 5000 },
	);
	peer.close();
}

/** Exit code of a worker that crashed; its supervisor restarts it (ADR 0045). */
const CRASH_EXIT = 70;

/** `serenity daemon --worker`: the daemon itself, run by its supervisor. */
async function runDaemon(): Promise<void> {
	const { Daemon, createSqliteStorage, recordCrash } = await import(
		"@serenity/daemon"
	);
	const { dbPath } = await import("@serenity/core");
	ensurePrivateDir(home);
	const crash = (error: unknown) => {
		console.error(`serenityd crashed: ${(error as Error)?.stack ?? error}`);
		recordCrash(daemonCrashPath(home), error);
		process.exit(CRASH_EXIT);
	};
	process.on("uncaughtException", crash);
	process.on("unhandledRejection", crash);
	try {
		const daemon = new Daemon({
			home,
			storage: createSqliteStorage(dbPath(home)),
		});
		await daemon.start();
		const stop = () => void daemon.stop();
		process.on("SIGTERM", stop);
		process.on("SIGINT", stop);
		// Tests make the worker crash on purpose, to exercise the supervisor.
		const debugCrash = process.env.SERENITY_DEBUG_CRASH;
		if (debugCrash)
			setTimeout(() => {
				throw new Error(debugCrash);
			}, 200);
		await daemon.done;
	} catch (error) {
		crash(error);
	}
	process.exit(0);
}

/** `serenity daemon`: supervises the worker, restarting it when it crashes (ADR 0045). */
async function superviseDaemon(): Promise<void> {
	const { runSupervisor } = await import("@serenity/daemon");
	ensurePrivateDir(home);
	process.exit(await runSupervisor(home));
}

/** Stops the daemon if one is up. Returns whether anything was stopped. */
async function stopDaemon(
	opts: { quietIfStopped?: boolean } = {},
): Promise<boolean> {
	const peer = await connectDaemon(home);
	if (!peer) {
		if (!opts.quietIfStopped) console.log("daemon is not running");
		return false;
	}
	await peer
		.request("daemon.shutdown", {}, { timeoutMs: 2000 })
		.catch(() => {});
	peer.close();
	await waitForDaemonGone(home);
	console.log("daemon stopped");
	return true;
}

const [command, arg] = process.argv.slice(2);
switch (command) {
	case undefined:
		await launch();
		break;
	case "tui":
		(await ensureDaemon(home)).close();
		await runTuiHere(repoRoot());
		break;
	case "hook":
		await hook(arg);
		break;
	case "mcp": {
		if (!arg)
			fail("missing <repo>", ["usage:", { cmd: "serenity mcp <repo>" }]);
		const { runMcpProxy } = await import("@serenity/daemon");
		await runMcpProxy(home, arg);
		break;
	}
	case "mcp-agent": {
		// Started by an agent session's claude (ADR 0060), which passes on its environment.
		const { runAgentMcp } = await import("@serenity/daemon");
		await runAgentMcp(home, process.env.SERENITY_SESSION_ID ?? "");
		break;
	}
	case "statusline":
		await statusline();
		break;
	case "exited":
		await exited(arg);
		break;
	case "detach":
		await detach(arg, process.argv[4]);
		break;
	case "daemon":
		if (arg === "--worker") await runDaemon();
		else await superviseDaemon();
		break;
	case "import":
		process.exit(await runImport(home, process.argv.slice(3)));
		break;
	case "clean":
		process.exit(await runClean(home, process.argv.slice(3)));
		break;
	case "doctor": {
		const ok = printChecks(runChecks());
		if (ok) markDoctorOk();
		// The logins are optional (ADR 0065): shown, never failing the doctor.
		for (const { status, line } of await accountLines(home, gitRoot()))
			printChecks([
				{
					name: status.id,
					ok: status.connected,
					required: false,
					detail: line,
				},
			]);
		process.exit(ok ? 0 : 1);
		break;
	}
	case "setup": {
		const opts = {
			home,
			repo: gitRoot(),
			popup: process.argv.includes("--popup"),
		};
		if (arg === "github") process.exit(await setupGithub(opts));
		if (arg === "slack") process.exit(await setupSlack(opts));
		fail(arg ? `unknown setup "${arg}"` : "what should serenity set up?", [
			"usage:",
			{ cmd: "serenity setup github", note: "log in to GitHub with gh" },
			{ cmd: "serenity setup slack", note: "log in to Slack" },
		]);
		break;
	}
	case "slack":
		// `slack login` is `setup slack`, its older name.
		if (arg === "login")
			process.exit(await setupSlack({ home, repo: gitRoot(), popup: false }));
		else if (arg === "on" || arg === "off" || arg === "status")
			process.exit(await runSlackCommand(home, arg, process.argv[4]));
		else {
			console.error(SLACK_USAGE);
			process.exit(2);
		}
		break;
	case "stop":
		await stopDaemon();
		break;
	case "restart": {
		// Don't print "daemon is not running" when restart is starting fresh (#84).
		await stopDaemon({ quietIfStopped: true });
		(await ensureDaemon(home)).close();
		console.log(`daemon running ${BUILD_ID}`);
		break;
	}
	case "version":
	case "--version":
	case "-v":
		console.log(BUILD_ID);
		break;
	case "help":
	case "--help":
	case "-h":
		console.log(USAGE);
		break;
	default:
		printError({
			title: `unknown command "${command}"`,
			lines: [{ cmd: "serenity help", note: "lists the commands" }],
		});
		console.error(`\n${USAGE}`);
		process.exit(2);
}
