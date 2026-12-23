import { connect as netConnect, type Socket } from "node:net";
import type { BaseSetting, Config, ConfigChange } from "./config";
import type {
	HookKind,
	HookPayload,
	ImportCandidate,
	RepoState,
	Session,
} from "./domain";
import type { HistoryFilter, HistoryResult } from "./history";
import type { SetupStatus } from "./setup";

/**
 * JSON-RPC 2.0 over a unix socket, one JSON message per line (ADR 0005).
 * Both ends are an RpcPeer: the daemon answers requests and pushes
 * notifications; clients do the reverse.
 */

export type SessionMode = "worktree" | "branch";

export interface CreateSessionParams {
	repo: string;
	name: string;
	/** Directory to run in when mode is "branch" and the branch is already checked out there. */
	cwd: string;
	mode: SessionMode;
	/** Branch to create (worktree) or to check out (branch). Defaults to the name. */
	branch?: string;
	/** Sent to the agent as its first prompt. */
	prompt?: string;
	/** The session whose request_sessions asked for this one (ADR 0060). */
	parentId?: string;
	/** Topic to start under; a child starts under its parent's. */
	topic?: string | null;
	/**
	 * A branch to start this one worktree from instead of the setting
	 * (ADR 0058); refused if it exists neither locally nor on origin.
	 */
	base?: string;
}

/** Where a new worktree would branch off, and why (ADR 0058). */
export interface ResolvedBase {
	/** What `git worktree add` starts from, e.g. "origin/main" or "develop". */
	ref: string;
	/** The branch a PR would target, e.g. "main". */
	branch: string;
	/** Set when the setting could not be followed and the repo default was used. */
	notice: string | null;
}

/** What the settings panel shows (ADR 0058). */
export interface SettingsView {
	/** The config file, as shown in the panel's title. */
	path: string;
	baseBranch: {
		global: BaseSetting;
		/** This repo's own setting; null when it follows the global one. */
		repo: BaseSetting | null;
		/** Where a new session in this repo would branch off now. */
		resolved: ResolvedBase;
	};
	models: Config["models"];
	maxTopics: number;
	/** Slack on this repo's map. */
	slack: boolean;
	/** Sessions come back after a restart or shutdown (ADR 0070). */
	restoreSessions: boolean;
}

/** What cleaning up a session would do, computed by serenity, not the model (ADR 0008). */
export interface CleanupPlan {
	/** Each step, e.g. "stop the session api-auth". */
	steps: string[];
	/** Facts that decide safety, e.g. "no uncommitted changes". */
	safety: string[];
	/** False when work is kept behind or would be lost; the UI then asks via the Confirm overlay. */
	safe: boolean;
	/**
	 * What deleting the kept worktree would lose for good, one line each: git
	 * status lines, and commits no branch holds. Empty when nothing would be.
	 */
	changes: string[];
	/** Unmerged commits only the kept branch has (on no remote), one line each. */
	commits: string[];
	/** The worktree is kept only because of `changes`; `discardChanges` deletes it. */
	canDiscard: boolean;
	/** The branch is kept only because it is unmerged; `deleteBranch` deletes it. */
	canDeleteBranch: boolean;
	/** The choices these steps include. */
	choices: { discardChanges: boolean; deleteBranch: boolean };
	/** Whether the steps remove the worktree folder. */
	removesWorktree: boolean;
	/** Identifies the work seen; a choice to delete it is refused once it changed. */
	seen: string;
}

/** What the user explicitly chose to delete in a cleanup; both default to keep (ADR 0073). */
export interface CleanupChoices {
	/** Delete the worktree with its uncommitted work. */
	discardChanges?: boolean;
	/** Delete the branch with its unmerged commits. */
	deleteBranch?: boolean;
	/** The plan's `seen` the choices were made on; required with either. */
	seen?: string;
}

/** A worktree on disk whose session has ended or is archived (`serenity clean`). */
export interface Leftover {
	/** The session's id. */
	id: string;
	name: string;
	status: "archived" | "dead";
	path: string;
	/** Checked out there now; null when detached. */
	branch: string | null;
	bytes: number;
	/** What removing it does; `removesWorktree` is false when it holds work. */
	plan: CleanupPlan;
}

