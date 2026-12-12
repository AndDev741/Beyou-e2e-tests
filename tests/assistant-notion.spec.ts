import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { makeUser } from "../support/testData";
import {
  completeNotionConnection,
  connectFakeNotion,
  exportUserData,
  fetchApprovals,
  fetchConnections,
  fetchNotionChanges,
  loginUser,
  queueNotionSampleApproval,
  registerUser,
  setNotionLevel,
  startNotionConnection,
  FAKE_NOTION_ISSUER,
  FAKE_NOTION_WORKSPACE,
  type ConnectionLevel,
  type NotionChange,
} from "../support/apiClient";

/**
 * Notion for the assistant: a workspace connected under Connected apps, at a level, with every
 * change in it waiting for a yes.
 *
 * Why this file exists: this connection lets the assistant write in somebody's own notes. The
 * rules worth pinning are that queueing changes nothing in the workspace, that Approve is what
 * reaches it and reaches it once, that the level set in Beyou is the whole limit (Notion's own
 * screen has no reading-only choice, so raising it costs no second trip and lowering it holds
 * a change), that the return hands Notion's issuer to the server, and that a trip started by
 * one account cannot be finished by another.
 *
 * The stack runs with a stand-in Notion (`connections.notion.fake=true`) and shows it to every
 * account (`admins-only=false`). In prod only an administrator's account is shown it, and no
 * route grants that role, which is why the rule "nobody else sees it" is held by the backend's
 * own tests and not here. The stand-in's consent address comes straight back with a code, and
 * it keeps every change it was asked to make, which is how a spec proves an approval went all
 * the way. Proposals come from a test-only route, since no model is there to queue one.
 */

/** A word no other test uses, so this test's page can be told apart in the shared stand-in. */
const tag = () => `t${crypto.randomUUID().slice(0, 8)}`;

const assistant = (page: Page): Locator => page.getByTestId("assistant-panel");

async function openAssistant(page: Page) {
  await page.goto("/assistant");
  await expect(assistant(page)).toBeVisible();
}

async function openConnectedApps(page: Page) {
  await page.getByTestId("assistant-connections-open").click();
  await expect(page.getByTestId("notion-app")).toBeVisible();
}

/** The level control is a native radio drawn by its label, so the label is what a person presses. */
const levelOption = (page: Page, level: ConnectionLevel) =>
  page.locator(`label:has([data-testid="connections-level-NOTION-${level}"])`);

const card = (page: Page, word: string): Locator =>
  page.getByTestId("approval-card").filter({ hasText: `Create the page Notes ${word}` });

const titleOf = (change: NotionChange): unknown =>
  (change.arguments.pages as { properties?: { title?: unknown } }[] | undefined)?.[0]?.properties?.title;

const notes = (changes: NotionChange[], word: string) => changes.filter((change) => titleOf(change) === `Notes ${word}`);

async function stranger(ctx: APIRequestContext): Promise<string> {
  const user = makeUser();
  await registerUser(ctx, user);
  const { accessToken } = await loginUser(ctx, { email: user.email, password: user.password });
  return accessToken;
}

