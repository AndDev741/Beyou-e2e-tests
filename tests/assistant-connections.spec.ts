import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { makeUser } from "../support/testData";
import {
  completeGoogleConnection,
  connectFakeGoogle,
  decideApproval,
  exportUserData,
  FAKE_GOOGLE_ACCOUNT,
  fetchApprovals,
  fetchConnections,
  fetchGoogleOutbox,
  loginUser,
  queueSampleApprovals,
  registerUser,
  setGoogleSourceLevel,
  startGoogleConnection,
  type ConnectionLevel,
  type ConnectionsState,
  type GoogleSource,
} from "../support/apiClient";

/**
 * Outside apps for the assistant: a Google account connected at a level per source, and the
 * queue where anything the assistant wants to do in that account waits for a yes.
 *
 * Why this file exists: this is the one feature that writes to somebody's calendar and sends
 * mail in their name. The rules worth pinning are that queueing does nothing at Google, that
 * Approve is what reaches it, that only the owner can answer, that a connection started by
 * one account cannot be finished by another, and that a level Google has not granted costs a
 * new trip to Google.
 *
 * The stack runs with a stand-in Google (`connections.google.fake=true`) and no model. The
 * stand-in skips the consent screen and keeps what it was asked to add or send, which is how
 * a spec proves an approval went all the way out. Proposals come from a test-only route,
 * since no model is there to queue one in a conversation.
 */

type Api = { ctx: APIRequestContext; accessToken: string };

/** A word no other test uses, so this test's proposals can be told apart in the shared outbox. */
const tag = () => `t${crypto.randomUUID().slice(0, 8)}`;

const levelOf = (state: ConnectionsState, source: GoogleSource) =>
  state.google.sources.find((row) => row.source === source);

async function stranger(ctx: APIRequestContext): Promise<string> {
  const user = makeUser();
  await registerUser(ctx, user);
  const { accessToken } = await loginUser(ctx, { email: user.email, password: user.password });
  return accessToken;
}

/** The level control is a native radio drawn by its label, so the label is what a person presses. */
const levelOption = (page: Page, source: GoogleSource, level: ConnectionLevel) =>
  page.locator(`label:has([data-testid="connections-level-${source}-${level}"])`);

const card = (page: Page, title: string): Locator =>
  page.getByTestId("approval-card").filter({ hasText: title });

/**
 * A trip to Google and back. The browser leaves the app, returns to "/", and the app finishes
 * the connection with its own session before it lands on the dashboard with the assistant open
 * in full screen. Waiting for that one request is what tells "back and connected" from "has not
 * left yet": both show the assistant.
 */
async function googleTrip(page: Page, leave: () => Promise<void>) {
  const completed = page.waitForResponse(
    (response) => response.url().includes("/connections/google/complete") && response.request().method() === "POST",
  );
  await leave();
  expect((await completed).ok()).toBe(true);
  // The return goes through /assistant, an address with no page behind it: the marker it
  // carried is gone and the assistant's panel is open over the dashboard.
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(assistant(page)).toHaveAttribute("data-fullscreen", "true");
}

/** The assistant's panel, the one behind the bubble. */
const assistant = (page: Page): Locator => page.getByTestId("assistant-panel");

/** `/assistant` is the address that opens the assistant in full screen, over the dashboard. */
async function openAssistant(page: Page) {
  await page.goto("/assistant");
  await expect(assistant(page)).toBeVisible();
}

/**
 * Right after a return from Google this click takes about five seconds: the "connected" toast
 * sits over the header button until it leaves, and Playwright waits for it as a person would.
 */
async function openConnectedApps(page: Page) {
  await page.getByTestId("assistant-connections-open").click();
  await expect(page.getByTestId("connected-apps")).toBeVisible();
}

