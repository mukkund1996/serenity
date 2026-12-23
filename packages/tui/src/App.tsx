import { existsSync } from "node:fs";
import { basename } from "node:path";
import {
	actionLine,
	applyCompletion,
	type CleanupPlan,
	type CreateSessionParams,
	completionAt,
	completionOptions,
	type DependencyIssue,
	groupTopics,
	HISTORY_DAYS,
	type HistorySession,
	type ImportCandidate,
	isQueued,
	type MasterState,
	MENTION_LIST_MAX,
	masterQueue,
	needsYou,
	PINNED,
	type Ping,
	preferFanout,
	prLabel,
	type ReviewRequest,
	type Session,
	type SlackItem,
	type Suggestion,
	slackSuggestionLine,
	suggestionAction,
	type TopicGroup,
	topicOf,
	UNSORTED,
	type Usage,
} from "@serenity/core";
import {
	Box,
	type Key as InkKey,
	Text,
	useApp,
	useInput,
	useWindowSize,
} from "ink";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	Brand,
	CanvasView,
	Key,
	MASTER_INPUT,
	MasterPanel,
	REVIEW_NEED,
	SessionCounts,
	SessionMaster,
	SLACK_NEED,
} from "./components";
import {
	type Badge,
	healthBadges,
	type LinkStatus,
	linkBadge,
} from "./daemon-link";
import { xAction } from "./dismiss";
import { drawMap, type MasterItem, rowElements } from "./map";
import {
	completionHint,
	inputRows,
	listWindow,
	type MentionList,
	PROMPT_W,
	stepSelection,
} from "./master-input";
import {
	needLines,
	planMaster,
	queueRows,
	suggestionLines,
} from "./master-layout";
import { openUrl } from "./open-url";
import {
	ArchivedList,
	archivedRows,
	ConfirmDialog,
	ImportDialog,
	KillDialog,
	NewSessionDialog,
	RecentReplies,
	RenameDialog,
	ShortcutsPanel,
} from "./overlays";
import { PULSE_FRAME_MS, pulseEnd, pulsing } from "./pulse";
import { QUEUE_ROW, QueueSection } from "./queue";
import { SettingsPanel } from "./settings";
import { SetupOverlay } from "./setup";
import {
	editField,
	type Field,
	fieldAt,
	insertText,
	isNewlineKey,
	isTyping,
	splitAtNewline,
} from "./text-input";
import { askLine, masterTurnLabel, restoreNotice } from "./theme";
import {
	type CardElement,
	cardElements,
	drawTopics,
	holdOrder,
	moveFocus,
	type NodeBox,
	SIDE_MIN_W,
	splitSides,
	stepTopic,
} from "./topics";
import { usageParts } from "./usage";
import { useDaemon } from "./use-daemon";

export const MIN_COLUMNS = 80;
export const MIN_ROWS = 24;
/** Marks a Slack suggestion's id in replyEdit: e edits its text, Enter sends it there. */
const SLACK_EDIT = "slack:";
/** Replies remembered for the recent-replies list (design 4a). */
const REPLY_HISTORY = 6;

type Overlay =
	| { kind: "new" }
	| { kind: "help" }
	| {
			kind: "confirm";
			sessionId: string;
			plan: CleanupPlan;
			/** Set when confirming a master suggestion rather than an `x`. */
			suggestionId: string | null;
			/** What it is doing; keys wait meanwhile. */
			busy: string | null;
			error: string | null;
	  }
	| { kind: "kill"; sessionId: string; busy: boolean; error: string | null }
	| { kind: "archived"; scroll: number; onDisk: Set<string> }
	| { kind: "replies"; selected: number }
	| {
			kind: "import";
			candidates: ImportCandidate[];
			history: HistorySession[];
			gone: number;
	  }
	| { kind: "rename"; sessionId: string }
	| { kind: "settings" }
	/** The Setup panel (ADR 0065): by itself on first boot, or from settings. */
	| { kind: "setup"; firstBoot: boolean }
	| null;

/** The two zooms drawn here; the session zoom is an attached pane (design 1, 2, 3). */
type Zoom = "map" | "topics";

/** `/` search: what is typed, and the node focused before it, which Esc restores. */
interface Search {
	query: string;
	from: { node: string; element: string | null };
}

export interface AppProps {
	home: string;
	repo: string;
	/** This TUI's tmux pane, needed to attach a session beside it. */
	tmuxPane: string | undefined;
}

const PERM = "perm:";
/** The first-boot tutorial's session (ADR 0062). */
const TUTORIAL_NAME = "learn-serenity";
/** A topic bubble's node id on the map, so no topic name clashes with MASTER. */
const TOPIC = "topic:";
/** The master panel's node id; every other node is a session card. */
const MASTER = "master";
/** Stable while the daemon has not answered, so the pulse clock stays idle. */
const NO_PINGS: Ping[] = [];

/** A text field's keys: backspace, typing, and Enter (also inside a pasted chunk). */
function editText(
	value: string,
	input: string,
	key: { backspace: boolean; delete: boolean; ctrl: boolean; meta: boolean },
): { value: string; submit: boolean } | null {
	if (key.backspace || key.delete)
		return { value: value.slice(0, -1), submit: false };
	if (!input || key.ctrl || key.meta) return null;
	const { text, submit } = splitAtNewline(input);
	return { value: value + text, submit };
}

/** A field's text before and after its cursor. */
function splitField(field: Field): [string, string] {
	const chars = [...field.text];
	return [
		chars.slice(0, field.cursor).join(""),
		chars.slice(field.cursor).join(""),
	];
}

/**
 * The clock the pulse reads (ADR 0039, 0042): it ticks a frame at a time
 * while a ping's pulse runs and stops when it ends, so an idle map never
 * re-renders.
 */
function usePulseClock(pings: Ping[]): number {
	const [now, setNow] = useState(() => Date.now());
	const end = pulseEnd(pings);
	useEffect(() => {
		if (end === null || end <= Date.now()) return;
		setNow(Date.now());
		const timer = setInterval(() => {
			const t = Date.now();
			setNow(t);
			if (t >= end) clearInterval(timer);
		}, PULSE_FRAME_MS);
		return () => clearInterval(timer);
	}, [end]);
	return now;
}

/**
 * The clock the master's turn label reads (issue #106): it ticks each second
 * while a turn runs, so its time counts up, and stops when it ends.
 */
function useTurnClock(running: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!running) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => clearInterval(timer);
	}, [running]);
	return now;
}

/**
 * State that key handlers read through `ref`, which a set updates at once.
 * Ink delivers each stdin chunk to the last rendered handler, so `i` and the
 * text typed right after it can both arrive before React re-renders.
 */
function useLiveState<T>(
	initial: T,
): [T, (next: T) => void, { readonly current: T }] {
	const [value, setValue] = useState(initial);
	const ref = useRef(initial);
	const set = useCallback((next: T) => {
		ref.current = next;
		setValue(next);
	}, []);
	return [value, set, ref];
}

/**
 * useInput, plus `later`, which hands keys back to run after the next render.
 * Ink gives a chunk of keys typed before a render to the handler of the last
 * render, so the second key of "di" would act on what d just changed: i
 * opened the master's input, not the reply of the card d moved to. Keys
 * handed back run one render at a time, each against the state the one
 * before it left, and keys arriving meanwhile wait behind them.
 */
function useInputInTurn(
	handler: (input: string, key: InkKey) => void,
	options: { isActive: boolean },
): (input: string, key: InkKey) => void {
	const queue = useRef<{ input: string; key: InkKey }[]>([]);
	const latest = useRef(handler);
	latest.current = handler;
	const [turn, setTurn] = useState(0);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs once per turn, reading the queue and handler through refs
	useEffect(() => {
		const next = queue.current.shift();
		if (!next) return;
		// A dialog's own input has the keys now; these were typed for the map.
		if (!options.isActive) {
			queue.current = [];
			return;
		}
		latest.current(next.input, next.key);
		setTurn((t) => t + 1);
	}, [turn]);
	useInput((input, key) => {
		if (queue.current.length) queue.current.push({ input, key });
		else latest.current(input, key);
	}, options);
	return useCallback((input: string, key: InkKey) => {
		queue.current.unshift({ input, key });
		setTurn((t) => t + 1);
	}, []);
}