test.describe("Notion for the assistant", () => {
  test("connecting from Connected apps, then a change waits and Approve is what reaches the workspace", async ({
    authedPage,
    api,
  }) => {
    const page = authedPage;
    const word = tag();
    await openAssistant(page);
    await openConnectedApps(page);

    // Nothing is connected: the block offers reading or reading and acting, and says that the
    // level picked here is the limit.
    await expect(page.getByTestId("notion-app")).toHaveAttribute("data-connected", "false");
    await expect(page.getByTestId("notion-hint")).toBeVisible();
    await expect(page.getByTestId("connections-level-NOTION-OFF")).toHaveCount(0);
    await levelOption(page, "ACT").click();

    // The trip: the browser leaves, returns to "/" with an `ntconn.` state, and the app
    // finishes the connection with its own session, handing on who issued the code.
    const completed = page.waitForResponse(
      (response) => response.url().includes("/connections/notion/complete") && response.request().method() === "POST",
    );
    await page.getByTestId("notion-connect").click();
    const completion = await completed;
    expect(completion.ok()).toBe(true);
    expect(completion.request().postDataJSON()).toMatchObject({ iss: FAKE_NOTION_ISSUER });
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(assistant(page)).toHaveAttribute("data-fullscreen", "true");

    const connected = await fetchConnections(api.ctx, api.accessToken);
    expect(connected.notion).toMatchObject({
      connected: true,
      workspace: FAKE_NOTION_WORKSPACE,
      needsReconnect: false,
      level: "ACT",
      granted: ["READ", "ACT"],
    });
    // Google and beFree were not touched by any of it.
    expect(connected.google.connected).toBe(false);
    expect(connected.befree?.connected).toBe(false);

    // The assistant proposes a page. Queueing did nothing in the workspace.
    expect((await queueNotionSampleApproval(api.ctx, api.accessToken, word)).ok()).toBe(true);
    expect(notes(await fetchNotionChanges(api.ctx, api.accessToken), word)).toEqual([]);

    // The card says which Notion tool will run, where each value sits, and the page's text.
    await openAssistant(page);
    await expect(page.getByTestId("approvals-tray-title")).toHaveAttribute("data-count", "1");
    const change = card(page, word);
    const detail = change.getByTestId("approval-notion");
    await expect(detail).toContainText("Create pages");
    await expect(detail).toContainText(`Notes ${word}`);
    await expect(change.getByTestId("approval-notion-text")).toContainText("First thought");
    await expect(change.getByTestId("approval-notion-text")).toContainText("Second thought");

    await change.getByTestId("approval-approve").click();
    await expect(change).toHaveAttribute("data-status", "DONE");
    expect(notes(await fetchNotionChanges(api.ctx, api.accessToken), word)).toEqual([
      {
        tool: "notion-create-pages",
        arguments: {
          pages: [{ properties: { title: `Notes ${word}` }, content: "- First thought\n- Second thought" }],
        },
      },
    ]);

    // Done, the card links to the page Notion made, and nowhere else.
    const link = change.getByTestId("approval-link");
    await expect(link).toHaveAttribute("href", /^https:\/\/www\.notion\.so\/fake-page-\d+$/);
    const state = await fetchApprovals(api.ctx, api.accessToken);
    expect(state.pending).toEqual([]);
    expect(state.recent.map((row) => [row.kind, row.status])).toEqual([["NOTION_ACTION", "DONE"]]);
    expect(state.recent[0].link).toMatch(/^https:\/\/www\.notion\.so\/fake-page-\d+$/);
  });

  test("the level is set where the person stands, up and down, with no second trip to Notion", async ({
    authedPage,
    api,
  }) => {
    const page = authedPage;
    await connectFakeNotion(api.ctx, api.accessToken, "READ");

    await openAssistant(page);
    await openConnectedApps(page);
    await expect(page.getByTestId("notion-app")).toHaveAttribute("data-connected", "true");
    // The block names the workspace that was picked at Notion.
    await expect(page.getByTestId("notion-status")).toContainText(FAKE_NOTION_WORKSPACE);
    await expect(page.getByTestId("connections-level-NOTION")).toHaveAttribute("data-level", "READ");

    // Notion's screen never limited the connection to reading, so "Read and act" is saved here.
    await levelOption(page, "ACT").click();
    await expect(page.getByTestId("connections-level-NOTION")).toHaveAttribute("data-level", "ACT");
    await expect(page.getByTestId("assistant-panel")).toBeVisible();
    expect((await fetchConnections(api.ctx, api.accessToken)).notion).toMatchObject({ level: "ACT" });

    await levelOption(page, "OFF").click();
    await expect(page.getByTestId("connections-level-NOTION")).toHaveAttribute("data-level", "OFF");
    await expect(page.getByTestId("notion-app")).toHaveAttribute("data-connected", "true");
    expect((await fetchConnections(api.ctx, api.accessToken)).notion).toMatchObject({
      connected: true,
      level: "OFF",
      granted: ["READ", "ACT"],
    });
  });

  test("an approved change is held while the level does not allow it, and says so about Notion", async ({
    authedPage,
    api,
  }) => {
    const page = authedPage;
    const word = tag();
    await connectFakeNotion(api.ctx, api.accessToken, "ACT");
    expect((await queueNotionSampleApproval(api.ctx, api.accessToken, word)).ok()).toBe(true);

    // The person takes "act" back after the page was proposed.
    expect((await setNotionLevel(api.ctx, api.accessToken, "READ")).ok()).toBe(true);

    await openAssistant(page);
    const change = card(page, word);
    await change.getByTestId("approval-approve").click();

    // Nothing reached the workspace, the card still waits, and the reason names Notion.
    const error = change.getByTestId("approval-error");
    await expect(error).toBeVisible();
    await expect(error).toContainText("Notion");
    await expect(error).not.toContainText("Google");
    await expect(change).toHaveAttribute("data-status", "PENDING");
    await expect(change.getByTestId("approval-approve")).toBeEnabled();
    const held = (await fetchApprovals(api.ctx, api.accessToken)).pending.find((row) => row.kind === "NOTION_ACTION");
    expect(held).toMatchObject({ status: "PENDING", errorKey: "CONNECTION_CONSENT_NEEDED" });
    expect(notes(await fetchNotionChanges(api.ctx, api.accessToken), word)).toEqual([]);

    // "Act" is switched back on, and the same card goes through on the second press, once.
    expect((await setNotionLevel(api.ctx, api.accessToken, "ACT")).ok()).toBe(true);
    await change.getByTestId("approval-approve").click();
    await expect(change).toHaveAttribute("data-status", "DONE");
    expect(notes(await fetchNotionChanges(api.ctx, api.accessToken), word)).toHaveLength(1);
  });

  test("disconnecting from Connected apps", async ({ authedPage, api }) => {
    const page = authedPage;
    await connectFakeNotion(api.ctx, api.accessToken, "ACT");

    // The export says Notion is connected, to which workspace, and never carries the stored access.
    const exported = await exportUserData(api.ctx, api.accessToken);
    expect(exported.connectedApps).toEqual([
      expect.objectContaining({ provider: "NOTION", workspace: FAKE_NOTION_WORKSPACE, level: "ACT" }),
    ]);
    expect(JSON.stringify(exported)).not.toContain("fake-notion");

    await openAssistant(page);
    await openConnectedApps(page);
    await page.getByTestId("notion-disconnect").click();
    await page.getByTestId("notion-disconnect-confirm").click();

    await expect(page.getByTestId("notion-app")).toHaveAttribute("data-connected", "false");
    await expect(page.getByTestId("notion-connect")).toBeVisible();
    expect((await fetchConnections(api.ctx, api.accessToken)).notion).toMatchObject({
      connected: false,
      workspace: null,
      level: "OFF",
      granted: [],
    });
    // With nothing connected a change cannot even be proposed.
    const refused = await queueNotionSampleApproval(api.ctx, api.accessToken, tag());
    expect(refused.ok()).toBe(false);
    expect((await refused.json()).errorKey).toBe("CONNECTION_NOT_CONNECTED");
  });

  test("the same block sits on the Second Brain page, under Google and beFree", async ({ authedPage, api }) => {
    const page = authedPage;
    await connectFakeNotion(api.ctx, api.accessToken, "READ");

    await page.goto("/second-brain");
    await expect(page.getByTestId("connected-apps")).toHaveAttribute("data-connected", "false");
    await expect(page.getByTestId("befree-app")).toHaveAttribute("data-connected", "false");
    await expect(page.getByTestId("notion-app")).toHaveAttribute("data-connected", "true");
    await expect(page.getByTestId("connections-level-NOTION")).toHaveAttribute("data-level", "READ");
  });
});