test.describe("Outside apps for the assistant", () => {
  test("connecting Google from the assistant, then asking for more", async ({ authedPage, api }) => {
    const page = authedPage;
    await openAssistant(page);

    // Nothing is connected, so the assistant offers it.
    await expect(page.getByTestId("assistant-connect")).toBeVisible();
    await googleTrip(page, () => page.getByTestId("assistant-connect-google").click());
    await expect(page.getByTestId("assistant-connect")).toHaveCount(0);

    // A first connection asks to read both, and to act in neither.
    const first = await fetchConnections(api.ctx, api.accessToken);
    expect(first.google.connected).toBe(true);
    expect(first.google.account).toBe(FAKE_GOOGLE_ACCOUNT);
    expect(levelOf(first, "GOOGLE_CALENDAR")).toMatchObject({ level: "READ", granted: ["READ"] });
    expect(levelOf(first, "GMAIL")).toMatchObject({ level: "READ", granted: ["READ"] });

    await openConnectedApps(page);
    await expect(page.getByTestId("connected-apps")).toHaveAttribute("data-connected", "true");
    await expect(page.getByTestId("connections-account")).toContainText(FAKE_GOOGLE_ACCOUNT);
    await expect(page.getByTestId("connections-level-GOOGLE_CALENDAR")).toHaveAttribute("data-level", "READ");

    // "Read and act" is past what Google granted: the server refuses, and the page goes back
    // to Google with the levels asked for. Gmail keeps the level it had.
    await googleTrip(page, () => levelOption(page, "GOOGLE_CALENDAR", "ACT").click());
    const raised = await fetchConnections(api.ctx, api.accessToken);
    expect(levelOf(raised, "GOOGLE_CALENDAR")?.level).toBe("ACT");
    expect(levelOf(raised, "GOOGLE_CALENDAR")?.granted).toEqual(["READ", "ACT"]);
    expect(levelOf(raised, "GMAIL")).toMatchObject({ level: "READ", granted: ["READ"] });

    // Lowering a level needs nothing from Google: it is set where the person stands.
    await openConnectedApps(page);
    await expect(page.getByTestId("connections-level-GOOGLE_CALENDAR")).toHaveAttribute("data-level", "ACT");
    await levelOption(page, "GMAIL", "OFF").click();
    await expect(page.getByTestId("connections-level-GMAIL")).toHaveAttribute("data-level", "OFF");
    await expect(page.getByTestId("connected-apps")).toBeVisible();
    expect(levelOf(await fetchConnections(api.ctx, api.accessToken), "GMAIL")?.level).toBe("OFF");
  });

  test("a proposal waits in the tray, and Approve is what reaches Google", async ({ authedPage, api }) => {
    const page = authedPage;
    const word = tag();
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "ACT", gmail: "ACT" });
    const queued = await queueSampleApprovals(api.ctx, api.accessToken, word);
    expect(queued.pending.map((row) => row.kind)).toEqual(["GOOGLE_CALENDAR_EVENT", "GMAIL_SEND", "CALENDAR_TASK"]);

    // Queueing did nothing at Google.
    const before = await fetchGoogleOutbox(api.ctx, api.accessToken);
    expect(before.events.some((event) => event.title.includes(word))).toBe(false);
    expect(before.mail.some((mail) => mail.subject.includes(word))).toBe(false);

    await openAssistant(page);
    await expect(page.getByTestId("approvals-tray-title")).toHaveAttribute("data-count", "3");

    // The event: approved, created, and the card links to it.
    const event = card(page, `Dentist ${word}`);
    await event.getByTestId("approval-approve").click();
    await expect(event).toHaveAttribute("data-status", "DONE");
    await expect(event.getByTestId("approval-link")).toHaveAttribute("href", /calendar\.google\.com/);
    const afterEvent = await fetchGoogleOutbox(api.ctx, api.accessToken);
    expect(afterEvent.events.filter((row) => row.title === `Dentist ${word}`)).toEqual([
      expect.objectContaining({ start: "18:00", end: "19:00" }),
    ]);

    // The email: its full text is on the card before anything is sent, and Reject sends nothing.
    const mail = card(page, `Thursday call ${word}`);
    await expect(mail).toContainText("ana@example.com");
    await mail.getByTestId("approval-reject").click();
    await expect(mail).toHaveAttribute("data-status", "REJECTED");
    const afterMail = await fetchGoogleOutbox(api.ctx, api.accessToken);
    expect(afterMail.mail.some((row) => row.subject.includes(word))).toBe(false);

    // The Beyou calendar task needs no Google at all, and links into the app.
    const task = card(page, `Buy a gift ${word}`);
    await task.getByTestId("approval-approve").click();
    await expect(task).toHaveAttribute("data-status", "DONE");
    await expect(task.getByTestId("approval-link")).toHaveAttribute("href", /\/calendar\?date=\d{4}-\d{2}-\d{2}/);

    // Answered cards keep their place for this visit, and nothing is left waiting.
    await expect(page.getByTestId("approvals-tray-title")).toHaveAttribute("data-count", "0");
    await expect(page.getByTestId("approval-card")).toHaveCount(3);
    const state = await fetchApprovals(api.ctx, api.accessToken);
    expect(state.pending).toEqual([]);
    expect(state.recent.map((row) => row.status).sort()).toEqual(["DONE", "DONE", "REJECTED"]);
  });

  test("an approval that cannot run yet keeps waiting and says why", async ({ authedPage, api }) => {
    const page = authedPage;
    const word = tag();
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "ACT", gmail: "ACT" });
    await queueSampleApprovals(api.ctx, api.accessToken, word);

    // The person turns sending off after the email was proposed.
    expect((await setGoogleSourceLevel(api.ctx, api.accessToken, "GMAIL", "READ")).ok()).toBe(true);

    await openAssistant(page);
    const mail = card(page, `Thursday call ${word}`);
    await mail.getByTestId("approval-approve").click();

    // Nothing was sent, the card is still waiting, and it says what is in the way.
    await expect(mail.getByTestId("approval-error")).toBeVisible();
    await expect(mail).toHaveAttribute("data-status", "PENDING");
    await expect(mail.getByTestId("approval-approve")).toBeEnabled();
    const held = (await fetchApprovals(api.ctx, api.accessToken)).pending.find((row) => row.kind === "GMAIL_SEND");
    expect(held).toMatchObject({ status: "PENDING", errorKey: "CONNECTION_CONSENT_NEEDED" });
    expect((await fetchGoogleOutbox(api.ctx, api.accessToken)).mail.some((row) => row.subject.includes(word))).toBe(false);

    // Sending is switched back on. Google already granted it, so no trip is needed, and the
    // same card goes through on the second press.
    expect((await setGoogleSourceLevel(api.ctx, api.accessToken, "GMAIL", "ACT")).ok()).toBe(true);
    await mail.getByTestId("approval-approve").click();
    await expect(mail).toHaveAttribute("data-status", "DONE");
    const sent = (await fetchGoogleOutbox(api.ctx, api.accessToken)).mail.filter((row) => row.subject.includes(word));
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["ana@example.com"]);
  });

  test("disconnecting from Connected apps", async ({ authedPage, api }) => {
    const page = authedPage;
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "READ", gmail: "READ" });

    // The export names the account and never carries the stored access.
    const exported = await exportUserData(api.ctx, api.accessToken);
    expect(JSON.stringify(exported.connectedApps)).toContain(FAKE_GOOGLE_ACCOUNT);
    expect(JSON.stringify(exported)).not.toContain("fake-refresh");

    await openAssistant(page);
    // Connected, so the assistant does not offer to connect.
    await expect(page.getByTestId("assistant-connect")).toHaveCount(0);

    await openConnectedApps(page);
    await expect(page.getByTestId("connections-account")).toContainText(FAKE_GOOGLE_ACCOUNT);
    await page.getByTestId("connections-disconnect").click();
    await page.getByTestId("connections-disconnect-confirm").click();

    await expect(page.getByTestId("connected-apps")).toHaveAttribute("data-connected", "false");
    await expect(page.getByTestId("connections-connect")).toBeVisible();
    const after = await fetchConnections(api.ctx, api.accessToken);
    expect(after.google).toMatchObject({ connected: false, account: null });
  });

  test("the same block sits on the Second Brain page", async ({ authedPage, api }) => {
    const page = authedPage;
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "READ", gmail: "OFF" });

    await page.goto("/second-brain");
    const block = page.getByTestId("connected-apps");
    await expect(block).toHaveAttribute("data-connected", "true");
    await expect(page.getByTestId("connections-level-GOOGLE_CALENDAR")).toHaveAttribute("data-level", "READ");
    await expect(page.getByTestId("connections-level-GMAIL")).toHaveAttribute("data-level", "OFF");
  });
});