/** Where `I` starts looking back in Claude Code's history (ADR 0064). */
const historySince = () => Date.now() - HISTORY_DAYS * 86_400_000;

/** How long the first-boot import hint stays (ADR 0064); other notices stay 4 s. */
const HINT_MS = 15_000;

export function App({ home, repo, tmuxPane }: AppProps) {
	const { exit } = useApp();
	const { columns, rows } = useWindowSize();
	const { state, link, call } = useDaemon(home, repo, tmuxPane);
	/** The focused node: MASTER or a session card's id (arrow keys, WASD). */
	const [node, setNode] = useState<string>(MASTER);
	/** Whether Enter has gone into the master, so ↑↓ w s select inside it. */
	const [inside, setInside, insideRef] = useLiveState(false);
	/** The element selected inside the master, or a card's reply row; null means its first. */
	const [element, setElement] = useState<string | null>(null);
	/** The reply being typed to a session, and its cursor (ADR 0042). */
	const [reply, setReply, replyRef] = useLiveState<Field | null>(null);
	const replyText = reply?.text ?? null;
	/** Opens, fills or closes the reply input, the cursor after the text. */
	const setReplyText = (text: string | null) =>
		setReply(text === null ? null : fieldAt(text));
	/** The suggestion whose reply is being edited (e), if any. */
	const [, setReplyEdit, replyEditRef] = useLiveState<string | null>(null);
	/** The master input's text and cursor; null while it is closed. */
	const [masterField, setMasterField, masterRef] = useLiveState<Field | null>(
		null,
	);
	const masterText = masterField?.text ?? null;
	const setMasterText = (text: string | null) =>
		setMasterField(text === null ? null : fieldAt(text));
	/** The selected row of the @ list over the master input. */
	const [mentionAt, setMentionAt, mentionRef] = useLiveState(0);
	/** The input text whose @ list Esc closed; the list returns once the text changes. */
	const [, setMentionOff, mentionOffRef] = useLiveState<string | null>(null);
	const [sentReplies, setSentReplies] = useState<string[]>([]);
	const [overlay, setOverlay] = useState<Overlay>(null);
	const [zoom, setZoom] = useState<Zoom>("topics");
	/** The message at the bottom of the master's conversation once scrolled back; null shows the latest (ADR 0041). */
	const [chatEnd, setChatEnd] = useState<number | null>(null);
	const [search, setSearch, searchRef] = useLiveState<Search | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	/** How long the current notice stays. */
	const noticeMs = useRef(4000);
	/** Whether this map has looked for past sessions to suggest importing. */
	const hinted = useRef(false);
	/** The queued reply Enter shows in full, if any (ADR 0040). */
	const [expanded, setExpanded] = useState<string | null>(null);

	const allSessions = state?.sessions ?? [];
	/** Archived sessions are off the map; `H` lists them. */
	const sessions = useMemo(
		() => allSessions.filter((s) => s.status !== "archived"),
		[allSessions],
	);
	const suggestions = state?.suggestions ?? [];
	const permissions = state?.permissions ?? [];
	const master: MasterState = state?.master ?? { status: "idle", error: null };
	const turnNow = useTurnClock(!!master.turn);
	const thinkingLabel = masterTurnLabel(master.turn, turnNow);
	const pings = state?.pings ?? NO_PINGS;
	const pulse = pulsing(pings, usePulseClock(pings));
	const attached =
		allSessions.find((s) => s.id === state?.attachedSessionId) ?? null;
	/** Each topic's card order as last drawn; the focused one keeps it. */
	const drawn = useRef(new Map<string, string[]>());
	const nodeSession = sessions.find((s) => s.id === node);
	const heldTopic =
		node === MASTER ? null : nodeSession ? topicOf(nodeSession) : UNSORTED;
	const groups = useMemo(() => {
		const next = holdOrder(groupTopics(sessions), drawn.current, heldTopic);
		drawn.current = new Map(
			next.map((g) => [g.name, g.sessions.map((s) => s.id)]),
		);
		return next;
	}, [sessions, heldTopic]);
	const needs = useMemo(
		() => needsYou(sessions, suggestions),
		[sessions, suggestions],
	);

	/** Replies the master's chat wants to send, waiting for y in its queue (ADR 0040). */
	const queue = useMemo(
		() => masterQueue(sessions, suggestions),
		[sessions, suggestions],
	);
	const queueId = (g: Suggestion) => `${QUEUE_ROW}${g.id}`;
	/** A card's suggestion, queued replies among them; its own fanout request first (ADR 0060). */
	const suggestionFor = (id: string | undefined): Suggestion | undefined =>
		preferFanout(suggestions.filter((g) => g.sessionId === id));
	/** A NEEDS YOU item's suggestion; its queued reply sits in the queue instead. */
	const needSuggestionFor = (id: string | undefined): Suggestion | undefined =>
		preferFanout(suggestions.filter((g) => g.sessionId === id && !isQueued(g)));
	const onMaster = node === MASTER;
	const bodyHeight = rows - 2;
	const masterWidth = Math.max(38, Math.min(72, columns - 50));
	const masterInner = masterWidth - 6;
	/** The topics `@move ... to` offers: the map's, less unsorted and pinned (ADR 0067). */
	const topicNames = useMemo(
		() =>
			groups.map((g) => g.name).filter((n) => n !== UNSORTED && n !== PINNED),
		[groups],
	);
	/**
	 * What the input completes at its cursor (ADR 0067), and the names its @
	 * list offers there; none once Esc (or picking a topic) closed it.
	 */
	const completionOf = (field: Field | null) => {
		if (field === null) return null;
		const [before, after] = splitField(field);
		const completion = completionAt(before);
		if (!completion) return null;
		const options =
			field.text === mentionOffRef.current
				? []
				: completionOptions(completion, sessions, topicNames);
		return { completion, options, before, after };
	};
	const masterCompletion = completionOf(masterField);
	const mentionNames = masterCompletion?.options ?? [];
	const mentionList: MentionList | null =
		masterCompletion && mentionNames.length
			? {
					...listWindow(
						mentionNames,
						Math.min(mentionAt, mentionNames.length - 1),
						MENTION_LIST_MAX,
					),
					kind: masterCompletion.completion.kind,
				}
			: null;
	/** The dim hint after the cursor: what the command typed needs next. */
	const masterHint =
		masterCompletion && !mentionNames.length && masterCompletion.after === ""
			? completionHint(masterCompletion.completion)
			: null;

	/** PRs that ask for the user's review, after the sessions in NEEDS YOU (ADR 0071). */
	const reviews = state?.github.reviewRequests ?? [];
	const slack = state?.slack ?? null;
	/** Slack's mentions and DMs that need the user; they close NEEDS YOU (ADR 0031). */
	const slackItems = slack?.items ?? [];
	const slackSuggestionFor = (itemId: string | undefined) =>
		slack?.suggestions.find((g) => g.itemId === itemId) ?? null;
	/** A NEEDS YOU session's ◆ line: what y does, in full while selected (ADR 0050). */
	const needActionLines = (s: Session) => {
		const g = needSuggestionFor(s.id);
		return g
			? suggestionLines(
					actionLine(suggestionAction(g, s)),
					masterInner,
					onMaster && inside && element === s.id,
				)
			: [];
	};
	/** Rows of a Slack item's ◆ line; its reply input (e) takes one. */
	const slackActionRows = (itemId: string) => {
		const g = slackSuggestionFor(itemId);
		if (!g) return 0;
		const on = onMaster && inside && element === `${SLACK_NEED}${itemId}`;
		if (on && replyText !== null) return 1;
		return suggestionLines(slackSuggestionLine(g), masterInner, on).length;
	};
	const conversation = state?.conversation ?? [];
	const chatEndAt = conversation.findIndex((m) => m.id === chatEnd);
	// Planned with the raw selection: only its place in NEEDS YOU matters here.
	const plan = planMaster({
		height: bodyHeight,
		inner: masterInner,
		empty: sessions.length === 0,
		needs: [
			...permissions.map((p) => ({
				id: `${PERM}${p.id}`,
				rows: 1 + needLines(p.detail, masterInner).length,
			})),
			...needs.map((s) => ({
				id: s.id,
				rows:
					1 +
					needLines(askLine(s), masterInner).length +
					needActionLines(s).length +
					(onMaster && element === s.id && replyText !== null ? 1 : 0),
			})),
			...reviews.map((r) => ({
				id: `${REVIEW_NEED}${r.number}`,
				rows: 1 + needLines(r.title, masterInner).length,
			})),
			...slackItems.map((m) => ({
				id: `${SLACK_NEED}${m.id}`,
				rows:
					1 + needLines(m.action, masterInner).length + slackActionRows(m.id),
			})),
		],
		queue: queue.map(({ suggestion }) => ({
			id: queueId(suggestion),
			rows: queueRows(
				suggestion.text ?? "",
				masterInner,
				onMaster && element === queueId(suggestion) && replyText !== null
					? "editing"
					: expanded === suggestion.id
						? "expanded"
						: "collapsed",
			),
		})),
		selected: onMaster && inside ? element : null,
		conversation,
		conversationEnd: chatEndAt === -1 ? undefined : chatEndAt + 1,
		slackError: !!slack?.error,
		inputExtra:
			(masterText === null
				? 0
				: inputRows(masterText, masterInner - 2 - PROMPT_W, masterField?.cursor)
						.length - 1) + (mentionList?.names.length ?? 0),
	});
	const card = onMaster ? null : (sessions.find((s) => s.id === node) ?? null);
	const cardSuggestion = suggestionFor(card?.id);

	/** What ↑↓ w s step through in the master: its requests, NEEDS YOU (sessions, review requests, Slack), the queue and input. A card only selects its reply row (i). */
	const elements: string[] = onMaster
		? [
				...permissions.map((p) => `${PERM}${p.id}`),
				...needs.map((s) => s.id),
				...reviews.map((r) => `${REVIEW_NEED}${r.number}`),
				...slackItems.map((m) => `${SLACK_NEED}${m.id}`),
				...queue.map(({ suggestion }) => queueId(suggestion)),
				MASTER_INPUT,
			]
		: zoom === "map"
			? rowElements(!!cardSuggestion)
			: cardElements(!!cardSuggestion);
	// Outside the master nothing inside it is selected (ADR 0026).
	const selected =
		onMaster && !inside
			? null
			: element && elements.includes(element)
				? element
				: (elements[0] ?? null);
	const focusedPermission =
		onMaster && selected?.startsWith(PERM)
			? (permissions.find((p) => `${PERM}${p.id}` === selected) ?? null)
			: null;
	/** The session that y / e / n / i / o / f / x act on: the card, or the selected NEEDS YOU item (where x only dismisses). */
	const focused = onMaster
		? (sessions.find((s) => s.id === selected) ?? null)
		: card;
	const focusedSuggestion = onMaster
		? needSuggestionFor(focused?.id)
		: suggestionFor(focused?.id);
	/** The selected reply in the master's queue: y e n act on it, Enter shows it in full. */
	const queued =
		(onMaster && queue.find((q) => queueId(q.suggestion) === selected)) || null;
	/** The selected Slack item in NEEDS YOU: y e n act on its suggestion, o opens it, x dismisses it, Enter dismisses and opens it. */
	const slackItem =
		(onMaster && slackItems.find((m) => `${SLACK_NEED}${m.id}` === selected)) ||
		null;
	const slackSuggestion = slackSuggestionFor(slackItem?.id);
	/** The selected review request: o opens the PR, x dismisses it, Enter does both. */
	const review =
		(onMaster &&
			reviews.find((r) => `${REVIEW_NEED}${r.number}` === selected)) ||
		null;
	/** What o opens on the selected Slack item or review request. */
	const selectedLink = slackItem?.permalink ?? review?.url ?? null;

	/** Rows of the archived list shown at once: the screen less its frame, padding and hints. */
	const archivedHeight = Math.max(3, rows - 9);
	const archived = useMemo(() => archivedRows(allSessions), [allSessions]);
	/**
	 * The master panel sits in the centre of the topics zoom, topics on both
	 * sides, when each side fits a bubble; otherwise it docks left (ADR 0027).
	 * The map draws it itself.
	 */
	const panelWidth = zoom === "topics" ? masterWidth : 0;
	const leftWidth =
		zoom === "topics" && columns - masterWidth >= 2 * SIDE_MIN_W
			? Math.floor((columns - masterWidth) / 2)
			: 0;
	const masterRow = Math.floor(bodyHeight / 2);
	const calm = groups.filter((g) => g.attention === 0).length;
	/** The selected NEEDS YOU item, as the map's master box shows it. */
	const masterItem: MasterItem | null = !onMaster
		? null
		: queued
			? {
					kind: "queued",
					session: queued.session,
					text: queued.suggestion.text ?? "",
					reply,
				}
			: focusedPermission
				? { kind: "permission", permission: focusedPermission }
				: slackItem
					? {
							kind: "slack",
							item: slackItem,
							suggestion: slackSuggestion,
							reply,
							now: Date.now(),
						}
					: review
						? { kind: "review", review, now: Date.now() }
						: focused
							? {
									kind: "session",
									session: focused,
									suggestion: focusedSuggestion
										? actionLine(suggestionAction(focusedSuggestion, focused))
										: null,
									reply,
								}
							: null;
	const layout = (() => {
		const focusElement = (onMaster ? "card" : selected) as CardElement;
		if (zoom === "map") {
			const map = drawMap({
				width: Math.max(1, columns),
				height: Math.max(1, bodyHeight),
				groups,
				focusId: card?.id ?? null,
				focusElement,
				focusSuggestion: cardSuggestion?.label ?? null,
				reply: onMaster ? null : reply,
				master: {
					focused: onMaster,
					thinking: master.status === "thinking",
					thinkingLabel,
					error: master.error,
					needCount:
						needs.length +
						permissions.length +
						reviews.length +
						slackItems.length,
					queueCount: queue.length,
					slackError: slack?.error ?? null,
					calmTopics: calm,
					empty: sessions.length === 0,
					item: masterItem,
					inputSelected: onMaster && selected === MASTER_INPUT,
					input: masterField,
					mentions: mentionList,
					hint: masterHint,
					lastMessage: conversation[conversation.length - 1] ?? null,
					pulse: pulse.master,
				},
				pulse: pulse.sessions,
			});
			const masterBox = { ...map.master, id: MASTER };
			return {
				canvas: map.canvas,
				left: null,
				nodes: [masterBox, ...map.rows.map((r) => ({ ...r, id: r.sessionId }))],
				// ← → a d move between topic bubbles here; ↑↓ w s walk the agents inside.
				moves: [
					masterBox,
					...map.bubbles.map((b) => ({ ...b, id: `${TOPIC}${b.id}` })),
				],
			};
		}
		const sides = leftWidth ? splitSides(groups) : { left: [], right: groups };
		const side = (width: number, list: TopicGroup[], at: "left" | "right") =>
			drawTopics({
				width: Math.max(1, width),
				height: Math.max(1, bodyHeight),
				masterRow,
				groups: list,
				focusId: card?.id ?? null,
				focusElement,
				focusSuggestion: cardSuggestion?.label ?? null,
				reply: onMaster ? null : reply,
				side: at,
				pulse: pulse.sessions,
			});
		const right = side(columns - leftWidth - panelWidth, sides.right, "right");
		const left = leftWidth ? side(leftWidth, sides.left, "left") : null;
		// Nodes in screen columns: left canvas, master, right canvas.
		const rightX = leftWidth + panelWidth;
		const nodes = [
			{ id: MASTER, x: leftWidth, y: 0, w: panelWidth, h: bodyHeight },
			...(left?.cards ?? []).map((c) => ({ ...c, id: c.sessionId })),
			...right.cards.map((c) => ({ ...c, x: c.x + rightX, id: c.sessionId })),
		];
		return {
			canvas: right.canvas,
			left: left?.canvas ?? null,
			nodes,
			moves: nodes,
		};
	})();
	/** The focusable nodes on screen, in canvas cells. */
	const nodes: NodeBox[] = layout.nodes;
	const nodeIds = nodes.map((n) => n.id).join(" ");

	/** Focuses a node; `enter` also goes into the master, as Enter does. */
	const focusNode = (id: string, at: string | null = null, enter = false) => {
		setNode(id);
		setElement(at);
		setInside(enter);
	};
	/** The agent last focused in each topic, where moves land on the map. */
	const lastInTopic = useRef(new Map<string, string>());
	const cardTopic = card ? topicOf(card) : null;
	if (card && cardTopic) lastInTopic.current.set(cardTopic, card.id);
	/** Moves on the map: to the next bubble's last-focused agent, or its first. */
	const moveToTopic = (dir: "up" | "down" | "left" | "right") => {
		const from = cardTopic === null ? MASTER : `${TOPIC}${cardTopic}`;
		const to = moveFocus(layout.moves, from, dir);
		const group = groups.find((g) => `${TOPIC}${g.name}` === to);
		if (!group) return focusNode(MASTER);
		if (group.name === cardTopic) return;
		const last = lastInTopic.current.get(group.name);
		const id = group.sessions.some((s) => s.id === last)
			? (last as string)
			: group.sessions[0]?.id;
		if (id) focusNode(id);
	};
	/**
	 * ↑↓ w s on an agent on the map: to the next or previous agent in its
	 * bubble, and past either end on to the bubble above or below.
	 */
	const stepInTopic = (up: boolean) => {
		const list = groups.find((g) => g.name === cardTopic)?.sessions ?? [];
		const i = list.findIndex((s) => s.id === card?.id);
		const to = list[i + (up ? -1 : 1)];
		if (to) return focusNode(to.id);
		moveToTopic(up ? "up" : "down");
	};
	/** A session just created or imported, focused before the daemon reports it. */
	const arriving = useRef<string | null>(null);

	// Keep focus on a card that is still on the map; otherwise the master has it.
	useEffect(() => {
		if (nodeIds.split(" ").includes(node)) return;
		// All sessions: one archived as soon as it arrived has still arrived.
		if (node === arriving.current && !allSessions.some((s) => s.id === node))
			return;
		arriving.current = null;
		setNode(MASTER);
		setElement(null);
		setInside(false);
	}, [nodeIds, node, allSessions, setInside]);

	// Leaving the master, the topics zoom or the input shows the latest messages again.
	const chatOpen = onMaster && zoom === "topics";
	const inputOpen = masterText !== null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: a change of either is the trigger
	useEffect(() => setChatEnd(null), [chatOpen, inputOpen]);

	/** PgUp PgDn (Shift+↑↓) step the master's conversation a message back or forward. */
	const scrollChat = (back: boolean) => {
		const { start, end, newer } = plan.conversation;
		if (back) {
			if (start > 0) setChatEnd(conversation[end - 2]?.id ?? null);
			return;
		}
		if (!newer) return;
		setChatEnd(newer === 1 ? null : (conversation[end]?.id ?? null));
	};

	// Topic moves wait while the user types (ADR 0047). Sent again on reconnect.
	const typing = isTyping({
		master: masterField,
		reply,
		search: search?.query ?? null,
		dialog: overlay?.kind === "new" || overlay?.kind === "rename",
	});
	useEffect(() => {
		if (link !== "connected") return;
		call("map.typing", { repo, typing }).catch(() => {});
	}, [typing, link, call, repo]);

	useEffect(() => {
		if (!notice) return;
		const timer = setTimeout(() => {
			setNotice(null);
			noticeMs.current = 4000;
		}, noticeMs.current);
		return () => clearTimeout(timer);
	}, [notice]);

	// Sessions lost to a restart come back on their own; say so (ADR 0070).
	const restore = state?.restore ?? null;
	const restoreShown = useRef("");
	useEffect(() => {
		const text = restoreNotice(restore, Date.now());
		const key = `${restore?.id}:${restore?.pending}`;
		if (!text || restoreShown.current === key) return;
		restoreShown.current = key;
		if (!restore?.pending) noticeMs.current = HINT_MS;
		setNotice(text);
	}, [restore]);

	// A map with nothing on it yet (but the tour) points at Claude Code
	// sessions the user already has here, once per map (ADR 0064).
	useEffect(() => {
		if (hinted.current || link !== "connected" || !state) return;
		hinted.current = true;
		const own = state.sessions.filter(
			(s) => s.status !== "archived" && s.name !== "learn-serenity",
		);
		if (own.length) return;
		// On first boot the welcome panel's import step offers them instead (ADR 0067).
		call("setup.pending", {})
			.then((pending) =>
				pending
					? null
					: call("history.discover", { repo, since: historySince() }),
			)
			.then(
				(r) => {
					const found = r?.sessions.length ?? 0;
					if (!found) return;
					noticeMs.current = HINT_MS;
					setNotice(
						`${found} past Claude ${found === 1 ? "session" : "sessions"} here · I imports them`,
					);
				},
				() => {},
			);
	}, [link, state, call, repo]);

	const fail = (e: unknown) =>
		setNotice(e instanceof Error ? e.message : String(e));

	/** Tab order: the master's permission requests, then NEEDS YOU, review requests, Slack, the queue last. Focuses the master. */
	const cycleNeeds = (back: boolean) => {
		const order = [
			...permissions.map((p) => `${PERM}${p.id}`),
			...needs.map((s) => s.id),
			...reviews.map((r) => `${REVIEW_NEED}${r.number}`),
			...slackItems.map((m) => `${SLACK_NEED}${m.id}`),
			...queue.map(({ suggestion }) => queueId(suggestion)),
		];
		if (!order.length) return;
		const at = onMaster ? order.indexOf(selected ?? "") : -1;
		const next =
			at === -1 ? 0 : (at + (back ? order.length - 1 : 1)) % order.length;
		focusNode(MASTER, order[next] ?? null, true);
	};

	const startReply = () => {
		setReplyEdit(null);
		setReplyText("");
		if (!onMaster) setElement("reply");
	};

	const attach = (session: Session) => {
		if (!tmuxPane) return setNotice("attach needs serenity to run inside tmux");
		call("session.attach", { id: session.id, clientPane: tmuxPane }).catch(
			fail,
		);
	};

	/** x, or Enter (which also opens it), on a Slack item: gone from NEEDS YOU for good (ADR 0034, 0050, 0072). */
	const dismissSlack = (item: SlackItem, open: boolean) => {
		if (open && item.permalink) openUrl(item.permalink, setNotice);
		const { channelId, ts, threadTs } = item;
		call("slack.dismiss", { channelId, ts, threadTs }).then(
			() => setNotice(`dismissed ${item.author}'s message`),
			fail,
		);
	};

	/** x, or Enter (which also opens it), on a review request: gone until it is asked for again (ADR 0071). */
	const dismissReview = (r: ReviewRequest, open: boolean) => {
		if (open) openUrl(r.url, setNotice);
		call("review.dismiss", {
			repo,
			number: r.number,
			requestedAt: r.requestedAt,
		}).then(
			() =>
				setNotice(
					`dismissed ${prLabel(r)}; back in NEEDS YOU if asked for again`,
				),
			fail,
		);
	};

	/**
	 * x on the selected NEEDS YOU or queue item (ADR 0057): it only leaves
	 * the list. A Slack item is dismissed (0034), a queued reply dropped
	 * (0040), the master's permission request hidden but left pending, and a
	 * session hidden with its ◆ suggestion declined; it comes back when it
	 * asks something new, changes status or gets a newer suggestion. Nothing
	 * is cleaned up, killed, answered or archived. On the master with no
	 * item selected x does nothing: only a card's x cleans up (xAction).
	 */
	const pressX = () => {
		const x = xAction({
			onMaster,
			slackItem,
			review,
			queued: queued?.suggestion ?? null,
			permission: focusedPermission,
			session: focused,
		});
		switch (x.kind) {
			case "slack":
				return dismissSlack(x.item, false);
			case "review":
				return dismissReview(x.review, false);
			case "queued":
				return void call("suggestion.decline", { id: x.suggestion.id }).catch(
					fail,
				);
			case "permission":
				return void call("master.dismissPermission", {
					id: x.permission.id,
				}).then(
					() =>
						setNotice(
							`dismissed the master's ${x.permission.toolName} request; still pending`,
						),
					fail,
				);
			case "session":
				return void call("session.dismiss", {
					id: x.session.id,
					mode: "dismiss",
				}).then(
					() =>
						setNotice(
							`dismissed ${x.session.name}; back in NEEDS YOU when something new happens`,
						),
					fail,
				);
			case "cleanup":
				return void openConfirm(x.session, null);
		}
	};

	/**
	 * Enter on a card attaches it; inside the master it acts on the selected
	 * element. A NEEDS YOU item is a notification seen (ADR 0050): a Slack
	 * item or review request is dismissed and opened, a session dismissed, unless it waits on
	 * the user: then Enter attaches, to answer it.
	 */
	const activate = () => {
		if (!onMaster) return card ? attach(card) : undefined;
		if (selected === MASTER_INPUT) return setMasterText("");
		if (slackItem) return dismissSlack(slackItem, true);
		if (review) return dismissReview(review, true);
		if (!focused) return;
		if (focused.status === "waiting") return attach(focused);
		call("session.dismiss", { id: focused.id }).then(
			() =>
				setNotice(`${focused.name} seen; back in NEEDS YOU when it changes`),
			fail,
		);
	};

	const openConfirm = async (
		session: Session,
		suggestionId: string | null,
		error: string | null = null,
	) => {
		try {
			const plan = await call("session.cleanupPlan", { id: session.id });
			setOverlay({
				kind: "confirm",
				sessionId: session.id,
				plan,
				suggestionId,
				busy: null,
				error,
			});
		} catch (e) {
			fail(e);
		}
	};

	/** y on a suggestion. A cleanup that would keep work behind asks first (4b). */
	const accept = async (suggestion: Suggestion, session: Session) => {
		if (suggestion.kind !== "cleanup") {
			call("suggestion.accept", { id: suggestion.id }).catch(fail);
			return;
		}
		try {
			const plan = await call("session.cleanupPlan", { id: session.id });
			if (plan.safe) {
				try {
					await call("suggestion.accept", { id: suggestion.id });
				} catch (e) {
					// A removal that failed needs its reason and path in full.
					await openConfirm(session, null, (e as Error).message);
				}
			} else
				setOverlay({
					kind: "confirm",
					sessionId: session.id,
					plan,
					suggestionId: suggestion.id,
					busy: null,
					error: null,
				});
		} catch (e) {
			fail(e);
		}
	};

	/** Leaves the reply input; on a card the selection returns to the card itself. */
	const endReply = () => {
		setReplyText(null);
		setReplyEdit(null);
		if (!onMaster) setElement(null);
	};

	const sendReply = (text: string) => {
		const target = focused;
		const editing = replyEditRef.current;
		endReply();
		setOverlay(null);
		if (editing?.startsWith(SLACK_EDIT)) {
			if (text.trim()) acceptSlack(editing.slice(SLACK_EDIT.length), text);
			return;
		}
		if (!text.trim()) return;
		// A queued reply being edited (e) has no session selected; its suggestion says where it goes.
		const sent = editing
			? call("suggestion.accept", { id: editing, text })
			: target
				? call("session.reply", { id: target.id, text })
				: null;
		if (!sent) return;
		setSentReplies((list) =>
			[text, ...list.filter((r) => r !== text)].slice(0, REPLY_HISTORY),
		);
		sent.catch(fail);
	};

	/** y on a Slack suggestion: post the reply, tell its session, or start a new one. */
	const acceptSlack = (itemId: string, text?: string) => {
		const g = slackSuggestionFor(itemId);
		call("slack.accept", { repo, itemId, ...(text ? { text } : {}) }).then(
			() =>
				setNotice(
					g?.kind === "tell"
						? "told; its answer becomes a reply"
						: g?.kind === "start"
							? `started ${g.name}; its answer becomes a reply`
							: "sent to Slack",
				),
			fail,
		);
	};

	/** Sessions matching a search, in the order the map draws them. */
	const matches = (query: string): Session[] => {
		const q = query.trim().toLowerCase();
		if (!q) return [];
		return groups
			.flatMap((g) => g.sessions)
			.filter((s) =>
				[s.name, topicOf(s), s.branch ?? ""].some((field) =>
					field.toLowerCase().includes(q),
				),
			);
	};
	const searchHits = search ? matches(search.query) : [];

	/** Types into the search and focuses the first hit as it narrows. */
	const typeSearch = (current: Search, query: string) => {
		setSearch({ ...current, query });
		const first = matches(query)[0];
		if (first) focusNode(first.id);
	};

	const recentReplies = (): string[] => {
		const pick =
			focusedSuggestion?.kind === "reply" ? focusedSuggestion.text : null;
		return [...new Set([pick, ...sentReplies].filter((r): r is string => !!r))];
	};

	const later = useInputInTurn(
		function onKey(input: string, key: InkKey) {
			// Ctrl+w focuses the master from every view, the session zoom too
			// (ADR 0026, 0053). With Caps Lock it may arrive as Ctrl+W.
			const toMasterKey = key.ctrl && input.toLowerCase() === "w";
			if (attached) {
				if (
					key.escape ||
					(key.ctrl && input.toLowerCase() === "q") ||
					toMasterKey
				)
					call("session.detach", { id: attached.id }).catch(fail);
				if (toMasterKey) focusNode(MASTER);
				return;
			}

			const busy =
				(overlay?.kind === "confirm" || overlay?.kind === "kill") &&
				!!overlay.busy;
			if (toMasterKey && !busy) {
				setOverlay(null);
				setSearch(null);
				setMasterText(null);
				setReplyText(null);
				setReplyEdit(null);
				return focusNode(MASTER);
			}
			// Ctrl+, opens the settings from any view, a text field's too (ADR 0058).
			if (key.ctrl && input === "," && !busy)
				return setOverlay({ kind: "settings" });

			if (overlay?.kind === "confirm") {
				if (overlay.busy) return;
				if (input === "n" || key.escape) return setOverlay(null);
				const { plan, sessionId, suggestionId } = overlay;
				/** Shows the plan again, with these choices, checked anew. */
				const replan = (
					choices: CleanupPlan["choices"],
					error: string | null,
					from: string | null,
				) =>
					call("session.cleanupPlan", { id: sessionId, choices }).then(
						(next) =>
							setOverlay({
								...overlay,
								plan: next,
								suggestionId: from,
								busy: null,
								error,
							}),
						(e: Error) =>
							setOverlay({
								...overlay,
								suggestionId: from,
								busy: null,
								error: error ?? e.message,
							}),
					);
				const { discardChanges, deleteBranch } = plan.choices;
				const toggled =
					input === "d" && plan.canDiscard
						? { discardChanges: !discardChanges, deleteBranch: false }
						: input === "b" && plan.canDeleteBranch
							? { discardChanges, deleteBranch: !deleteBranch }
							: null;
				if (toggled) {
					setOverlay({ ...overlay, busy: "checking…", error: null });
					return void replan(toggled, null, suggestionId);
				}
				if (input !== "y") return;
				setOverlay({ ...overlay, busy: "cleaning up…", error: null });
				const choices = { ...plan.choices, seen: plan.seen };
				const run = suggestionId
					? call("suggestion.accept", { id: suggestionId, choices })
					: call("session.cleanup", { id: sessionId, choices });
				run.then(
					() => setOverlay(null),
					// Back to keeping everything, with why it failed; the suggestion is spent.
					(e: Error) =>
						replan(
							{ discardChanges: false, deleteBranch: false },
							e.message,
							null,
						),
				);
				return;
			}

			if (overlay?.kind === "kill") {
				if (overlay.busy) return;
				if (input === "n" || key.escape) return setOverlay(null);
				if (input !== "y") return;
				setOverlay({ ...overlay, busy: true, error: null });
				call("session.kill", { id: overlay.sessionId }).then(
					() => setOverlay(null),
					(e: Error) =>
						setOverlay({ ...overlay, busy: false, error: e.message }),
				);
				return;
			}

			if (overlay?.kind === "archived") {
				if (input === "H" || key.escape) return setOverlay(null);
				const last = Math.max(0, archived.length - archivedHeight);
				if (key.upArrow || input === "w")
					setOverlay({ ...overlay, scroll: Math.max(0, overlay.scroll - 1) });
				if (key.downArrow || input === "s")
					setOverlay({
						...overlay,
						scroll: Math.min(last, overlay.scroll + 1),
					});
				return;
			}

			if (overlay?.kind === "replies") {
				const list = recentReplies();
				if (key.escape) return setOverlay(null);
				if (key.upArrow)
					return setOverlay({
						kind: "replies",
						selected: Math.max(0, overlay.selected - 1),
					});
				if (key.downArrow)
					return setOverlay({
						kind: "replies",
						selected: Math.min(list.length - 1, overlay.selected + 1),
					});
				if (key.return) return sendReply(list[overlay.selected] ?? "");
				setOverlay(null);
				const edit = editField(replyRef.current ?? fieldAt(""), input, key);
				if (edit) setReply(edit.field);
				return;
			}

			const scroll =
				key.pageUp || (key.shift && key.upArrow)
					? "back"
					: key.pageDown || (key.shift && key.downArrow)
						? "forward"
						: null;
			if (scroll && chatOpen && !overlay && !searchRef.current)
				return scrollChat(scroll === "back");

			const reply = replyRef.current;
			if (reply !== null) {
				if (key.escape) return endReply();
				if (key.tab) {
					if (recentReplies().length)
						setOverlay({ kind: "replies", selected: 0 });
					return;
				}
				if (key.return) return sendReply(reply.text);
				const edit = editField(reply, input, key);
				if (!edit) return;
				if (edit.submit) return sendReply(edit.field.text);
				setReply(edit.field);
				return;
			}

			const toMaster = masterRef.current;
			if (toMaster !== null) {
				// Sending keeps the input open, cleared, for the next message.
				const send = (text: string) => {
					setChatEnd(null);
					setMasterText("");
					setMentionAt(0);
					setMentionOff(null);
					if (text.trim()) call("master.message", { repo, text }).catch(fail);
				};
				const completing = completionOf(toMaster);
				const options = completing?.options ?? [];
				// Esc closes the @ list first; with no list it closes the input.
				if (key.escape) {
					if (options.length) return setMentionOff(toMaster.text);
					setMentionOff(null);
					return setMasterText(null);
				}
				// Shift+Enter, Alt+Enter and Ctrl+J start a new line; Enter sends.
				if (isNewlineKey(input, key))
					return setMasterField(insertText(toMaster, "\n"));
				if (completing && options.length) {
					const at = Math.min(mentionRef.current, options.length - 1);
					if (key.upArrow || key.downArrow)
						return setMentionAt(
							stepSelection(at, options.length, key.upArrow ? -1 : 1),
						);
					// Tab, and Enter while the list is open, complete the name.
					if (key.tab || key.return) {
						const { completion, before, after } = completing;
						const done = applyCompletion(
							before,
							completion,
							options[at] as string,
						);
						const topic = completion.kind === "topic";
						// The name's trailing space stands in for one already after the cursor.
						const rest =
							!topic && after.startsWith(" ") ? after.slice(1) : after;
						const text = done + rest;
						setMasterField({ text, cursor: [...done].length });
						setMentionAt(0);
						// A picked topic is whole: its list stays closed until the text changes.
						if (topic) setMentionOff(text);
						return;
					}
				}
				// After `@move @a`, space or Tab writes "to " and opens the topics (ADR 0067).
				if (
					completing?.completion.kind === "to" &&
					completing.after === "" &&
					(key.tab || (input === " " && !key.ctrl && !key.meta))
				)
					return setMasterField(insertText(toMaster, "to "));
				if (key.tab) return;
				if (key.return) return send(toMaster.text);
				const edit = editField(toMaster, input, key);
				if (!edit) return;
				if (edit.submit) return send(edit.field.text);
				setMasterField(edit.field);
				setMentionAt(0);
				return;
			}

			const finding = searchRef.current;
			if (finding !== null) {
				if (key.escape) {
					setSearch(null);
					return focusNode(finding.from.node, finding.from.element);
				}
				if (key.return) return setSearch(null);
				if (key.tab || key.upArrow || key.downArrow) {
					const hits = matches(finding.query);
					if (!hits.length) return;
					const at = hits.findIndex((h) => h.id === node);
					const back = key.upArrow || (key.tab && key.shift);
					const next = (at + (back ? hits.length - 1 : 1)) % hits.length;
					return focusNode((hits[next] ?? (hits[0] as Session)).id);
				}
				const edit = editText(finding.query, input, key);
				if (!edit) return;
				typeSearch(finding, edit.value);
				if (edit.submit) setSearch(null);
				return;
			}

			if (overlay?.kind === "help") {
				if (input === "?" || key.escape) setOverlay(null);
				return;
			}

			// Keys typed before a render arrive as one chunk ("ifinish\r" when the
			// text comes before i's reply box is listening). Take the first now and
			// the rest after the render it causes, so each sees the state the one
			// before left; a field opened by the first takes the rest as typed text.
			const [first = "", ...rest] = [...input];
			if (rest.length && !key.ctrl && !key.meta) {
				const more = rest.join("");
				later(more, { ...key, return: more === "\r" });
				return onKey(first, { ...key, return: first === "\r" });
			}

			if (key.tab) return cycleNeeds(key.shift);
			// Esc leaves the master; elsewhere it goes up a level: topics › map.
			if (key.escape) {
				if (onMaster && insideRef.current) return focusNode(MASTER);
				if (zoom === "topics") setZoom("map");
				return;
			}
			const move =
				key.upArrow || input === "w"
					? "up"
					: key.downArrow || input === "s"
						? "down"
						: key.leftArrow || input === "a"
							? "left"
							: key.rightArrow || input === "d"
								? "right"
								: null;
			// Inside the master ↑↓ w s select its elements; ← → a d leave it.
			if ((move === "up" || move === "down") && onMaster && insideRef.current) {
				const at = selected ? elements.indexOf(selected) : 0;
				const next = Math.max(
					0,
					Math.min(elements.length - 1, at + (move === "up" ? -1 : 1)),
				);
				return setElement(elements[next] ?? null);
			}
			if (move) {
				if (zoom === "map" && card && (move === "up" || move === "down"))
					return stepInTopic(move === "up");
				if (zoom === "map") return moveToTopic(move);
				return focusNode(moveFocus(nodes, node, move) ?? MASTER);
			}
			// Enter goes into the master; on a card it attaches (activate).
			if (key.return && onMaster && !insideRef.current) return setInside(true);
			if (input === "[" || input === "]") {
				const id = stepTopic(groups, card?.id ?? null, input === "]" ? 1 : -1);
				if (id) focusNode(id);
				return;
			}

			// x dismisses a NEEDS YOU item; only a card's x cleans up (ADR 0057).
			if (input === "x") return pressX();
			// y e n on a Slack item act on its suggestion (ADR 0024).
			if (slackItem && ["y", "e", "n"].includes(input)) {
				if (slackSuggestion?.status !== "pending") return;
				if (input === "y") return acceptSlack(slackItem.id);
				if (input === "n")
					return void call("slack.decline", {
						repo,
						itemId: slackItem.id,
					}).catch(fail);
				setReplyEdit(`${SLACK_EDIT}${slackItem.id}`);
				setReplyText(slackSuggestion.text);
				return;
			}

			// A review request has no ◆ line to run, edit or decline.
			if (review && ["y", "e", "n"].includes(input)) return;

			// y sends a queued reply, e edits it, n (or x, above) drops it, Enter shows it in full (ADR 0040).
			if (queued) {
				const { suggestion } = queued;
				if (key.return)
					return setExpanded(expanded === suggestion.id ? null : suggestion.id);
				if (input === "y") return void accept(suggestion, queued.session);
				if (input === "n")
					return void call("suggestion.decline", { id: suggestion.id }).catch(
						fail,
					);
				if (input === "e") {
					setReplyEdit(suggestion.id);
					setReplyText(suggestion.text ?? "");
					return;
				}
			}

			if (focusedPermission) {
				if (input === "y" || input === "n")
					call("master.permission", {
						id: focusedPermission.id,
						allow: input === "y",
					}).catch(fail);
				if (input === "y" || input === "n") return;
			}

			switch (input) {
				case "q":
					return exit();
				case "?":
					return setOverlay({ kind: "help" });
				// Where Ctrl+, cannot arrive (no extended keys), it is a plain ",".
				case ",":
					return setOverlay({ kind: "settings" });
				// z zooms out to the map; Z zooms in to topics, and from a
				// card in topics on into its session.
				case "z":
					return setZoom("map");
				case "Z":
					if (zoom === "topics" && card) return attach(card);
					return setZoom("topics");
				case "c":
					return focusNode(MASTER);
				case "/":
					return setSearch({ query: "", from: { node, element } });
				case "i":
					// On the master i opens its input, unless a session in NEEDS YOU is selected: then it replies to that one.
					if (onMaster && !focused) {
						setMentionOff(null);
						return setMasterText("");
					}
					break;
				case "N":
					return setOverlay({ kind: "new" });
				case "H":
					return setOverlay({
						kind: "archived",
						scroll: 0,
						onDisk: new Set(
							allSessions
								.filter(
									(s) =>
										s.status === "archived" &&
										s.worktree &&
										existsSync(s.worktree),
								)
								.map((s) => s.id),
						),
					});
				case "I":
					Promise.all([
						call("session.discover", { repo }),
						call("history.discover", { repo, since: historySince() }),
					]).then(
						([candidates, { sessions: history, gone }]) =>
							setOverlay({ kind: "import", candidates, history, gone }),
						fail,
					);
					return;
				case "n":
					// On a suggestion, n declines it; anywhere else it starts a session.
					if (focusedSuggestion)
						call("suggestion.decline", { id: focusedSuggestion.id }).catch(
							fail,
						);
					else setOverlay({ kind: "new" });
					return;
			}
			if (key.return) return activate();
			if (input === "o" && selectedLink)
				return openUrl(selectedLink, setNotice);
			if (!focused) return;
			switch (input) {
				case "y":
					if (focusedSuggestion) void accept(focusedSuggestion, focused);
					else setNotice(`nothing to approve on ${focused.name}`);
					return;
				case "e":
					if (!focusedSuggestion) return;
					if (focusedSuggestion.kind === "reply") {
						setReplyEdit(focusedSuggestion.id);
						setReplyText(focusedSuggestion.text ?? "");
						if (!onMaster) setElement("reply");
					} else if (focusedSuggestion.kind === "cleanup") {
						void openConfirm(focused, focusedSuggestion.id);
					} else if (tmuxPane) {
						// Approve: inspect the prompt in the session first.
						call("session.attach", {
							id: focused.id,
							clientPane: tmuxPane,
						}).catch(fail);
					}
					return;
				case "o":
					if (focused.pr) openUrl(focused.pr.url, setNotice);
					else setNotice(`${focused.name} has no PR yet`);
					return;
				case "f":
					call("session.watch", {
						id: focused.id,
						watched: !focused.watched,
					}).catch(fail);
					return;
				case "p":
					call("session.pin", {
						id: focused.id,
						pinned: !focused.pinned,
					}).then(
						() =>
							setNotice(
								focused.pinned
									? `unpinned ${focused.name}`
									: `pinned ${focused.name}; it stays for reuse`,
							),
						fail,
					);
					return;
				case "K":
					return setOverlay({
						kind: "kill",
						sessionId: focused.id,
						busy: false,
						error: null,
					});
				case "U":
					if (focused.tracking !== "observed")
						return setNotice(`${focused.name} already reports through hooks`);
					call("session.upgrade", { id: focused.id }).then(
						() => setNotice(`restarted ${focused.name} with full tracking`),
						fail,
					);
					return;
				case "i":
					return startReply();
				case "r":
					return setOverlay({ kind: "rename", sessionId: focused.id });
			}
		},
		{
			isActive:
				overlay?.kind !== "new" &&
				overlay?.kind !== "import" &&
				overlay?.kind !== "rename" &&
				overlay?.kind !== "settings" &&
				overlay?.kind !== "setup",
		},
	);

	/**
	 * First boot (ADR 0065): once the map has its state (so the daemon has
	 * run onboarding), the Setup panel opens if it never closed before.
	 */
	const loaded = !!state;
	useEffect(() => {
		if (!loaded) return;
		call("setup.pending", {}).then(
			(pending) => {
				if (pending) setOverlay((o) => o ?? { kind: "setup", firstBoot: true });
			},
			() => {},
		);
	}, [loaded, call]);

	/** On first boot, the tutorial's card has the focus next, so Enter opens it. */
	const closeSetup = (firstBoot: boolean) => {
		setOverlay(null);
		if (!firstBoot) return;
		void call("setup.done", {}).catch(() => {});
		const tutorial = state?.sessions.find((s) => s.name === TUTORIAL_NAME);
		if (tutorial) focusNode(tutorial.id);
	};

	const importSessions = async (live: string[], past: string[]) => {
		const adopted = live.length
			? await call("session.adopt", { repo, claudeSessionIds: live })
			: [];
		const imported = past.length
			? await call("history.import", { repo, claudeSessionIds: past })
			: [];
		setOverlay(null);
		const first = [...adopted, ...imported].find((s) => s.repo === repo);
		if (first) {
			arriving.current = first.id;
			focusNode(first.id);
		}
		const count = adopted.length + imported.length;
		const elsewhere = imported.filter((s) => s.repo !== repo).length;
		setNotice(
			[
				`imported ${count} ${count === 1 ? "session" : "sessions"}`,
				imported.length ? "Enter on one resumes it" : null,
				elsewhere ? `${elsewhere} on other repos' maps` : null,
			]
				.filter(Boolean)
				.join(" · "),
		);
	};

	const renameSession = async (id: string, name: string) => {
		await call("session.rename", { id, name });
		setOverlay(null);
	};

	const createSession = async (params: CreateSessionParams) => {
		const session = await call("session.create", params);
		setOverlay(null);
		arriving.current = session.id;
		focusNode(session.id);
	};

	if (attached)
		return (
			<SessionZoom
				session={attached}
				sessions={sessions}
				suggestion={suggestionFor(attached.id)}
				suggestions={suggestions}
				columns={columns}
				rows={rows}
			/>
		);

	if (columns < MIN_COLUMNS || rows < MIN_ROWS) {
		return (
			<Box
				width="100%"
				height={rows}
				alignItems="center"
				justifyContent="center"
				flexDirection="column"
			>
				<Text>Terminal too small.</Text>
				<Text color="gray">
					serenity needs at least {MIN_COLUMNS} × {MIN_ROWS}; this one is{" "}
					{columns} × {rows}.
				</Text>
			</Box>
		);
	}

	const confirmSession =
		overlay?.kind === "confirm" ||
		overlay?.kind === "kill" ||
		overlay?.kind === "rename"
			? allSessions.find((s) => s.id === overlay.sessionId)
			: undefined;
	return (
		<Box
			flexDirection="column"
			width="100%"
			height={rows}
			overflow="hidden"
			position="relative"
		>
			<Header
				repo={repo}
				needs={needs.length + permissions.length}
				link={link}
				health={state?.health ?? []}
				masterError={!!master.error}
				sessions={sessions}
				zoom={zoom}
				usage={state?.usage ?? null}
				averageWaitMs={state?.averageWaitMs ?? null}
			/>
			<Box height={bodyHeight}>
				{layout.left ? <CanvasView canvas={layout.left} /> : null}
				{zoom === "topics" ? (
					<Box
						width={masterWidth}
						height={bodyHeight}
						flexDirection="column"
						justifyContent="center"
					>
						<MasterPanel
							width={masterWidth}
							sessions={sessions}
							needs={needs}
							suggestions={suggestions.filter((g) => !isQueued(g))}
							permissions={permissions}
							conversation={conversation}
							master={master}
							calmTopics={calm}
							plan={plan}
							reviews={reviews}
							slack={slack}
							focused={onMaster}
							selected={onMaster ? selected : null}
							input={masterField}
							mentions={mentionList}
							hint={masterHint}
							reply={onMaster ? reply : null}
							queue={
								<QueueSection
									queue={queue}
									window={plan.queue}
									selected={onMaster ? selected : null}
									expanded={expanded}
									reply={onMaster ? reply : null}
									inner={masterInner}
								/>
							}
							pulse={pulse.master}
							thinkingLabel={thinkingLabel}
						/>
					</Box>
				) : null}
				<CanvasView canvas={layout.canvas} />
			</Box>
			<Box width="100%" justifyContent="space-between" paddingX={2}>
				{search ? (
					<Text wrap="truncate">
						<Text color="magenta">/ </Text>
						<Text color="whiteBright">{search.query}█</Text>
						<Text color="gray">
							{"  "}
							{!search.query.trim()
								? "name, topic or branch"
								: searchHits.length
									? `${Math.max(1, searchHits.findIndex((h) => h.id === node) + 1)} of ${searchHits.length} · Tab next · Enter go · Esc back`
									: "no match · Esc back"}
						</Text>
					</Text>
				) : notice ? (
					<Text color="red" wrap="truncate">
						{notice}
					</Text>
				) : (
					<Text color="gray" wrap="truncate">
						<Key>←↑↓→ WASD</Key> move · <Key>Enter</Key> open · <Key>i</Key>{" "}
						message · <Key>Ctrl+w</Key> master · <Key>z Z</Key> zoom ·{" "}
						<Key>/</Key> search
					</Text>
				)}
				<Text color="gray">
					{" "}
					<Key>,</Key> settings · <Key>?</Key> shortcuts
				</Text>
			</Box>
			{overlay?.kind === "new" ? (
				<Centered rows={rows}>
					<NewSessionDialog
						repo={repo}
						resolveBase={() => call("base.resolve", { repo })}
						onSubmit={createSession}
						onClose={() => setOverlay(null)}
					/>
				</Centered>
			) : null}
			{overlay?.kind === "setup" ? (
				<Centered rows={rows}>
					<SetupOverlay
						repo={repo}
						call={call}
						firstBoot={overlay.firstBoot}
						onClose={() => closeSetup(overlay.firstBoot)}
					/>
				</Centered>
			) : null}
			{overlay?.kind === "settings" ? (
				<Centered rows={rows}>
					<SettingsPanel
						repo={repo}
						call={call}
						onClose={() => setOverlay(null)}
					/>
				</Centered>
			) : null}
			{overlay?.kind === "import" ? (
				<Centered rows={rows}>
					<ImportDialog
						candidates={overlay.candidates}
						history={overlay.history}
						gone={overlay.gone}
						days={HISTORY_DAYS}
						onAllRepos={() =>
							call("history.discover", { since: historySince() }).then(
								(r) => r.sessions,
							)
						}
						onSubmit={importSessions}
						onClose={() => setOverlay(null)}
					/>
				</Centered>
			) : null}
			{overlay?.kind === "rename" && confirmSession ? (
				<Centered rows={rows}>
					<RenameDialog
						session={confirmSession}
						sessions={allSessions}
						onSubmit={(name) => renameSession(confirmSession.id, name)}
						onClose={() => setOverlay(null)}
					/>
				</Centered>
			) : null}
			{overlay?.kind === "confirm" && confirmSession ? (
				<Centered rows={rows}>
					<ConfirmDialog
						name={confirmSession.name}
						plan={overlay.plan}
						fromMaster={!!overlay.suggestionId}
						busy={overlay.busy}
						error={overlay.error}
					/>
				</Centered>
			) : null}
			{overlay?.kind === "kill" && confirmSession ? (
				<Centered rows={rows}>
					<KillDialog
						session={confirmSession}
						busy={overlay.busy}
						error={overlay.error}
					/>
				</Centered>
			) : null}
			{overlay?.kind === "archived" ? (
				<Centered rows={rows}>
					<ArchivedList
						rows={archived}
						onDisk={overlay.onDisk}
						scroll={overlay.scroll}
						height={archivedHeight}
						width={Math.min(80, columns - 4)}
					/>
				</Centered>
			) : null}
			{overlay?.kind === "replies" ? (
				<Centered rows={rows}>
					<RecentReplies
						replies={recentReplies()}
						pick={
							focusedSuggestion?.kind === "reply"
								? focusedSuggestion.text
								: null
						}
						selected={overlay.selected}
					/>
				</Centered>
			) : null}
			{overlay?.kind === "help" ? (
				<Box
					position="absolute"
					width="100%"
					height={rows - 1}
					alignItems="flex-end"
					justifyContent="flex-end"
				>
					<ShortcutsPanel />
				</Box>
			) : null}
		</Box>
	);
}

