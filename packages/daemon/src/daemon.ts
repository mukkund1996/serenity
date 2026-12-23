import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import {
	type Attachment,
	agentMcpPath,
	averageWait,
	BUILD_ID,
	baseSettingFor,
	type CleanupChoices,
	type Config,
	type ConfigChange,
	type CreateSessionParams,
	checkSessionName,
	claudeConfigDir,
	configPath,
	DependencyHealth,
	handoversDir,
	hookSettingsPath,
	isHookKind,
	isQueued,
	type Leftover,
	type Leftovers,
	loadConfig,
	MAX_TOPICS_RANGE,
	type Method,
	masterPluginPath,
	type Params,
	type PrInfo,
	parseRateLimits,
	RESPAWN_BASE_MS,
	RESPAWN_WINDOW_MS,
	type RepoState,
	type ResolvedBase,
	type RestoreReport,
	type Result,
	RpcError,
	RpcErrorCode,
	RpcPeer,
	reduceHook,
	repoKey,
	respawnDecision,
	resumeArgs,
	type Session,
	type SettingsView,
	type SetupStatus,
	SLACK_SERVER,
	type SlackInbox,
	STARTUP_ASK,
	type Storage,
	securePrivateState,
	selfCommand,
	socketPath,
	tmuxSessionName,
	touchesPr,
	tutorialPluginPath,
	type Usage,
	usageChanged,
	WAIT_WINDOW_MS,
	waitChange,
	writeConfig,
} from "@serenity/core";
import { ClaudeObserver } from "./adopt";
import { type ClaudeRunner, CliClaudeRunner } from "./claude";
import { type CleanupFacts, cleanupPlan, plannedRemovals } from "./cleanup";
import { onDependency, run } from "./exec";
import { Fanout } from "./fanout";
import { Gh } from "./gh";
import {
	addWorktree,
	branchExists,
	commonDir,
	currentBranch,
	resolveBase,
	siblingWorktreePath,
} from "./git";
import { ClaudeHistory } from "./history";
import {
	AGENT_WRAPPER,
	agentCommand,
	shellQuote,
	writeAgentMcpConfig,
	writeHookSettings,
} from "./hooks";
import {
	type MasterModels,
	MasterSupervisor,
	writeMasterPlugin,
} from "./master";
import { Onboarding, writeTutorialPlugin } from "./onboarding";
import { PrOverview } from "./pr-overview";
import { PrWatcher, workDir } from "./prs";
import {
	INTERRUPTED_NOTE,
	interruptedFrom,
	NO_SERVER_KNOWN,
	parseBootTime,
	recoveryPlan,
	restorable,
	restoredNote,
	restorePlan,
	serverGone,
	serverStartedAt,
} from "./recover";
import { ReviewWatcher } from "./reviews";
import { githubStatus, slackStatus } from "./setup";
import { SlackWatcher } from "./slack";
import { SlackAdvisor } from "./slack-advisor";
import { uploadSlackFile } from "./slack-upload";
import { SessionKeysKeeper, Tmux } from "./tmux";
import {
	cleanupFacts,
	deleteBranch,
	folderBytes,
	listWorktrees,
	real,
	removeWorktree,
} from "./worktrees";

export interface DaemonOptions {
	home: string;
	storage: Storage;
	tmux?: Tmux;
	/** The command spawned for each session; SERENITY_CLAUDE_BIN overrides it (the E2E fake). */
	claudeCommand?: string[];
	/** Runs the master's claude processes; defaults to the CLI. */
	runner?: ClaudeRunner;
	/** Reads PRs; SERENITY_GH_BIN points the default at the E2E fake. */
	gh?: Gh;
	/** Fallback reviewers when CODEOWNERS names nobody; defaults to config. */
	reviewers?: string[];
	models?: MasterModels;
	/** Most topics per repo; defaults to config. */
	maxTopics?: number;
	now?: () => number;
	log?: (line: string) => void;
	/**
	 * How long a new session may stay silent before it is shown as waiting on
	 * Claude's startup prompt. SERENITY_STARTUP_GRACE_MS overrides it.
	 */
	startupGraceMs?: number;
	/** Quiet time before a summary or suggestion runs; SERENITY_WORKER_DEBOUNCE_MS overrides it. */
	workerDebounceMs?: number;
	/** Claude Code's config dir, where adoptable sessions are found; defaults to CLAUDE_CONFIG_DIR or ~/.claude. */
	claudeConfigDir?: string;
	/** How often review requests are polled while a map is open; SERENITY_REVIEW_POLL_MS overrides it. */
	reviewPollMs?: number;
	/** How often open session PRs are polled while a map is open (ADR 0055). */
	prPollMs?: number;
	/** The first restart's delay after claude exits; SERENITY_RESPAWN_BASE_MS overrides it (ADR 0044). */
	respawnBaseMs?: number;
	/** How often the panes' markers and the key bindings are checked; SERENITY_TMUX_CHECK_MS overrides it (ADR 0051). */
	tmuxCheckMs?: number;
	/** The wait between two sessions restored after a restart; SERENITY_RESTORE_STAGGER_MS overrides it (ADR 0070). */
	restoreStaggerMs?: number;
	/** Repos whose map shows Slack; defaults to config (ADR 0023). */
	slackRepos?: string[];
	/** config.json, read at start and written by the settings panel (ADR 0058); tests point it elsewhere. */
	configPath?: string;
	/** How often Slack is read while such a map is open; SERENITY_SLACK_POLL_MS overrides it. */
	slackPollMs?: number;
	/** The setup steps' checks (ADR 0065); default to asking gh and claude. */
	setupChecks?: {
		github(): Promise<SetupStatus>;
		slack(on: boolean): Promise<SetupStatus>;
	};
}

/** Width of the agent pane when attached: the right ⅔ (ADR 0004). */
const ATTACH_PERCENT = 67;
/**
 * Claude fires no hooks until the folder trust prompt is answered, and every
 * new worktree is an untrusted folder; silence after this long means it waits.
 */
const DEFAULT_STARTUP_GRACE_MS = 5000;
/** A burst of hooks (tool calls, then Stop) yields one model call. */
const DEFAULT_WORKER_DEBOUNCE_MS = 1500;
/** Review requests fire no event, so an open map polls them this often (ADR 0071). */
const DEFAULT_REVIEW_POLL_MS = 60_000;
const DEFAULT_PR_POLL_MS = 60_000;
/** Neither do Slack messages. Each read is a model call, but a read already in flight is never doubled, so a slow one only skips ticks. */
const DEFAULT_SLACK_POLL_MS = 60_000;
/**
 * Ctrl+q depends on a pane option and a root binding that anything else on
 * the tmux server can change; they are checked this often (ADR 0051).
 */
const DEFAULT_TMUX_CHECK_MS = 5000;
/**
 * Sessions restored after a restart start one at a time, this far apart
 * (ADR 0070), so a big map does not start every claude at once.
 */
const DEFAULT_RESTORE_STAGGER_MS = 1500;
/** Messages of the master conversation sent to clients: the four shown and what PgUp scrolls back to (ADR 0041). */
const CONVERSATION_SHOWN = 50;

type Handlers = {
	[M in Method]: (
		params: Params<M>,
		peer: RpcPeer,
	) => Promise<Result<M>> | Result<M>;
};

const envNumber = (name: string, fallback: number) =>
	process.env[name] ? Number(process.env[name]) : fallback;

/** Why the daemon refuses a change from the panel, or null. */
function invalidChange(change: ConfigChange): string | null {
	switch (change.key) {
		case "model":
			return ["chat", "summarizer", "suggester"].includes(change.role) &&
				typeof change.value === "string" &&
				change.value.trim()
				? null
				: "a model needs a role and a name";
		case "maxTopics":
			return Number.isInteger(change.value) &&
				change.value >= MAX_TOPICS_RANGE[0] &&
				change.value <= MAX_TOPICS_RANGE[1]
				? null
				: `max topics is a whole number from ${MAX_TOPICS_RANGE[0]} to ${MAX_TOPICS_RANGE[1]}`;
		case "baseBranch": {
			const v = change.value;
			if (v === null) return change.scope === "repo" ? null : "no value";
			if (v === "default" || v === "current") return null;
			return typeof v === "object" &&
				typeof v.branch === "string" &&
				v.branch.trim()
				? null
				: "name a branch";
		}
		case "slack":
		case "restoreSessions":
			return typeof change.value === "boolean" ? null : "on or off";
	}
	return "unknown setting";
}

function describeChange(change: ConfigChange): string {
	const value = (v: unknown) => JSON.stringify(v);
	switch (change.key) {
		case "baseBranch":
			return change.scope === "repo"
				? `base branch for ${change.repo} = ${change.value === null ? "the global setting" : value(change.value)}`
				: `base branch = ${value(change.value)}`;
		case "model":
			return `${change.role} model = ${change.value}`;
		case "maxTopics":
			return `max topics = ${change.value}`;
		case "slack":
			return `Slack for ${change.repo} ${change.value ? "on" : "off"}`;
		case "restoreSessions":
			return `restore after restart ${change.value ? "on" : "off"}`;
	}
}

/** When a change takes effect, as the panel shows it after saving. */
function applies(change: ConfigChange): string {
	switch (change.key) {
		case "baseBranch":
			return "applies to new sessions";
		case "model":
			return change.role === "chat"
				? "the master chat switches after serenity restart"
				: "applies now";
		case "maxTopics":
			return "applies now";
		case "slack":
			return change.value
				? "Slack shows on this map now, and the master can read it from your next message"
				: "Slack is off on this map now, and for the master from your next message";
		case "restoreSessions":
			return change.value
				? "sessions lost to a restart or shutdown come back when their map opens"
				: "sessions lost to a restart or shutdown stay ended; Enter resumes one";
	}
}