export interface Leftovers {
	leftovers: Leftover[];
	/** Linked worktrees of the repo no session was given: never touched. */
	foreign: { path: string; branch: string | null }[];
	/** Worktrees of pinned and live sessions, left out. */
	inUse: number;
}

/** A tool call from the master chat, forwarded by `serenity mcp`. */
export interface MasterToolResult {
	text: string;
	isError?: boolean;
}

export interface Methods {
	hello: {
		params: { clientVersion: string };
		result: { daemonVersion: string; pid: number };
	};
	/** clientPane: the map's tmux pane, where the master's open_session attaches. */
	"state.subscribe": {
		params: { repo: string; clientPane?: string };
		result: RepoState;
	};
	"session.create": { params: CreateSessionParams; result: Session };
	"session.reply": { params: { id: string; text: string }; result: null };
	"session.attach": {
		params: { id: string; clientPane: string };
		result: null;
	};
	/**
	 * Detach by the agent's pane (the tmux Ctrl+q binding), by session id, or
	 * whatever is attached beside a map pane (clientPane: the map is exiting).
	 * `master` (the Ctrl+w binding) then focuses the master in the map.
	 */
	"session.detach": {
		params: {
			pane?: string;
			id?: string;
			clientPane?: string;
			master?: boolean;
		};
		result: null;
	};
	"hook.event": {
		params: { sessionId: string; kind: HookKind; payload: HookPayload };
		result: null;
	};
	/** Sent by the agent's wrapper shell when claude exits, for any reason. */
	"session.exited": {
		params: { sessionId: string; code: number | null };
		result: null;
	};
	/** Claude sessions running in tmux in this repo that the map does not track (ADR 0016). */
	"session.discover": { params: { repo: string }; result: ImportCandidate[] };
	"session.adopt": {
		params: { repo: string; claudeSessionIds: string[] };
		result: Session[];
	};
	/**
	 * Past Claude Code sessions not on any map (ADR 0064), from their
	 * transcripts; every repo's when `repo` is left out.
	 */
	"history.discover": { params: HistoryFilter; result: HistoryResult };
	/**
	 * Puts past sessions on their repos' maps, ended until Enter resumes
	 * them. `repo`: the map asking, whose key wins for its own repo.
	 */
	"history.import": {
		params: { claudeSessionIds: string[]; repo?: string };
		result: Session[];
	};
	/** Restarts an adopted session with `claude --resume` under serenity's hooks. */
	"session.upgrade": { params: { id: string }; result: null };
	/** Topics have no rename: only the master manages them (ADR 0012). */
	"session.rename": { params: { id: string; name: string }; result: Session };
	"session.watch": { params: { id: string; watched: boolean }; result: null };
	/**
	 * Takes a session out of NEEDS YOU until something new happens.
	 * `seen` (Enter, ADR 0050, the default): a watched, finished one also
	 * loses its watch; refused for a session waiting on the user.
	 * `dismiss` (x, ADR 0057): only hides it. Its pending ◆ suggestion is
	 * declined, its watch is kept, and a waiting one's prompt stays
	 * unanswered in its pane.
	 */
	"session.dismiss": {
		params: { id: string; mode?: "seen" | "dismiss" };
		result: null;
	};
	"session.pin": { params: { id: string; pinned: boolean }; result: null };
	"session.cleanupPlan": {
		params: { id: string; choices?: CleanupChoices };
		result: CleanupPlan;
	};
	"session.cleanup": {
		params: { id: string; choices?: CleanupChoices };
		result: null;
	};
	/** `serenity clean` (ADR 0073): worktrees left by ended and archived sessions. */
	"worktrees.leftovers": { params: { repo: string }; result: Leftovers };
	/** Removes one leftover; refused for a session that is pinned or live again. */
	"worktrees.clean": {
		params: { id: string; choices?: CleanupChoices };
		result: null;
	};
	"session.kill": { params: { id: string }; result: null };
	/** Runs a pending suggestion; `text` overrides a reply's text (the e key). */
	"suggestion.accept": {
		params: { id: string; text?: string; choices?: CleanupChoices };
		result: null;
	};
	"suggestion.decline": { params: { id: string }; result: null };
	/** y on a Slack item's suggestion (ADR 0024); `text` is the user's edit. */
	"slack.accept": {
		params: { repo: string; itemId: string; text?: string };
		result: null;
	};
	"slack.decline": { params: { repo: string; itemId: string }; result: null };
	/**
	 * x on a Slack item (ADR 0034): hides its thread or DM, up to now, from
	 * NEEDS YOU and the master for good (ADR 0072). Per account, so it leaves
	 * every repo's map. A TUI from before 0072 sends no `threadTs`.
	 */
	"slack.dismiss": {
		params: { channelId: string; ts: string; threadTs?: string };
		result: null;
	};
	/**
	 * x or Enter on a review request (ADR 0071): it leaves NEEDS YOU until the
	 * review is asked for again. `requestedAt` is that of the request shown.
	 */
	"review.dismiss": {
		params: { repo: string; number: number; requestedAt: number };
		result: null;
	};
	/** Claude's status line `rate_limits`, forwarded by `serenity statusline` (ADR 0020). */
	"usage.report": { params: { rateLimits: unknown }; result: null };
	/**
	 * Whether the map's user is typing: a text field has focus and holds text.
	 * Topic moves wait until they stop (ADR 0047).
	 */
	"map.typing": { params: { repo: string; typing: boolean }; result: null };
	"master.message": { params: { repo: string; text: string }; result: null };
	"master.permission": { params: { id: string; allow: boolean }; result: null };
	/**
	 * x on the master's permission request (ADR 0057): hidden from NEEDS YOU,
	 * neither allowed nor denied. It still times out as an unanswered one does.
	 */
	"master.dismissPermission": { params: { id: string }; result: null };
	"master.tool": {
		params: { repo: string; name: string; args: Record<string, unknown> };
		result: MasterToolResult;
	};
	/**
	 * A tool call from an agent session's own MCP server, `serenity
	 * mcp-agent` (ADR 0060), e.g. request_sessions.
	 */
	"agent.tool": {
		params: { sessionId: string; name: string; args: Record<string, unknown> };
		result: MasterToolResult;
	};
	/** The settings panel's values for this repo (Ctrl+, ADR 0058). */
	"config.get": { params: { repo: string }; result: SettingsView };
	/**
	 * Saves one change to config.json and applies it. `applies` says when it
	 * takes effect, e.g. "applies to new sessions".
	 */
	"config.set": {
		params: { repo: string; change: ConfigChange };
		result: { view: SettingsView; applies: string };
	};
	/** Each setup step's status (ADR 0065), checked now by asking gh and claude. */
	"setup.status": { params: { repo: string }; result: SetupStatus[] };
	/** Whether the first-boot Setup panel should open (ADR 0065); cheap, asked when a map opens. */
	"setup.pending": { params: Record<string, never>; result: boolean };
	/** The first-boot Setup panel was closed; it won't open by itself again. */
	"setup.done": { params: Record<string, never>; result: null };
	/** Where a new worktree would branch off; `override` as the dialog's Base field. */
	"base.resolve": {
		params: { repo: string; override?: string };
		result: ResolvedBase;
	};
	"daemon.shutdown": { params: Record<string, never>; result: null };
}

