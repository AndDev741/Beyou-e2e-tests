import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { makeUser } from "../support/testData";
import {
  completeBefreeConnection,
  connectFakeBefree,
  exportUserData,
  fetchApprovals,
  fetchBefreeLedger,
  fetchConnections,
  loginUser,
  queueBefreeSampleApproval,
  registerUser,
  setBefreeLevel,
  startBefreeConnection,
  type BefreeLedgerChange,
  type ConnectionLevel,
} from "../support/apiClient";

/**
 * beFree for the assistant: a finance ledger connected under Connected apps, at a level, with
 * every change to it waiting for a yes.
 *
 * Why this file exists: this is the connection that can move numbers in somebody's accounts.
 * The rules worth pinning are that queueing changes nothing in the ledger, that Approve is
 * what reaches it and reaches it once, that a change is held while the level does not allow
 * it, that the level cannot go past what was allowed at beFree without a new trip there, and
 * that a trip started by one account cannot be finished by another.
 *
 * The stack runs with a stand-in beFree (`connections.befree.fake=true`) and shows it to every
 * account (`admins-only=false`). In prod only an administrator's account is shown it, and no
 * route grants that role, which is why the rule "nobody else sees it" is held by the backend's
 * own tests and not here. The stand-in's consent address comes straight back with a code, and
 * it keeps every change it was asked to make, which is how a spec proves an approval went all
 * the way. Proposals come from a test-only route, since no model is there to queue one.
 */

/** A word no other test uses, so this test's change can be told apart in the shared ledger. */
const tag = () => `t${crypto.randomUUID().slice(0, 8)}`;

const assistant = (page: Page): Locator => page.getByTestId("assistant-panel");

async function openAssistant(page: Page) {
  await page.goto("/assistant");
  await expect(assistant(page)).toBeVisible();
}

async function openConnectedApps(page: Page) {
  await page.getByTestId("assistant-connections-open").click();
  await expect(page.getByTestId("befree-app")).toBeVisible();
}

/** The level control is a native radio drawn by its label, so the label is what a person presses. */
const levelOption = (page: Page, level: ConnectionLevel) =>
  page.locator(`label:has([data-testid="connections-level-BEFREE-${level}"])`);

const card = (page: Page, word: string): Locator =>
  page.getByTestId("approval-card").filter({ hasText: `Record lunch ${word}` });

const lunches = (ledger: BefreeLedgerChange[], word: string) =>
  ledger.filter((change) => change.arguments.description === `Lunch ${word}`);

/**
 * A trip to beFree and back. The browser leaves the app, returns to "/" with a `bfconn.` state,
 * and the app finishes the connection with its own session before it lands on the dashboard
 * with the assistant in full screen.
 */
async function befreeTrip(page: Page, leave: () => Promise<void>) {
  const completed = page.waitForResponse(
    (response) => response.url().includes("/connections/befree/complete") && response.request().method() === "POST",
  );
  await leave();
  expect((await completed).ok()).toBe(true);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(assistant(page)).toHaveAttribute("data-fullscreen", "true");
}

async function stranger(ctx: APIRequestContext): Promise<string> {
  const user = makeUser();
  await registerUser(ctx, user);
  const { accessToken } = await loginUser(ctx, { email: user.email, password: user.password });
  return accessToken;
}