function Centered({ rows, children }: { rows: number; children: ReactNode }) {
	return (
		<Box
			position="absolute"
			width="100%"
			height={rows}
			alignItems="center"
			justifyContent="center"
		>
			{children}
		</Box>
	);
}

function Header({
	repo,
	needs,
	link,
	health,
	masterError,
	sessions,
	zoom,
	usage,
	averageWaitMs,
}: {
	repo: string;
	needs: number;
	link: LinkStatus;
	health: DependencyIssue[];
	masterError: boolean;
	sessions: Session[];
	zoom: string;
	usage: Usage | null;
	averageWaitMs: number | null;
}) {
	const parts = usageParts(usage, averageWaitMs, Date.now());
	const linkNote = linkBadge(link);
	return (
		<Box width="100%" backgroundColor="black" paddingX={1}>
			<Box flexShrink={1} overflow="hidden">
				<Text wrap="truncate">
					<Brand />
					<Text color="gray"> {basename(repo)}</Text>
				</Text>
			</Box>
			{/* The usage bar stays whole; the repo name gives way first (ADR 0020). */}
			<Box flexShrink={0} marginLeft={2}>
				<Text>
					{parts.map((part, i) => (
						<Text key={part.label}>
							{i > 0 ? <Text color="gray"> · </Text> : null}
							<Text color="gray">{part.label} </Text>
							<Text color={part.color}>{part.value}</Text>
						</Text>
					))}
				</Text>
			</Box>
			<Box flexGrow={1} flexShrink={0} justifyContent="center">
				<Text>
					{/* A stale map stays on screen while it reconnects (ADR 0043). */}
					{linkNote ? (
						<BadgeText badge={linkNote} />
					) : (
						<>
							{needs > 0 ? (
								<Text backgroundColor="yellow" color="black" bold>
									{` ${needs} need you `}
								</Text>
							) : null}
							{masterError ? (
								<Text backgroundColor="red" color="black" bold>
									{" master error "}
								</Text>
							) : null}
							{healthBadges(health).map((badge) => (
								<BadgeText key={badge.text} badge={badge} />
							))}
						</>
					)}
				</Text>
			</Box>
			{/* Counts give way before the usage bar and the zoom (ADR 0021). */}
			{sessions.length ? (
				<Box flexShrink={1} overflow="hidden" marginX={2}>
					<SessionCounts sessions={sessions} />
				</Box>
			) : null}
			<Box flexShrink={0}>
				<Text color="gray">zoom: {zoom}</Text>
			</Box>
		</Box>
	);
}

