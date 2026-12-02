import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import {
  createCategory,
  createHabit,
  createSecondBrainFact,
  deleteHabit,
  deleteSecondBrainInsight,
  fetchDailyBriefing,
  fetchNotificationPreferences,
  fetchSecondBrain,
  fetchSecondBrainReviews,
  fetchSecondBrainReviewsResponse,
  markSecondBrainReviewSeen,
  postSecondBrainAnswer,
  putSecondBrainReviewIntention,
  refillSecondBrainQuestions,
  skipSecondBrainQuestion,
  updateNotificationPreferences,
  writeSecondBrainReview,
  type SecondBrainAnswerResult,
  type SecondBrainQuestionRow,
} from "../support/apiClient";

/**
 * Second Brain coaching: the page looks back at the week that closed and at the eight before
 * it, names what a person is moving away from, and mails them once they ask it to.
 *
 * Why this file exists: the rules below sit between the server and the web page, and all of
 * them hold with no model in the stack, which is how this suite runs. A week with nothing in
 * it writes no review, so a new account reads an empty state where a hollow closing would be.
 * The email switch on the page is the account's notification preference, the row the settings
 * screen and the unsubscribe link also write, so it is read back on both endpoints, after a
 * reload and on the settings screen. A question about a new habit that arrives while five are
 * open used to be dropped for good. It now waits and is asked when one of the five closes.
 * Turning the AI side off answers 204 for an account that never turned it on, which is what a
 * double click sends.
 *
 * The last block is the assistant writing to memory while the page is open under the chat.
 * There is no model in the e2e stack, so the turn is played back the way calendar-agent.spec.ts
 * plays its turns: the stream is intercepted, what the two memory tools write goes through the
 * API while the "turn" runs, and the stream answers with the tool events the backend sends.
 * What is under test is the page's half of the contract. The page keeps what it read in local
 * state, so a turn that reports the `secondBrain` domain has to make it read itself again. It
 * used to show what the assistant noted only after a reload.
 *
 * WHAT THIS FILE CANNOT COVER, and why. A stored review, every pattern and every drift item
 * are computed from days that already ended, and those days exist only as snapshots
 * RoutineSnapshotScheduler writes at local midnight. This suite has no database access to seed
 * one and no way to move the clock (daily-briefing.spec.ts explains the same limit). So the
 * review's numbers, what moved between two reviews, each pattern and drift rule at its
 * threshold, the DRIFT question and its cool-down, the briefing's `secondBrain` section when
 * it has something to say, and the coach pass with its mails are covered by the backend
 * integration tests, which run against real rows. The web and phone component suites draw the
 * review, pattern and drift blocks. Marking a review seen and saving an intention need a
 * stored review too, so here they are checked only for the 404 they give a review that does
 * not exist. That `rememberAboutUser` and `rememberAboutItem` report the `secondBrain` domain
 * is the server's half of the playback above, and it takes a real model turn to see, so it
 * stays with the backend's tests.
 */

type Api = { ctx: APIRequestContext; accessToken: string };

/** The server's cap on questions waiting at once (`SecondBrainQuestion.MAX_OPEN`). */
const OPEN_MAX = 5;

async function category(api: Api, name: string): Promise<string> {
  const { id } = await createCategory(api.ctx, api.accessToken, {
    name,
    icon: "icon:fa-heart-pulse",
    description: "Seeded for E2E",
    experience: "BEGINNER",
  });
  return id;
}

async function habit(api: Api, name: string, categoryId: string): Promise<string> {
  const { id } = await createHabit(api.ctx, api.accessToken, {
    name,
    iconId: "icon:fa-dumbbell",
    importance: 3,
    dificulty: 3,
    categoriesId: [categoryId],
    experience: "BEGINNER",
  });
  return id;
}

/**
 * An account whose interview is full: the three starters from its first visit, then one
 * question each about two habits started since.
 *
 * No routine is seeded on purpose. A routine that runs today adds the daily check-in, and
 * whether one runs today depends on the weekday the suite happens to run on. Starters and
 * new-thing questions are five on any day.
 */
