# 0072 · Closing a Slack item closes its thread or DM up to that moment

**Status:** Accepted · 2026-12-23 · Amends 0034, 0050, 0057

## Context
ADR 0034 keyed a dismissal by the message's channel and ts, so that a newer message in the same thread or DM would show again. But which message stands for an ask is the inbox worker's choice, and it differs between reads. Closed items came back:

- **In a thread:** the worker reported another message of the same thread, already there when the user closed the item. Its ts had no dismissal.
- **In a DM:** people send one ask as several messages. Outside a thread, each is its own root, so nothing tied the second message to the first.

The stored dismissals showed both: the user had closed messages of one conversation twice, the second one posted before the first close. Dismissals were stored and loaded correctly, and a read in flight was already filtered on its return.

## Decision
- **`x` or Enter on a Slack item closes its conversation up to that moment.** The conversation is the thread for a channel message, and the whole DM (or group DM), threads in it included, for a direct one. Anything sent there before the close never shows again, whatever ts the worker reports.
- **A message sent after the close is a new item.** It shows if the worker finds that it needs the user to act. So a closed DM is not muted.
- **The daemon enforces it** (`slackClosed`), on every read and on the items shown. The prompt also tells the worker, so that it fills the places with others, and says that a later message counts only if it asks for something itself.
- **The dismissal keeps its thread.** `slack.dismiss` takes `threadTs`, stored in `slack_dismissals.thread_ts`. Dismissals from before this have none: their own ts is taken as the root. In a DM they cover the whole DM.
- **A reply's thread comes from its permalink** (`thread_ts=`) when it has one, rather than from the worker's `threadTs`.

## Consequences
- Closing one of two items from the same DM closes both.
- A message that arrived in the conversation just before the close, and was not read yet, is closed unseen. It is still unread in Slack. Showing it would look like the closed item coming back.
- Another thread in the same channel is another conversation, even from the same person.
- The daemon cannot tell a follow-up that repeats a closed ask ("any news?") from a new one: sent after the close, it can show.
