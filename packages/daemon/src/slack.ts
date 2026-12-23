import {
	type Backoff,
	backoffMs,
	parseSlackInbox,
	SLACK_INBOX_SCHEMA,
	SLACK_READ_TOOLS,
	type SlackDismissal,
	type SlackDismissalStore,
	type SlackInbox,
	type SlackItem,
	slackClosed,
	slackInboxPrompt,
	slackMessageKey,
} from "@serenity/core";
import type { ClaudeRunner } from "./claude";
import { reportDependency } from "./exec";

export interface SlackHost {
	runner: ClaudeRunner;
	model: string;
	/** Where the worker runs; not a repo, so nothing there is loaded. */
	cwd: string;
	/** `--mcp-config` JSON holding only the Slack server. */
	mcpConfig: string;
	/** What the user closed (ADR 0034, 0072); it never shows again. */
	dismissals: SlackDismissalStore;
	/** Whether any map of a repo with Slack on is open; polling stops when none is. */
	watching(): boolean;
	/** Sends the new state to every open map of a repo with Slack on. */
	broadcast(): void;
	/** After every successful read, changed or not. */
	onInbox(items: SlackItem[]): void;
	log(line: string): void;
	now(): number;
	pollMs: number;
	/** Between reads again after a failed one; defaults to SLACK_RETRY. */
	retryBackoff?: Backoff;
}

/** Opening a map reads Slack at most this often. */
const OPEN_REFRESH_MS = 15_000;
/** Reading Slack takes several tool calls. */
const INBOX_TIMEOUT_MS = 180_000;
/**
 * A failed read is tried again sooner than the next poll, further apart each
 * time and never later than the poll would (ADR 0043). Each read is a
 * Claude worker, so the first wait is long.
 */
const SLACK_RETRY: Backoff = { baseMs: 15_000, maxMs: 120_000 };

/**
 * The threads and mentions waiting on the user (ADR 0023). Slack is per
 * account, so one read serves every repo with Slack on. Nothing fires when
 * someone writes to the user, so like review requests it is polled: on
 * opening a map, then every `pollMs` while such a map is open.
 */
export class SlackWatcher {
	private current: SlackInbox = { items: [], error: null, checkedAt: null };
	private timer: ReturnType<typeof setInterval> | null = null;
	private inflight = false;
	/** Failed reads in a row. */
	private failures = 0;
	private retryTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly dismissed: SlackDismissal[];
	private me: string | null = null;

	constructor(private readonly host: SlackHost) {
		this.dismissed = host.dismissals.list();
	}

	state(): SlackInbox {
		return this.current;
	}

	/** The user's Slack name, from the last read that knew it (ADR 0065). */
	user(): string | null {
		return this.me;
	}

	/**
	 * Reads again now, whatever the last read was: Slack was just logged in to
	 * or turned on, and its "needs a login" should go at once.
	 */
	refreshNow(): void {
		void this.refresh();
	}

	/** A map of a repo with Slack on opened. */
	watch(): void {
		if (!this.timer)
			this.timer = setInterval(() => {
				if (this.host.watching()) return void this.refresh();
				if (this.timer) clearInterval(this.timer);
				this.timer = null;
			}, this.host.pollMs);
		const at = this.current.checkedAt ?? 0;
		if (this.host.now() - at >= OPEN_REFRESH_MS) void this.refresh();
	}

	async refresh(): Promise<void> {
		if (this.inflight) return;
		this.inflight = true;
		let next: SlackInbox;
		let failed = false;
		try {
			const raw = await this.host.runner.runJson({
				prompt: slackInboxPrompt(this.host.now(), this.dismissed),
				model: this.host.model,
				schema: SLACK_INBOX_SCHEMA,
				cwd: this.host.cwd,
				mcpConfig: this.host.mcpConfig,
				allowedTools: SLACK_READ_TOOLS,
				timeoutMs: INBOX_TIMEOUT_MS,
			});
			const inbox = parseSlackInbox(raw);
			if (!inbox) throw new Error("unusable answer");
			if (inbox.me) this.me = inbox.me;
			// The worker is told to skip dismissed messages; this makes sure.
			next = {
				items: this.undismissed(inbox.items),
				error: inbox.error,
				checkedAt: this.host.now(),
			};
		} catch (error) {
			failed = true;
			const message = error instanceof Error ? error.message : String(error);
			this.host.log(`slack inbox failed: ${message}`);
			// A failed read keeps the last items rather than blanking the section.
			next = {
				items: this.undismissed(this.current.items),
				error: `Slack: ${message.slice(0, 80)}`,
				checkedAt: this.host.now(),
			};
		} finally {
			this.inflight = false;
		}
		const changed =
			JSON.stringify({ ...next, checkedAt: 0 }) !==
			JSON.stringify({ ...this.current, checkedAt: 0 });
		this.current = next;
		reportDependency("slack", next.error);
		if (changed) this.host.broadcast();
		// A read that failed may pass; one that says "not logged in" waits for the poll.
		if (failed) this.retrySoon();
		else this.failures = 0;
		if (!next.error) this.host.onInbox(next.items);
	}

	private retrySoon(): void {
		if (this.retryTimer) clearTimeout(this.retryTimer);
		const backoff = this.host.retryBackoff ?? SLACK_RETRY;
		const maxMs = Math.min(backoff.maxMs, this.host.pollMs);
		// Never sooner than baseMs: a worker that failed fast is not rerun at once.
		const delay = Math.min(
			maxMs,
			Math.max(
				backoff.baseMs,
				backoffMs(this.failures++, { ...backoff, maxMs }),
			),
		);
		this.retryTimer = setTimeout(() => {
			this.retryTimer = null;
			if (this.host.watching()) void this.refresh();
		}, delay);
	}

	/**
	 * x on a Slack item (ADR 0034): it leaves NEEDS YOU now and for good,
	 * across restarts, with everything its thread or DM held by now. Only a
	 * message sent later shows (ADR 0072).
	 */
	dismiss(channelId: string, ts: string, threadTs: string | null): void {
		const key = slackMessageKey({ channelId, ts });
		if (!this.dismissed.some((d) => slackMessageKey(d) === key)) {
			const dismissal = { channelId, ts, threadTs, at: this.host.now() };
			this.host.dismissals.add(dismissal);
			this.dismissed.push(dismissal);
		}
		const items = this.undismissed(this.current.items);
		if (items.length === this.current.items.length) return;
		this.current = { ...this.current, items };
		this.host.broadcast();
		this.host.onInbox(items);
	}

	private undismissed(items: SlackItem[]): SlackItem[] {
		return items.filter((i) => !slackClosed(i, this.dismissed));
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		if (this.retryTimer) clearTimeout(this.retryTimer);
		this.retryTimer = null;
	}
}