export class Daemon {
	private server: Server | null = null;
	private readonly subscriptions = new Map<RpcPeer, Set<string>>();
	/** Each map's tmux pane, given when it subscribes; the master attaches there. */
	private readonly mapPanes = new Map<RpcPeer, string>();
	/** The repo each map whose user is typing shows (ADR 0047). */
	private readonly typing = new Map<RpcPeer, string>();
	/**
	 * repo → the attached session and the map pane it was joined into. For an
	 * adopted session, `clientTty` is the tmux client that was switched to it.
	 * Stored on every change, so a restart can detach it (ADR 0045).
	 */
	private readonly attached = new Map<string, Attachment>();
	private readonly tmux: Tmux;
	private readonly self = selfCommand();
	private readonly claudeCommand: string[];
	private readonly now: () => number;
	private readonly log: (line: string) => void;
	private readonly startupGraceMs: number;
	private readonly respawnBaseMs: number;
	/** session id → when its claude was restarted, within RESPAWN_WINDOW_MS (ADR 0044). */
	private readonly respawns = new Map<string, number[]>();
	private readonly timers = new Set<ReturnType<typeof setTimeout>>();
	private readonly tmuxCheckMs: number;
	private tmuxCheck: ReturnType<typeof setInterval> | null = null;
	private readonly restoreStaggerMs: number;
	/** Each repo's latest restore after the tmux server went away (ADR 0070). */
	private readonly restores = new Map<string, RestoreReport>();
	/** Sessions being cleaned up now. */
	private readonly cleaning = new Set<string>();
	/** Repos whose restore is under way, so a second one does not start beside it. */
	private readonly restoring = new Set<string>();
	/** Server checks run one after another (ADR 0070). */
	private serverCheck: Promise<void> = Promise.resolve();
	private stopping = false;
	/** Binds Ctrl+q / Ctrl+w again when something removed them. */
	private readonly keys: SessionKeysKeeper;
	/** A check still waiting on tmux; the next one is skipped. */
	private checkingTmux = false;
	private readonly master: MasterSupervisor;
	private readonly fanout: Fanout;
	private readonly onboarding: Onboarding;
	private readonly gh: Gh;
	/** What the last setup check found, to act when a step gets connected. */
	private readonly setupSeen: { github?: boolean } = {};
	private readonly prs: PrWatcher;
	private readonly reviews: ReviewWatcher;
	private readonly prOverview: PrOverview;
	private readonly slack: SlackWatcher;
	private readonly advisor: SlackAdvisor;
	private readonly slackRepos: Set<string>;
	/** config.json as last read; the settings panel changes it (ADR 0058). */
	private config: Config;
	private readonly configFile: string;
	/** The master's models, changed in place so every worker reads the latest. */
	private readonly models: MasterModels;
	private maxTopics: number;
	/** The Slack MCP server entry, for the inbox worker and the chat. */
	private readonly slackMcp: Record<string, unknown>;
	private readonly observer: ClaudeObserver;
	/** Past Claude Code sessions to import (ADR 0064). */
	private readonly history: ClaudeHistory;
	/** session id → when its last hook arrived; the observer checks Claude's status against it. */
	private readonly hookAt = new Map<string, number>();
	/** Plan usage is per account, so the latest report covers every repo. */
	private usage: Usage | null = null;
	/** gh, git, tmux and Slack are per machine, so their health shows on every map (ADR 0043). */
	private readonly health: DependencyHealth;
	private readonly unhearDependencies: () => void;
	private stopped: (() => void) | null = null;
	readonly done: Promise<void>;

	constructor(private readonly opts: DaemonOptions) {
		this.tmux = opts.tmux ?? new Tmux();
		this.keys = new SessionKeysKeeper(this.tmux, (m) => this.log(m));
		this.claudeCommand = opts.claudeCommand ?? [
			process.env.SERENITY_CLAUDE_BIN ?? "claude",
		];
		this.now = opts.now ?? Date.now;
		this.startupGraceMs =
			opts.startupGraceMs ??
			envNumber("SERENITY_STARTUP_GRACE_MS", DEFAULT_STARTUP_GRACE_MS);
		this.respawnBaseMs =
			opts.respawnBaseMs ??
			envNumber("SERENITY_RESPAWN_BASE_MS", RESPAWN_BASE_MS);
		this.tmuxCheckMs =
			opts.tmuxCheckMs ??
			envNumber("SERENITY_TMUX_CHECK_MS", DEFAULT_TMUX_CHECK_MS);
		this.restoreStaggerMs =
			opts.restoreStaggerMs ??
			envNumber("SERENITY_RESTORE_STAGGER_MS", DEFAULT_RESTORE_STAGGER_MS);
		this.log =
			opts.log ??
			((line) => console.log(`${new Date().toISOString()} ${line}`));
		this.configFile = opts.configPath ?? configPath();
		const config = loadConfig(this.configFile);
		this.config = config;
		this.models = { ...(opts.models ?? config.models) };
		this.maxTopics = opts.maxTopics ?? config.maxTopics;
		const daemon = this;
		this.health = new DependencyHealth(() => {
			for (const repo of this.openRepos()) this.broadcast(repo);
		}, this.now);
		this.unhearDependencies = onDependency((dependency, problem) => {
			const before = this.health.issues().length;
			this.health.report(dependency, problem);
			if (problem && this.health.issues().length > before)
				this.log(`${dependency} keeps failing: ${problem}`);
		});
		this.slackRepos = new Set(opts.slackRepos ?? config.slack.repos);
		this.slackMcp = config.slack.mcp;
		const runner = opts.runner ?? new CliClaudeRunner(this.claudeCommand);
		this.master = new MasterSupervisor(
			{
				storage: opts.storage,
				now: this.now,
				log: this.log,
				broadcast: (repo) => this.broadcast(repo),
				update: (session, patch) => this.update(session, patch),
				kill: (session) => this.kill(session),
				open: (session) => this.open(session),
				reply: async (session, text) =>
					this.tmux.sendText(await this.requireLivePane(session), text),
				create: (params) => this.createSession(params),
				handoversDir: (repo) => handoversDir(opts.home, repo),
				shareSlackFile: (share) =>
					uploadSlackFile(
						{
							runner,
							model: this.models.summarizer,
							cwd: join(opts.home, "workers"),
							mcpConfig: JSON.stringify({
								mcpServers: { [SLACK_SERVER]: this.slackMcp },
							}),
						},
						share,
					),
				prOverview: (repo, pr) => this.prOverview.answer(repo, pr),
				discoverHistory: (filter) => this.history.discover(filter),
				importHistory: async (repo, ids) => {
					const imported = await this.history.import(ids, repo);
					if (imported.length) this.broadcast(repo);
					return imported;
				},
				pluginDir: masterPluginPath(opts.home),
				mcpConfig: (repo) => this.mcpConfig(repo),
				slack: (repo) =>
					this.slackRepos.has(repo) ? this.slackInbox(repo) : null,
				workerCwd: join(opts.home, "workers"),
				models: this.models,
				get maxTopics() {
					return daemon.maxTopics;
				},
				debounceMs:
					opts.workerDebounceMs ??
					envNumber("SERENITY_WORKER_DEBOUNCE_MS", DEFAULT_WORKER_DEBOUNCE_MS),
			},
			runner,
		);
		this.gh = opts.gh ?? new Gh();
		this.prs = new PrWatcher({
			storage: opts.storage,
			gh: this.gh,
			reviewers: opts.reviewers ?? config.reviewers,
			change: (session, patch) => this.change(session, patch),
			broadcast: (repo) => this.broadcast(repo),
			propose: (session, kind, label, text, source) =>
				this.master.propose(session, kind, label, text, source),
			log: this.log,
			debounceMs:
				opts.workerDebounceMs ??
				envNumber("SERENITY_WORKER_DEBOUNCE_MS", DEFAULT_WORKER_DEBOUNCE_MS),
			watching: (repo) =>
				[...this.subscriptions.values()].some((repos) => repos.has(repo)),
			pollMs:
				opts.prPollMs ?? envNumber("SERENITY_PR_POLL_MS", DEFAULT_PR_POLL_MS),
		});
		this.fanout = new Fanout({
			storage: opts.storage,
			now: this.now,
			log: this.log,
			broadcast: (repo) => this.broadcast(repo),
			create: (params) => this.createSession(params),
			send: async (session, text) =>
				this.tmux.sendText(await this.requireLivePane(session), text),
		});
		this.onboarding = new Onboarding({
			storage: opts.storage,
			// Config `onboarding`, read again whenever the settings panel opens.
			enabled: () =>
				process.env.SERENITY_NO_ONBOARDING !== "1" && this.config.onboarding,
			currentBranch,
			create: (params, onId) => this.createSession(params, onId),
			now: this.now,
			log: this.log,
		});
		this.reviews = new ReviewWatcher({
			gh: this.gh,
			recovery: opts.storage.recovery,
			watching: (repo) =>
				[...this.subscriptions.values()].some((repos) => repos.has(repo)),
			broadcast: (repo) => this.broadcast(repo),
			onRequests: (repo) => this.adviseSlack(repo),
			log: this.log,
			now: this.now,
			pollMs:
				opts.reviewPollMs ??
				envNumber("SERENITY_REVIEW_POLL_MS", DEFAULT_REVIEW_POLL_MS),
		});
		this.prOverview = new PrOverview({
			storage: opts.storage,
			gh: this.gh,
			reviewRequests: (repo) => this.reviews.all(repo),
			now: this.now,
		});
		const models = this.models;
		const slackMcpConfig = JSON.stringify({
			mcpServers: { [SLACK_SERVER]: this.slackMcp },
		});
		this.advisor = new SlackAdvisor({
			runner,
			storage: opts.storage,
			get model() {
				return models.suggester;
			},
			get sendModel() {
				return models.summarizer;
			},
			cwd: join(opts.home, "workers"),
			mcpConfig: slackMcpConfig,
			reviews: (repo) => this.reviews.all(repo),
			sendText: async (session, text) =>
				this.tmux.sendText(await this.requireLivePane(session), text),
			startSession: (repo, name, brief) =>
				this.createSession({
					repo,
					name,
					cwd: repo,
					mode: "worktree",
					prompt: brief,
				}),
			refreshInbox: () => void this.slack.refresh(),
			broadcast: (repo) => this.broadcast(repo),
			log: this.log,
		});
		this.slack = new SlackWatcher({
			runner,
			get model() {
				return models.summarizer;
			},
			cwd: join(opts.home, "workers"),
			mcpConfig: slackMcpConfig,
			dismissals: opts.storage.slackDismissals,
			watching: () => this.openRepos().some((r) => this.slackRepos.has(r)),
			broadcast: () => {
				for (const repo of this.openRepos())
					if (this.slackRepos.has(repo)) this.broadcast(repo);
			},
			onInbox: () => {
				for (const repo of this.openRepos()) this.adviseSlack(repo);
			},
			log: this.log,
			now: this.now,
			pollMs:
				opts.slackPollMs ??
				envNumber("SERENITY_SLACK_POLL_MS", DEFAULT_SLACK_POLL_MS),
		});
		this.observer = new ClaudeObserver(
			{
				storage: opts.storage,
				tmux: this.tmux,
				now: this.now,
				change: (session, patch) => this.change(session, patch),
				broadcast: (repo) => this.broadcast(repo),
				markEnded: (session) => this.markEnded(session),
				lastHookAt: (id) => this.hookAt.get(id) ?? 0,
				bindSessionKeys: () => this.tmux.bindSessionKeys(this.detachCommand()),
				log: this.log,
			},
			opts.claudeConfigDir,
		);
		this.history = new ClaudeHistory(
			{ storage: opts.storage, now: this.now, log: this.log },
			opts.claudeConfigDir ?? claudeConfigDir(),
		);
		this.usage = opts.storage.recovery.get("usage");
		this.done = new Promise((resolve) => {
			this.stopped = resolve;
		});
	}