async function fullInterview(api: Api): Promise<{ healthId: string; open: SecondBrainQuestionRow[] }> {
  const healthId = await category(api, "Health");
  const starters = await refillSecondBrainQuestions(api.ctx, api.accessToken);
  expect(starters.map((question) => question.kind).sort()).toEqual([
    "PROFILE_ABOUT",
    "PROFILE_LIKES",
    "PROFILE_OBJECTIVES",
  ]);

  await habit(api, "Gym", healthId);
  await habit(api, "Swim", healthId);

  const open = (await fetchSecondBrain(api.ctx, api.accessToken)).questions;
  expect(open).toHaveLength(OPEN_MAX);
  expect(open.filter((question) => question.kind === "NEW_THING")).toHaveLength(2);
  return { healthId, open };
}

/** The open question that quotes this thing's name, if one is on the wire. */
function about(questions: SecondBrainQuestionRow[], name: string): SecondBrainQuestionRow[] {
  return questions.filter((question) => question.text.includes(`"${name}"`));
}

/** One assistant turn as the backend streams it: each tool in order, then the answer. */
function playedTurn(tools: string[], domains: string[], answer: string): string {
  const event = (name: string, data: object) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  return [
    ...tools.flatMap((tool) => [
      event("tool", { tool, status: "started" }),
      event("tool", { tool, status: "finished", domains }),
    ]),
    event("token", { text: answer }),
    event("done", {
      segments: [...tools.map((tool) => ({ type: "tool", tool, domains })), { type: "text", text: answer }],
    }),
  ].join("");
}

async function ask(page: Page, message: string) {
  await page.getByRole("button", { name: "Open assistant" }).click();
  await page.getByPlaceholder("Message your assistant...").fill(message);
  await page.getByRole("button", { name: "Send message" }).click();
}