test.describe("Outside apps: who may do what (API)", () => {
  test("a connection started by one account cannot be finished by another, and a ticket works once", async ({ api }) => {
    const other = await stranger(api.ctx);
    const answer = await startGoogleConnection(api.ctx, api.accessToken, { calendar: "READ", gmail: "READ" });

    // Somebody else arrives with the owner's return address.
    const stolen = await completeGoogleConnection(api.ctx, other, answer);
    expect(stolen.ok()).toBe(false);
    expect((await stolen.json()).errorKey).toBe("CONNECTION_TICKET_INVALID");
    expect((await fetchConnections(api.ctx, other)).google.connected).toBe(false);

    // The owner finishes it, and the same answer cannot be played again.
    const mine = await completeGoogleConnection(api.ctx, api.accessToken, answer);
    expect(mine.ok()).toBe(true);
    const replay = await completeGoogleConnection(api.ctx, api.accessToken, answer);
    expect(replay.ok()).toBe(false);
    expect((await replay.json()).errorKey).toBe("CONNECTION_TICKET_INVALID");
  });

  test("a level past what Google granted is refused", async ({ api }) => {
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "READ", gmail: "OFF" });

    const act = await setGoogleSourceLevel(api.ctx, api.accessToken, "GOOGLE_CALENDAR", "ACT");
    expect(act.status()).toBe(409);
    expect((await act.json()).errorKey).toBe("CONNECTION_CONSENT_NEEDED");

    const gmail = await setGoogleSourceLevel(api.ctx, api.accessToken, "GMAIL", "READ");
    expect(gmail.status()).toBe(409);
    expect((await gmail.json()).errorKey).toBe("CONNECTION_CONSENT_NEEDED");

    const state = await fetchConnections(api.ctx, api.accessToken);
    expect(levelOf(state, "GOOGLE_CALENDAR")?.level).toBe("READ");
    expect(levelOf(state, "GMAIL")?.level).toBe("OFF");
  });

  test("only the owner answers a proposal, and only once", async ({ api }) => {
    const word = tag();
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "ACT", gmail: "ACT" });
    const { pending } = await queueSampleApprovals(api.ctx, api.accessToken, word);
    const event = pending.find((row) => row.kind === "GOOGLE_CALENDAR_EVENT")!;
    const other = await stranger(api.ctx);

    // To anyone else the proposal does not exist, whichever answer they try.
    for (const decision of ["approve", "reject"] as const) {
      const refused = await decideApproval(api.ctx, other, event.id, decision);
      expect(refused.status()).toBe(404);
      expect((await refused.json()).errorKey).toBe("APPROVAL_NOT_FOUND");
    }
    expect((await fetchApprovals(api.ctx, other)).pending).toEqual([]);
    expect((await fetchGoogleOutbox(api.ctx, api.accessToken)).events.some((row) => row.title.includes(word))).toBe(false);

    // The owner approves. A second answer of either kind is refused, and one event exists.
    const approved = await decideApproval(api.ctx, api.accessToken, event.id, "approve");
    expect(approved.ok()).toBe(true);
    expect((await approved.json()).status).toBe("DONE");
    for (const decision of ["approve", "reject"] as const) {
      const again = await decideApproval(api.ctx, api.accessToken, event.id, decision);
      expect(again.status()).toBe(409);
      expect((await again.json()).errorKey).toBe("APPROVAL_CLOSED");
    }
    const events = (await fetchGoogleOutbox(api.ctx, api.accessToken)).events.filter((row) => row.title.includes(word));
    expect(events).toHaveLength(1);
  });
});
