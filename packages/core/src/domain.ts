import type { DependencyIssue } from "./health";
import type { PrInfo } from "./pr";
import type { GithubState } from "./review-requests";
import type { SlackState } from "./slack";

export const VERSION = "0.15.0"; // x-release-please-version

/** Set by scripts/build.ts: the commit and time of a compiled build. */
declare const SERENITY_BUILD: string | undefined;

/**
 * This exact build, e.g. "0.4.0+3f2a9c1.1029-1650", or "0.4.0+dev" when run
 * from source. Clients and daemon must match, so installing a new build
 * replaces the running daemon on the next connect (docs/dogfooding.md).
 */
export const BUILD_ID = `${VERSION}+${typeof SERENITY_BUILD === "string" ? SERENITY_BUILD : "dev"}`;

export type SessionStatus =
	| "waiting"
	| "working"
	| "idle"
	| "done"
	| "dead"
	| "archived";

export interface Session {
	id: string;
	/** Absolute path of the repo root this session belongs to; the map is scoped by it. */
	repo: string;
	name: string;
	/** Assigned by the master; null until it has placed the session. */
	topic: string | null;
	cwd: string;
	worktree: string | null;
	branch: string | null;
	/** serenity created the branch, so cleanup may delete it once merged. */
	ownsBranch: boolean;
	/**
	 * What a new worktree's branch started from (ADR 0058): the ref, e.g.
	 * "origin/develop", and the branch a PR would target, "develop". Null for
	 * sessions made before it was recorded, and on an existing branch.
	 */
	base: { ref: string; branch: string } | null;
	/** The branch's pull request, from gh (ADR 0011); null when there is none. */
	pr: PrInfo | null;
	/** Why PR status could not be read (gh missing, not logged in), or null. */
	prError: string | null;
	tmuxPane: string | null;
	/**
	 * "spawned": serenity started it in its own tmux window. "adopted": a
	 * claude the user already ran in their own tmux window (ADR 0016); its
	 * pane stays there and attaching switches to it. "imported": brought in
	 * from Claude Code's history (ADR 0064) and not resumed yet; it waits,
	 * ended, until Enter resumes it, which makes it "spawned".
	 */
	origin: SessionOrigin;
	/**
	 * Where status comes from: serenity's hooks, or, for an adopted session
	 * not yet restarted, Claude's own session file and transcript.
	 */
	tracking: SessionTracking;
	/** The claude process of an observed session; null otherwise. */
	claudePid: number | null;
	status: SessionStatus;
	/** ≤2 sentences, written by the master. */
	summary: string | null;
	/** One line: what the agent needs from the user. */
	ask: string | null;
	/** Why a waiting session waits; decides which suggestions apply. */
	waitingOn: WaitingOn | null;
	/** When the current wait on you began; null unless waiting. */
	waitingSince: number | null;
	/** A different topic the summarizer proposed once; adopted if proposed again. */
	topicCandidate: string | null;
	/**
	 * A topic move the summarizer settled on, held while the session works
	 * or the user types on the map; applied once neither is true (ADR 0047).
	 */
	topicHeld: string | null;
	lastPrompt: string | null;
	lastAssistantMessage: string | null;
	/**
	 * Subagents started and not yet stopped. A turn that ends while any run
	 * (background agents) is still working on their results.
	 */
	subagents: string[];
	transcriptPath: string | null;
	claudeSessionId: string | null;
	watched: boolean;
	/**
	 * Kept for reuse (ADR 0022): shown under the pinned topic, never marked
	 * done or offered a cleanup, and resumed on attach once it has ended.
	 */
	pinned: boolean;
	/**
	 * Why claude last exited without serenity ending it (ADR 0044): that it
	 * was restarted, or, on an ended session, why it was not.
	 */
	exitNote: string | null;
	/**
	 * When the user dismissed it from NEEDS YOU, with Enter (ADR 0050) or x
	 * (ADR 0057): it stays out until its status changes, a newer suggestion
	 * comes, or, while it waits, its prompt or question changes. Enter never
	 * dismisses a waiting session; x does. Null otherwise.
	 */
	dismissedAt: number | null;
	/**
	 * The session that asked for this one with request_sessions (ADR 0060):
	 * it is drawn under that parent, follows its topic, reports its turns to
	 * it and cannot fan out itself. Null for every other session.
	 */
	parentId: string | null;
	/**
	 * Its pane was lost with the tmux server (a reboot, a shutdown, tmux
	 * killed) while it was live, not ended by the user or claude (ADR 0070).
	 * The session shows as ended until it is restored with `claude --resume`;
	 * this keeps how it was then. Null for every other session.
	 */
	interrupted: Interrupted | null;
	createdAt: number;
	updatedAt: number;
}

