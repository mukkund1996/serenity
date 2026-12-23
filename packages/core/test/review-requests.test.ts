import { describe, expect, test } from "bun:test";
import {
	parseReviewRequests,
	prKey,
	type ReviewRequest,
	recordDismissed,
	recordListed,
	reviewAsk,
	undismissedReviews,
	withoutRepeatedReviews,
} from "../src/review-requests";
import type { SlackItem } from "../src/slack";

const user = (login: string) => ({ requestedReviewer: { login } });
const team = (combinedSlug: string) => ({
	requestedReviewer: { combinedSlug },
});
const NOBODY = { requestedReviewer: null };
const day = (n: number) => `2026-10-${n}T10:00:00Z`;
const at = (n: number) => Date.parse(day(n));

const node = (
	number: number,
	pending: object[],
	events: Array<{ on: number; by: string; who: object }>,
) => ({
	number,
	url: `https://github.com/o/r/pull/${number}`,
	title: `t${number}`,
	createdAt: day(10),
	author: { login: "bo" },
	reviewRequests: { nodes: pending },
	timelineItems: {
		nodes: events.map((e) => ({
			createdAt: day(e.on),
			actor: { login: e.by },
			...e.who,
		})),
	},
});
const answer = (...nodes: unknown[]) => ({
	data: { viewer: { login: "Me" }, search: { nodes } },
});

describe("parseReviewRequests", () => {
	test("who asked the user and when, newest request first, junk dropped", () => {
		const parsed = parseReviewRequests(
			answer(
				node(1, [user("me")], [{ on: 12, by: "ana", who: user("me") }]),
				{ title: "no number" },
				node(
					2,
					[user("me"), user("cy")],
					[
						{ on: 13, by: "ana", who: user("me") },
						{ on: 15, by: "dana", who: user("ME") },
						// Someone else, asked later, is not a new request to the user.
						{ on: 20, by: "bo", who: user("cy") },
						{ on: 21, by: "bo", who: NOBODY },
					],
				),
			),
		);
		expect(parsed.map((r) => r.number)).toEqual([2, 1]);
		expect(parsed[0]).toEqual({
			number: 2,
			url: "https://github.com/o/r/pull/2",
			title: "t2",
			author: "bo",
			requestedBy: "dana",
			requestedAt: at(15),
		});
		expect(parsed.map(reviewAsk)).toEqual([
			"dana asks for your review",
			"ana asks for your review",
		]);
	});

	test("asked through a team: that team's latest request, not a finished one's", () => {
		const [pr] = parseReviewRequests(
			answer(
				node(
					1,
					[team("o/core")],
					[
						{ on: 12, by: "ana", who: team("o/core") },
						{ on: 14, by: "cy", who: team("o/web") },
						{ on: 15, by: "cy", who: user("me") },
					],
				),
			),
		);
		expect(pr).toMatchObject({ requestedBy: "ana", requestedAt: at(12) });
	});

	test("without a readable request the PR's opening stands in", () => {
		const [pr] = parseReviewRequests(answer(node(1, [NOBODY], [])));
		expect(pr).toMatchObject({ requestedBy: "bo", requestedAt: at(10) });
	});

	test("anything else is no requests", () => {
		for (const raw of [[], null, {}, { data: { search: null } }])
			expect(parseReviewRequests(raw)).toEqual([]);
	});
});

test("a PR's key is the same from any link to it", () => {
	const key = "github.com/o/r#41";
	expect(prKey("https://github.com/o/r/pull/41")).toBe(key);
	expect(prKey("https://github.com/O/R/pull/41/files#diff-1")).toBe(key);
	expect(prKey("https://github.com/o/r/pull/410")).not.toBe(key);
	expect(prKey("https://github.com/o/r/issues/41")).toBeNull();
	expect(prKey("#41")).toBeNull();
});

const request = (number: number, requestedAt = 100): ReviewRequest => ({
	number,
	url: `https://github.com/o/r/pull/${number}`,
	title: `t${number}`,
	author: "bo",
	requestedBy: "ana",
	requestedAt,
});

describe("dismissing", () => {
	test("hides that request through later reads; a newer one shows", () => {
		let records = recordListed({}, [request(1), request(2)], 1000);
		records = recordDismissed(records, request(1), 1001);
		expect(undismissedReviews([request(1), request(2)], records)).toEqual([
			request(2),
		]);
		// Read again, and once not listed: a review was given.
		records = recordListed(records, [request(1)], 2000);
		records = recordListed(records, [], 3000);
		expect(undismissedReviews([request(1)], records)).toEqual([]);
		expect(undismissedReviews([request(1, 200)], records)).toEqual([
			request(1, 200),
		]);
	});

	test("a PR is forgotten a month after GitHub last listed it, never while listed", () => {
		const month = 31 * 24 * 3600_000;
		const records = recordDismissed(
			recordListed({}, [request(1)], 0),
			request(1),
			0,
		);
		expect(recordListed(records, [], month)).toEqual({});
		// The map stayed closed for a month and the PR is still open.
		const back = recordListed(records, [request(1)], month);
		expect(undismissedReviews([request(1)], back)).toEqual([]);
	});
});

describe("Slack messages that repeat a review request", () => {
	const url = (n: number, repo = "o/r") =>
		`https://github.com/${repo}/pull/${n}`;
	const item = (id: string, reviewOf?: string[], at = 5000): SlackItem => ({
		id,
		channelId: "C1",
		channel: "#eng",
		author: "Ana",
		text: "please review",
		reason: "mention",
		action: "Review the PR",
		reviewOf,
		ts: "1",
		threadTs: "1",
		permalink: null,
		at,
	});
	const left = (items: SlackItem[], requests = [request(1), request(2)]) =>
		withoutRepeatedReviews(items, requests, {}).map((i) => i.id);

	test("go when GitHub lists every PR they ask about", () => {
		expect(
			left([item("one", [url(1)]), item("both", [url(1), url(2)])]),
		).toEqual([]);
	});

	test("stay when GitHub does not know the request, or they ask for more", () => {
		expect(
			left([
				item("other repo", [url(1, "o/web")]),
				item("never requested", [url(1), url(9)]),
				item("asks for more"),
			]),
		).toEqual(["other repo", "never requested", "asks for more"]);
	});

	test("a dismissed request still covers its message", () => {
		const records = recordDismissed({}, request(1), 1);
		expect(
			withoutRepeatedReviews([item("a", [url(1)])], [request(1)], records),
		).toEqual([]);
	});

	test("reviewing the PR does not bring its message back; a later ask shows", () => {
		const records = recordListed({}, [request(1)], 6000);
		const before = item("before", [url(1)], 5000);
		const after = item("after", [url(1)], 7000);
		expect(
			withoutRepeatedReviews([before, after], [], records).map((i) => i.id),
		).toEqual(["after"]);
	});

	test("repeats take none of the three places", () => {
		const items = [
			item("dup", [url(1)]),
			...["a", "b", "c", "d"].map((id) => item(id)),
		];
		expect(left(items)).toEqual(["a", "b", "c"]);
	});
});
