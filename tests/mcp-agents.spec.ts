import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { LoginPage } from "../pages/LoginPage";
import { exportUserData } from "../support/apiClient";
import { answerConsent, callTool, introduceAgent, listTools, sendToMcp, tradeCode } from "../support/mcpAgent";

/**
 * Beyou as an MCP server: an outside agent (Claude, ChatGPT, a coding agent) working with a
 * person's Beyou through the assistant's own tools.
 *
 * Why this file exists: this hands somebody's whole account to another company's program. The
 * rules worth pinning are that nobody gets in without the person pressing Allow while signed in,
 * that "Only read" is held by the server and not by the agent's manners, that the connected apps
 * are a separate yes, and that Disconnect works on the very next request.
 *
 * The agent here starts from the MCP address alone and follows what the server tells it, across
 * the real web page in the middle, so the chain of addresses is under test as well.
 */

const category = (name: string) => ({
  category: { name, icon: "MdFavorite", description: "", experience: "BEGINNER" },
});

const agentRow = (page: Page, app: string) => page.locator(`[data-testid="agent-row"][data-app="${app}"]`);

test.describe("Outside agents over MCP", () => {
  test("an agent is let in, works with the account, and is out again the moment it is disconnected", async ({
    authedPage,
    api,
  }) => {
    const page = authedPage;
    const agent = await introduceAgent(api.ctx, "Test Claude");

    await page.goto(agent.consentPath);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Test Claude");
    await expect(page.getByTestId("agent-consent-returns")).toContainText("127.0.0.1");
    // Nothing is connected to this Beyou, so there is nothing further to ask about.
    await expect(page.getByTestId("agent-consent-outside")).toHaveCount(0);
    const token = await tradeCode(api.ctx, agent, await answerConsent(page, "agent-consent-allow"));

    const tools = await listTools(api.ctx, token);
    expect(tools[0]).toBe("getBeyouContext");
    expect(tools).toEqual(expect.arrayContaining(["getUserHabits", "createUserCategory", "deleteUserHabit"]));
    expect(tools).not.toContain("searchGmail");

    const created = await callTool(api.ctx, token, "createUserCategory", category("From outside"));
    expect(created.isError, created.text).toBe(false);
    await page.goto("/categories");
    await expect(page.getByText("From outside").first()).toBeVisible();

    // The person sees it under Connected apps, with the address other agents take.
    await page.goto("/second-brain");
    await expect(page.getByTestId("agents-address")).toHaveValue(agent.endpoints.resource);
    await expect(agentRow(page, "Test Claude")).toBeVisible();
    const exported = JSON.stringify(await exportUserData(api.ctx, api.accessToken));
    expect(exported).toContain("Test Claude");
    expect(exported).not.toContain(token);

    await agentRow(page, "Test Claude").getByTestId("agent-disconnect").click();
    await page.getByTestId("agent-disconnect-confirm").click();
    await expect(agentRow(page, "Test Claude")).toHaveCount(0);
    expect((await sendToMcp(api.ctx, token, "ping")).status()).toBe(401);
  });

  test("Only read is held by the server", async ({ authedPage, api }) => {
    const agent = await introduceAgent(api.ctx, "Reader");
    await authedPage.goto(agent.consentPath);
    await authedPage.getByTestId("agent-consent-read").check();
    const token = await tradeCode(api.ctx, agent, await answerConsent(authedPage, "agent-consent-allow"));

    expect(await listTools(api.ctx, token)).not.toContain("createUserCategory");
    const refused = await callTool(api.ctx, token, "createUserCategory", category("Sneaked in"));
    expect(refused.isError).toBe(true);
    expect((await callTool(api.ctx, token, "getUserCategories")).text).not.toContain("Sneaked in");
  });

  test("Don't allow sends the agent away with nothing", async ({ authedPage, api }) => {
    const agent = await introduceAgent(api.ctx, "Unwanted");
    await authedPage.goto(agent.consentPath);
    const answer = await answerConsent(authedPage, "agent-consent-deny");
    expect(answer.get("error")).toBe("access_denied");
    expect(answer.get("code")).toBeNull();
  });

  test("a request that arrives signed out is asked again after the sign-in", async ({ page, api, testUser }) => {
    const agent = await introduceAgent(api.ctx, "Patient");
    await page.goto(agent.consentPath);
    await expect(page).toHaveURL(/\/$/);

    await new LoginPage(page).login(testUser);
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Patient");
    const answer = await answerConsent(page, "agent-consent-allow");
    expect((await sendToMcp(api.ctx, await tradeCode(api.ctx, agent, answer), "ping")).ok()).toBe(true);
  });

  test("the session's token opens nothing at /mcp, and an unknown app gets no question", async ({ authedPage, api }) => {
    expect((await sendToMcp(api.ctx, api.accessToken, "ping")).status()).toBe(401);
    const agent = await introduceAgent(api.ctx, "Impostor");
    await authedPage.goto(agent.consentPath.replace(agent.clientId, "beyou_somebody_else"));
    await expect(authedPage.getByRole("alert")).toBeVisible();
    await expect(authedPage.getByTestId("agent-consent-allow")).toHaveCount(0);
  });
});