test.describe("Notion: who may do what (API)", () => {
  test("a trip started by one account cannot be finished by another, and a state works once", async ({ api }) => {
    const other = await stranger(api.ctx);
    const answer = await startNotionConnection(api.ctx, api.accessToken, "ACT");
    expect(answer.state.startsWith("ntconn.w.")).toBe(true);
    expect(answer.iss).toBe(FAKE_NOTION_ISSUER);

    // Somebody else arrives with the owner's return address.
    const stolen = await completeNotionConnection(api.ctx, other, answer);
    expect(stolen.ok()).toBe(false);
    expect((await stolen.json()).errorKey).toBe("CONNECTION_TICKET_INVALID");
    expect((await fetchConnections(api.ctx, other)).notion?.connected).toBe(false);

    // The owner finishes it, and the same answer cannot be played again.
    expect((await completeNotionConnection(api.ctx, api.accessToken, answer)).ok()).toBe(true);
    const replay = await completeNotionConnection(api.ctx, api.accessToken, answer);
    expect(replay.ok()).toBe(false);
    expect((await replay.json()).errorKey).toBe("CONNECTION_TICKET_INVALID");
    expect((await fetchConnections(api.ctx, api.accessToken)).notion).toMatchObject({ connected: true, level: "ACT" });
  });

  test("a code that says somebody else issued it is not traded", async ({ api }) => {
    const answer = await startNotionConnection(api.ctx, api.accessToken, "READ");

    const refused = await completeNotionConnection(api.ctx, api.accessToken, {
      ...answer,
      iss: "https://not-notion.example",
    });

    expect(refused.ok()).toBe(false);
    expect((await refused.json()).errorKey).toBe("CONNECTION_OAUTH_FAILED");
    expect((await fetchConnections(api.ctx, api.accessToken)).notion?.connected).toBe(false);
  });

  test("reading is not enough to propose a change", async ({ api }) => {
    await connectFakeNotion(api.ctx, api.accessToken, "READ");

    const word = tag();
    const refused = await queueNotionSampleApproval(api.ctx, api.accessToken, word);

    expect(refused.ok()).toBe(false);
    expect((await fetchApprovals(api.ctx, api.accessToken)).pending).toEqual([]);
    expect(notes(await fetchNotionChanges(api.ctx, api.accessToken), word)).toEqual([]);
  });
});
