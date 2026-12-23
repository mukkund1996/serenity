/**
 * Review requests in NEEDS YOU (ADR 0071): which open PRs GitHub says ask the
 * user for a review, who asked and when, which of those the user dismissed,
 * and which Slack messages only repeat one. Pure.
 */

import type { SlackItem } from "./slack";
import { SLACK_LIMIT } from "./slack";

/** An open PR in the repo that asks the user, or a team of theirs, for a review. */
export interface ReviewRequest {
	number: number;
	url: string;
	title: string;
	/** The PR's author. */
	author: string | null;
	/** Who asked for the review; the author when GitHub does not say. */
	requestedBy: string | null;
	/**
	 * When the review was asked for, ms since the epoch. A new request on the
	 * same PR moves it; a push or a comment does not.
	 */
	requestedAt: number;
}

/** What the map shows from GitHub beyond the sessions' own PRs. */
export interface GithubState {
	/** The logged-in gh user; null until known. */
	user: string | null;
	/** Undismissed, newest request first, at most REVIEW_LIMIT. */
	reviewRequests: ReviewRequest[];
}

/** Requests read at most; NEEDS YOU scrolls past the few that fit. */
export const REVIEW_LIMIT = 20;

/** gh fills in {owner} and {repo} from the repo it runs in. */
export const REVIEW_SEARCH =
	"repo:{owner}/{repo} is:pr is:open review-requested:@me sort:updated-desc";

/**
 * `gh pr list` has no request times, only GraphQL's timeline does. One
 * call, one point of the 5,000 an hour.
 */
export const REVIEW_QUERY = `query($q: String!) {
  viewer { login }
  search(query: $q, type: ISSUE, first: ${REVIEW_LIMIT}) {
    nodes {
      ... on PullRequest {
        number url title createdAt
        author { login }
        reviewRequests(first: 50) {
          nodes { requestedReviewer { ...who } }
        }
        timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 50) {
          nodes {
            ... on ReviewRequestedEvent {
              createdAt
              actor { login }
              requestedReviewer { ...who }
            }
          }
        }
      }
    }
  }
}
fragment who on RequestedReviewer {
  ... on User { login }
  ... on Team { combinedSlug }
}`;

type Raw = Record<string, unknown>;

const obj = (x: unknown): Raw => (x && typeof x === "object" ? (x as Raw) : {});
const nodes = (x: unknown): Raw[] => {
	const list = obj(x).nodes;
	return Array.isArray(list) ? list.map(obj) : [];
};
const str = (x: unknown): string | null =>
	typeof x === "string" && x ? x : null;
const ms = (x: unknown): number => {
	const at = Date.parse(str(x) ?? "");
	return Number.isNaN(at) ? 0 : at;
};

/** A user's login or a team's org/slug, lowercase; null for bots and what gh may not see. */
function reviewerOf(x: Raw): string | null {
	const who = obj(x.requestedReviewer);
	return (str(who.login) ?? str(who.combinedSlug))?.toLowerCase() ?? null;
}

/**
 * Parses REVIEW_QUERY's answer, newest request first. The request that
 * counts is the latest one of the user, or, when only a team was asked, of a
 * team still asked. Without one the PR's opening stands in: never its last
 * update, which every push moves.
 */
export function parseReviewRequests(raw: unknown): ReviewRequest[] {
	const data = obj(obj(raw).data);
	const me = str(obj(data.viewer).login)?.toLowerCase() ?? null;
	const out: ReviewRequest[] = [];
	for (const pr of nodes(data.search)) {
		const url = str(pr.url);
		if (typeof pr.number !== "number" || !url) continue;
		const pending = nodes(pr.reviewRequests).map(reviewerOf);
		const counts = (who: string | null): boolean =>
			who !== null &&
			(me && pending.includes(me)
				? who === me
				: who.includes("/") && pending.includes(who));
		const last = nodes(pr.timelineItems)
			.filter((e) => counts(reviewerOf(e)))
			.map((e) => ({ by: str(obj(e.actor).login), at: ms(e.createdAt) }))
			.sort((a, b) => b.at - a.at)[0];
		const author = str(obj(pr.author).login);
		out.push({
			number: pr.number,
			url,
			title: str(pr.title) ?? "",
			author,
			requestedBy: last?.by ?? author,
			requestedAt: last?.at || ms(pr.createdAt),
		});
	}
	return out.sort((a, b) => b.requestedAt - a.requestedAt);
}