	async start(): Promise<void> {
		securePrivateState(this.opts.home);
		mkdirSync(join(this.opts.home, "workers"), { recursive: true });
		writeHookSettings(hookSettingsPath(this.opts.home), this.self);
		writeAgentMcpConfig(
			agentMcpPath(this.opts.home),
			this.self,
			this.opts.home,
		);
		writeMasterPlugin(masterPluginPath(this.opts.home));
		writeTutorialPlugin(tutorialPluginPath(this.opts.home));
		const path = socketPath(this.opts.home);
		if (existsSync(path)) rmSync(path);
		await this.recover();
		this.server = createServer((socket) => this.accept(new RpcPeer(socket)));
		await new Promise<void>((resolve, reject) => {
			this.server?.once("error", reject);
			this.server?.listen(path, resolve);
		});
		this.observer.start();
		this.master.start();
		void this.keepTmux();
		this.tmuxCheck = setInterval(() => void this.keepTmux(), this.tmuxCheckMs);
		this.tmuxCheck.unref?.();
		this.log(`serenityd ${BUILD_ID} listening on ${path} (pid ${process.pid})`);
	}

	/**
	 * Matches what storage says to what is still there after a crash or
	 * restart (ADR 0045): sessions whose pane closed meanwhile have ended,
	 * vanished worktrees are forgotten, attachments are kept only while both
	 * panes live, and timers lost with the old process start again.
	 */
	private async recover(): Promise<void> {
		const storage = this.opts.storage;
		const sessions = storage.sessions.listAll();
		const attached = storage.recovery.get("attached") ?? [];
		const server = await this.tmux.serverId().catch(() => undefined);
		const known = storage.recovery.get("tmuxServer");
		const serverLost = server !== undefined && serverGone(known, server);
		// The first start of a build that records the server (ADR 0070).
		const firstStart = known === null;
		let livePanes = new Set<string>();
		if (serverLost) {
			// Pane ids start again at %0: only a pane marked with its session counts.
			if (server) livePanes = await this.markedPanes(sessions);
		} else {
			const panes = new Set(
				[
					...sessions
						.filter((s) => s.status !== "dead" && s.status !== "archived")
						.map((s) => s.tmuxPane),
					...attached.map((a) => a.clientPane),
				].filter((p): p is string => !!p),
			);
			for (const pane of panes)
				if (await this.tmux.paneExists(pane)) livePanes.add(pane);
		}
		const plan = recoveryPlan({
			sessions,
			attached,
			livePanes,
			exists: existsSync,
			serverLost,
			...(firstStart && server && !serverLost
				? { serverStartedAt: serverStartedAt(server) }
				: {}),
			...(firstStart ? { bootedAt: await bootedAt() } : {}),
		});
		if (server !== undefined)
			storage.recovery.set("tmuxServer", server ?? NO_SERVER_KNOWN);
		const byId = new Map(sessions.map((s) => [s.id, s]));
		for (const id of plan.worktreeGone) {
			const session = storage.sessions.get(id);
			if (session) this.update(session, { worktree: null });
		}
		for (const id of plan.ended) {
			const session = storage.sessions.get(id);
			if (!session) continue;
			this.log(`${session.name} ended while the daemon was down`);
			this.markEnded(session);
		}
		for (const id of plan.interrupted) {
			const session = storage.sessions.get(id);
			if (session) this.interrupt(session);
		}
		for (const id of plan.catchUp) {
			const session = storage.sessions.get(id);
			if (!session) continue;
			this.log(
				`${session.name} was ended by an older build after this boot; restoring it`,
			);
			this.change(session, {
				exitNote: INTERRUPTED_NOTE,
				interrupted: { status: "idle", waitingOn: null, at: this.now() },
			});
		}
		for (const id of plan.park) {
			const s = byId.get(id);
			if (s?.tmuxPane)
				await this.tmux
					.park(s.tmuxPane, tmuxSessionName(s.repo), s.name)
					.catch((e: Error) => this.log(`park ${s.name}: ${e.message}`));
		}
		for (const a of plan.attached) this.attached.set(a.repo, a);
		this.saveAttached();
		for (const s of sessions) {
			const [last] = storage.events.listForSession(s.id, 1);
			if (last) this.hookAt.set(s.id, last.at);
		}
		for (const id of plan.watchStartup) this.watchStartup(id);
		this.log(
			`recovered ${sessions.length} sessions: ${plan.ended.length} ended, ${plan.interrupted.length + plan.catchUp.length} interrupted${serverLost ? " (the tmux server went away)" : ""}, ${plan.worktreeGone.length} worktrees gone, ${plan.attached.length} attached, ${plan.park.length} parked`,
		);
	}

	private saveAttached(): void {
		this.opts.storage.recovery.set("attached", [...this.attached.values()]);
	}

	async stop(): Promise<void> {
		this.stopping = true;
		this.unhearDependencies();
		for (const timer of this.timers) clearTimeout(timer);
		if (this.tmuxCheck) clearInterval(this.tmuxCheck);
		this.master.stop();
		this.prs.stop();
		this.reviews.stop();
		this.slack.stop();
		this.observer.stop();
		for (const peer of this.subscriptions.keys()) peer.close();
		await new Promise<void>((resolve) =>
			this.server ? this.server.close(() => resolve()) : resolve(),
		);
		rmSync(socketPath(this.opts.home), { force: true });
		this.opts.storage.close();
		this.stopped?.();
	}

	private accept(peer: RpcPeer): void {
		this.subscriptions.set(peer, new Set());
		peer.onClose(() => {
			this.subscriptions.delete(peer);
			const pane = this.mapPanes.get(peer);
			this.mapPanes.delete(peer);
			// A map that closes mid-word no longer holds topic moves.
			this.setTyping(peer, null);
			// The pane may outlive the map, as a shell; Shift+Enter is plain there again.
			if (pane)
				void this.tmux.unsetPaneOption(pane, "@serenity_map").catch(() => {});
		});
		peer.onRequest((method, params) => {
			const handler = this.handlers[method as Method] as
				| ((p: unknown, peer: RpcPeer) => unknown)
				| undefined;
			if (!handler)
				throw new RpcError(
					RpcErrorCode.MethodNotFound,
					`unknown method ${method}`,
				);
			return handler(params ?? {}, peer);
		});
	}

	state(repo: string): RepoState {
		return {
			repo,
			sessions: this.opts.storage.sessions.listByRepo(repo),
			attachedSessionId: this.attached.get(repo)?.sessionId ?? null,
			suggestions: this.opts.storage.suggestions.listPending(repo),
			conversation: this.opts.storage.conversation.listRecent(
				repo,
				CONVERSATION_SHOWN,
			),
			permissions: this.master.permissions(repo),
			master: this.master.state(repo),
			github: this.reviews.state(repo),
			usage: this.usage,
			averageWaitMs: averageWait(
				this.opts.storage.waits.listSince(repo, this.now() - WAIT_WINDOW_MS),
			),
			slack: this.slackRepos.has(repo)
				? { ...this.slackInbox(repo), suggestions: this.advisor.list(repo) }
				: null,
			pings: this.master.pings(repo),
			health: this.health
				.issues()
				.filter((i) => i.dependency !== "slack" || this.slackRepos.has(repo)),
			restore: this.restores.get(repo) ?? null,
		};
	}

	/** Slack as the repo's map shows it: messages that repeat a GitHub review request are out (ADR 0071). */
	private slackInbox(repo: string): SlackInbox {
		const inbox = this.slack.state();
		return { ...inbox, items: this.reviews.slackItems(repo, inbox.items) };
	}

	/** Suggestions for the Slack items the repo's map shows. */
	private adviseSlack(repo: string): void {
		if (!this.slackRepos.has(repo)) return;
		const { items, error } = this.slackInbox(repo);
		if (!error) this.advisor.onInbox(repo, items);
	}

	/** Repos with a map open. */
	private openRepos(): string[] {
		return [
			...new Set(
				[...this.subscriptions.values()].flatMap((repos) => [...repos]),
			),
		];
	}

	private broadcast(repo: string): void {
		const state = this.state(repo);
		for (const [peer, repos] of this.subscriptions)
			if (repos.has(repo)) peer.notify("state.changed", state);
	}

	private requireSession(id: string | undefined): Session {
		const session = id ? this.opts.storage.sessions.get(id) : null;
		if (!session)
			throw new RpcError(RpcErrorCode.InvalidParams, `no session ${id}`);
		return session;
	}

