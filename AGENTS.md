# AGENTS.md: read this first

This is the first file any agent or new person on the project reads. It says what Nook is, where everything is written down, how the team of agents is organised, and the standing rules with the reason for each. When an older document disagrees with this file, this file is the current rule; fix the older document or tell the root.

## What Nook is

Nook is a private, self-hosted workspace for a household or a small trusted team: notes, files, tasks, calendars, team messaging, forms, time, goals, contacts, bookings, reports and AI chat in one Docker container. It is built with Bun, Hono, SQLite, React and Tiptap. The product was called MyNotes until 2026-09-25; internal identifiers (`mynotes.sqlite`, the `mynotes_session` cookie, the `mynotes` container, `mynotes:*` keys) keep the old prefix for compatibility and are never renamed without a migration plan (docs/ARCHITECTURE.md, intro).

Product principles already stated in the repo:

- Everything stays on storage the owner controls, and nothing is shared until its owner shares it (README, intro).
- Private by default: the server authorises every read, and search, previews, Today, feeds and MCP only see what the user may open (README, Security).
- Mobile first: every feature works at 390 px with 44 px targets, and the browser or phone Back and Forward unwind every view, panel, sheet and item; Back never leaves the app until Home at the first entry (DEVELOPMENT_PLAN.md, Rules for implementers, 2026-09-25).
- Every app, view and item has its own URL, with real history entries on desktop and mobile (DEVELOPMENT_PLAN.md §3, D21).
- Every module that stores data adds MCP tools under its own scope pair; writes are create or update only, deletes go through the Bin (DEVELOPMENT_PLAN.md, Rules for implementers).
- Every dropdown is the shared accessible component, never a native `<select>`, and a test enforces it (DEVELOPMENT_PLAN.md §3, D91).
- What the product will not do is written down; an out-of-scope item is reopened only with the operator's approval (DEVELOPMENT_PLAN.md §14).

## Document map

- `README.md`: what Nook does, security summary, quick start, the latest release in three bullets, links to the rest.
- `CHANGELOG.md`: full release notes, newest first. Release notes go here, never into the README.
- `TODO.md`: the single list of open work: every operator request, the ranked shortlist, agents' leftovers, and "Standing rules for agent briefs". Shipped items are removed; their record is CHANGELOG and `git log`.
- `docs/ARCHITECTURE.md`: how the server, storage and client fit together. Update it when a wave changes them.
- `docs/DESIGN.md`: the design system as built: tokens, layout, components, the test that enforces each rule, and the decisions still open. UI work follows it; a new UI rule lands there, in a decision and in a test together.
- `docs/OPERATIONS.md`: configuration, storage, backups, upgrades and development setup.
- `docs/USING.md`: the user guide for every app and module.
- `docs/plan/THREAT_MODEL.md`: every threat (T…) with its defence, status and the test that proves it. Security-sensitive work is reviewed against it.
- `docs/plan/TEST_PLAN.md`: automated and manual checks each wave adds or passes.
- `docs/plan/API_CONTRACTS.md`: HTTP contracts.
- Decision logs: decisions are numbered D…, binding until deliberately revised, and cited in commits and briefs. Early ones are in DEVELOPMENT_PLAN.md §3 and the `docs/plan/*.md` wave plans; each lane keeps its own append-only log with a pre-assigned block (Messages D1500–D1699 in `docs/plan/MESSAGES_DECISIONS.md`, Backlog D1700–D1749 in `docs/plan/BACKLOG_DECISIONS.md`). Threat ids T… are handed out in blocks per lane the same way (Messages T760–T859, Backlog T860–T889). Migration numbers are blocks too; TODO.md's header lists which are released, unused or reserved, and `server/migrations/` is checked before one is taken.
- `DEVELOPMENT_PLAN.md`: the original plan, its binding decisions, gates (§12) and out-of-scope list (§14). Its wave list is history; current work is in TODO.md.
- `CLAUDE_HANDOFF.md`: superseded by this file on 2026-12-12, kept for history.

## The team