/** What a session was doing when the tmux server holding its pane went away. */
export interface Interrupted {
	status: "idle" | "working" | "waiting";
	waitingOn: WaitingOn | null;
	at: number;
}

/**
 * The latest restore of sessions after the tmux server went away (ADR 0070),
 * shown as a notice on the map. `id` changes with each restore.
 */
export interface RestoreReport {
	id: number;
	/** Sessions still to restore; 0 once it is over. */
	pending: number;
	restored: string[];
	/** Sessions that could not be restored, by name, with why. */
	failed: { name: string; reason: string }[];
}

export type WaitingOn = "permission" | "question" | "startup";

export type SessionOrigin = "spawned" | "adopted" | "imported";

export type SessionTracking = "hooks" | "observed";

/** A claude found running in tmux that the map does not track yet (ADR 0016). */
export interface ImportCandidate {
	claudeSessionId: string;
	pid: number;
	tmuxPane: string;
	/** Where it runs, e.g. "guide:0 modals". */
	location: string;
	/** The name it would get on the map. */
	name: string;
	/** Claude's own title for the conversation, if any. */
	title: string | null;
	lastPrompt: string | null;
	cwd: string;
	branch: string | null;
	status: SessionStatus;
}

export const HOOK_KINDS = [
	"SessionStart",
	"UserPromptSubmit",
	"PreToolUse",
	"PostToolUse",
	"PermissionRequest",
	"Notification",
	"Stop",
	"SubagentStart",
	"SubagentStop",
	"SessionEnd",
] as const;

export type HookKind = (typeof HOOK_KINDS)[number];

export function isHookKind(value: string): value is HookKind {
	return (HOOK_KINDS as readonly string[]).includes(value);
}

/** The JSON Claude Code writes to a hook's stdin. Only the fields we read are typed. */
export interface HookPayload {
	session_id?: string;
	transcript_path?: string;
	cwd?: string;
	hook_event_name?: string;
	prompt?: string;
	message?: string;
	notification_type?: string;
	last_assistant_message?: string;
	tool_name?: string;
	/** Set on events from inside a subagent, and on SubagentStart/Stop. */
	agent_id?: string;
	[key: string]: unknown;
}

export interface HookEvent {
	id: number;
	sessionId: string;
	kind: HookKind;
	payload: HookPayload;
	at: number;
}

export type SuggestionKind =
	| "reply"
	| "approve"
	| "cleanup"
	| "review"
	/** Sessions an agent asked to start (ADR 0060); on the parent, in `sessions`. */
	| "fanout";

/** One session an agent's request_sessions asks for (ADR 0060). */
export interface FanoutSession {
	name: string;
	/** Its first prompt; self-contained, since it sees nothing of the parent. */
	prompt: string;
}

export type SuggestionStatus =
	| "pending"
	| "accepted"
	| "declined"
	| "superseded"
	| "failed";

/** A proposed action for one session; nothing runs until the user presses y (ADR 0008). */
export interface Suggestion {
	id: string;
	repo: string;
	sessionId: string;
	kind: SuggestionKind;
	/** The ◆ line, e.g. 'Reply "yes, set it to 15m"'. */
	label: string;
	/** The text to send for replies; the reviewer's login for reviews. */
	text: string | null;
	status: SuggestionStatus;
	/** worker and chat: the master's; agent: a session's own request_sessions (ADR 0060). */
	source: "worker" | "chat" | "agent";
	/** The sessions a fanout starts; absent on every other kind. */
	sessions?: FanoutSession[];
	createdAt: number;
	updatedAt: number;
}

export interface MasterMessage {
	id: number;
	repo: string;
	from: "you" | "master";
	text: string;
	at: number;
}

/** A session the master's chat asked to hear about when its turn ends (ADR 0032). */
export interface MasterWatch {
	sessionId: string;
	note: string;
	/** A Slack message the user confirmed, to go out once the session finishes. */
	slack: string | null;
	/** A handover doc the session was asked to write (ADR 0049); absent on older watches. */
	handover?: HandoverRequest | null;
}

/** Why the master asked for a handover: to start a follow-up session, or to give it to the user. */
export type HandoverPurpose = "copy" | "share";