	/** Records whether a map's user types; a repo is typing while any of its maps is. */
	private setTyping(peer: RpcPeer, repo: string | null): void {
		const before = this.typing.get(peer);
		if (repo) this.typing.set(peer, repo);
		else this.typing.delete(peer);
		const typing = new Set(this.typing.values());
		for (const r of new Set([before, repo]))
			if (r) this.master.setTyping(r, typing.has(r));
	}

	private update(session: Session, patch: Partial<Session>): Session {
		const now = this.now();
		// The patch goes onto the stored row, not the caller's copy: one read
		// before an await would otherwise put back what others wrote since,
		// such as a PR the watcher just read (ADR 0055).
		const base = this.opts.storage.sessions.get(session.id) ?? session;
		const next = { ...base, ...patch, updatedAt: now };
		// A dismissal from NEEDS YOU lasts until the session's status changes
		// (ADR 0050), or, while it waits, until it asks something new (0057).
		if (
			next.status !== base.status ||
			(next.status === "waiting" &&
				(next.ask !== base.ask || next.waitingOn !== base.waitingOn))
		)
			next.dismissedAt = null;
		const { waitingSince, ended } = waitChange(base, next, now);
		next.waitingSince = waitingSince;
		this.opts.storage.transaction(() => {
			this.opts.storage.sessions.put(next);
			if (ended) this.opts.storage.waits.append(ended);
		});
		if (next.topic !== base.topic) this.childrenFollow(next);
		this.fanout.onSessionChanged(base, next);
		return next;
	}

	/** A parent's children move with it to its topic (ADR 0060). */
	private childrenFollow(parent: Session): void {
		for (const child of this.opts.storage.sessions.listByRepo(parent.repo))
			if (
				child.parentId === parent.id &&
				child.status !== "archived" &&
				child.topic !== parent.topic
			)
				this.update(child, {
					topic: parent.topic,
					topicCandidate: null,
					topicHeld: null,
				});
	}

	/** Updates a session and lets the master react (summaries, suggestions). */
	private change(session: Session, patch: Partial<Session>): Session {
		const prev = this.opts.storage.sessions.get(session.id) ?? session;
		const next = this.update(prev, patch);
		this.master.onSessionChanged(prev, next);
		if (next.lastAssistantMessage !== prev.lastAssistantMessage)
			this.advisor.onSessionChanged(next);
		return next;
	}

	private readonly handlers: Handlers = {
		hello: () => ({ daemonVersion: BUILD_ID, pid: process.pid }),

		"state.subscribe": ({ repo, clientPane }, peer) => {
			this.subscriptions.get(peer)?.add(repo);
			if (clientPane) {
				this.mapPanes.set(peer, clientPane);
				void this.bindMapKeys(clientPane);
			}
			// First boot: the learn-serenity tutorial joins the map (ADR 0062).
			void this.onboarding.mapOpened(repo);
			// After a restart, the sessions tmux lost come back (ADR 0070).
			void this.noticeServer()
				.catch(() => {})
				.then(() => this.restore(repo));
			this.prs.refreshRepo(repo);
			this.prs.watch(repo);
			this.reviews.watch(repo);
			if (this.slackRepos.has(repo)) {
				this.slack.watch();
				// A map opened after the last read still gets its suggestions.
				this.adviseSlack(repo);
			}
			return this.state(repo);
		},

		"session.create": (params) => this.createSession(params),

		"config.get": async ({ repo }) => {
			this.reloadConfig();
			return this.settingsView(repo);
		},

		"config.set": async ({ repo, change }) => {
			const problem = invalidChange(change);
			if (problem) throw new RpcError(RpcErrorCode.InvalidParams, problem);
			try {
				writeConfig([change], this.configFile);
			} catch (e) {
				throw new RpcError(RpcErrorCode.InvalidParams, (e as Error).message);
			}
			this.reloadConfig();
			this.log(`settings: ${describeChange(change)}`);
			if (change.key === "restoreSessions" && change.value)
				for (const r of this.openRepos()) void this.restore(r);
			return { view: await this.settingsView(repo), applies: applies(change) };
		},

		"setup.status": ({ repo }) => this.setupStatus(repo),

		"setup.pending": () => this.onboarding.setupPending(),

		"setup.done": () => {
			this.onboarding.setupClosed();
			return null;
		},

		"base.resolve": async ({ repo, override }) => {
			try {
				return await this.baseFor(repo, override);
			} catch (e) {
				throw new RpcError(RpcErrorCode.InvalidParams, (e as Error).message);
			}
		},

		"session.reply": async ({ id, text }) => {
			const pane = await this.requireLivePane(this.requireSession(id));
			await this.tmux.sendText(pane, text);
			return null;
		},

		"session.attach": async ({ id, clientPane }) => {
			await this.attach(this.requireSession(id), clientPane);
			return null;
		},

		"session.detach": async ({ pane, id, clientPane, master }) => {
			const sessionId = clientPane
				? [...this.attached.values()].find((a) => a.clientPane === clientPane)
						?.sessionId
				: id
					? this.requireSession(id).id
					: this.sessionInPane(pane)?.id;
			if (sessionId) await this.detach(sessionId, master);
			return null;
		},

		"session.discover": ({ repo }) => this.observer.candidates(repo),

		"session.adopt": ({ repo, claudeSessionIds }) =>
			this.observer.adopt(repo, claudeSessionIds),

		"history.discover": (filter) => this.history.discover(filter),
		"history.import": async ({ claudeSessionIds, repo }) => {
			const imported = await this.history.import(claudeSessionIds, repo);
			for (const r of new Set(imported.map((s) => s.repo))) this.broadcast(r);
			return imported;
		},
		"session.upgrade": async ({ id }) => {
			await this.upgrade(this.requireSession(id));
			return null;
		},

		"session.rename": ({ id, name }) =>
			this.rename(this.requireSession(id), name),

		"session.watch": ({ id, watched }) => {
			const session = this.requireSession(id);
			this.change(session, { watched });
			this.broadcast(session.repo);
			return null;
		},

		"session.dismiss": ({ id, mode = "seen" }) => {
			const session = this.requireSession(id);
			if (mode === "dismiss") {
				// x (ADR 0057): only out of NEEDS YOU. Its ◆ suggestion is
				// declined; queued replies have their own section and stay.
				const now = this.now();
				this.opts.storage.transaction(() => {
					for (const g of this.opts.storage.suggestions.listPending(
						session.repo,
					))
						if (g.sessionId === session.id && !isQueued(g))
							this.opts.storage.suggestions.put({
								...g,
								status: "declined",
								updatedAt: now,
							});
				});
				this.update(session, { dismissedAt: now });
				this.broadcast(session.repo);
				return null;
			}
			if (session.status === "waiting")
				throw new RpcError(
					RpcErrorCode.InvalidParams,
					`${session.name} is waiting on you; attach to answer it`,
				);
			this.update(session, {
				dismissedAt: this.now(),
				...(session.status === "done" ? { watched: false } : {}),
			});
			this.broadcast(session.repo);
			return null;
		},

		"session.pin": ({ id, pinned }) => {
			const session = this.requireSession(id);
			if (session.status === "archived")
				throw new RpcError(
					RpcErrorCode.InvalidParams,
					`${session.name} is archived`,
				);
			// A pinned session is never done: it waits for its next task.
			this.change(session, {
				pinned,
				...(pinned && session.status === "done" ? { status: "idle" } : {}),
			});
			if (pinned) this.master.supersede(session.id, "cleanup");
			this.broadcast(session.repo);
			return null;
		},

		"session.cleanupPlan": async ({ id, choices }) =>
			cleanupPlan(
				this.requireSession(id),
				await this.cleanupFacts(this.requireSession(id)),
				choices,
			),

		"session.cleanup": async ({ id, choices }) => {
			await this.cleanup(this.requireSession(id), choices);
			return null;
		},

		"worktrees.leftovers": ({ repo }) => this.leftovers(repo),

		"worktrees.clean": async ({ id, choices }) => {
			const session = this.requireSession(id);
			if (!isOver(session))
				throw new RpcError(
					RpcErrorCode.InvalidParams,
					`${session.name} is ${session.pinned ? "pinned" : "live again"}; clean it up on the map with x`,
				);
			await this.cleanup(session, choices);
			return null;
		},

		"session.kill": async ({ id }) => {
			await this.kill(this.requireSession(id));
			return null;
		},

		"suggestion.accept": async ({ id, text, choices }) => {
			const suggestion = this.opts.storage.suggestions.get(id);
			if (suggestion?.status !== "pending")
				throw new RpcError(
					RpcErrorCode.InvalidParams,
					"that suggestion is no longer pending",
				);
			const session = this.requireSession(suggestion.sessionId);
			const settle = (status: "accepted" | "failed") =>
				this.opts.storage.suggestions.put({
					...suggestion,
					status,
					updatedAt: this.now(),
				});
			try {
				if (suggestion.kind === "reply") {
					const pane = await this.requireLivePane(session);
					await this.tmux.sendText(pane, text ?? suggestion.text ?? "");
				} else if (suggestion.kind === "approve") {
					if (session.waitingOn !== "permission")
						throw new RpcError(
							RpcErrorCode.InvalidParams,
							`${session.name} is no longer waiting on a permission prompt`,
						);
					// "1" picks "Yes" in Claude Code's numbered permission menu.
					await this.tmux.pressKey(await this.requireLivePane(session), "1");
				} else if (suggestion.kind === "fanout") {
					await this.fanout.accept(suggestion);
				} else if (suggestion.kind === "review") {
					if (session.pr?.state !== "OPEN")
						throw new RpcError(
							RpcErrorCode.InvalidParams,
							`${session.name} has no open PR`,
						);
					await this.gh.requestReview(
						workDir(session),
						session.pr.number,
						text ?? suggestion.text ?? "",
					);
					this.prs.schedule(session.id, 0);
				} else {
					await this.cleanup(session, choices);
				}
				settle("accepted");
			} catch (error) {
				settle("failed");
				throw error;
			} finally {
				this.broadcast(session.repo);
			}
			return null;
		},

		"suggestion.decline": ({ id }) => {
			const suggestion = this.opts.storage.suggestions.get(id);
			if (suggestion?.status === "pending") {
				this.opts.storage.suggestions.put({
					...suggestion,
					status: "declined",
					updatedAt: this.now(),
				});
				if (suggestion.kind === "fanout") this.fanout.declined(suggestion);
				this.broadcast(suggestion.repo);
			}
			return null;
		},

		"slack.accept": async ({ repo, itemId, text }) => {
			try {
				await this.advisor.accept(repo, itemId, text);
			} catch (error) {
				throw new RpcError(
					RpcErrorCode.InvalidParams,
					error instanceof Error ? error.message : String(error),
				);
			}
			return null;
		},

		"slack.decline": ({ repo, itemId }) => {
			this.advisor.decline(repo, itemId);
			return null;
		},

		"slack.dismiss": ({ channelId, ts, threadTs }) => {
			if (!channelId?.trim() || !ts?.trim())
				throw new RpcError(RpcErrorCode.InvalidParams, "no Slack message");
			this.slack.dismiss(channelId, ts, threadTs ?? null);
			return null;
		},

		"review.dismiss": ({ repo, number, requestedAt }) => {
			this.reviews.dismiss(repo, number, requestedAt);
			return null;
		},

		"master.message": ({ repo, text }) => {
			if (!text.trim())
				throw new RpcError(RpcErrorCode.InvalidParams, "empty message");
			this.master.message(repo, text.trim());
			return null;
		},

		"master.permission": ({ id, allow }) => {
			if (!this.master.answerPermission(id, allow))
				throw new RpcError(
					RpcErrorCode.InvalidParams,
					"that request is no longer pending",
				);
			return null;
		},

		"master.dismissPermission": ({ id }) => {
			if (!this.master.dismissPermission(id))
				throw new RpcError(
					RpcErrorCode.InvalidParams,
					"that request is no longer pending",
				);
			return null;
		},

		"agent.tool": ({ sessionId, name, args }) =>
			this.fanout.tool(sessionId, name, args),

		"master.tool": ({ repo, name, args }) =>
			this.master.handleTool(repo, name, args),

		"hook.event": ({ sessionId, kind, payload }) => {
			if (!isHookKind(kind))
				throw new RpcError(RpcErrorCode.InvalidParams, `unknown hook ${kind}`);
			const session = this.opts.storage.sessions.get(sessionId);
			if (!session) return null;
			const at = this.now();
			this.hookAt.set(sessionId, at);
			this.opts.storage.transaction(() => {
				this.opts.storage.events.append({
					sessionId,
					kind,
					payload,
					at,
				});
				this.change(session, reduceHook(session, kind, payload));
			});
			// A turn ended, or a push or gh pr ran: the PR may have changed.
			if (kind === "Stop" || (kind === "PostToolUse" && touchesPr(payload)))
				this.prs.schedule(session.id);
			this.broadcast(session.repo);
			return null;
		},

		"session.exited": ({ sessionId, code }) => {
			const session = this.opts.storage.sessions.get(sessionId);
			if (!session) return null;
			this.log(`${session.name} exited (code ${code ?? "unknown"})`);
			this.onExit(session, code);
			return null;
		},

		"usage.report": ({ rateLimits }) => {
			const usage = parseRateLimits(rateLimits, this.now());
			if (!usage) return null;
			const changed = usageChanged(this.usage, usage);
			this.usage = usage;
			this.opts.storage.recovery.set("usage", usage);
			if (changed) for (const repo of this.openRepos()) this.broadcast(repo);
			return null;
		},

		"map.typing": ({ repo, typing }, peer) => {
			this.setTyping(peer, typing ? repo : null);
			return null;
		},

		"daemon.shutdown": () => {
			setTimeout(() => void this.stop(), 10);
			return null;
		},
	};