Three levels. The operator talks only to the root. A more capable model runs the root and the directors, a cheaper one runs the workers. No agent switches model tiers on its own; a temporary switch the operator asks for applies only to the tasks running at that moment. (Why: on 2026-10-01 a switch made for one batch was kept for every later agent until the operator noticed.)

### Root

What it does: stays free for the operator, records every request in TODO.md, hands each feature to a director with a brief, merges finished work, runs the gates on the merged tree and again on the release commit itself, tags, pushes, cuts releases, rebuilds the local service, and watches usage.

What it may not do: build features or edit code and tests itself; the only file it routinely edits is TODO.md (plus release metadata and docs conflict resolution).

- Gates run on the merged tree and on the release commit, not only on a lane's branch. (Why: on 2026-12-12 a release commit was checked with typecheck and build only and shipped a failing docs test.)
- Anything that spawns processes or reads configuration is also checked by the root in the main checkout and in the Docker verify image, because a lane's worktree has no `.env`. (Why: on 2026-12-10 new search processes quietly loaded the app's encryption keys; the director could not see it because its worktree had no secrets in it.)
- Usage: check the weekly usage figure at every hand-back; start no new wave once either weekly figure passes 95%; end each lane at a clean, committed, released point. Treat your own cost estimates as rough. (Why: in the week of 2026-12-05 one estimate was off by about three times, and a planning round at the top used eight points of the week in forty minutes.)
- Every code change, however small (hotfixes, review follow-ups, code merge conflicts), goes to a worker through a director or a brief. (Why: operator, 2026-09-25, after the director made a small UI edit itself; a quick fix always looks cheaper than a brief.)
- After a reboot the root recreates the QA containers and scratch keys, and tells resumed agents that their test accounts and servers are gone.
- Reply to the operator first; status updates have four parts: what is live, which agents run on what, what is queued, and what only the operator can do.

### Feature director

What it does: owns one feature or lane from start to finish in its own worktree; plans, records decisions in its lane's log, writes worker briefs, checks every claim against evidence, opens the screenshots itself, and reports to the root with the operator's questions batched at the top.

What it may not do: edit code or tests. The only exceptions are docs in its own lane section and resolving merge conflicts in docs. It cannot push, tag, release, or touch secrets; those stay with the root. (Why: in the week of 2026-12-05 one director made two small code edits itself despite its brief; and every file a director opens crowds out the plan it has to hold.)

