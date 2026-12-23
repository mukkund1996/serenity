# Changelog

## [0.15.0](https://github.com/mukkund1996/serenity/compare/v0.14.0...v0.15.0) (2026-12-23)


### Features

* restore sessions after a machine restart or shutdown ([#132](https://github.com/mukkund1996/serenity/issues/132)) ([dfdd738](https://github.com/mukkund1996/serenity/commit/dfdd738c1b2e35519e08d9f3ffe38f3f4d6a5432)), closes [#131](https://github.com/mukkund1996/serenity/issues/131)
* review requests come from GitHub into NEEDS YOU ([#136](https://github.com/mukkund1996/serenity/issues/136)) ([c097586](https://github.com/mukkund1996/serenity/commit/c097586dd7bb252305a405aafe3782c8aa1183e9))


### Bug Fixes

* cleaning up a session removes its worktree from disk; serenity clean clears leftovers (ADR 0073) ([#135](https://github.com/mukkund1996/serenity/issues/135)) ([6aa4316](https://github.com/mukkund1996/serenity/commit/6aa4316924c65935b42c9837fced11cd3890cab1))
* **slack:** closing a NEEDS YOU item closes its thread or DM for good (ADR 0072) ([#134](https://github.com/mukkund1996/serenity/issues/134)) ([90bedd5](https://github.com/mukkund1996/serenity/commit/90bedd5a338e5db561fa54b6841914e98b9990c4))

## [0.14.0](https://github.com/mukkund1996/serenity/compare/v0.13.0...v0.14.0) (2026-11-08)


### Features

* **install:** add serenity to PATH; readable CLI errors ([#129](https://github.com/mukkund1996/serenity/issues/129)) ([f34ffe0](https://github.com/mukkund1996/serenity/commit/f34ffe09914ac785559247427755a726fd5f5786))

## [0.13.0](https://github.com/mukkund1996/serenity/compare/v0.12.0...v0.13.0) (2026-11-08)


### Features

* **install:** end the install script with a next-steps block ([#126](https://github.com/mukkund1996/serenity/issues/126)) ([5e9ced8](https://github.com/mukkund1996/serenity/commit/5e9ced817e23afbe6ff76f7fe86158f91f196b98))

## [0.12.0](https://github.com/mukkund1996/serenity/compare/v0.11.0...v0.12.0) (2026-11-08)


### Features

* **master:** [@copy](https://github.com/copy), [@handover](https://github.com/handover) and [@move](https://github.com/move) lead on to sessions and topics ([#119](https://github.com/mukkund1996/serenity/issues/119)) ([845554b](https://github.com/mukkund1996/serenity/commit/845554b14dd1f5490e863c197e3ed3a6331787c3))
* **onboarding:** import comes first in the welcome panel ([#121](https://github.com/mukkund1996/serenity/issues/121)) ([0d2c011](https://github.com/mukkund1996/serenity/commit/0d2c0114220b002507a5df49ae448c080944f136))
* **onboarding:** welcome panel with an import step and tighter copy (ADR 0066) ([#120](https://github.com/mukkund1996/serenity/issues/120)) ([52a9446](https://github.com/mukkund1996/serenity/commit/52a9446ad75feea7a76b99e39fa0cda661c5c08c))


### Bug Fixes

* an outdated client no longer stops the installed build's daemon ([#116](https://github.com/mukkund1996/serenity/issues/116)) ([2166c79](https://github.com/mukkund1996/serenity/commit/2166c79dbfa726e8773ea7bf86ffbc56096458e9))
* **ci:** a dispatched ci run reports to the release PR as commit statuses ([#124](https://github.com/mukkund1996/serenity/issues/124)) ([6c82968](https://github.com/mukkund1996/serenity/commit/6c829687bf6dfef637b1ca48984f65b9785c8bdc))
* **ci:** an action_required ci run does not stop the release PR's dispatch ([#125](https://github.com/mukkund1996/serenity/issues/125)) ([098d349](https://github.com/mukkund1996/serenity/commit/098d3495a5fbfbe9959b6907a5a5c47150e8836d))
* **ci:** dispatch ci on the release PR by looking it up, not from release-please's outputs ([#123](https://github.com/mukkund1996/serenity/issues/123)) ([b6bce52](https://github.com/mukkund1996/serenity/commit/b6bce52a0c7a62fe1fab3b9082f9a0eb6ed513be))

## [0.11.0](https://github.com/mukkund1996/serenity/compare/v0.10.0...v0.11.0) (2026-11-05)


### Features

* agent sessions fan out into new sessions (ADR 0060) ([#101](https://github.com/mukkund1996/serenity/issues/101)) ([3c488b7](https://github.com/mukkund1996/serenity/commit/3c488b75a9b5db95ec4a8f47a5287ebf9f465e2b))
* GitHub and Slack login steps in onboarding (ADR 0065) ([#113](https://github.com/mukkund1996/serenity/issues/113)) ([a6859ce](https://github.com/mukkund1996/serenity/commit/a6859ceec38a8b35a2153543ba4ec05852866666))
* import past Claude Code sessions from any repo, without tmux (ADR 0064) ([#111](https://github.com/mukkund1996/serenity/issues/111)) ([6e7ae38](https://github.com/mukkund1996/serenity/commit/6e7ae38e39702c098c8c5e787ae1485f720879e8))
* r checks session names in its dialog, and [@move](https://github.com/move) moves sessions to a topic (ADR 0063) ([#110](https://github.com/mukkund1996/serenity/issues/110)) ([39fa99f](https://github.com/mukkund1996/serenity/commit/39fa99f13e467a640e220b19b9cd7b3d85869599))
* the installer opens the docs, and a learn-serenity tutorial on first boot (ADR 0062) ([#109](https://github.com/mukkund1996/serenity/issues/109)) ([f2d70d7](https://github.com/mukkund1996/serenity/commit/f2d70d7fdf581de58ab604fa6c7da71262033a35)), closes [#104](https://github.com/mukkund1996/serenity/issues/104)
* the master gives an overview of the repo's PRs (ADR 0061) ([#107](https://github.com/mukkund1996/serenity/issues/107)) ([7d169eb](https://github.com/mukkund1996/serenity/commit/7d169ebd921d939b0172dc414e33d8b39c05b027)), closes [#105](https://github.com/mukkund1996/serenity/issues/105)


### Bug Fixes

* **daemon:** master turns always end in a reply, an error or a restart ([#106](https://github.com/mukkund1996/serenity/issues/106)) ([#108](https://github.com/mukkund1996/serenity/issues/108)) ([da553a6](https://github.com/mukkund1996/serenity/commit/da553a6643335279a1db0ed8b92eded04fa5c2bd))
* **slack:** say how to turn Slack on, add serenity slack on|off|status ([#112](https://github.com/mukkund1996/serenity/issues/112)) ([1c39769](https://github.com/mukkund1996/serenity/commit/1c397697f0c3331d5d587d5e665932b02f075aca))
* **tui:** show , settings in the map footer ([#114](https://github.com/mukkund1996/serenity/issues/114)) ([7ad5f5b](https://github.com/mukkund1996/serenity/commit/7ad5f5be994017eba8d237abd0ce2d6e140bd02a))

## [0.10.0](https://github.com/mukkund1996/serenity/compare/v0.9.0...v0.10.0) (2026-11-04)


### Features

* settings panel (Ctrl+,) and a per-repo base branch for new sessions ([#95](https://github.com/mukkund1996/serenity/issues/95)) ([2f1dc97](https://github.com/mukkund1996/serenity/commit/2f1dc97ab716c65299d677ad48768ebfcc0628ef))
* **tui:** topic cards stretch to fill their side's lanes (ADR 0059) ([#96](https://github.com/mukkund1996/serenity/issues/96)) ([c1d89c2](https://github.com/mukkund1996/serenity/commit/c1d89c25e68b4e037533117b5a656dc6204b8b92))
* **website:** the hero story plays by itself, the page scrolls normally ([#99](https://github.com/mukkund1996/serenity/issues/99)) ([5f2fc67](https://github.com/mukkund1996/serenity/commit/5f2fc6708eec8fcd0c525b18bf320ec0e24baa82))


### Bug Fixes

* **cli:** quiet restart when no daemon is running ([#89](https://github.com/mukkund1996/serenity/issues/89)) ([9040f5b](https://github.com/mukkund1996/serenity/commit/9040f5b1715a5dfe0efe9c58dd01454cfb389e21))
* keep serenity's state readable only by the user ([#92](https://github.com/mukkund1996/serenity/issues/92)) ([b89fd09](https://github.com/mukkund1996/serenity/commit/b89fd09e2ce192c63885585008ad795e443346b1))
* **tui:** x on any NEEDS YOU item only dismisses it (ADR 0057) ([#94](https://github.com/mukkund1996/serenity/issues/94)) ([19c7595](https://github.com/mukkund1996/serenity/commit/19c75952e8711204d50c9e7fcc2471fd740cb9b7))
* **website:** give the story's opening line time to be read ([#100](https://github.com/mukkund1996/serenity/issues/100)) ([e95a917](https://github.com/mukkund1996/serenity/commit/e95a9177521105038b257199ae5fea9234216a20))

## [0.9.0](https://github.com/mukkund1996/serenity/compare/v0.8.0...v0.9.0) (2026-11-02)


### Features

* **skills:** add the parallel-sessions skill and a plugin marketplace ([#73](https://github.com/mukkund1996/serenity/issues/73)) ([4433c1d](https://github.com/mukkund1996/serenity/commit/4433c1d6552b8256e1c57771fe2362655ce3460c))


### Bug Fixes

* **cli:** identify unknown commands ([#79](https://github.com/mukkund1996/serenity/issues/79)) ([c9fd381](https://github.com/mukkund1996/serenity/commit/c9fd3814bba502ead4d23907153665c7d0328c4f))
* Ctrl+q in sessions whose id starts with 0; deterministic TUI e2e ([#76](https://github.com/mukkund1996/serenity/issues/76)) ([32b43bd](https://github.com/mukkund1996/serenity/commit/32b43bd1d8d0825aca0ced6efca97ccf2587a6d5))
* keep a session's PR on its card, find it under the pushed head, poll while open, show the label in blue ([#80](https://github.com/mukkund1996/serenity/issues/80)) ([5b416ec](https://github.com/mukkund1996/serenity/commit/5b416ec1eefba48f6dbc13792656561fa5880492))
* **tui:** break words wider than a map card so text stays inside it ([#75](https://github.com/mukkund1996/serenity/issues/75)) ([c14dc8d](https://github.com/mukkund1996/serenity/commit/c14dc8daace0cf5ac2fd541214fb6f9cd36f7543))
* **tui:** keep the map up when the link opener is missing ([#71](https://github.com/mukkund1996/serenity/issues/71)) ([f9ed986](https://github.com/mukkund1996/serenity/commit/f9ed986f387a09f9510b37ae81b00f917b0cc3bd))
* **website:** ease the story autoplay through its holds and paint every frame ([#78](https://github.com/mukkund1996/serenity/issues/78)) ([ca8c398](https://github.com/mukkund1996/serenity/commit/ca8c398e2218fa7f570d9d412581c32f8444ce2c))
* **website:** let the owner's #toggle-goatcounter work on an open page, document the analytics opt-out ([#77](https://github.com/mukkund1996/serenity/issues/77)) ([7b277e0](https://github.com/mukkund1996/serenity/commit/7b277e06a544924f9063283ffec60ef9434911e8))

## [0.8.0](https://github.com/mukkund1996/serenity/compare/v0.7.0...v0.8.0) (2026-11-01)


### ⚠ BREAKING CHANGES

* Ctrl+q now leaves a session for the map (was Ctrl+g) and Ctrl+w focuses the master from every view (was Ctrl+m). Ctrl+g opens claude's $EDITOR again in agent panes. Ctrl+w no longer deletes a word in claude's prompt or serenity's text fields; use Option+Backspace.

### Features

* [@copy](https://github.com/copy) and [@handover](https://github.com/handover) hand a session's work over through a handover doc, shareable on Slack as a file (ADR 0049) ([#52](https://github.com/mukkund1996/serenity/issues/52)) ([d7e8535](https://github.com/mukkund1996/serenity/commit/d7e8535a9c5c593dd3b3a84a4534be3bdb76b4be))
* [@new](https://github.com/new) starts sessions from a brief at once, and command words are never session names (ADR 0048) ([#50](https://github.com/mukkund1996/serenity/issues/50)) ([ba088a3](https://github.com/mukkund1996/serenity/commit/ba088a33faf8e928e52cba2aff58980dd5fd6349))
* colour @ mentions where they resolve: sessions blue, [@new](https://github.com/new) green, [@copy](https://github.com/copy) and [@handover](https://github.com/handover) yellow (ADR 0052) ([#58](https://github.com/mukkund1996/serenity/issues/58)) ([06f4490](https://github.com/mukkund1996/serenity/commit/06f4490e00251c94bad919abc73cebd6149bc907))
* Ctrl+q back to the map, Ctrl+w to the master (ADR 0053) ([#59](https://github.com/mukkund1996/serenity/issues/59)) ([a39d2b6](https://github.com/mukkund1996/serenity/commit/a39d2b65f8907997848c9381e662f90bd555209f))
* Enter marks NEEDS YOU items seen, ◆ says what y does to whom, Slack follow-ups tell a session or start one (ADR 0050) ([#53](https://github.com/mukkund1996/serenity/issues/53)) ([e39dd33](https://github.com/mukkund1996/serenity/commit/e39dd33873bf92c369f153760bb9550f1a2e7cba))
* **website:** story autoplay, @ features in Clarity, "Why I built this", and a docs page ([#57](https://github.com/mukkund1996/serenity/issues/57)) ([77320c7](https://github.com/mukkund1996/serenity/commit/77320c702b8aa09564d31141fb377138e691919c))


### Bug Fixes

* **install:** four installer bugs found by a new clean-machine smoke test ([#61](https://github.com/mukkund1996/serenity/issues/61)) ([3693fe6](https://github.com/mukkund1996/serenity/commit/3693fe6c127e19ffdf1c8047448611dc955f5c88))

## [0.7.0](https://github.com/mukkund1996/serenity/compare/v0.6.0...v0.7.0) (2026-10-30)


### Features

* a card pulses when the master messages it, the master when the session answers ([#38](https://github.com/mukkund1996/serenity/issues/38)) ([fe92360](https://github.com/mukkund1996/serenity/commit/fe92360b8ca88739b62d6d3dbf519893bf00c0b5))
* a supervisor restarts the daemon, crashes become deduped issues, state survives a restart ([#46](https://github.com/mukkund1996/serenity/issues/46)) ([82b2776](https://github.com/mukkund1996/serenity/commit/82b27761f3f90b7f7e7ab7ed621ccc24735a2fe7))
* an [@session](https://github.com/session) message is relayed to the session; the master never looks into it ([#37](https://github.com/mukkund1996/serenity/issues/37)) ([4a601df](https://github.com/mukkund1996/serenity/commit/4a601df215f86b6e5b65b8f1f64238c09043e84c))
* claude restarts in its pane when it exits, resuming its conversation (ADR 0044) ([#44](https://github.com/mukkund1996/serenity/issues/44)) ([2321967](https://github.com/mukkund1996/serenity/commit/2321967d112c4817182dfe870415a014f5c975c2))
* dependency calls retry with backoff; the map reconnects on its own; lasting failures show in the header ([#45](https://github.com/mukkund1996/serenity/issues/45)) ([96cf9c1](https://github.com/mukkund1996/serenity/commit/96cf9c1d6cbb7a13408681b56a3e0d358728c966))
* finer topics, and a topic move waits while a session works or the user types (ADR 0047) ([#48](https://github.com/mukkund1996/serenity/issues/48)) ([71a2afd](https://github.com/mukkund1996/serenity/commit/71a2afd223c826efabaf5ef6034b2fc87ef768f9))
* i opens the master input and it stays open; [@session](https://github.com/session) acts on a session at once ([#36](https://github.com/mukkund1996/serenity/issues/36)) ([730862b](https://github.com/mukkund1996/serenity/commit/730862bc255aa925939f358835c0e05318cfaa14))
* Shift+Enter starts a new line in the master input; Enter still sends ([#39](https://github.com/mukkund1996/serenity/issues/39)) ([0831fbb](https://github.com/mukkund1996/serenity/commit/0831fbb028baf705e71bf249a6036d9e4017a7ab))
* Slack is read every minute, and within 15 s of opening a map ([#34](https://github.com/mukkund1996/serenity/issues/34)) ([86debf8](https://github.com/mukkund1996/serenity/commit/86debf890101ec93ae8c955df3252256ed86c45b))
* Slack joins NEEDS YOU, only mentions and DMs that need an action ([#29](https://github.com/mukkund1996/serenity/issues/29)) ([8ca8f2e](https://github.com/mukkund1996/serenity/commit/8ca8f2e5233cf58ddec5c64841a48eb635a92ea1))
* the master gets a skill, runs in auto mode, and sends Slack messages once confirmed in the chat ([#26](https://github.com/mukkund1996/serenity/issues/26)) ([f264c32](https://github.com/mukkund1996/serenity/commit/f264c32da3249dcf328b2200ece67331f5ee1e8e))
* the master reads session status on demand and watches sessions; hook status is checked against Claude's own ([#30](https://github.com/mukkund1996/serenity/issues/30)) ([7a8b47f](https://github.com/mukkund1996/serenity/commit/7a8b47f49a5fcddb1b79d5f7131f0561116a71f6))
* the master sends replies the user asked for with send_reply ([#33](https://github.com/mukkund1996/serenity/issues/33)) ([18d6142](https://github.com/mukkund1996/serenity/commit/18d61426b1fe0a251d6dd630e9651b2ffd1e2c9c))
* the master shows four messages; PgUp PgDn scroll its conversation ([#41](https://github.com/mukkund1996/serenity/issues/41)) ([72a8d30](https://github.com/mukkund1996/serenity/commit/72a8d30ab6841868e66505350e8e31d61ba6c583))
* the master starts sessions from a brief with create_session ([#31](https://github.com/mukkund1996/serenity/issues/31)) ([bb3fd5b](https://github.com/mukkund1996/serenity/commit/bb3fd5b76998981e1b70855da8de1469ddbe3f65))
* the master survives crashes, hangs and daemon restarts (ADR 0046) ([fe6677b](https://github.com/mukkund1996/serenity/commit/fe6677ba6df7122640c3706f0a4d8d08217592ce))
* the master's queue holds the replies it wants to send, apart from NEEDS YOU ([#40](https://github.com/mukkund1996/serenity/issues/40)) ([bd1a07a](https://github.com/mukkund1996/serenity/commit/bd1a07ac0efe92b1f42e76cb1adc2ae54d4cc639))
* three master messages, an eased pulse, and text fields that edit at a cursor ([#42](https://github.com/mukkund1996/serenity/issues/42)) ([8d40319](https://github.com/mukkund1996/serenity/commit/8d403196a4bc26a5bbab32247b6775ab6682eb33))
* x dismisses a Slack item from NEEDS YOU, for good, by message ([#32](https://github.com/mukkund1996/serenity/issues/32)) ([3a38d93](https://github.com/mukkund1996/serenity/commit/3a38d9309030380f276a7258da420e1370296d84))


### Bug Fixes

* a session name means the live session, not an archived one that shares it ([#35](https://github.com/mukkund1996/serenity/issues/35)) ([6296d55](https://github.com/mukkund1996/serenity/commit/6296d55bbb27bfe1e175e2385696eba82b41c920))
* Ctrl+g gets back to the map after a daemon restart, and never falls through to claude after /clear ([#47](https://github.com/mukkund1996/serenity/issues/47)) ([3382895](https://github.com/mukkund1996/serenity/commit/3382895f830da0b7583a4f4cb32e7b302641527d))

## [0.6.0](https://github.com/mukkund1996/serenity/compare/v0.5.0...v0.6.0) (2026-10-27)


### Features

* the master sits in the centre of the topics zoom, topics on both sides ([#20](https://github.com/mukkund1996/serenity/issues/20)) ([303f0ac](https://github.com/mukkund1996/serenity/commit/303f0acd9e0e088d5d61c9c91db671d0e5eb8af0))


### Bug Fixes

* Enter attaches a card and i messages it; only the master is gone into ([#22](https://github.com/mukkund1996/serenity/issues/22)) ([de0a3ae](https://github.com/mukkund1996/serenity/commit/de0a3ae60886476222b8fdc6b15be5170decd00f))

## [0.5.0](https://github.com/mukkund1996/serenity/compare/v0.4.0...v0.5.0) (2026-10-27)


### Features

* archived sessions off the map; K kills an agent; master can kill and open ([#5](https://github.com/mukkund1996/serenity/issues/5)) ([8bbb0f1](https://github.com/mukkund1996/serenity/commit/8bbb0f1ce03c50762865de83400edd6558d63904))
* arrow keys between nodes, Enter into a node, Esc out; Ctrl+m focuses the master ([#14](https://github.com/mukkund1996/serenity/issues/14)) ([f884333](https://github.com/mukkund1996/serenity/commit/f884333f76b43dcde19fc5c64f1302e3c527bd7a))
* first prompt in the new session dialog; readable dialog headers ([#6](https://github.com/mukkund1996/serenity/issues/6)) ([aeea379](https://github.com/mukkund1996/serenity/commit/aeea37951c39dbe1ccb31041dd105978a982047a))
* import claude sessions running in tmux; dogfooding setup ([d64dfc7](https://github.com/mukkund1996/serenity/commit/d64dfc785692dc376d662dfbad6b3308f1aca143))
* map zoom; z/Z/Esc between zooms; c, / search, r rename ([#9](https://github.com/mukkund1996/serenity/issues/9)) ([067ed53](https://github.com/mukkund1996/serenity/commit/067ed53ff6faab3a4e413f8095408a132655cf86))
* master overview with review requests, my PRs and sessions ([#8](https://github.com/mukkund1996/serenity/issues/8)) ([b527ae6](https://github.com/mukkund1996/serenity/commit/b527ae682ba4fb147a401e0209fcff0e40792708))
* milestone 1 walking skeleton ([b44f235](https://github.com/mukkund1996/serenity/commit/b44f2357618fcc376ef91d41fc33b6aea5138180))
* milestone 2, the master ([8f3b13f](https://github.com/mukkund1996/serenity/commit/8f3b13fbe2d4baf16b61b40af70d4a68319925fc))
* milestone 3, pull requests ([6ff719f](https://github.com/mukkund1996/serenity/commit/6ff719f23a3d51e24db166ed159b6fee25408674))
* node focus on the map; WASD between nodes, arrows inside them ([#2](https://github.com/mukkund1996/serenity/issues/2)) ([391315f](https://github.com/mukkund1996/serenity/commit/391315f7186194e8949aa648331dae22c8e2cc74))
* one-command install: install.sh and a Homebrew formula bring tmux, git, gh and Claude Code; release workflow ([#16](https://github.com/mukkund1996/serenity/issues/16)) ([0f33702](https://github.com/mukkund1996/serenity/commit/0f337029e435174602da2f2d65d6f8e32c005311))
* p pins a session for reuse; pinned topic, never done, resumed on attach ([#13](https://github.com/mukkund1996/serenity/issues/13)) ([a4f27de](https://github.com/mukkund1996/serenity/commit/a4f27de45baa6d7435defbbafb76829c055ff955))
* Slack under the master: threads and mentions waiting on you, [ ] to cycle; the chat reads Slack ([#17](https://github.com/mukkund1996/serenity/issues/17)) ([3e5ad84](https://github.com/mukkund1996/serenity/commit/3e5ad84af22c6c505c968bceb8c087c1d9eae30d))
* the master suggests Slack replies from your sessions and PRs, or asks a session first; y posts in the thread ([#18](https://github.com/mukkund1996/serenity/issues/18)) ([80b681d](https://github.com/mukkund1996/serenity/commit/80b681d43b99e22054aa259db640be1344337175))
* topic focus on the map; z out, Z in; topic shelves; topic cap; roomier master and cards ([#10](https://github.com/mukkund1996/serenity/issues/10)) ([2275cee](https://github.com/mukkund1996/serenity/commit/2275ceea6f3f4eb76f07cb808a9f3f3168ebb422))
* topics zoom shows every topic; rename category to topic ([#4](https://github.com/mukkund1996/serenity/issues/4)) ([058d514](https://github.com/mukkund1996/serenity/commit/058d514c3bc96a53d6bde681e6ddb4d5022b76b5))
* usage bar in the header: session and weekly limits, average wait ([#11](https://github.com/mukkund1996/serenity/issues/11)) ([22888b0](https://github.com/mukkund1996/serenity/commit/22888b026a758409fb72298c3788822b9fdbe66f))
* Z attaches from a topics card; session counts in the header; roomier topics zoom ([#12](https://github.com/mukkund1996/serenity/issues/12)) ([23f6d41](https://github.com/mukkund1996/serenity/commit/23f6d41bff369e8ec831f5cf843d0e5c4ebf15f4))


### Bug Fixes

* card message order, resize garbling, attached exit, spaces in names ([57a9489](https://github.com/mukkund1996/serenity/commit/57a9489c1a77672aad58354c11b8b0aa2e5f2a7d))
* detect sessions stuck on Claude's trust prompt or exited silently ([c7b7ee7](https://github.com/mukkund1996/serenity/commit/c7b7ee7189134130362ad85890cc945ea698628a))
* E2E flake from dropped typeahead keys; TUI blank in CI ([#3](https://github.com/mukkund1996/serenity/issues/3)) ([4a52f34](https://github.com/mukkund1996/serenity/commit/4a52f3444a7aef25bb843c18e7711659bda2b63e))
* readable import overlay; Claude Code's tmux key settings ([#1](https://github.com/mukkund1996/serenity/issues/1)) ([64af414](https://github.com/mukkund1996/serenity/commit/64af41487cf4fdb61f7724231ecac590e1d6ac99))
* stale frames when switching views; q no longer lands in a Claude pane ([5518c20](https://github.com/mukkund1996/serenity/commit/5518c2038d7e6086ae418e52422a96e78c73e22f))
* working status while tools run or subagents work; status-coloured topic outlines ([#15](https://github.com/mukkund1996/serenity/issues/15)) ([48b1572](https://github.com/mukkund1996/serenity/commit/48b15727fcc567b6088eb880c1bf6a44cdcf6e9b))
