# 0071 · Review requests come from GitHub into NEEDS YOU; the REVIEW section goes, and Slack messages that repeat one are left out

**Status:** Accepted · 2026-12-23 · Amends [0011](0011-pr-status-via-gh.md), [0012](0012-ux-decisions.md), [0031](0031-slack-joins-needs-you.md), [0055](0055-session-prs-found-kept-and-polled.md), [0057](0057-x-only-dismisses-needs-you-items.md), [0061](0061-master-pr-overview.md)

## Context
PRs that ask the user for a review sat in their own REVIEW section in the master panel (0011, 0012): at most three, shown only when rows were left over, not on the map zoom, not counted, not dismissible. The same request often reached NEEDS YOU through Slack instead ("can you review #41?"), through a model's triage. The user asked for the section to go, for review requests to be filtered out of the Slack items, and for the notifications to come from GitHub directly.

## Decision
- **The REVIEW section is gone**, at every zoom. The conversation takes its rows.
- **Each review request is a NEEDS YOU item**, after the sessions and before Slack: `PR #41 ana asks for your review`, the time since the request, and the PR's title. It counts in "N things need you", the only alert NEEDS YOU has. `↑↓` and `Tab` reach it, on the map's master box too. `o` opens the PR, `x` dismisses it, Enter does both, as on a Slack item (0050). It has no ◆ line, so `y e n` do nothing.
- **Read with one GraphQL call**, `gh api graphql`: the repo's open PRs matching `review-requested:@me` (teams included), at most 20 instead of three, with their `ReviewRequestedEvent`s. `gh pr list` cannot say who asked or when. It costs one of the 5,000 points an hour, so an open map polls every minute instead of every five (`SERENITY_REVIEW_POLL_MS`). A failed read keeps the last list.
- **A request is known by when it was made**: the time of the latest event that asks the user, or, when only a team was asked, that asks a team still on the PR. Pushes, comments and requests to other people don't move it. Without a readable event the PR's opening time stands in, never its last update.
- **A dismissal lasts until the review is asked for again.** `review.dismiss { repo, number, requestedAt }` records the request's time per PR, in the `recovery` table, so it survives refreshes and restarts. The request shows again only when a later one is made. A PR GitHub has not listed for 30 days is forgotten.
- **The Slack rule.** The inbox worker marks a message that asks for nothing but a PR review with the PR links it found in it or its thread (`reviewOf`). serenity, not the model, then drops it from a repo's map when **every** linked PR is one GitHub lists as asking the user for a review **in that repo**, dismissed or not. It also stays out if GitHub still listed the PR after the message was posted, so giving the review does not bring its Slack message back. Everything else stays in NEEDS YOU:
  - a PR of another repo;
  - a review nobody requested on GitHub;
  - a message that asks for anything more than the review;
  - a message with no link to the PR;
  - a message posted after the review was given.
- **Repeats take no place.** The worker returns up to five such messages besides the three of 0031. Each map drops its repeats, then shows at most three.
- **The master's `pr_overview` and the Slack suggester** use the full list, dismissed requests included: a dismissed request still waits on the user on GitHub.

## Consequences
- A request can be up to a minute late, and is read only while a map of the repo is open, as before.
- Requests in other repos show on those repos' maps, not this one. Their Slack messages show here, so nothing is lost.
- A Slack reminder about a PR whose request was dismissed is dropped too. The PR stays in `pr_overview` and on GitHub.
- The worker decides whether a message asks only for a review. When it is wrong or finds no link, the message shows twice rather than not at all, unless it misses a second ask beside the review.
- serenity cannot see which of several teams the user is in, so asking another team on the same PR can bring a dismissed team request back.
- `gh api` talks to gh's default host. For a GitHub Enterprise repo beside a github.com login, set `GH_HOST`.
- The daemon must restart to pick this up.