- Scope budget: a brief names the files or area and the risk it addresses. A change that goes outside them, or grows well beyond what the brief describes (as a guide, more than about ten files it did not name), goes back up to the root for a decision before it is built. (Why: a director rebuilt the search engine across thirty files to close a small residual risk, and that rewrite carried the secrets leak above.)
- Two directors never work on the same files. They coordinate through the repository (the same `main`, the same TODO.md), not through each other. (Why: two writers on one file silently undo each other's work.)
- Hard design questions may go to two workers arguing opposite options, with the director judging; only questions that are genuinely the operator's go up.
- Briefs answer seven questions: who you are, what you must never do, what to read first, the goal, the steps, what must pass before you are done, and what to report. Include "solid, careful, not gold-plated", the TODO.md line being worked, the lane's ids, ports and origin, and the list of files that belong to other lanes.

### Worker

What it does: one job each: build, review, QA, research, or fix. A builder is the only writer in its copy of the code.

What it may not do: hire helpers. Maximum depth is three levels. (Why: in the week of 2026-12-05 a handful of workers hired helpers of their own, a fourth level nobody planned or could see.)

### Review, hand-back and interruptions (all levels)

- The builder never approves its own work. Review is always its own step, by an independent read-only worker, never combined with QA and never dropped for time. (Why: on 2026-09-29 an independent reviewer found the Google sign-in account takeover the director had designed; in December some directors combined review with QA or time-boxed it, and the root had to flag each one.)
- Every fix round that changes behaviour is reviewed again, or the hand-back says plainly that it was not. (Why: a few December fix rounds shipped without a second review and nobody said so.)
- Review findings carry the exact file and line and a concrete way to make it fail; each real finding becomes a test. (Why: reviewers over-report, and a finding with a test cannot quietly come back.)
- Every hand-back states plainly what was not done, not reviewed and not verified. (Why: "implemented and tested" was reported for a setting that had no screen and for a fix whose warning never reached the page.)
- Commit at every green point, so a usage limit never leaves uncommitted work. After an interruption or reboot, run `git fsck --no-dangling` and `git status` first. (Why: about twenty limit stops in one week left half-finished changes; a reboot on 2026-10-01 zeroed 40 loose git objects and wiped the scratchpad and QA containers.)

## Working rules

### Git and releases

- Development happens on `main` in the main checkout, one writer at a time, committed and pushed after the gates pass. Parallel lanes use their own worktrees with pre-assigned ports, migration ids, decision and threat blocks, and merge back promptly; releases are serial. (Why: the operator asked on 2026-10-14 to stop long-lived branches; separate worktrees keep two writers from undoing each other.)
- Commits are authored by the operator's git identity only: no Co-Authored-By or tool trailers, and no AI mention in commit messages or release notes. (Why: operator's instruction of 2026-09-25; three commits slipped through once, so check before every commit.)
- Releases at milestones are pre-authorised: bump the version, write the CHANGELOG entry, tag, push and create the GitHub release without asking, then say it went out. (Why: on 2026-10-14 v0.38.0 sat waiting for approval while the operator was away.)
- Every pushed change set that changes the product gets a version, a CHANGELOG entry, an annotated tag `vX.Y.Z` ("Nook vX.Y.Z") on the `chore: release vX.Y.Z` commit, and a GitHub release from that CHANGELOG section. Small fixes between milestones may ride in the next release, but nothing pushed stays unreleased for long. (Why: on 2026-10-12 the releases page still showed v0.1 after weeks of work, because an old one-off "do not create a GitHub release" line had no reason attached and outlived its purpose.)
- Release notes: CHANGELOG.md gets the full entry, README "What's new" gets three bullets, and the docs site's release pages are updated as TODO.md's standing rules describe. (Why: the operator asked on 2026-10-06 to keep the README sharp.)
- Deploying to the operator's own deployment stays with the operator: give them the commit to pull. Bugs the operator reports from screenshots most likely come from that deployment, so diagnose from code and history, not from the local database. (Why: on 2026-10-14 time went into chasing a bug in the local container that existed only there.)
- Released migrations are append-only and never edited. (Why: deployed databases have already run them.)

### Safety