export interface HandoverRequest {
	purpose: HandoverPurpose;
	/** The follow-up the doc's next steps are for, from the user's @copy. */
	for: string | null;
	/** When it was asked for; a doc written before is not this one. */
	requestedAt: number;
	/** Asked while it worked: the turn then running may end before it reads the request. */
	queued: boolean;
}

/** A handover doc a session wrote, copied into serenity's state (ADR 0049). */
export interface HandoverDoc {
	sessionId: string;
	sessionName: string;
	/** The copy under serenity's home, which outlives the worktree. */
	path: string;
	at: number;
	/** The session's last reply when it was copied; a newer reply makes the doc stale. */
	reply: string | null;
}

/** A message waiting to reach the master's chat: the user's, or serenity's own. */
export interface MasterOutboxItem {
	from: "you" | "serenity";
	text: string;
}

/** What the master keeps per repo across a daemon restart (ADR 0046). */
export interface MasterRecord {
	repo: string;
	/** The chat's Claude session, continued with --resume; null for a fresh one. */
	claudeSessionId: string | null;
	watches: MasterWatch[];
	/** Confirmed Slack messages released by a finished watch, each sent once. */
	released: string[];
	/** Messages not yet answered, oldest first; the first is in flight while the chat thinks. */
	outbox: MasterOutboxItem[];
	/** The newest handover doc of each session (ADR 0049); absent on older records. */
	handovers?: HandoverDoc[];
}

/** The master asking to use a tool outside its read-only set; shown at the top of NEEDS YOU. */
export interface MasterPermission {
	id: string;
	repo: string;
	toolName: string;
	/** One line describing the call, e.g. the command. */
	detail: string;
	at: number;
}

export interface MasterState {
	/** "thinking" while the chat or a worker is running. */
	status: "idle" | "thinking";
	/** Last failure (chat or worker), shown until the next success. */
	error: string | null;
	/** The chat's turn while one runs, so a long turn and a hung one look different (issue #106). */
	turn?: MasterTurn;
}

/** A running master chat turn. */
export interface MasterTurn {
	startedAt: number;
	/** The chat's last output (any stream line); startedAt until it has some. */
	lastOutputAt: number;
	/** What it waits on: the user's answer to a permission request, or one of serenity's tools. */
	waitingOn: "you" | "tool" | null;
}

/**
 * A message between the master and a session (ADR 0039): `session` when the
 * chat's send_reply typed into it, `master` when that session's turn ended
 * after it. The map pulses the receiving node for a moment.
 */
export interface Ping {
	sessionId: string;
	to: "session" | "master";
	at: number;
}

/** One stretch a session spent waiting on you, answered (ADR 0020). */
export interface Wait {
	repo: string;
	sessionId: string;
	startedAt: number;
	endedAt: number;
}

/** One of Claude's plan limits, as its status line reports it. */
export interface UsageWindow {
	/** 0–100. */
	usedPercent: number;
	/** Epoch ms; null when Claude did not say. */
	resetsAt: number | null;
}

/** The account's plan usage, from the latest status line of any session (ADR 0020). */
export interface Usage {
	/** The 5-hour session limit. */
	session: UsageWindow | null;
	/** The 7-day limit. */
	week: UsageWindow | null;
	/** When it was reported. */
	at: number;
}

/** What a client sees for one repo. */
export interface RepoState {
	repo: string;
	sessions: Session[];
	/** Session currently joined into a serenity window, if any. */
	attachedSessionId: string | null;
	/** Pending suggestions only. */
	suggestions: Suggestion[];
	/** The latest exchange with the master, oldest first. */
	conversation: MasterMessage[];
	permissions: MasterPermission[];
	master: MasterState;
	/** The gh user, and the review requests in NEEDS YOU (ADR 0071). */
	github: GithubState;
	/** Plan usage; null until a session's status line has reported it. */
	usage: Usage | null;
	/** Average wait on you over the last day; null when nothing waited. */
	averageWaitMs: number | null;
	/** Slack threads and mentions waiting on you; null when Slack is off for the repo (ADR 0023). */
	slack: SlackState | null;
	/** Messages between the master and sessions in the last few seconds, oldest first. */
	pings: Ping[];
	/** gh, git, tmux or Slack failing call after call (ADR 0043); empty when all answer. */
	health: DependencyIssue[];
	/** The latest restore after the tmux server went away (ADR 0070); null when none ran. */
	restore: RestoreReport | null;
}
