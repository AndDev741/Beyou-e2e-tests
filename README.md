# Beyou E2E Tests

End-to-end tests for the Beyou stack using [Playwright](https://playwright.dev).

These tests drive a real browser against a real backend connected to a real
PostgreSQL database. If a test passes, a user could realistically do that
flow against the deployed app.

## Project layout

```
Beyou-e2e-tests/
├── playwright.config.ts   # browsers, retries, baseURL, reporters
├── tests/                 # *.spec.ts files
├── pages/                 # Page Object Model (LoginPage, DashboardPage, ...)
├── fixtures/              # reusable test contexts (auth, seeded data) — added in Phase 2
└── support/               # helpers: testData factories, API client (later)
```

## What's covered

| Spec | What it proves |
|------|----------------|
| `tests/auth.spec.ts` | Register → log in → reach the dashboard (full UI) |
| `tests/auth-persistence.spec.ts` | Logged-in user survives a hard reload; silent refresh works on first paint |
| `tests/auth-failures.spec.ts` | Wrong password, unknown email (no enumeration), weak password, invalid email — locked-in error UX |
| `tests/logout.spec.ts` | Logout invalidates the session, purges PII from redux-persist, blocks `/dashboard` for unauthed users, lets the same creds log back in |
| `tests/habits.spec.ts` | Create → edit → delete a habit through the UI |
| `tests/goals.spec.ts` | API-only: `/goal/increase` awards no XP, `/goal/complete` does — locks in the asymmetry. Also that increase/decrease move by the amount they are given and that progress is what starts a goal |
| `tests/routine-checkin.spec.ts` | Check a habit on today's routine → XP and constance go up; checkbox state survives a reload |
| `tests/routine-item-days.spec.ts` | An item limited to some weekdays. A Saturday-and-Sunday style routine (here today and tomorrow) holds an item limited to tomorrow: `GET /routine/today` leaves it out, checking it today answers 400 `ROUTINE_ITEM_NOT_ACTIVE_ON_DAY`, the routine itself keeps the item and its days, and the dashboard draws the routine without it. In the browser: picking the day in the routine editor reaches the server on that item only, and the Routines page shows it dimmed, with nothing to tick and out of today's count |
| `tests/tutorial.spec.ts` | Skip, walk the seven intro cards (titles in `support/tutorial.ts`, shared with `ai-onboarding.spec.ts`), **and** walk the whole onboarding journey end to end (intro → dashboard → categories → habits → routines → config) |
| `tests/language.spec.ts` | An account starts in the language its owner reads: register and the UI signup store `pt` from a Portuguese browser, `pt-BR` is normalised, an unshipped language is dropped, an older account with none takes the screen's on its next boot, and a saved language is never replaced by the browser's |
| `tests/user-photo-access.spec.ts` | API-only: `GET /user/photo/{id}` serves the bytes to a signed URL and answers 403 to an unsigned, forged, truncated, re-pointed or re-dated one. Locks in the fix for the endpoint that used to answer anybody who could guess a user id |
| `tests/user-photo-removal.spec.ts` | `DELETE /user/photo` clears BOTH stored photos (the uploaded file and the Google avatar URL), is idempotent, and the export carries the uploaded JPEG as decodable base64. Also proves an empty `photo` edit does NOT remove an upload — the trap that made the feature look present |
| `tests/data-export.spec.ts` | API-only: the download beside the delete button carries what shipped after it was last made whole. The goal tree keeps its parent ids, a LIST routine says LIST (it said `DiaryRoutine` for every routine) and keeps its order, focus cycles and micro-tasks have a section, the notebook board and the card ids its reviews point at are there, the day's briefing is listed, and `notIncluded` names what stays out. Read through the real HTTP layer, which the backend's own completeness test never touches |
| `tests/daily-briefing.spec.ts` | The new-day dialog. Above all: dismissing it writes a SERVER column, so it stays closed across a reload and on every other device — a localStorage implementation passes every unit test in the repo and fails this. Also that an account with nothing scheduled is never interrupted, that the endpoint answers in full with the LLM switched off, that acknowledging keeps the FIRST timestamp, that the panel never moves pages on its own, that the configuration screen can get the dialog back without un-acknowledging the day, that a PENDING summary is polled until it lands or gives way to the fallback line (no skeleton left up), that a goal months away still earns the dialog with its pace, and that yesterday's journal shows in the dialog while the briefing payload never carries it |
| `tests/mood.spec.ts` | A tap on the dashboard mood widget does NOT delete the day's journal entry — the cross-repo contract between a component choosing `PATCH` and a controller refusing to touch the note. Plus one row per day however often you write it, future days refused, and one account never seeing another's diary |
| `tests/form-survives-refresh.spec.ts` | Coming back to the tab refetches the page's list, and that must not wipe a half-filled create form: goal, sub-goal (the one that did), habit, task, category. The refresh is fired the way the hook hears it and the spec waits for the list's GET before reading the field |
| `tests/goal-archive.spec.ts` | Archiving a goal takes its sub-goals under one stamp and restoring brings back exactly those (one archived on its own stays put); archiving moves no XP; nothing new goes under an archived goal but an existing sub-goal stays editable; and the page round trip: archive from the card, find it under Archived, restore |
| `tests/calendar.spec.ts` | The reminder instant is computed on the server alone and read by the browser notifier, the mail job and the screens, so it is pinned on the wire: an account in Sao Paulo gets the date at its time, or at the default time when it has none, minus the advance, in its own zone. Completing a task pays +10 XP and un-completing takes exactly that back; a missed task stays on its own day; a day lists the goals ending on it and the mood with its diary flag; a range over the cap answers `CALENDAR_RANGE_INVALID`; another account gets 404 `CALENDAR_TASK_NOT_FOUND` on edit, complete, acknowledge and delete and sees nothing; acknowledging takes a reminder out of upcoming and moving the task puts it back; a reminder preference saves one field without touching the others. In the browser: a task created on a day shows in that day's panel and at its hour in the week view, completing it from the panel pays its XP, the dashboard widget lists today's tasks once turned on, and turning reminder emails off in the settings reaches the server |
| `tests/quick-notes.spec.ts` | The Ideas board. A note sent with no spot lands in the first free grid cell (one cell is taken on purpose, so a placement that counts notes instead of checking overlap gets it wrong); a layout save is all or nothing; tidy groups by colour, then age; converting a note makes exactly one task and archives the note, a second convert answers `QUICK_NOTE_ALREADY_CONVERTED` and a refused task leaves the note on the board; another account gets 404 `QUICK_NOTE_NOT_FOUND` on every route; the board stops at 200 active notes and an archived one frees a place; the export carries every note. In the browser: capture through the field survives a reload, a dragged note keeps its new spot and comes to the front, Make it a task goes through the task form and moves the note to Archived, Alt+N saves an idea from the dashboard, and the board fits a 390px screen |
| `tests/second-brain.spec.ts` | Second Brain. A new account reads the whole page in one call with the documented shape and source defaults (the assertion behind the hand-edited contract snapshot); an empty profile gets the three starter questions once, however often the page asks; a starter answer becomes a profile line and its question cannot be answered twice; nobody edits, deletes or answers into someone else's profile; the profile stops at 20 lines of 200 characters; a source switched off stops feeding its blocks and there is no diary switch; the export carries the profile and what was allowed. Through the UI: an answer typed on the page lands in the profile and survives a reload, a line is added, edited and removed by hand, a switch flipped on the page is the server's, the page is reachable from the sidebar, and on a phone the questions sit second. |
| `tests/second-brain-memory.spec.ts` | Second Brain memory, the notes tied to a habit, goal, routine or category. A habit created after the first visit is asked about once (one made before the page was ever opened is not), and with no model its answer is kept as one note on that habit, grouped under the habit's category. Only the owner corrects or deletes a note, and a correction keeps where the note came from. Deleting the habit hands its notes to its category with the name kept and drops the open question about it. "Clear all conversations" leaves the notes, and the export carries them. Through the UI: the note shows under its category, is corrected and deleted in place, and an account with no old hidden note gets no review block. |
| `tests/second-brain-coaching.spec.ts` | Second Brain coaching, the page looking back. A new account has no week to close: the review write answers 204, the list of reviews is empty, and the page shows the review and patterns empty states with no drift block. The list takes a `limit` from 1 to 52 and answers `INVALID_REQUEST` outside it. A review that does not exist answers 404 `SECOND_BRAIN_REVIEW_NOT_FOUND` on seen and on intention. A question about a habit created while five are open waits off the wire, is asked on the refill after one closes, still files its answer as a note on that habit, and goes with the habit if that is deleted first. The morning briefing answers `secondBrain: null` for an account that never opened the page. `DELETE /second-brain/insight` answers 204 twice with no overview to delete and leaves the profile and the questions. Through the UI: the email switch turned on and off reaches `/notification/preferences` without touching the other preferences, survives a reload and reads the same on the settings screen, and the question that waited is reached with the Next control. The assistant's turn is played back (no model in the stack): a profile line and a note are written through the API while the stream is intercepted and reports the `secondBrain` domain, and the open page shows both without a reload. A stored review, the patterns and the drift list need days that already ended, which the suite cannot seed, so the backend integration tests cover them |
| `tests/notebook.spec.ts` | The study notebook through the UI: a topic gets a board, a node becomes a real child page that shows up in the tree, the editor's autosave reaches the server and survives a reload, and marking the only node done finishes the topic above it and pays both pages (+30 XP). A page gets an icon from its header and can go back to the default. On desktop a notebook page drops the shell's bottom spacer while other pages keep it. Deleting a page lands on its parent with no delete dialog left open. A page's starters leave the moment something is written (in prod, "Add cards" once replaced a page's notes), "Add cards" adds the deck and a card's answer opens on a click, and a code block's language is picked from a list and saved, with an unknown name falling back to text. Also the full-screen board adding a node, and the home listing topics with their progress |
| `tests/assistant-connections.spec.ts` | Outside apps for the assistant, against a stand-in Google (`connections.google.fake=true`: no consent screen, one fixed account, and an outbox of what it was asked to add or send). Through the UI: Connect in the assistant leaves for Google, returns to `/` and lands on the dashboard with the assistant in full screen and both sources on Read; "Read and act" is past what Google granted, so the block makes a second trip and Gmail keeps its level; lowering a level needs no trip. Three proposals queued by a test-only route (no model in the stack) wait in the tray and nothing has reached Google yet; Approve creates the event and the card links to it, Reject sends no mail, and the Beyou calendar task links into the app. An email approved after sending was switched off stays waiting with `CONNECTION_CONSENT_NEEDED` and goes through on the second press once it is back on. Disconnect empties the block, and the same block sits on `/second-brain`. The export names the account and never the stored access. API-only: a connection started by one account cannot be finished by another and a ticket works once (`CONNECTION_TICKET_INVALID`); a level past the grant is 409; a stranger gets 404 `APPROVAL_NOT_FOUND` on approve and reject; a second answer is 409 `APPROVAL_CLOSED` and one event exists. The real Google, the assistant queueing a proposal in a conversation and its own daily check need a Google project and a model, so the backend tests cover them |
| `tests/assistant-befree.spec.ts` | beFree, a finance ledger, for the assistant, against a stand-in (`connections.befree.fake=true`, shown to every account because `admins-only=false`; in prod only an administrator's account is shown it and no route grants that role, so that rule is the backend tests'). Through the UI: under Connected apps the block offers Read or Read and act, Connect leaves for beFree, returns to `/` with a `bfconn.` state and lands on the dashboard with the assistant in full screen. A change queued by a test-only route waits in the tray and the stand-in's ledger is untouched; the card names the beFree tool and every value it will be given; Approve reaches the ledger once. A level past what was allowed at beFree makes a second trip, lowering one makes none. A change approved after "act" was taken back stays waiting with `CONNECTION_CONSENT_NEEDED`, says so in words about beFree, and goes through on the second press. Disconnect empties the block, the export lists beFree and never the stored access, and the block also sits on `/second-brain`. API-only: a trip started by one account cannot be finished by another and a state works once (`CONNECTION_TICKET_INVALID`); a level past the grant is 409; a read-only connection cannot have a change proposed. The real beFree is checked by the backend's opt-in `BefreeRealServerIT` |
| `tests/assistant-notion.spec.ts` | Notion for the assistant, against a stand-in (`connections.notion.fake=true`, shown to every account because `admins-only=false`; in prod only an administrator's account is shown it for now). Through the UI: under Connected apps the block offers Read or Read and act, Connect leaves for Notion, returns to `/` with an `ntconn.` state, and the request that finishes the trip carries the `iss` Notion put on the address. A change queued by a test-only route waits in the tray and the stand-in's workspace is untouched; the card names the Notion tool and what it will be given; Approve reaches the workspace once and the finished card links the page. The level moves up and down with no second trip, since Notion has no reading-only grant, and the block names the connected workspace. A change approved at Read stays waiting with `CONNECTION_CONSENT_NEEDED` and says so in words about Notion. Disconnect empties the block, the export lists Notion and never the stored access, and the block also sits on `/second-brain`. API-only: a trip started by one account cannot be finished by another and a state works once; a code that names another issuer is refused with `CONNECTION_OAUTH_FAILED`; a connection at Read cannot have a change proposed. No test reaches the real Notion, which takes a person signing in |
| `tests/mcp-agents.spec.ts` | Beyou as an MCP server, with an outside agent played by `support/mcpAgent.ts`. It starts from the MCP address alone, follows the 401 to the discovery documents, registers, and sends the person to the real consent page. Allowed to read and change, it lists the assistant's tools, creates a category that shows on `/categories`, appears under Connected apps on `/second-brain` and in the export (never its token), and is answered 401 on its next request after Disconnect. "Only read" is refused a write by the server. A no returns `access_denied` and no code. A request that arrives signed out is asked again after the password sign-in. The session's own token opens nothing at `/mcp`, and an app nobody registered gets no question. No test reaches the real Claude or ChatGPT |
| `tests/assistant-push.spec.ts` | Phone notifications for the assistant, against a stand-in for Firebase (`push.fake=true`, the reminder's timer off and both of its waits at zero). API only, since the phone is the only client with the switch: a phone hands over its token, three proposals are queued, the reminder is run by hand (`POST /e2e/push/remind`) and the stand-in's outbox (`GET /e2e/push/outbox?token=`) holds ONE message, "3 things from the assistant are waiting for your OK.", with the kind the app routes on and nothing a proposal says. Running the reminder again announces nothing; a proposal already answered is not announced; a phone that switched off hears nothing; a token registered by a second account moves there, and the first account can neither hear through it nor take it away; an empty, spaced or oversized token and a missing platform are 400; the export lists the phone's platform and dates and never the token; none of it answers without a session. The note of the assistant's own check is held by the backend's `PushIT`, since it needs a model |
| `tests/assistant-bubble.spec.ts` | One assistant, behind the bubble, in two sizes. The sidebar has no Assistant item. The bubble opens a side panel over the page the person is on, a header button takes it to the whole screen, the size is remembered after a reload, and Escape steps back one size before it closes. `/assistant` has no page: it lands on the dashboard with the assistant in full screen, once, and leaves the remembered size alone. The bubble counts what waits, and the side panel answers a proposal and opens Connected apps without leaving the page. Written after a page for the chat lived for a few hours on 2026-12-11 and was folded back into the panel |
| `tests/calendar-agent.spec.ts` | The assistant writes to the calendar while it is on screen. The turn is played back (no model in the stack): the tool's write goes through the real calendar endpoint while the stream is intercepted, and the stream reports the `calendar` domain. There is no calendar slice, so the domain has to make the open Calendar page and the dashboard's today widget read their range again: a task the chat adds shows in the day panel and a task it marks done is ticked on the widget, both without a reload. The chat card for `createCalendarTask` links to the Calendar and never to the routine tasks page its name also matches |
| `tests/notebook-agent.spec.ts` | The assistant changes a notebook page while it is open. The turn is played back (no model in the stack): the board tools' writes go through the real REST endpoints while the stream is intercepted, and the stream reports the `notebook` domain. The board, the sidebar tree, the page title and the editor show the change without a reload, and typing afterwards keeps the assistant's notes on the server. Also coming back to a page inside the app shows the notes written on it, which used to show the document as first opened |
| `tests/notebook-sync.spec.ts` | One page written from two places. The content endpoint refuses a save from an older revision with `NOTEBOOK_CONTENT_CONFLICT`. Notes appended to a page that is open (the assistant, the study room) survive the next edit there and show up in it; two tabs editing different paragraphs both keep their text with no question; the same paragraph edited in two tabs opens the conflict dialog, and keeping both keeps both |
| `tests/notebook-trail.spec.ts` | A roadmap edited from the phone, on the wire. A node sent with no coordinates goes on the next free grid cell, after the node named, and the page gets the block that shows its board on the web; coordinates come in pairs, and a node can only follow a page node of the same board. An order makes the board one path through every node, and an order that leaves a node out is refused |
| `tests/notebook-rules.spec.ts` | API-only: another account's page answers `NOTEBOOK_PAGE_NOT_OWNED`, and a roadmap draft is stored at once (202, DRAFTING) and answers `NOTEBOOK_DRAFT_NOT_OWNED` to anyone else; done, undone, done pays 15 XP once; the last node done finishes the page holding the board; a link that would put a page on its own board is refused with `NOTEBOOK_BOARD_CYCLE`; a link source pointing at `127.0.0.1:9091` is refused with `NOTEBOOK_SOURCE_URL_REFUSED` before any row exists; and pasted text is read in the background and is visible, as inherited, from the page below |
| `tests/notebook-study.spec.ts` | A review session schedules every due card and pays at the end (+2 XP, nothing left due). A roadmap draft is stored by the real backend, shows what it is drafting while it waits, becomes a real topic whose drafted subtopics are a node's own board, and is gone once the topic exists; tidying the fresh draft moves nothing. A draft closed by a click outside the dialog waits on the home, reopens with its form and nodes, and can be deleted. The study room opens on its setup (goal, notes scope, sources), finds sources with the web search stubbed and adds them for real, keeps the setup across a reload, and opens on the chat afterwards. The study room's side panels resize by dragging, fold into a rail, and keep the layout across a reload. A study-room answer opens its citation and saves to the page. The question box takes Shift+Enter as a new line and Enter as send. Side by side, the page's notes take a saved answer without any save refused as stale, and the view survives a reload. Only the model's output is stubbed; every write goes to the real backend |
| `tests/notebook-topic-archive.spec.ts` | One topic's review and archiving a topic. On the wire: a topic's queue (`?topicId=`) holds the cards of its own pages, and a page another topic links on its board stays in its own topic's queue; a topic id and a page scope together are `INVALID_REQUEST`, and another account's topic is `NOTEBOOK_PAGE_NOT_OWNED`. An archived topic leaves the home, the review counts and the general queue, keeps its own queue, and comes back whole; archiving twice is not an error; a page is `NOTEBOOK_TOPIC_REQUIRED`. A topic an active study cycle plans answers 409 `NOTEBOOK_TOPIC_IN_CYCLE` naming the cycle, and an archived topic joins no cycle (409 `NOTEBOOK_TOPIC_ARCHIVED`). In the browser: the home opens one topic's review, and a topic archived from its menu moves to the archived list and comes back from it |
| `tests/notebook-focus.spec.ts` | "Focus 25" never replaces a running pomodoro: with a cycle started on one page, the button on another page is disabled and says why, and the first page still owns the cycle. Web used to let the second click throw the first cycle away |
| `tests/notebook-diagrams.spec.ts` | Diagrams, with only the model routes and the agent stream stubbed: an appended diagram is cleaned by the server (blank boxes, unknown links and tones dropped) and stored as one `diagram` block whose words reach the page text in the export; an append with nothing, or with one box, is `INVALID_REQUEST`; a saved diagram draws on its page and Edit saves a renamed box; "/diagram" previews and inserts a block; a study-room answer's diagram saves to the page from the room and into the live editor beside it with no refused save; the assistant's shown diagram saves to a page picked by search |
| `tests/notebook-book-reader.spec.ts` | The book reader, with only the tutor's answer stubbed: an uploaded PDF (written byte by byte in `support/bookPdf.ts`) opens from its source row, a selection on page 2 becomes a highlight stored with page-relative rects and drawn again after a reload, and the reading position is kept. Asking about a selection sends the passage with the question, and the answer's citation opens the book at its page. The file is served only through the signed link, answers Range with 206, refuses a tampered signature with 403, and another account can neither get a link nor mark the book |
| `tests/study-cycle-rules.spec.ts` | API-only: a topic sits in one active cycle until that cycle is archived (`STUDY_CYCLE_TOPIC_TAKEN`); the planner splits the week by weight and interleaves the blocks (the canvas example, 15 blocks); a pomodoro on a page fills its topic's first open block, spills into the next, leaves the rest on the last, and the last open block closes the lap; a concept whose estimate runs out carries to the topic's next block, which closes as understood when the page is set done; a logged session is credited now, its delete reopens the block, and a future date is refused; today's slice fits the day's minutes and its clock moves with what was studied; another account's cycle answers `STUDY_CYCLE_NOT_OWNED` |
| `tests/study-cycle.spec.ts` | Through the web app: a cycle built in the editor from two topics (a rest day turned into a study day, a weight raised) saves with the blocks its plan showed, and the notebook's Today card lays the day out; the areas inside a topic are offered as subjects; a session logged from the card lands on the topic's first open block and the card shows it moving; a cycle deleted from its screen can no longer be read and its subject is free for a new cycle; the dashboard widget shows what is up next with its start time |
| `tests/study-cycle-focus.spec.ts` | Through the web app with a fake clock: Focus 25 on a page two levels under a cycle's subject runs out, the cycle is recorded with that page, the block holds the 25 minutes, and the Today card's bar fills with them. The bar used to follow the page's status, so it stayed empty and the time read as not counted |

The table above lists the specs whose rule would be expensive to get wrong later, not the whole
suite: `tests/` currently holds 67 spec files. Run `ls tests/` for the rest.

Everything except `auth.spec.ts`, `auth-persistence.spec.ts`, and
`auth-failures.spec.ts` uses `fixtures/auth.ts` to set up an authenticated
browser context without driving the auth UI for every test — fast, hermetic,
and lets each spec focus on the flow under test.

Two things can put a modal over the dashboard, and `fixtures/auth.ts` stubs both out so a
spec only meets the one it is about:

| Fixture | Tutorial | Daily Briefing |
|---------|----------|----------------|
| `authedPage` | bypassed | stubbed as already seen |
| `freshAuthedPage` | runs (drive it yourself) | stubbed as already seen |
| `briefingPage` | bypassed | runs (drive it yourself) |

## Prerequisites

1. **Node.js 20+**
2. **A running stack** — backend on `:8099`, frontend on `:3000`, Postgres reachable
3. **A dedicated `beyou_e2e` database** — see "Database setup" below
4. **Backend started with the `e2e` profile** so registration auto-verifies
   emails (no SMTP needed) and rate limiting is off

## ⚠️ Database setup (critical, do this once)

The `e2e` profile uses `ddl-auto: create-drop` — every backend boot **wipes the
schema and rebuilds it**. If you point this at your dev `beyou` database, you
will lose all your dev data.

**A safety check (`E2eSafetyCheck.java`) refuses to start the backend in the
`e2e` profile unless the JDBC URL contains `e2e` or `test`** — but the right
fix is still a separate database.

Create it once:

```bash
# If your Postgres is in Docker (the dev-env stack):
docker exec -it $(docker ps --filter "name=db" --format "{{.ID}}") \
  psql -U postgres -c "CREATE DATABASE beyou_e2e;"

# If you run Postgres natively:
psql -U postgres -c "CREATE DATABASE beyou_e2e;"
```

The `e2e` profile defaults to `jdbc:postgresql://localhost:5490/beyou_e2e`.
Override via the `DATABASE_URL` env var if you want a different host/port,
but the database name must contain `e2e` or `test` — anything else and the
backend refuses to start.

## Setup (first time only)

```bash
cd Beyou-e2e-tests
npm install
npx playwright install --with-deps    # downloads browser binaries
```

## Running locally

### 1. Start the database

```bash
cd ../Beyou-dev-env
./scripts/up-dev.sh         # or your usual local stack script
```

### 2. Start the backend in `e2e` profile

```bash
cd ../Beyou-backend-spring
SPRING_PROFILES_ACTIVE=e2e ./mvnw spring-boot:run
```

Key thing: the `e2e` profile auto-verifies users on registration so the test
does not need to read an email. It also disables rate limiting and uses a
noop SMTP config. See `application-e2e.yml`.

### 3. Start the frontend pointing at that backend

```bash
cd ../Beyou-Frontend
VITE_API_URL=http://localhost:8099/api/v1 npm run dev
```

### 4. Run the tests

```bash
cd ../Beyou-e2e-tests
npm test                    # headless run, all specs
npm run test:headed         # see the browser
npm run test:ui             # interactive Playwright UI mode
npm run test:debug          # step through with the Playwright inspector

# Run a single spec
npx playwright test tests/habits.spec.ts
npx playwright test tests/tutorial.spec.ts
npx playwright test tests/auth.spec.ts

# Run a single test by name
npx playwright test -g "can create, edit, and delete"
```

After a run, open the HTML report:

```bash
npm run report
```

## Debugging a failure

When a test fails, Playwright captures:
- A **video** of the run (`test-results/.../video.webm`)
- A **screenshot** at the moment of failure
- A **trace** with full DOM snapshots, network calls, console logs

Open the trace with:

```bash
npx playwright show-trace test-results/<failure-folder>/trace.zip
```

You get a time-travel debugger: scrub through every action, see what the page
looked like, what API calls fired, and what the browser logged at each step.

## Conventions

### Selectors

Prefer in this order:
1. `getByRole('button', { name: 'Submit' })` — accessible, semantic
2. `getByLabel('Email')` — for form inputs with labels
3. `[name="email"]` attribute selectors — stable across i18n changes
4. `getByTestId('habit-card')` — when nothing semantic exists, add a
   `data-testid` to the React component

Avoid CSS class selectors like `.btn-primary` — they break the moment styling
is refactored.

### Test data

Every test creates its own user via `makeUser()` from `support/testData.ts`.
The email is randomized so tests can run in parallel without colliding on the
unique email constraint, and no DB cleanup is needed between runs.

### Page Object Model

UI interactions live in `pages/*.ts`, never inline in tests. When a form
changes, you fix one file. Tests stay readable as user-level intent:

```ts
await loginPage.login(user);  // good
await page.fill('input[name="email"]', user.email);  // bad — too low-level for a test
```

## Roadmap

- **Phase 1:** Foundation + auth smoke test ✅
- **Phase 2:** Auth fixture + habit CRUD + tutorial coverage ✅
- **Phase 3:** Routine check-in with XP gain, multi-day streaks, schedule edits
- **Phase 4:** GitHub Actions CI workflow with docker-compose orchestration

## License

Apache 2.0 — same as the rest of the Beyou project.