	/**
	 * The shell command the Ctrl+q / Ctrl+w bindings run. tmux runs it with the server's
	 * environment, so the daemon's home and tmux socket are passed explicitly.
	 */
	private detachCommand(): string {
		const env = [`SERENITY_HOME=${this.opts.home}`];
		if (process.env.SERENITY_TMUX_SOCKET)
			env.push(`SERENITY_TMUX_SOCKET=${process.env.SERENITY_TMUX_SOCKET}`);
		return ["env", ...env, ...this.self, "detach"].map(shellQuote).join(" ");
	}

	/**
	 * The session whose pane this is. Pane ids start again at %0 when the tmux
	 * server restarts, so a live session wins over ended ones that had the
	 * same id, and a later one over an earlier one.
	 */
	private sessionInPane(pane: string | undefined): Session | undefined {
		const live = (s: Session) => s.status !== "dead" && s.status !== "archived";
		return this.opts.storage.sessions
			.listAll()
			.filter((s) => pane && s.tmuxPane === pane)
			.sort(
				(a, b) =>
					Number(live(b)) - Number(live(a)) || b.updatedAt - a.updatedAt,
			)[0];
	}

	/**
	 * Puts back what Ctrl+q depends on when something outside serenity
	 * removed it (ADR 0051): each live session's pane marker and the root key
	 * bindings. Each repair is logged. A pane is only marked again while it
	 * still runs that session's claude, since pane ids are reused after a
	 * tmux server restart.
	 */
	private async keepTmux(): Promise<void> {
		if (this.checkingTmux) return;
		this.checkingTmux = true;
		try {
			await this.checkTmux();
		} finally {
			this.checkingTmux = false;
		}
	}

	private async checkTmux(): Promise<void> {
		const storage = this.opts.storage;
		const live = storage.sessions
			.listAll()
			.filter(
				(s) => s.tmuxPane && s.status !== "dead" && s.status !== "archived",
			);
		if (!live.length && !this.mapPanes.size) return;
		try {
			await this.noticeServer();
			const panes = new Map(
				(await this.tmux.listPanes()).map((p) => [p.pane, p]),
			);
			const claudes = new Map(
				this.observer.processes().map((p) => [p.pid, p.pane]),
			);
			for (const session of live) {
				const pane = panes.get(session.tmuxPane as string);
				if (!pane || pane.session === session.id) continue;
				const ours =
					session.tracking === "hooks"
						? pane.command.includes(AGENT_WRAPPER)
						: !!session.claudePid &&
							claudes.get(session.claudePid) === pane.pane;
				// Read again: it may have ended or moved while tmux answered.
				const now = storage.sessions.get(session.id);
				if (
					!ours ||
					!now ||
					now.tmuxPane !== pane.pane ||
					now.status === "dead" ||
					now.status === "archived"
				)
					continue;
				await this.tmux.setPaneOption(pane.pane, "@serenity_session", now.id);
				this.log(
					`${now.name}: pane ${pane.pane} had lost its @serenity_session marker${pane.session ? ` (it was ${pane.session})` : ""}; set it again`,
				);
			}
			await this.keys.check(this.detachCommand());
		} catch {
			// tmux failing shows in the dependency health (ADR 0043).
		}
	}

	/**
	 * Marks the map pane and binds Ctrl+q / Ctrl+w before any session is
	 * attached. Extended keys let tmux tell Shift+Enter from Enter.
	 */
	private async bindMapKeys(pane: string): Promise<void> {
		try {
			await this.tmux.setPaneOption(pane, "@serenity_map", "1");
			await this.tmux.bindSessionKeys(this.detachCommand());
			await this.tmux.enableClaudeKeys();
		} catch (e) {
			this.log(`tmux map keys: ${(e as Error).message}`);
		}
	}

	/**
	 * `--mcp-config` for a repo's master chat: `serenity mcp <repo>` (ADR
	 * 0008), and Slack when the repo has it on (ADR 0023).
	 */
	private mcpConfig(repo: string): string {
		const [command, ...args] = this.self;
		return JSON.stringify({
			mcpServers: {
				serenity: {
					type: "stdio",
					command,
					args: [...args, "mcp", repo],
					env: { SERENITY_HOME: this.opts.home },
				},
				...(this.slackRepos.has(repo) ? { [SLACK_SERVER]: this.slackMcp } : {}),
			},
		});
	}

	/** The session's pane id; if the pane is gone, the session is marked ended. */
	private async requireLivePane(session: Session): Promise<string> {
		const pane = session.tmuxPane;
		if (pane && (await this.tmux.paneExists(pane))) return pane;
		this.markEnded(session);
		throw new RpcError(RpcErrorCode.InvalidParams, `${session.name} has ended`);
	}

	private markEnded(session: Session, exitNote?: string): void {
		if (this.attached.get(session.repo)?.sessionId === session.id) {
			this.attached.delete(session.repo);
			this.saveAttached();
		}
		if (session.status !== "dead" && session.status !== "archived")
			this.change(session, {
				status: "dead",
				ask: null,
				waitingOn: null,
				subagents: [],
				...(exitNote ? { exitNote } : {}),
			});
		this.broadcast(session.repo);
	}