/** "ana asks for your review", beside the PR's number in NEEDS YOU. */
export function reviewAsk(r: ReviewRequest): string {
	return `${r.requestedBy ?? "someone"} asks for your review`;
}

// ------------------------------------------------- dismissed and listed

/** What serenity keeps about one PR that asked for the user's review. */
export interface ReviewRecord {
	/** requestedAt of the request the user dismissed; null if none. */
	dismissed: number | null;
	/** When GitHub last listed the PR as asking the user. */
	listedAt: number;
}

/** Per PR (prKey), for one repo. */
export type ReviewRecords = Record<string, ReviewRecord>;

/** A PR GitHub has not listed for this long is forgotten. */
const RECORD_TTL_MS = 30 * 24 * 3600_000;

/** "github.com/o/r#41" from any link to that PR; null when it is not one. */
export function prKey(url: string): string | null {
	const m = url
		.trim()
		.match(/^https?:\/\/([^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?!\d)/i);
	return m ? `${m[1]}/${m[2]}/${m[3]}#${m[4]}`.toLowerCase() : null;
}

/** The key a request is kept under. */
const keyOf = (r: ReviewRequest): string => prKey(r.url) ?? r.url;

/** The records after a read of GitHub that listed `requests`. */
export function recordListed(
	records: ReviewRecords,
	requests: ReviewRequest[],
	now: number,
): ReviewRecords {
	const next: ReviewRecords = {};
	for (const [key, r] of Object.entries(records))
		if (now - r.listedAt < RECORD_TTL_MS) next[key] = r;
	for (const r of requests) {
		const key = keyOf(r);
		next[key] = { dismissed: records[key]?.dismissed ?? null, listedAt: now };
	}
	return next;
}

/** The records after x or Enter on `request`. */
export function recordDismissed(
	records: ReviewRecords,
	request: ReviewRequest,
	now: number,
): ReviewRecords {
	const key = keyOf(request);
	return {
		...records,
		[key]: {
			listedAt: records[key]?.listedAt ?? now,
			dismissed: request.requestedAt,
		},
	};
}

/** The requests NEEDS YOU shows: all but those dismissed and not asked again since. */
export function undismissedReviews(
	requests: ReviewRequest[],
	records: ReviewRecords,
): ReviewRequest[] {
	return requests.filter((r) => {
		const dismissed = records[keyOf(r)]?.dismissed ?? null;
		return dismissed === null || r.requestedAt > dismissed;
	});
}

/**
 * The Slack items a repo's map shows. A message goes when all it asks is a
 * review (`reviewOf`) and GitHub lists every PR it links as asking the user
 * in this repo, or still did after the message was posted: reviewing the PR
 * must not bring its Slack message back. Everything else stays: PRs of other
 * repos, reviews never requested on GitHub, and messages that ask for more.
 */
export function withoutRepeatedReviews(
	items: SlackItem[],
	requests: ReviewRequest[],
	records: ReviewRecords,
): SlackItem[] {
	const listed = new Set(requests.map(keyOf));
	const repeats = (item: SlackItem): boolean =>
		!!item.reviewOf?.length &&
		item.reviewOf.every((url) => {
			const key = prKey(url);
			if (!key) return false;
			return listed.has(key) || (records[key]?.listedAt ?? 0) >= item.at;
		});
	return items.filter((i) => !repeats(i)).slice(0, SLACK_LIMIT);
}
