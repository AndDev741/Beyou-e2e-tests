import { expect, Page } from "@playwright/test";

/**
 * Page Object for the assistant at /assistant: the chat as a page.
 *
 * It is also where signing in lands once the onboarding tutorial is done. An account that
 * has not finished the tutorial still lands on /dashboard, and is sent there from /assistant
 * too (Beyou-Frontend, apps/web/src/services/authentication/landingRoute.ts).
 *
 * "I landed here, logged in" uses two signals, like DashboardPage:
 *   1. the URL is /assistant (router-level)
 *   2. the page and its message box are on screen (render-level). The page sits behind the
 *      auth guard and the tutorial gate, so it renders for no session that did not take.
 */
export class AssistantPage {
  constructor(private readonly page: Page) {}

  readonly root = () => this.page.getByTestId("assistant-page");

  /** The message box under the thread. */
  readonly composer = () => this.root().getByPlaceholder("Message your assistant...");

  /** Asserts we are on the assistant page with a logged-in session. */
  async expectVisible() {
    await this.page.waitForURL(/\/assistant$/);
    await expect(this.root()).toBeVisible();
    await expect(this.composer()).toBeVisible();
  }
}