	/**
	 * Claude exited in a session's pane without serenity ending it: restart it
	 * there, continuing the conversation, after a backoff; or, if it never
	 * started or keeps exiting, end the session with the reason (ADR 0044).
	 */
	private onExit(session: Session, code: number | null): void {
		const now = this.now();
		const recent = (this.respawns.get(session.id) ?? []).filter(
			(at) => now - at < RESPAWN_WINDOW_MS,
		);
		const decision = respawnDecision(
			session,
			code,
			recent.length,
			this.respawnBaseMs,
		);
		if (decision.kind === "ignore") return;
		if (decision.kind === "end") {
			this.respawns.delete(session.id);
			this.log(`${session.name} ended: ${decision.reason}`);
			this.markEnded(session, decision.reason);
			// The pane stays after its command exits (remain-on-exit); close it.
			if (session.tmuxPane)
				void this.tmux.killPane(session.tmuxPane).catch(() => {});
			return;
		}
		this.respawns.set(session.id, [...recent, now]);
		this.change(session, {
			status: "idle",
			ask: null,
			waitingOn: null,
			subagents: [],
			exitNote: decision.note,
		});
		this.broadcast(session.repo);
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			void this.respawn(session.id).catch((e: Error) => {
				const current = this.opts.storage.sessions.get(session.id);
				if (current)
					this.markEnded(current, `claude could not restart: ${e.message}`);
			});
		}, decision.delayMs);
		this.timers.add(timer);
	}

	private async respawn(sessionId: string): Promise<void> {
		const session = this.opts.storage.sessions.get(sessionId);
		// Archived or killed meanwhile: leave it.
		if (!session || session.status === "archived" || session.status === "dead")
			return;
		if (!existsSync(session.cwd)) throw new Error(`${session.cwd} is gone`);
		const pane = await this.launchAgent(session, resumeArgs(session));
		this.change(session, { tmuxPane: pane });
		this.log(`restarted ${session.name} (pane ${pane})`);
		this.broadcast(session.repo);
	}

	/**
	 * Runs claude with `args` under serenity's hooks for `session`: in its
	 * pane if that is still there (an attached one stays attached), else in a
	 * new window. The pane outlives claude (remain-on-exit), so a restart can
	 * reuse it. Returns the pane id.
	 */
	private async launchAgent(
		session: Session,
		args: string[],
		prompt?: string,
	): Promise<string> {
		const env = {
			SERENITY_SESSION_ID: session.id,
			SERENITY_HOME: this.opts.home,
		};
		// The tutorial loads its skill, on every launch (ADR 0062).
		const plugins = this.onboarding.isTutorial(session.id)
			? ["--plugin-dir", tutorialPluginPath(this.opts.home)]
			: [];
		const command = agentCommand(
			[...this.claudeCommand, ...plugins, ...args],
			hookSettingsPath(this.opts.home),
			this.self,
			prompt,
			agentMcpPath(this.opts.home),
		);
		// A pane id from a server that went away may name another pane now.
		await this.noticeServer(session.id).catch(() => {});
		let pane = session.tmuxPane;
		if (pane && (await this.tmux.paneExists(pane))) {
			await this.tmux.respawnPane({ pane, cwd: session.cwd, env, command });
		} else {
			const tmuxSession = tmuxSessionName(session.repo);
			await this.tmux.ensureSession(tmuxSession, session.repo);
			pane = await this.tmux.newWindow({
				session: tmuxSession,
				name: session.name,
				cwd: session.cwd,
				env,
				command,
			});
		}
		await this.tmux.setPaneOption(pane, "@serenity_session", session.id);
		await this.tmux.setPaneOption(pane, "remain-on-exit", "on");
		// ensureSession may have started a new server; the panes live there now.
		await this.noticeServer(session.id).catch(() => {});
		return pane;
	}

	/** After the grace period, a session that never said hello is waiting on Claude's startup prompt. */
	private watchStartup(sessionId: string): void {
		const timer = setTimeout(() => {
			this.timers.delete(timer);
			const session = this.opts.storage.sessions.get(sessionId);
			if (!session || session.claudeSessionId || session.status !== "idle")
				return;
			this.update(session, {
				status: "waiting",
				ask: STARTUP_ASK,
				waitingOn: "startup",
			});
			this.broadcast(session.repo);
		}, this.startupGraceMs);
		this.timers.add(timer);
	}

	/** Detaches; with `master`, then presses Ctrl+w in the map so it focuses the master. */
	private async detach(sessionId: string, master = false): Promise<void> {
		const session = this.requireSession(sessionId);
		const known = this.attached.get(session.repo);
		const attached =
			known?.sessionId === sessionId ? known : await this.shownBeside(session);
		if (!attached) return;
		if (known === attached) {
			this.attached.delete(session.repo);
			this.saveAttached();
		}
		if (attached.clientTty) {
			// Adopted: its pane stays put; bring the client back to the map.
			if (await this.tmux.paneExists(attached.clientPane))
				await this.tmux
					.switchClient(attached.clientTty, attached.clientPane)
					.catch(() => {});
		} else if (
			session.tmuxPane &&
			(await this.tmux.paneExists(session.tmuxPane))
		) {
			await this.tmux.park(
				session.tmuxPane,
				tmuxSessionName(session.repo),
				session.name,
			);
		}
		if (await this.tmux.paneExists(attached.clientPane)) {
			await this.tmux.selectPane(attached.clientPane);
			if (master) await this.tmux.pressCtrlW(attached.clientPane);
		}
		this.prs.schedule(session.id, 0);
		this.broadcast(session.repo);
	}

	/**
	 * Where a session is shown when the daemon has no record of attaching it
	 * (it restarted since, or the user went to the agent's window in tmux):
	 * beside the map in its window, or on a client of its own. Ctrl+q then
	 * still gets back to the map.
	 */
	private async shownBeside(
		session: Session,
	): Promise<{ clientPane: string; clientTty?: string } | null> {
		const map = this.mapPaneFor(session.repo);
		const pane = session.tmuxPane;
		if (!map || !pane || !(await this.tmux.paneExists(pane))) return null;
		const [here, there] = await Promise.all([
			this.tmux.describePane(pane),
			this.tmux.describePane(map),
		]);
		if (here.session === there.session && here.window === there.window)
			return { clientPane: map };
		const clientTty = await this.tmux.clientShowing(pane);
		return clientTty ? { clientPane: map, clientTty } : null;
	}

	/** The pane of a map inside tmux showing `repo`, if any. */
	private mapPaneFor(repo: string): string | undefined {
		return [...this.mapPanes].find(([peer]) =>
			this.subscriptions.get(peer)?.has(repo),
		)?.[1];
	}

	private async cleanupFacts(
		session: Session,
		prs = new Map<string, Promise<PrInfo | null>>(),
	): Promise<CleanupFacts> {
		const alive =
			!!session.tmuxPane && (await this.tmux.paneExists(session.tmuxPane));
		return cleanupFacts(session, {
			sessions: this.opts.storage.sessions.listAll(),
			running: [...this.history.running().values()],
			// Just stopped by a cleanup, its claude may take a moment to go.
			alive: alive || this.cleaning.has(session.id),
			viewPr: (branch) => {
				const asked =
					prs.get(branch) ??
					this.gh.viewPr(session.repo, branch).then((l) => l.pr);
				prs.set(branch, asked);
				return asked;
			},
		}).then((facts) => ({ ...facts, alive }));
	}

	/**
	 * Stops the agent, removes its worktree and its merged branch, and
	 * archives the node (design 4b). Uncommitted work and unmerged commits
	 * are kept unless `choices` says to delete what the user was shown (ADR
	 * 0073). If the worktree or branch cannot be removed, the session stays on
	 * the map, ended, with the reason, and this throws it.
	 */
	private async cleanup(
		session: Session,
		choices: CleanupChoices = {},
	): Promise<void> {
		const refuse = (message: string) =>
			new RpcError(RpcErrorCode.InvalidParams, message);
		if (this.cleaning.has(session.id))
			throw refuse(`${session.name} is already being cleaned up`);
		const prs = new Map<string, Promise<PrInfo | null>>();
		const changed = `the work in ${session.name} changed since it was checked; nothing was deleted, look again`;
		const facts = await this.cleanupFacts(session, prs);
		if (
			(choices.discardChanges || choices.deleteBranch) &&
			choices.seen !== facts.seen
		)
			throw refuse(changed);
		const wanted = plannedRemovals(session, facts, choices);
		this.cleaning.add(session.id);
		const { worktree } = facts;
		try {
			await this.stopAgent(session, facts.alive);
			if (wanted.removeWorktree || wanted.deleteBranch) {
				// The agent worked on until it was stopped: look once more.
				const now = await this.cleanupFacts(session, prs);
				const still = plannedRemovals(session, now, choices);
				if (
					now.seen !== facts.seen ||
					still.removeWorktree !== wanted.removeWorktree ||
					still.deleteBranch !== wanted.deleteBranch
				)
					throw new Error(now.worktree?.blocked ?? changed);
			}
			if (wanted.removeWorktree && worktree) {
				await removeWorktree(session.repo, worktree, !!choices.discardChanges);
				this.log(`removed worktree ${worktree.path}`);
			}
			// The path is free now; another session's worktree may take it.
			if (worktree && (wanted.removeWorktree || !worktree.onDisk))
				this.update(session, { worktree: null });
			if (wanted.deleteBranch && session.branch)
				await deleteBranch(session.repo, session.branch);
		} catch (e) {
			const reason = e instanceof Error ? e.message : String(e);
			this.log(`cleanup of ${session.name} failed: ${reason}`);
			if (session.status !== "archived")
				this.change(session, {
					status: "dead",
					exitNote: `cleanup failed: ${reason}`,
					// The user ended it; a restore must not bring it back (ADR 0070).
					interrupted: null,
				});
			this.broadcast(session.repo);
			throw refuse(reason);
		} finally {
			this.cleaning.delete(session.id);
		}
		this.log(
			`cleaned up ${session.name}${worktree?.onDisk && !wanted.removeWorktree ? `; kept its worktree ${worktree.path}` : ""}`,
		);
		this.broadcast(session.repo);
	}

	/**
	 * The repo's worktrees whose session is over (ADR 0073), with what
	 * removing each would do. Those of pinned and live sessions are only
	 * counted, and ones no session was given are listed apart.
	 */
	private async leftovers(repo: string): Promise<Leftovers> {
		const common = await commonDir(repo);
		const entries = await listWorktrees(repo);
		const all = this.opts.storage.sessions.listAll();
		const repos = new Map<string, boolean>();
		for (const r of new Set(all.map((s) => s.repo)))
			repos.set(r, r === repo || (!!common && (await commonDir(r)) === common));
		// A path used twice belongs to the session that had it last.
		const owners = new Map<string, Session>();
		for (const s of all) {
			if (!s.worktree || !repos.get(s.repo) || !existsSync(s.worktree))
				continue;
			const path = real(s.worktree);
			const other = owners.get(path);
			if (!other || other.createdAt <= s.createdAt) owners.set(path, s);
		}
		const branchAt = (path: string) =>
			entries.find((e) => real(e.path) === path)?.branch ?? null;
		const over = [...owners].filter(([, s]) => isOver(s));
		const leftovers = await Promise.all(
			over.map(async ([path, s]): Promise<Leftover> => {
				const [facts, bytes] = await Promise.all([
					this.cleanupFacts(s),
					folderBytes(path),
				]);
				return {
					id: s.id,
					name: s.name,
					status: s.status as Leftover["status"],
					path: s.worktree as string,
					branch: branchAt(path),
					bytes,
					plan: cleanupPlan(s, facts),
				};
			}),
		);
		return {
			leftovers: leftovers.sort((a, b) => b.bytes - a.bytes),
			foreign: entries
				.slice(1)
				.filter((e) => existsSync(e.path) && !owners.has(real(e.path)))
				.map(({ path, branch }) => ({ path, branch })),
			inUse: owners.size - over.length,
		};
	}

	/**
	 * Joins the session's pane beside the map pane, or switches to an adopted
	 * one. A pinned session that ended, or one imported from Claude Code's
	 * history (ADR 0064), is resumed first.
	 */
	private async attach(found: Session, clientPane: string): Promise<void> {
		const session =
			found.pinned || found.origin === "imported" || found.interrupted
				? await this.resume(found)
				: found;
		const pane = await this.requireLivePane(session);
		const current = this.attached.get(session.repo);
		if (current) await this.detach(current.sessionId);
		await this.tmux.bindSessionKeys(this.detachCommand());
		await this.tmux
			.enableClaudeKeys()
			.catch((e: Error) => this.log(`tmux claude keys: ${e.message}`));
		if (session.origin === "adopted") {
			// Its pane stays in the user's own window; go there (ADR 0016).
			const clientTty = await this.tmux.clientShowing(clientPane);
			if (!clientTty)
				throw new RpcError(
					RpcErrorCode.InvalidParams,
					"no tmux client is showing the map",
				);
			await this.tmux.switchClient(clientTty, pane);
			this.attached.set(session.repo, {
				repo: session.repo,
				sessionId: session.id,
				clientPane,
				clientTty,
			});
		} else {
			await this.tmux.joinRight(pane, clientPane, ATTACH_PERCENT);
			this.attached.set(session.repo, {
				repo: session.repo,
				sessionId: session.id,
				clientPane,
			});
		}
		this.saveAttached();
		this.prs.schedule(session.id, 0);
		this.broadcast(session.repo);
	}

	/**
	 * Brings back a pinned session whose pane is gone in a new window of its
	 * own, continuing its conversation with `claude --resume` (ADR 0022). An
	 * imported one comes back as serenity's, under its hooks, and so does one
	 * the tmux server took with it (ADR 0070).
	 */
	private async resume(session: Session): Promise<Session> {
		if (session.status === "archived") return session;
		if (session.tmuxPane && (await this.tmux.paneExists(session.tmuxPane)))
			return session;
		if (!existsSync(session.cwd))
			throw new RpcError(
				RpcErrorCode.InvalidParams,
				`${session.name} cannot resume: ${session.cwd} is gone`,
			);
		// Two claudes on one conversation would interleave its transcript.
		const elsewhere =
			session.claudeSessionId &&
			this.history.running().get(session.claudeSessionId);
		if (elsewhere)
			throw new RpcError(
				RpcErrorCode.InvalidParams,
				`${session.name} is still open in another terminal (pid ${elsewhere.pid}); quit it there (/exit), then press Enter again`,
			);
		if (session.tracking === "observed") this.observer.forget(session.id);
		const pane = await this.launchAgent(
			{ ...session, tmuxPane: null },
			session.claudeSessionId ? ["--resume", session.claudeSessionId] : [],
		);
		this.respawns.delete(session.id);
		const next = this.change(session, {
			tmuxPane: pane,
			origin: "spawned",
			tracking: "hooks",
			claudePid: null,
			status: "idle",
			ask: null,
			waitingOn: null,
			exitNote: session.interrupted ? restoredNote(session.interrupted) : null,
			dismissedAt: null,
			interrupted: null,
		});
		this.watchStartup(session.id);
		this.log(`resumed ${session.name} in ${session.cwd} (pane ${pane})`);
		this.broadcast(session.repo);
		return next;
	}

	/**
	 * Panes still marked with the id of the session that names them. After
	 * the tmux server went away, only those are a session's: a new server
	 * reuses the old pane ids for other panes.
	 */
	private async markedPanes(sessions: Session[]): Promise<Set<string>> {
		const owner = new Map(
			sessions.filter((s) => s.tmuxPane).map((s) => [s.tmuxPane, s.id]),
		);
		const panes = await this.tmux.listPanes().catch(() => []);
		return new Set(
			panes
				.filter((p) => p.session && owner.get(p.pane) === p.session)
				.map((p) => p.pane),
		);
	}

	/**
	 * Checks the tmux server is the one the session panes were in (ADR 0070).
	 * When it went away (a reboot, a shutdown, tmux killed) while the daemon
	 * ran, its live sessions are interrupted, not ended, and the repos with a
	 * map open restore them. `launching` is a session whose pane is being
	 * made now, which is left alone. Checks run one at a time.
	 */
	private noticeServer(launching?: string): Promise<void> {
		const next = this.serverCheck.then(() => this.checkServer(launching));
		this.serverCheck = next.catch(() => {});
		return next;
	}

	private async checkServer(launching?: string): Promise<void> {
		const storage = this.opts.storage;
		const server = await this.tmux.serverId();
		const known = storage.recovery.get("tmuxServer");
		if ((server ?? NO_SERVER_KNOWN) === known) return;
		if (serverGone(known, server)) {
			const sessions = storage.sessions
				.listAll()
				.filter(
					(s) =>
						s.id !== launching &&
						s.status !== "dead" &&
						s.status !== "archived",
				);
			const marked = server
				? await this.markedPanes(sessions)
				: new Set<string>();
			const repos = new Set<string>();
			for (const s of sessions) {
				if (s.tmuxPane && marked.has(s.tmuxPane)) continue;
				// Observed ones without a pane are the observer's to judge.
				if (s.tracking === "observed" && !s.tmuxPane) continue;
				const now = storage.sessions.get(s.id);
				if (!now || now.status === "dead" || now.status === "archived")
					continue;
				if (restorable(now)) this.interrupt(now);
				else this.markEnded({ ...now, tmuxPane: null });
				repos.add(now.repo);
			}
			if (repos.size)
				this.log(
					`the tmux server ${server ? "was replaced" : "went away"}; sessions there were interrupted`,
				);
			for (const repo of repos)
				if (this.openRepos().includes(repo)) void this.restore(repo);
		}
		storage.recovery.set("tmuxServer", server ?? NO_SERVER_KNOWN);
	}

	/**
	 * Marks a session whose pane went with the tmux server (ADR 0070): ended
	 * for now, keeping what it was doing, so restore can bring it back.
	 */
	private interrupt(session: Session): void {
		const interrupted = interruptedFrom(session, this.now());
		if (!interrupted) return;
		if (this.attached.get(session.repo)?.sessionId === session.id) {
			this.attached.delete(session.repo);
			this.saveAttached();
		}
		if (session.tracking === "observed") this.observer.forget(session.id);
		this.respawns.delete(session.id);
		this.change(session, {
			status: "dead",
			ask: null,
			waitingOn: null,
			subagents: [],
			tmuxPane: null,
			claudePid: null,
			exitNote: INTERRUPTED_NOTE,
			interrupted,
		});
		this.log(`${session.name} was interrupted: ${INTERRUPTED_NOTE}`);
		this.broadcast(session.repo);
	}

	/**
	 * Brings back a repo's interrupted sessions (ADR 0070), one at a time
	 * and staggered, each with `claude --resume` in its folder. One that
	 * cannot come back is left ended with why. Running it again, or while it
	 * runs, never starts a session twice.
	 */
	private async restore(repo: string): Promise<void> {
		if (!this.config.restoreSessions || this.restoring.has(repo)) return;
		const plan = restorePlan(
			this.opts.storage.sessions.listByRepo(repo),
			existsSync,
		);
		if (!plan.restore.length && !plan.skip.length) return;
		this.restoring.add(repo);
		const report: RestoreReport = {
			id: this.now(),
			pending: plan.restore.length,
			restored: [],
			failed: [],
		};
		this.restores.set(repo, report);
		const fail = (id: string, reason: string) => {
			const session = this.opts.storage.sessions.get(id);
			if (!session) return;
			report.failed.push({ name: session.name, reason });
			this.log(`${session.name} not restored: ${reason}`);
			this.change(session, {
				interrupted: null,
				exitNote: `not restored after a restart: ${reason}`,
			});
		};
		try {
			for (const { id, reason } of plan.skip) fail(id, reason);
			this.broadcast(repo);
			for (const [i, id] of plan.restore.entries()) {
				if (i) await this.pause(this.restoreStaggerMs);
				if (this.stopping) return;
				try {
					const name = await this.restoreOne(id);
					if (name) report.restored.push(name);
				} catch (e) {
					fail(id, (e as Error).message);
				}
				report.pending--;
				this.broadcast(repo);
			}
			this.log(
				`restored ${report.restored.length} sessions in ${repo}${report.failed.length ? `; ${report.failed.length} not restored` : ""}`,
			);
		} finally {
			report.pending = 0;
			this.restoring.delete(repo);
			this.broadcast(repo);
		}
	}

	/**
	 * Resumes one interrupted session; null if it is not one any more (Enter
	 * resumed it meanwhile). A pane already marked with its id, from a
	 * restore cut short, is taken back instead of opening a second one.
	 */
	private async restoreOne(id: string): Promise<string | null> {
		const session = this.opts.storage.sessions.get(id);
		if (!session?.interrupted || session.status !== "dead") return null;
		const mine = (await this.tmux.listPanes().catch(() => [])).find(
			(p) => p.session === session.id && p.command.includes(AGENT_WRAPPER),
		);
		if (mine) {
			this.change(session, {
				tmuxPane: mine.pane,
				origin: "spawned",
				tracking: "hooks",
				claudePid: null,
				status: "idle",
				exitNote: restoredNote(session.interrupted),
				interrupted: null,
			});
			this.log(`${session.name}: took back pane ${mine.pane}`);
			return session.name;
		}
		await this.resume(session);
		return session.name;
	}

	/** Waits `ms`; stop() cancels the wait with the other timers. */
	private pause(ms: number): Promise<void> {
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.timers.delete(timer);
				resolve();
			}, ms);
			this.timers.add(timer);
		});
	}

	/** The master's open_session: attach beside a map showing this repo. */
	private async open(session: Session): Promise<void> {
		const pane = this.mapPaneFor(session.repo);
		if (!pane)
			throw new RpcError(
				RpcErrorCode.InvalidParams,
				"no serenity map inside tmux is showing this repo",
			);
		await this.attach(session, pane);
	}

	/**
	 * Stops the agent and archives its node, which leaves the map for the
	 * archived list. Its worktree and branch stay; `serenity clean` removes
	 * those later.
	 */
	private async kill(session: Session): Promise<void> {
		const alive =
			!!session.tmuxPane && (await this.tmux.paneExists(session.tmuxPane));
		await this.stopAgent(session, alive);
		this.log(`killed ${session.name}`);
		this.broadcast(session.repo);
	}

	private async stopAgent(session: Session, alive: boolean): Promise<void> {
		if (this.attached.get(session.repo)?.sessionId === session.id)
			await this.detach(session.id);
		// Archive first, so the exit that killing the pane causes changes nothing.
		this.change(session, {
			status: "archived",
			ask: null,
			waitingOn: null,
			tmuxPane: null,
		});
		if (alive && session.tmuxPane) {
			if (session.tracking === "observed") {
				// The user's own pane: stop claude, keep their shell and window.
				await this.tmux
					.unsetPaneOption(session.tmuxPane, "@serenity_session")
					.catch(() => {});
				if (session.claudePid) stopProcess(session.claudePid);
			} else await this.tmux.killPane(session.tmuxPane).catch(() => {});
		}
	}

	/**
	 * Restarts an adopted session in place with `claude --resume` under
	 * serenity's hooks, for full status (ADR 0016). Only while Claude is idle,
	 * so no turn is cut short.
	 */
	private async upgrade(session: Session): Promise<void> {
		if (session.tracking !== "observed" || !session.claudeSessionId)
			throw new RpcError(
				RpcErrorCode.InvalidParams,
				`${session.name} already reports through serenity's hooks`,
			);
		await this.observer.sweep();
		const fresh = this.requireSession(session.id);
		const pane = await this.requireLivePane(fresh);
		if (fresh.status !== "idle" && fresh.status !== "done")
			throw new RpcError(
				RpcErrorCode.InvalidParams,
				`${fresh.name} is busy; restart it once it is idle`,
			);
		this.observer.forget(fresh.id);
		this.change(fresh, { tracking: "hooks", claudePid: null });
		await this.launchAgent({ ...fresh, tmuxPane: pane }, [
			"--resume",
			fresh.claudeSessionId as string,
		]);
		this.log(`restarted ${fresh.name} under serenity's hooks`);
		this.broadcast(fresh.repo);
	}

	/** A valid session name no live session in the repo uses; throws otherwise (ADR 0063). */
	private freeName(repo: string, raw: string, self?: string): string {
		const checked = checkSessionName(
			raw,
			this.opts.storage.sessions.listByRepo(repo),
			self,
		);
		if ("error" in checked)
			throw new RpcError(RpcErrorCode.InvalidParams, checked.error);
		return checked.name;
	}

	/**
	 * Renames a session and, for one serenity spawned, its tmux window. An
	 * imported session's window is the user's, so it keeps its name; the
	 * branch and worktree keep theirs too.
	 */
	private async rename(session: Session, raw: string): Promise<Session> {
		const name = this.freeName(session.repo, raw, session.id);
		if (name === session.name) return session;
		const next = this.update(session, { name });
		const attached = this.attached.get(session.repo)?.sessionId === session.id;
		// While attached the pane sits in the map's window; detach parks it
		// under the new name.
		if (session.origin === "spawned" && session.tmuxPane && !attached)
			await this.tmux.renameWindow(session.tmuxPane, name).catch(() => {});
		this.log(`renamed ${session.name} to ${name}`);
		this.broadcast(session.repo);
		return next;
	}

	/**
	 * Reads config.json again and applies what can change live (ADR 0058):
	 * the models of the master's workers, max topics and Slack per repo.
	 * Settings a test passed in as options stay as passed.
	 */
	private reloadConfig(): void {
		const next = loadConfig(this.configFile);
		this.config = next;
		if (!this.opts.models) Object.assign(this.models, next.models);
		if (this.opts.maxTopics === undefined) this.maxTopics = next.maxTopics;
		if (!this.opts.slackRepos) {
			const before = new Set(this.slackRepos);
			this.slackRepos.clear();
			for (const repo of next.slack.repos) this.slackRepos.add(repo);
			// The master gets or loses its Slack tools with its next message.
			for (const repo of new Set([...before, ...this.slackRepos]))
				if (before.has(repo) !== this.slackRepos.has(repo))
					this.master.refresh(repo);
			for (const repo of this.openRepos()) {
				const on = this.slackRepos.has(repo);
				if (on === before.has(repo)) continue;
				if (on) {
					this.slack.watch();
					this.adviseSlack(repo);
				}
				this.broadcast(repo);
			}
		}
	}

	/** Where a new worktree in `repo` branches off now (ADR 0058). */
	private baseFor(repo: string, override?: string): Promise<ResolvedBase> {
		return resolveBase(repo, baseSettingFor(this.config, repo), override);
	}

	/**
	 * The setup steps, checked now (ADR 0065). A step that just got connected
	 * is put to use at once: PRs are read again, Slack is read again.
	 */
	private async setupStatus(repo: string): Promise<SetupStatus[]> {
		const on = this.slackRepos.has(repo);
		const [github, slack] = await Promise.all([
			this.opts.setupChecks?.github() ?? githubStatus(),
			this.opts.setupChecks?.slack(on) ??
				slackStatus({
					claude: this.claudeCommand,
					workers: join(this.opts.home, "workers"),
					on,
					user: this.slack.user(),
				}),
		]);
		if (github.connected && this.setupSeen.github === false)
			this.prs.refreshRepo(repo);
		if (slack.connected && on && this.slack.state().error)
			this.slack.refreshNow();
		this.setupSeen.github = github.connected;
		return [github, slack];
	}

	private async settingsView(repo: string): Promise<SettingsView> {
		const resolved = await this.baseFor(repo).catch(
			(e: Error): ResolvedBase => ({
				ref: "HEAD",
				branch: "HEAD",
				notice: e.message,
			}),
		);
		return {
			path: this.configFile,
			baseBranch: {
				global: this.config.baseBranch,
				repo: this.config.repos[repoKey(repo)]?.baseBranch ?? null,
				resolved,
			},
			models: { ...this.models },
			maxTopics: this.maxTopics,
			slack: this.slackRepos.has(repo),
			restoreSessions: this.config.restoreSessions,
		};
	}

	/** `onId` gets the new session's id before claude launches. */
	private async createSession(
		params: CreateSessionParams,
		onId?: (id: string) => void,
	): Promise<Session> {
		const { repo, mode } = params;
		const name = this.freeName(repo, params.name);

		const branch = params.branch?.trim() || name;
		let cwd = params.cwd;
		let worktree: string | null = null;
		let base: ResolvedBase | null = null;
		if (mode === "worktree") {
			if (await branchExists(repo, branch)) {
				throw new RpcError(
					RpcErrorCode.InvalidParams,
					`branch ${branch} exists; use existing branch`,
				);
			}
			try {
				base = await this.baseFor(repo, params.base);
			} catch (e) {
				throw new RpcError(RpcErrorCode.InvalidParams, (e as Error).message);
			}
			if (base.notice) this.log(`${name}: ${base.notice}`);
			worktree = siblingWorktreePath(repo, name);
			await addWorktree(repo, worktree, {
				newBranch: branch,
				base: base.ref,
			});
			cwd = worktree;
		} else if ((await currentBranch(params.cwd)) !== branch) {
			if (!(await branchExists(repo, branch)))
				throw new RpcError(RpcErrorCode.InvalidParams, `no branch ${branch}`);
			worktree = siblingWorktreePath(repo, name);
			await addWorktree(repo, worktree, { branch });
			cwd = worktree;
		}

		const id = randomUUID();
		const at = this.now();
		const session: Session = {
			id,
			repo,
			name,
			topic: params.topic ?? null,
			cwd,
			worktree,
			branch,
			ownsBranch: mode === "worktree",
			base: base ? { ref: base.ref, branch: base.branch } : null,
			pr: null,
			prError: null,
			tmuxPane: null,
			origin: "spawned",
			tracking: "hooks",
			claudePid: null,
			status: "idle",
			summary: null,
			ask: null,
			waitingOn: null,
			waitingSince: null,
			topicCandidate: null,
			topicHeld: null,
			lastPrompt: null,
			lastAssistantMessage: null,
			subagents: [],
			transcriptPath: null,
			claudeSessionId: null,
			watched: false,
			pinned: false,
			exitNote: null,
			dismissedAt: null,
			parentId: params.parentId ?? null,
			interrupted: null,
			createdAt: at,
			updatedAt: at,
		};
		onId?.(id);
		session.tmuxPane = await this.launchAgent(
			session,
			[],
			params.prompt?.trim() || undefined,
		);
		this.opts.storage.sessions.put(session);
		this.watchStartup(id);
		this.log(`created ${name} in ${cwd} (pane ${session.tmuxPane})`);
		this.broadcast(repo);
		return session;
	}
}

/**
 * Whether a session is finished with its worktree: archived, or ended with
 * nothing left to bring it back. Pinned and interrupted ones resume in it.
 */
function isOver(s: Session): boolean {
	return (
		s.status === "archived" ||
		(s.status === "dead" && !s.pinned && !s.interrupted)
	);
}

/** SIGTERM, ignoring a process that is already gone. */
function stopProcess(pid: number): void {
	try {
		process.kill(pid, "SIGTERM");
	} catch {}
}

/** When the machine booted, in ms, or undefined if it cannot be read (ADR 0070). */
async function bootedAt(): Promise<number | undefined> {
	try {
		if (process.platform === "linux")
			return parseBootTime(readFileSync("/proc/stat", "utf8"));
		return parseBootTime(await run(["sysctl", "-n", "kern.boottime"]));
	} catch {
		return undefined;
	}
}