export interface Notifications {
	"state.changed": RepoState;
}

export type Method = keyof Methods;
export type Params<M extends Method> = Methods[M]["params"];
export type Result<M extends Method> = Methods[M]["result"];

export const RpcErrorCode = {
	ParseError: -32700,
	MethodNotFound: -32601,
	InvalidParams: -32602,
	Internal: -32603,
	Timeout: -32000,
	Closed: -32001,
} as const;

export class RpcError extends Error {
	constructor(
		readonly code: number,
		message: string,
	) {
		super(message);
		this.name = "RpcError";
	}
}

type Message =
	| { jsonrpc: "2.0"; id: number; method: string; params?: unknown }
	| { jsonrpc: "2.0"; method: string; params?: unknown }
	| { jsonrpc: "2.0"; id: number; result: unknown }
	| { jsonrpc: "2.0"; id: number; error: { code: number; message: string } };

type RequestHandler = (
	method: string,
	params: unknown,
) => Promise<unknown> | unknown;
type NotificationHandler = (method: string, params: unknown) => void;

interface Pending {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout> | null;
}

export class RpcPeer {
	private buffer = "";
	private nextId = 1;
	private readonly pending = new Map<number, Pending>();
	private requestHandler: RequestHandler | null = null;
	private notificationHandler: NotificationHandler | null = null;
	private readonly closeHandlers: Array<() => void> = [];
	private closed = false;