function BadgeText({ badge }: { badge: Badge }) {
	return (
		<Text backgroundColor={badge.color} color="black" bold>
			{badge.text}
		</Text>
	);
}

/** Session zoom (design screen 3): this pane is the left ⅓ beside the joined agent pane. */
function SessionZoom({
	session,
	sessions,
	suggestion,
	suggestions,
	columns,
	rows,
}: {
	session: Session;
	sessions: Session[];
	suggestion: Suggestion | undefined;
	suggestions: Suggestion[];
	columns: number;
	rows: number;
}) {
	const others = needsYou(sessions, suggestions).filter(
		(s) => s.id !== session.id,
	);
	// This pane is narrow; every line is clipped to it so nothing wraps or scrolls.
	return (
		<Box flexDirection="column" width="100%" height={rows} overflow="hidden">
			<Box
				width="100%"
				height={1}
				backgroundColor="black"
				justifyContent="space-between"
				paddingX={1}
			>
				<Box flexShrink={1} overflow="hidden">
					<Text wrap="truncate">
						<Brand />
						<Text color="gray"> › {topicOf(session)} › </Text>
						<Text>{session.name}</Text>
					</Text>
				</Box>
				<Box flexShrink={0} marginLeft={1}>
					<Text color="gray">
						<Key>Ctrl+q</Key> map · <Key>Ctrl+w</Key> master
					</Text>
				</Box>
			</Box>
			<Box marginTop={1} paddingLeft={1}>
				<SessionMaster
					width={Math.min(60, columns - 2)}
					session={session}
					suggestion={suggestion}
					others={others}
				/>
			</Box>
		</Box>
	);
}