test.describe("second brain coaching API", () => {
  test("an account with no closed week gets no review written, and none is stored", async ({ api }) => {
    // The last closed week ended before this account existed. Nothing was asked in it and no
    // goal moved, so there is nothing to close and the answer is 204 with no row behind it.
    const written = await writeSecondBrainReview(api.ctx, api.accessToken);
    expect(written.status()).toBe(204);

    expect(await fetchSecondBrainReviews(api.ctx, api.accessToken)).toEqual([]);

    // Asking wrote nothing behind the answer either: the page still has no review, and the
    // server does not ask the page to try again on the next visit.
    const page = await fetchSecondBrain(api.ctx, api.accessToken);
    expect(page.review).toBeNull();
    expect(page.reviewDue).toBe(false);
  });

  test("the list of reviews takes a limit from 1 to 52 and refuses the rest", async ({ api }) => {
    // 52 is every review the server keeps for an account, so the whole history fits one read.
    for (const limit of [1, 52]) {
      const inside = await fetchSecondBrainReviewsResponse(api.ctx, api.accessToken, limit);
      expect(inside.status()).toBe(200);
      expect(await inside.json()).toEqual([]);
    }

    // Bounds on a query parameter hold only while the controller is @Validated. Take that
    // annotation away and both of these answer 200, which no test of the service would see.
    for (const limit of [0, 53]) {
      const outside = await fetchSecondBrainReviewsResponse(api.ctx, api.accessToken, limit);
      expect(outside.status()).toBe(400);
      expect((await outside.json()).errorKey).toBe("INVALID_REQUEST");
    }
  });

  test("a review that does not exist cannot be marked seen or given an intention", async ({ api }) => {
    // The suite cannot store a review, so this is as far as these two routes go here. It is
    // still worth the call: the web words its toast from this error key, and somebody else's
    // review answers the same way, so this is also what a guessed id gets.
    const nowhere = crypto.randomUUID();

    const seen = await markSecondBrainReviewSeen(api.ctx, api.accessToken, nowhere);
    expect(seen.status()).toBe(404);
    expect((await seen.json()).errorKey).toBe("SECOND_BRAIN_REVIEW_NOT_FOUND");

    const intention = await putSecondBrainReviewIntention(api.ctx, api.accessToken, nowhere, "Train on Tuesday instead");
    expect(intention.status()).toBe(404);
    expect((await intention.json()).errorKey).toBe("SECOND_BRAIN_REVIEW_NOT_FOUND");
  });

  test("a question about a new habit waits while five are open, and is asked once one closes", async ({ api }) => {
    const { healthId, open } = await fullInterview(api);
    const openIds = open.map((question) => question.id);

    // The sixth. Before this step it was dropped, and the habit was never asked about.
    await habit(api, "Journal", healthId);

    // It waits where nobody sees it: the page still reads five, and so does a refill with no
    // room to give.
    expect((await fetchSecondBrain(api.ctx, api.accessToken)).questions.map((question) => question.id)).toEqual(openIds);
    const noRoom = await refillSecondBrainQuestions(api.ctx, api.accessToken);
    expect(noRoom.map((question) => question.id)).toEqual(openIds);
    expect(about(noRoom, "Journal")).toEqual([]);

    // One closes. The oldest is a starter, and a skipped starter is never asked again, so the
    // place it leaves can only go to the question that waited.
    expect((await skipSecondBrainQuestion(api.ctx, api.accessToken, open[0].id)).status()).toBe(200);

    // Room alone asks nothing. Reading the page writes nothing, so the question stays waiting
    // until a refill hands it the place.
    const beforeRefill = (await fetchSecondBrain(api.ctx, api.accessToken)).questions;
    expect(beforeRefill.map((question) => question.id)).toEqual(openIds.slice(1));

    const refilled = await refillSecondBrainQuestions(api.ctx, api.accessToken);
    const [asked, ...others] = about(refilled, "Journal");
    expect(others).toEqual([]);
    expect(asked).toMatchObject({ kind: "NEW_THING", status: "OPEN", answer: null });
    // Oldest first, as the page walks them: the four that stayed, then the one that waited.
    expect(refilled.map((question) => question.id)).toEqual([...openIds.slice(1), asked.id]);
    expect((await fetchSecondBrain(api.ctx, api.accessToken)).questions.map((question) => question.id)).toEqual(
      refilled.map((question) => question.id),
    );

    // Still once per thing: asking again does not ask about the habit twice.
    const again = await refillSecondBrainQuestions(api.ctx, api.accessToken);
    expect(again.map((question) => question.id)).toEqual(refilled.map((question) => question.id));

    // The wait did not cost the question its habit. With no model the answer is kept as
    // written, as one note on that habit.
    const answer = "Writing at night clears my head. I forget when I get home late.";
    const response = await postSecondBrainAnswer(api.ctx, api.accessToken, asked.id, answer);
    expect(response.status()).toBe(200);
    const result = (await response.json()) as SecondBrainAnswerResult;
    expect(result.notes.map((note) => [note.subjectName, note.text, note.origin])).toEqual([
      ["Journal", answer, "ANSWER"],
    ]);
  });

  test("a question still waiting goes with its habit", async ({ api }) => {
    const { healthId, open } = await fullInterview(api);
    const journalId = await habit(api, "Journal", healthId);

    // The habit is deleted before its question ever had a place.
    await deleteHabit(api.ctx, api.accessToken, journalId);
    expect((await skipSecondBrainQuestion(api.ctx, api.accessToken, open[0].id)).status()).toBe(200);

    // The free place stays free. A question about a thing that is gone has nothing left to
    // ask about, and its answer would have no habit to file a note under.
    const refilled = await refillSecondBrainQuestions(api.ctx, api.accessToken);
    expect(about(refilled, "Journal")).toEqual([]);
    expect(refilled.map((question) => question.id)).toEqual(open.slice(1).map((question) => question.id));
  });

  test("the morning briefing carries nothing from Second Brain for an account that never opened it", async ({
    api,
    seedFullOnboarding,
  }) => {
    // A routine on today, so this is the briefing of an account the dialog does open for.
    await seedFullOnboarding();

    // The field is on the wire and null. A missing field would pass a client that defaults
    // it and hide a server that stopped sending it.
    const briefing = await fetchDailyBriefing(api.ctx, api.accessToken);
    expect(briefing).toHaveProperty("secondBrain", null);

    // The first visit makes the account one that uses Second Brain. It has no unseen review
    // and nothing drifting, and an empty section is still no section.
    await refillSecondBrainQuestions(api.ctx, api.accessToken);
    expect(await fetchDailyBriefing(api.ctx, api.accessToken)).toHaveProperty("secondBrain", null);
  });
});