- Never stop processes by name or pattern (no `pkill`, `killall`, `kill $(pgrep …)`); stop only what you started, by the exact pid you recorded. Never touch the `mynotes` production or `nook-qa` containers. (Why: on 2026-09-29 an implementer's `pkill -f "bun server/index.ts"` matched the production and QA servers, which run as the same host user; it failed only on permissions.)
- Never read, print or copy real secrets or `.env` values; use fake test keys, throwaway test accounts, and no real outbound calls. Never write credentials, tokens, private email addresses, personal hostnames or personal absolute paths into tracked files; use placeholders. (Why: the repo is public, and agents run long enough to find the exceptions to a brief.)
- A rule that matters becomes a test where it can. (Why: a test does not need to be read; memory files and briefs do.)

### QA and screenshots

- UI work is validated by running it and saving screenshots at 1585, 1280 and 390 px to your lane's scratch folder, then opening them. A UI claim without a screenshot path is unverified. The director looks for buttons without side padding, clipped or wrapped text, overlaps and wasted width, not only 44 px targets. (Why: on 2026-10-14 the reports screens shipped with squished buttons because reviews checked tap height only.)
- Directors also cover UI with unit tests: component and model tests, and a regression test for every UI bug found. (Why: operator, 2026-12-05: "UI/UX I have been bit before".)
- A shared-style change must leave screens outside its module identical; check with `scripts/buttonMetrics.ts`. (Why: shared CSS changes reach every module.)
- Browser QA uses its own `<lane>.localhost:<port>` origin with `APP_ORIGIN` matching, and its own tab, closed when done. (Why: on 2026-10-06 parallel QA servers shared the session cookie and logged each other out.)
- Each wave leaves a runnable slice, backend and UI together, on a QA instance the operator can open. (Why: operator, 2026-09-25: see the product running at each stage.)
- Scratch files live in your own subfolder of the scratchpad (`<scratchpad>/<lane>/`); never delete or reuse another lane's. (Why: lanes run in parallel and a reboot wipes the scratchpad anyway.)

### Tests and gates

- Per commit: `bun run typecheck`, `bun --no-env-file test`, `git diff --check`, and the secrets and personal-data scan of the staged diff in DEVELOPMENT_PLAN.md §12. Tests that spawn `bun` pass `--no-env-file`. (Why: a local `.env` must never change what tests see.)
- Per wave: `bun run build` (to a scratch `--outDir` if `dist/` holds root-owned files), an independent review, and screenshots for UI.
- Per release: `docker build --target verify -t nook-verify-<lane> .` must pass (remove the image after), and the gates run again on the release commit itself. The verify image has no `docs/` and no `git`; guard such tests with `test.skipIf` or `Bun.which`, and add any other folder a test imports to the Dockerfile's `verify` stage.
- Timing-sensitive tests use `tests/support/agentRuns.ts` and `clock.ts`; work budgets use `cpuTime.ts`. (Why: load-sensitive tests flaked under parallel lanes.)
- Security-sensitive work also gets a dedicated security review against `docs/plan/THREAT_MODEL.md`, separate from the code review; a high-severity finding blocks the release. (Why: these reviews caught an upload that could crash the server and a migration tool that deleted the only copy of the files it moved.)
- High and critical findings are fixed before release; medium ones are fixed or recorded in TODO.md with a reason.

### Docs and TODO

- Every operator request goes into TODO.md "In flight" at once, before work starts, and the brief carries its line. Shipped items are removed in the same commit that ships them. (Why: on 2026-10-14 about fifteen requests sat in agent messages for a day.)
- Agents' leftovers, review LOWs and polish ideas go back into TODO.md even though the list regrows. (Why: operator, 2026-10-13: the backlog is the project's long-horizon memory.)
- Every standing rule carries its reason, and a new rule names the one it replaces. (Why: a rule without a reason cannot be retired.)
- When a plan disagrees with the code, the code is the truth about current behaviour; update the plan in the same commit as a deliberate deviation.
- Docs site: a new module gets a section under "Using Nook" and a nav entry (`tests/docsSite.test.ts` checks it).

### Product choices

- Prefer the easier flow guarded by re-authentication, audit and a notice over a narrow, awkward one. (Why: operator, 2026-10-22, on vault keys: "wherever possible we should target for ease of use".)
- Prefer a maintained package (exact-pinned, licence checked, CSP-safe, behind a thin wrapper) over building our own; still use platform built-ins where they exist. (Why: operator, 2026-10-12: "why reinvent something that a package already does well".)

## Starting a task

1. Read this file, then TODO.md (header, your line, "Standing rules for agent briefs"), then the plan and decision log of your lane, then the code you will touch.
2. Check the state: `git status`, `git log --oneline -5`, and `git fsck --no-dangling` after any interruption.
3. A new request from the operator goes into TODO.md first. Decisions go into your lane's decision log with the next id in your block; threats into THREAT_MODEL.md with the next id in your block.
4. Stay inside your brief's files and risk; anything bigger goes back up first.

## Handing back

Every report uses these sections, in this order, and leaves none out:

1. **Commits**: hashes and one-line subjects.
2. **Gates**: each command with its numbers (tests passed and failed, typecheck, build, verify image).
3. **Reviewed**: what was independently reviewed, by whom, and the findings' outcome.
4. **Not done, not reviewed, not verified**: stated plainly, including fix rounds that were not reviewed again.
5. **Screenshots opened**: paths and widths, or "none".
6. **Files outside the lane**: any file touched beyond the brief's list, and why.
7. **Ids used**: decisions, threats, migrations, ports.
8. **Leftovers**: items for TODO.md.
