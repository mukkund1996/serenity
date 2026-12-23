import { describe, expect, test } from "bun:test";
import type { MasterMessage } from "@serenity/core";
import {
	conversationWindow,
	type MasterPlan,
	type MasterPlanInput,
	needLines,
	planMaster,
	QUEUE_FULL_MAX,
	queueLines,
	queueRows,
	suggestionLines,
	wrappedRows,
} from "../src/master-layout";

/**
 * 1 need item (2 rows) and 3 one-line messages: 2 + 4 + 1 + 2 + 4 = 13 fixed
 * rows, and 5 for all three messages. With 4, the oldest gives way.
 */
function input(height: number, more: Partial<MasterPlanInput> = {}) {
	return {
		height,
		inner: 60,
		empty: false,
		needs: [{ id: "n1", rows: 2 }],
		selected: null,
		conversation: chat(3),
		slackError: false,
		...more,
	};
}

/** How many messages the plan has room for. */
const messages = (plan: MasterPlan) =>
	plan.conversation.end - plan.conversation.start;

describe("planMaster", () => {
	test("the rows NEEDS YOU leaves go to the conversation", () => {
		expect(messages(planMaster(input(60)))).toBe(3);
		expect(messages(planMaster(input(13 + 5)))).toBe(3);
		expect(messages(planMaster(input(13 + 4)))).toBe(2);
	});

	test("NEEDS YOU items are a blank row apart", () => {
		const two = input(13 + 2 + 1 + 5, {
			needs: [
				{ id: "n1", rows: 2 },
				{ id: "n2", rows: 2 },
			],
		});
		// 13 fixed, the second item and its gap; 5 left for the conversation.
		expect(messages(planMaster(two))).toBe(3);
		expect(messages(planMaster({ ...two, height: two.height - 1 }))).toBe(2);
	});

	test("an item's ask and suggestion wrap to two lines instead of being cut", () => {
		const ask =
			"Set the refresh token TTL to 15 minutes or keep it at one hour?";
		expect(needLines(ask, 40)).toHaveLength(2);
		expect(needLines(ask, 40).join(" ")).toBe(ask);
		expect(suggestionLines("Reply ok", 40)).toEqual(["Reply ok"]);
		expect(suggestionLines("", 40)).toEqual([]);
	});

	test("NEEDS YOU and the conversation are never given up", () => {
		const plan = planMaster(
			input(24, {
				needs: [1, 2, 3, 4, 5, 6].map((n) => ({ id: `n${n}`, rows: 3 })),
				selected: "n6",
			}),
		);
		expect(plan.needs).toEqual({ start: 1, count: 5, hidden: 1 });
		expect(messages(plan)).toBe(1);
	});
});

test("wrappedRows wraps on words and breaks words longer than a line", () => {
	expect(wrappedRows("", 10)).toBe(1);
	expect(wrappedRows("aaaa bbbb", 9)).toBe(1);
	expect(wrappedRows("aaaa bbbb", 8)).toBe(2);
	expect(wrappedRows("one\ntwo", 10)).toBe(2);
	expect(wrappedRows("x".repeat(25), 10)).toBe(3);
});

test("a Slack error takes one row under the status line", () => {
	expect(messages(planMaster(input(13 + 5, { slackError: true })))).toBe(2);
	expect(messages(planMaster(input(13 + 6, { slackError: true })))).toBe(3);
});

test("NEEDS YOU shows before the first session, for review requests and Slack", () => {
	const plan = planMaster(input(13, { empty: true }));
	expect(plan.needs).toEqual({ start: 0, count: 1, hidden: 0 });
	expect(messages(plan)).toBe(0);
});

describe("the queue", () => {
	const items = (n: number) =>
		Array.from({ length: n }, (_, i) => ({ id: `q${i}`, rows: 1 }));

	test("takes its header and one row per reply", () => {
		// 13 fixed, the queue's header and 2 rows; 5 left for the conversation.
		const two = input(13 + 4 + 5, { queue: items(2) });
		expect(messages(planMaster(two))).toBe(3);
		expect(messages(planMaster({ ...two, height: two.height - 1 }))).toBe(2);
		expect(planMaster(two).queue).toEqual({ start: 0, count: 2, hidden: 0 });
	});

	test("shows three, the rest as +N more, sliding to the selected reply", () => {
		expect(planMaster(input(60, { queue: items(5) })).queue).toEqual({
			start: 0,
			count: 3,
			hidden: 2,
		});
		expect(
			planMaster(input(60, { queue: items(5), selected: "q4" })).queue,
		).toEqual({ start: 2, count: 3, hidden: 2 });
	});

	test("an expanded reply shows its text in full, line breaks kept", () => {
		const text = "first line\nsecond line that is long enough to wrap twice";
		expect(queueLines(text, 30)).toEqual([
			"first line",
			"second line that is long",
			"enough to wrap twice",
		]);
		expect(queueRows(text, 30, "collapsed")).toBe(1);
		expect(queueRows(text, 30, "expanded")).toBe(4);
		expect(queueRows(text, 30, "editing")).toBe(2);
	});

	test("a very long reply is cut at QUEUE_FULL_MAX lines", () => {
		const lines = queueLines("word ".repeat(400), 30);
		expect(lines).toHaveLength(QUEUE_FULL_MAX);
		expect(lines.at(-1)).toEndWith("…");
	});
});

const chat = (count: number): MasterMessage[] =>
	Array.from({ length: count }, (_, i) => ({
		id: i + 1,
		repo: "r",
		from: i % 2 ? "master" : "you",
		text: `message ${i + 1}`,
		at: i,
	}));

describe("the conversation window (ADR 0041)", () => {
	test("shows at most three messages, the latest at the bottom (ADR 0042)", () => {
		expect(conversationWindow(chat(7), 7, 60, 50)).toEqual({
			start: 4,
			end: 7,
			older: 4,
			newer: 0,
		});
		expect(conversationWindow(chat(3), 3, 60, 50)).toEqual({
			start: 0,
			end: 3,
			older: 0,
			newer: 0,
		});
	});

	test("scrolled back, it ends earlier and counts the newer ones", () => {
		expect(conversationWindow(chat(7), 5, 60, 50)).toEqual({
			start: 2,
			end: 5,
			older: 2,
			newer: 2,
		});
		// Never past the oldest, and never empty.
		expect(conversationWindow(chat(7), 0, 60, 50)).toMatchObject({
			start: 0,
			end: 1,
		});
	});

	test("the oldest give way when rows are short, down to one message", () => {
		// "↑ N more" + 2 messages a blank row apart.
		expect(conversationWindow(chat(7), 7, 60, 4)).toMatchObject({
			start: 5,
			older: 5,
		});
		expect(conversationWindow(chat(7), 7, 60, 0)).toMatchObject({
			start: 6,
			end: 7,
		});
	});

	test("no messages: the empty hint", () => {
		expect(conversationWindow([], 0, 60, 10)).toEqual({
			start: 0,
			end: 0,
			older: 0,
			newer: 0,
		});
	});

	test("planMaster places the window and its hint rows", () => {
		// 13 fixed; 3 messages, 2 gaps and "↑ 4 more" take 6.
		const plan = planMaster(input(13 + 6, { conversation: chat(7) }));
		expect(plan.conversation).toEqual({ start: 4, end: 7, older: 4, newer: 0 });
		// "↓ 2 newer" takes a row too.
		const back = planMaster(
			input(13 + 7, { conversation: chat(7), conversationEnd: 5 }),
		);
		expect(back.conversation).toEqual({ start: 2, end: 5, older: 2, newer: 2 });
	});
});
