import {
	type GithubState,
	type RecoveryStore,
	type ReviewRecords,
	type ReviewRequest,
	recordDismissed,
	recordListed,
	type SlackItem,
	undismissedReviews,
	withoutRepeatedReviews,
} from "@serenity/core";
import type { Gh } from "./gh";

export interface ReviewHost {
	gh: Gh;
	/** Keeps dismissals across restarts. */
	recovery: RecoveryStore;
	/** Whether any map of the repo is open; polling stops when none is. */
	watching(repo: string): boolean;
	broadcast(repo: string): void;
	/** GitHub's list for the repo changed; Slack messages may repeat it. */
	onRequests(repo: string): void;
	log(line: string): void;
	pollMs: number;
	now(): number;
}

/** Opening a map refreshes review requests at most this often. */
const OPEN_REFRESH_MS = 60_000;

interface Entry {
	user: string | null;
	/** All GitHub lists, dismissed ones too. */
	requests: ReviewRequest[];
	at: number;
	timer: ReturnType<typeof setInterval> | null;
	inflight: boolean;
}

/**
 * Review requests for NEEDS YOU (ADR 0071). Nothing in serenity fires when
 * someone asks the user for a review, so they are polled: on opening a map,
 * then every `pollMs` while a map of the repo is open.
 */
export class ReviewWatcher {
	private readonly repos = new Map<string, Entry>();

	constructor(private readonly host: ReviewHost) {}

	state(repo: string): GithubState {
		return {
			user: this.repos.get(repo)?.user ?? null,
			reviewRequests: undismissedReviews(this.all(repo), this.records(repo)),
		};
	}

	/** Every review request GitHub lists, dismissed ones too. */
	all(repo: string): ReviewRequest[] {
		return this.repos.get(repo)?.requests ?? [];
	}

	/** The Slack items the repo's map shows: those that repeat a request are out. */
	slackItems(repo: string, items: SlackItem[]): SlackItem[] {
		return withoutRepeatedReviews(items, this.all(repo), this.records(repo));
	}

	/** x or Enter on a request: gone until the review is asked for again. */
	dismiss(repo: string, number: number, requestedAt: number): void {
		const request = this.all(repo).find((r) => r.number === number);
		// Gone, or asked again since the map drew it: that one still shows.
		if (!request || request.requestedAt !== requestedAt) return;
		this.save(
			repo,
			recordDismissed(this.records(repo), request, this.host.now()),
		);
		this.host.broadcast(repo);
	}

	private records(repo: string): ReviewRecords {
		return this.host.recovery.get("reviewRequests")?.[repo] ?? {};
	}

	private save(repo: string, records: ReviewRecords): void {
		this.host.recovery.set("reviewRequests", {
			...this.host.recovery.get("reviewRequests"),
			[repo]: records,
		});
	}

	/** A map of the repo opened. */
	watch(repo: string, now = this.host.now()): void {
		let entry = this.repos.get(repo);
		if (!entry) {
			entry = {
				user: null,
				requests: [],
				at: 0,
				timer: null,
				inflight: false,
			};
			this.repos.set(repo, entry);
		}
		if (!entry.timer) {
			const owner = entry;
			owner.timer = setInterval(() => {
				if (this.host.watching(repo)) return void this.refresh(repo);
				clearInterval(owner.timer ?? undefined);
				owner.timer = null;
			}, this.host.pollMs);
		}
		if (now - entry.at >= OPEN_REFRESH_MS) void this.refresh(repo);
	}

	async refresh(repo: string): Promise<void> {
		const entry = this.repos.get(repo);
		if (!entry || entry.inflight) return;
		entry.inflight = true;
		try {
			const [user, lookup] = await Promise.all([
				this.host.gh.currentUser(repo),
				this.host.gh.reviewRequests(repo),
			]);
			entry.at = this.host.now();
			// A failed call keeps the last list rather than emptying it.
			if (lookup.error) this.host.log(`review requests: ${lookup.error}`);
			else
				this.save(repo, recordListed(this.records(repo), lookup.prs, entry.at));
			const requests = lookup.error ? entry.requests : lookup.prs;
			const same =
				user === entry.user &&
				JSON.stringify(requests) === JSON.stringify(entry.requests);
			if (same) return;
			entry.user = user;
			entry.requests = requests;
			this.host.onRequests(repo);
			this.host.broadcast(repo);
		} catch (error) {
			this.host.log(`review requests for ${repo} failed: ${String(error)}`);
		} finally {
			entry.inflight = false;
		}
	}

	stop(): void {
		for (const entry of this.repos.values())
			if (entry.timer) clearInterval(entry.timer);
		this.repos.clear();
	}
}