test.describe("second brain coaching page", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("a new account reads why there is no review and no pattern yet", async ({ authedPage }) => {
    const errors: string[] = [];
    authedPage.on("pageerror", (error) => errors.push(error.message));

    await authedPage.goto("/second-brain");
    await expect(authedPage.getByTestId("second-brain-page")).toBeVisible();

    // Both blocks say what they are waiting for. A blank card would read as broken.
    await expect(authedPage.getByTestId("second-brain-review-empty")).toBeVisible();
    await expect(authedPage.getByTestId("second-brain-patterns-empty")).toBeVisible();
    // An intention belongs to a review, so with none there is no field to type one into.
    await expect(authedPage.getByTestId("second-brain-review-intention-input")).toHaveCount(0);
    // Drift has no empty state: with nothing drifting the block is not drawn at all.
    await expect(authedPage.getByTestId("second-brain-drift")).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test("the email switch flipped on the page is the account's preference, on and off, across a reload", async ({
    authedPage,
    api,
  }) => {
    // One other preference is moved off its default first, so a switch that saved the whole
    // row from the page's own defaults would be caught putting it back.
    const before = await updateNotificationPreferences(api.ctx, api.accessToken, { reminderEmail: false });
    expect(before.secondBrainEmail).toBe(false);

    await authedPage.goto("/second-brain");
    const alerts = authedPage.getByTestId("second-brain-email-alerts");
    await expect(alerts).not.toBeChecked();

    await alerts.click();
    await expect(alerts).toBeChecked();
    // The settings screen and the mail job read this endpoint, so this is where on has to land.
    await expect
      .poll(async () => fetchNotificationPreferences(api.ctx, api.accessToken))
      .toEqual({ ...before, secondBrainEmail: true });
    // And the page's own read agrees with it, which is what a reload draws the switch from.
    expect((await fetchSecondBrain(api.ctx, api.accessToken)).emailAlerts).toBe(true);

    await authedPage.reload();
    await expect(authedPage.getByTestId("second-brain-email-alerts")).toBeChecked();

    // The settings screen lists the same switch. It is one row, so it reads on there too.
    await authedPage.goto("/configuration");
    await expect(authedPage.getByTestId("second-brain-email-toggle")).toBeChecked();

    await authedPage.goto("/second-brain");
    await authedPage.getByTestId("second-brain-email-alerts").click();
    await expect(authedPage.getByTestId("second-brain-email-alerts")).not.toBeChecked();
    await expect.poll(async () => fetchNotificationPreferences(api.ctx, api.accessToken)).toEqual(before);
    expect((await fetchSecondBrain(api.ctx, api.accessToken)).emailAlerts).toBe(false);

    await authedPage.reload();
    await expect(authedPage.getByTestId("second-brain-email-alerts")).not.toBeChecked();
  });

  test("the question that waited is on the page once it has a place", async ({ authedPage, api }) => {
    const { healthId, open } = await fullInterview(api);
    await habit(api, "Journal", healthId);
    expect((await skipSecondBrainQuestion(api.ctx, api.accessToken, open[0].id)).status()).toBe(200);
    const refilled = await refillSecondBrainQuestions(api.ctx, api.accessToken);
    const position = refilled.findIndex((question) => question.text.includes('"Journal"'));
    expect(position).toBeGreaterThanOrEqual(0);

    await authedPage.goto("/second-brain");
    const count = authedPage.getByTestId("second-brain-question-count");
    // "1 of 5": the list is full again, with the question that waited among the five.
    await expect(count).toHaveText(new RegExp(`^1\\D+${OPEN_MAX}$`));

    // The page shows one question at a time, oldest first, so the person walks forward to it.
    // The counter is read after each step so that every click is known to have landed.
    for (let shown = 1; shown <= position; shown++) {
      await authedPage.getByRole("button", { name: /next question|próxima pergunta/i }).click();
      await expect(count).toHaveText(new RegExp(`^${shown + 1}\\D`));
    }
    await expect(authedPage.getByTestId("second-brain-question")).toContainText('"Journal"');
  });

  test("turning the AI off where it was never on answers 204, and the page still loads", async ({
    authedPage,
    api,
  }) => {
    const errors: string[] = [];
    authedPage.on("pageerror", (error) => errors.push(error.message));
    const fact = await createSecondBrainFact(api.ctx, api.accessToken, { kind: "ABOUT", text: "Lives with two cats" });
    const questions = await refillSecondBrainQuestions(api.ctx, api.accessToken);

    // No overview was ever written for this account. Twice, because a double click and the
    // same button on a second device both send it again.
    expect((await deleteSecondBrainInsight(api.ctx, api.accessToken)).status()).toBe(204);
    expect((await deleteSecondBrainInsight(api.ctx, api.accessToken)).status()).toBe(204);

    // Only the overview is the AI side. What the person told Beyou stays where it was.
    const page = await fetchSecondBrain(api.ctx, api.accessToken);
    expect(page.insight).toEqual({ text: null, verdict: null, generatedAt: null, stale: true });
    expect(page.facts.map((line) => line.id)).toEqual([fact.id]);
    expect(page.questions.map((question) => question.id)).toEqual(questions.map((question) => question.id));

    await authedPage.goto("/second-brain");
    await expect(authedPage.getByTestId("second-brain-overview")).toBeVisible();
    await expect(authedPage.getByTestId("second-brain-profile").getByText("Lives with two cats")).toBeVisible();
    // The switch beside it has rendered, so the sources block is fully drawn by now. With no
    // overview there is nothing to turn off, and the button stays away.
    await expect(authedPage.getByTestId("second-brain-email-alerts")).toBeVisible();
    await expect(authedPage.getByTestId("second-brain-ai-off")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test.describe("the assistant and the second brain page", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("what the assistant keeps about a person shows on the open page without a reload", async ({
    authedPage: page,
    api,
  }) => {
    // An account that uses the page and started a habit since, so one question about it is open.
    const healthId = await category(api, "Health");
    await refillSecondBrainQuestions(api.ctx, api.accessToken);
    await habit(api, "Gym", healthId);
    const [asked] = about(await refillSecondBrainQuestions(api.ctx, api.accessToken), "Gym");
    expect(asked).toBeDefined();

    await page.goto("/second-brain");
    const profile = page.getByTestId("second-brain-profile");
    const memory = page.getByTestId("second-brain-memory");
    await expect(profile).toBeVisible();
    await expect(memory).toBeVisible();
    await expect(profile.getByTestId("second-brain-fact")).toHaveCount(0);
    await expect(memory.getByTestId("second-brain-note")).toHaveCount(0);
    // Lost on any reload, so finding it afterwards says the page stayed the same document.
    await page.evaluate(() => {
      (window as unknown as { beyouNeverReloaded?: boolean }).beyouNeverReloaded = true;
    });

    const line = "Works night shifts";
    const note = "Rain is what usually stops me.";
    await page.route("**/ai/agent/chats/*/stream", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      // What rememberAboutUser writes on the server while the turn runs: one profile line.
      await createSecondBrainFact(api.ctx, api.accessToken, { kind: "ABOUT", text: line });
      // What rememberAboutItem writes: one note on the habit. No REST route writes a note
      // outright, and an answer to the question about the habit leaves exactly that note.
      expect((await postSecondBrainAnswer(api.ctx, api.accessToken, asked.id, note)).status()).toBe(200);
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: playedTurn(["rememberAboutUser", "rememberAboutItem"], ["secondBrain"], "Noted, both of them."),
      });
    });

    await ask(page, "I work night shifts, and rain is what usually stops me going to the gym");

    // The turn was played to its end: the chat shows a card for each write.
    const panel = page.getByRole("dialog", { name: "AI Assistant" });
    await expect(panel.getByText("Noted in your profile")).toBeVisible();
    await expect(panel.getByText("Note saved")).toBeVisible();

    // The page under the chat read itself again. Both blocks show what was written.
    await expect(profile.getByTestId("second-brain-fact")).toHaveText(new RegExp(line));
    await expect(memory.getByTestId("second-brain-memory-subject")).toContainText("Gym");
    await expect(memory.getByTestId("second-brain-note")).toContainText(note);
    expect(
      await page.evaluate(() => (window as unknown as { beyouNeverReloaded?: boolean }).beyouNeverReloaded),
    ).toBe(true);
  });
});