test.describe("beFree for the assistant", () => {
  test("connecting from Connected apps, then a change waits and Approve is what reaches the ledger", async ({
    authedPage,
    api,
  }) => {
    const page = authedPage;
    const word = tag();
    await openAssistant(page);
    await openConnectedApps(page);

    // Nothing is connected: the block offers reading or reading and acting, and says where
    // the second choice is really made.
    await expect(page.getByTestId("befree-app")).toHaveAttribute("data-connected", "false");
    await expect(page.getByTestId("befree-hint")).toBeVisible();
    await expect(page.getByTestId("connections-level-BEFREE-OFF")).toHaveCount(0);
    await levelOption(page, "ACT").click();
    await befreeTrip(page, () => page.getByTestId("befree-connect").click());

    const connected = await fetchConnections(api.ctx, api.accessToken);
    expect(connected.befree).toMatchObject({ connected: true, needsReconnect: false, level: "ACT", granted: ["READ", "ACT"] });
    // Google was not touched by any of it.
    expect(connected.google.connected).toBe(false);

    // The assistant proposes a change. Queueing did nothing in the ledger.
    expect((await queueBefreeSampleApproval(api.ctx, api.accessToken, word)).ok()).toBe(true);
    expect(lunches(await fetchBefreeLedger(api.ctx, api.accessToken), word)).toEqual([]);

    // The card says which beFree tool will run and every value it will be given.
    await openAssistant(page);
    await expect(page.getByTestId("approvals-tray-title")).toHaveAttribute("data-count", "1");
    const change = card(page, word);
    const detail = change.getByTestId("approval-befree");
    await expect(detail).toContainText("Add a transaction");
    await expect(detail).toContainText(`Lunch ${word}`);
    await expect(detail).toContainText("-12.5");
    await expect(detail).toContainText("Food");

    await change.getByTestId("approval-approve").click();
    await expect(change).toHaveAttribute("data-status", "DONE");
    expect(lunches(await fetchBefreeLedger(api.ctx, api.accessToken), word)).toEqual([
      { tool: "add_transaction", arguments: { amount: -12.5, description: `Lunch ${word}`, category: "Food" } },
    ]);
    const state = await fetchApprovals(api.ctx, api.accessToken);
    expect(state.pending).toEqual([]);
    expect(state.recent.map((row) => [row.kind, row.status])).toEqual([["BEFREE_ACTION", "DONE"]]);
  });

  test("a level past what was allowed at beFree costs a new trip there, and lowering one does not", async ({
    authedPage,
    api,
  }) => {
    const page = authedPage;
    await connectFakeBefree(api.ctx, api.accessToken, "READ");

    await openAssistant(page);
    await openConnectedApps(page);
    await expect(page.getByTestId("befree-app")).toHaveAttribute("data-connected", "true");
    await expect(page.getByTestId("connections-level-BEFREE")).toHaveAttribute("data-level", "READ");

    // Only reading was allowed at beFree, so "Read and act" is refused by the server and the
    // page goes back to beFree asking for it.
    await befreeTrip(page, () => levelOption(page, "ACT").click());
    expect((await fetchConnections(api.ctx, api.accessToken)).befree).toMatchObject({
      level: "ACT",
      granted: ["READ", "ACT"],
    });

    // Lowering is set where the person stands, and what was allowed at beFree stays allowed.
    await openConnectedApps(page);
    await levelOption(page, "OFF").click();
    await expect(page.getByTestId("connections-level-BEFREE")).toHaveAttribute("data-level", "OFF");
    await expect(page.getByTestId("befree-app")).toHaveAttribute("data-connected", "true");
    expect((await fetchConnections(api.ctx, api.accessToken)).befree).toMatchObject({
      connected: true,
      level: "OFF",
      granted: ["READ", "ACT"],
    });
  });

  test("an approved change is held while the level does not allow it, and says so about beFree", async ({
    authedPage,
    api,
  }) => {
    const page = authedPage;
    const word = tag();
    await connectFakeBefree(api.ctx, api.accessToken, "ACT");
    expect((await queueBefreeSampleApproval(api.ctx, api.accessToken, word)).ok()).toBe(true);

    // The person takes "act" back after the change was proposed.
    expect((await setBefreeLevel(api.ctx, api.accessToken, "READ")).ok()).toBe(true);

    await openAssistant(page);
    const change = card(page, word);
    await change.getByTestId("approval-approve").click();

    // Nothing reached the ledger, the card still waits, and the reason names beFree.
    const error = change.getByTestId("approval-error");
    await expect(error).toBeVisible();
    await expect(error).toContainText("beFree");
    await expect(error).not.toContainText("Google");
    await expect(change).toHaveAttribute("data-status", "PENDING");
    await expect(change.getByTestId("approval-approve")).toBeEnabled();
    const held = (await fetchApprovals(api.ctx, api.accessToken)).pending.find((row) => row.kind === "BEFREE_ACTION");
    expect(held).toMatchObject({ status: "PENDING", errorKey: "CONNECTION_CONSENT_NEEDED" });
    expect(lunches(await fetchBefreeLedger(api.ctx, api.accessToken), word)).toEqual([]);

    // "Act" is switched back on. beFree already allowed it, so no trip is needed, and the same
    // card goes through on the second press, once.
    expect((await setBefreeLevel(api.ctx, api.accessToken, "ACT")).ok()).toBe(true);
    await change.getByTestId("approval-approve").click();
    await expect(change).toHaveAttribute("data-status", "DONE");
    expect(lunches(await fetchBefreeLedger(api.ctx, api.accessToken), word)).toHaveLength(1);
  });

  test("disconnecting from Connected apps", async ({ authedPage, api }) => {
    const page = authedPage;
    await connectFakeBefree(api.ctx, api.accessToken, "ACT");

    // The export says beFree is connected and never carries the stored access.
    const exported = await exportUserData(api.ctx, api.accessToken);
    expect(exported.connectedApps).toEqual([
      expect.objectContaining({ provider: "BEFREE", level: "ACT", mayChangeTheLedger: true }),
    ]);
    expect(JSON.stringify(exported)).not.toContain("fake-befree");

    await openAssistant(page);
    await openConnectedApps(page);
    await page.getByTestId("befree-disconnect").click();
    await page.getByTestId("befree-disconnect-confirm").click();

    await expect(page.getByTestId("befree-app")).toHaveAttribute("data-connected", "false");
    await expect(page.getByTestId("befree-connect")).toBeVisible();
    expect((await fetchConnections(api.ctx, api.accessToken)).befree).toMatchObject({
      connected: false,
      level: "OFF",
      granted: [],
    });
    // With nothing connected a change cannot even be proposed.
    const refused = await queueBefreeSampleApproval(api.ctx, api.accessToken, tag());
    expect(refused.ok()).toBe(false);
    expect((await refused.json()).errorKey).toBe("CONNECTION_NOT_CONNECTED");
  });

  test("the same block sits on the Second Brain page, under Google", async ({ authedPage, api }) => {
    const page = authedPage;
    await connectFakeBefree(api.ctx, api.accessToken, "READ");

    await page.goto("/second-brain");
    await expect(page.getByTestId("connected-apps")).toHaveAttribute("data-connected", "false");
    await expect(page.getByTestId("befree-app")).toHaveAttribute("data-connected", "true");
    await expect(page.getByTestId("connections-level-BEFREE")).toHaveAttribute("data-level", "READ");
  });
});