	constructor(private readonly socket: Socket) {
		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => this.receive(chunk));
		socket.on("error", () => this.shutdown());
		socket.on("close", () => this.shutdown());
	}

	request<M extends Method>(
		method: M,
		params: Params<M>,
		opts: { timeoutMs?: number } = {},
	): Promise<Result<M>> {
		if (this.closed)
			return Promise.reject(
				new RpcError(RpcErrorCode.Closed, "connection closed"),
			);
		const id = this.nextId++;
		return new Promise<Result<M>>((resolve, reject) => {
			const timer = opts.timeoutMs
				? setTimeout(() => {
						this.pending.delete(id);
						reject(new RpcError(RpcErrorCode.Timeout, `${method} timed out`));
					}, opts.timeoutMs)
				: null;
			this.pending.set(id, {
				resolve: resolve as (v: unknown) => void,
				reject,
				timer,
			});
			this.send({ jsonrpc: "2.0", id, method, params });
		});
	}

	notify<N extends keyof Notifications>(
		method: N,
		params: Notifications[N],
	): void {
		this.send({ jsonrpc: "2.0", method, params });
	}

	onRequest(handler: RequestHandler): void {
		this.requestHandler = handler;
	}

	onNotification(handler: NotificationHandler): void {
		this.notificationHandler = handler;
	}

	onClose(handler: () => void): void {
		if (this.closed) handler();
		else this.closeHandlers.push(handler);
	}

	get isClosed(): boolean {
		return this.closed;
	}

	close(): void {
		this.socket.end();
		this.shutdown();
	}

	private send(message: Message): void {
		if (this.closed) return;
		this.socket.write(`${JSON.stringify(message)}\n`);
	}

	private receive(chunk: string): void {
		this.buffer += chunk;
		let newline = this.buffer.indexOf("\n");
		while (newline !== -1) {
			const line = this.buffer.slice(0, newline).trim();
			this.buffer = this.buffer.slice(newline + 1);
			if (line) this.dispatch(line);
			newline = this.buffer.indexOf("\n");
		}
	}

	private dispatch(line: string): void {
		let message: Message;
		try {
			message = JSON.parse(line);
		} catch {
			this.send({
				jsonrpc: "2.0",
				id: 0,
				error: { code: RpcErrorCode.ParseError, message: "invalid JSON" },
			});
			return;
		}
		if ("method" in message) {
			if ("id" in message)
				void this.answer(message.id, message.method, message.params);
			else this.notificationHandler?.(message.method, message.params);
			return;
		}
		const pending = this.pending.get(message.id);
		if (!pending) return;
		this.pending.delete(message.id);
		if (pending.timer) clearTimeout(pending.timer);
		if ("error" in message)
			pending.reject(new RpcError(message.error.code, message.error.message));
		else pending.resolve(message.result);
	}

	private async answer(
		id: number,
		method: string,
		params: unknown,
	): Promise<void> {
		if (!this.requestHandler) {
			this.send({
				jsonrpc: "2.0",
				id,
				error: { code: RpcErrorCode.MethodNotFound, message: method },
			});
			return;
		}
		try {
			const result = await this.requestHandler(method, params);
			this.send({ jsonrpc: "2.0", id, result: result ?? null });
		} catch (error) {
			const code =
				error instanceof RpcError ? error.code : RpcErrorCode.Internal;
			const message = error instanceof Error ? error.message : String(error);
			this.send({ jsonrpc: "2.0", id, error: { code, message } });
		}
	}

	private shutdown(): void {
		if (this.closed) return;
		this.closed = true;
		for (const [, pending] of this.pending) {
			if (pending.timer) clearTimeout(pending.timer);
			pending.reject(new RpcError(RpcErrorCode.Closed, "connection closed"));
		}
		this.pending.clear();
		for (const handler of this.closeHandlers) handler();
	}
}

export function connectRpc(path: string, timeoutMs = 1000): Promise<RpcPeer> {
	return new Promise((resolve, reject) => {
		const socket = netConnect(path);
		const timer = setTimeout(() => {
			socket.destroy();
			reject(new RpcError(RpcErrorCode.Timeout, "connect timed out"));
		}, timeoutMs);
		socket.once("connect", () => {
			clearTimeout(timer);
			resolve(new RpcPeer(socket));
		});
		socket.once("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
	});
}