test.describe("beFree: who may do what (API)", () => {
  test("a trip started by one account cannot be finished by another, and a state works once", async ({ api }) => {
    const other = await stranger(api.ctx);
    const answer = await startBefreeConnection(api.ctx, api.accessToken, "ACT");
    expect(answer.state.startsWith("bfconn.w.")).toBe(true);

    // Somebody else arrives with the owner's return address.
    const stolen = await completeBefreeConnection(api.ctx, other, answer);
    expect(stolen.ok()).toBe(false);
    expect((await stolen.json()).errorKey).toBe("CONNECTION_TICKET_INVALID");
    expect((await fetchConnections(api.ctx, other)).befree?.connected).toBe(false);

    // The owner finishes it, and the same answer cannot be played again.
    expect((await completeBefreeConnection(api.ctx, api.accessToken, answer)).ok()).toBe(true);
    const replay = await completeBefreeConnection(api.ctx, api.accessToken, answer);
    expect(replay.ok()).toBe(false);
    expect((await replay.json()).errorKey).toBe("CONNECTION_TICKET_INVALID");
    expect((await fetchConnections(api.ctx, api.accessToken)).befree).toMatchObject({ connected: true, level: "ACT" });
  });

  test("reading is not enough to propose a change, and the level stops at what beFree allowed", async ({ api }) => {
    await connectFakeBefree(api.ctx, api.accessToken, "READ");

    const act = await setBefreeLevel(api.ctx, api.accessToken, "ACT");
    expect(act.status()).toBe(409);
    expect((await act.json()).errorKey).toBe("CONNECTION_CONSENT_NEEDED");
    expect((await fetchConnections(api.ctx, api.accessToken)).befree).toMatchObject({ level: "READ", granted: ["READ"] });

    const word = tag();
    const refused = await queueBefreeSampleApproval(api.ctx, api.accessToken, word);
    expect(refused.ok()).toBe(false);
    expect((await fetchApprovals(api.ctx, api.accessToken)).pending).toEqual([]);
    expect(lunches(await fetchBefreeLedger(api.ctx, api.accessToken), word)).toEqual([]);
  });
});
