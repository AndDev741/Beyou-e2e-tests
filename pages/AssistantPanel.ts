import { expect, Locator, Page } from "@playwright/test";

/**
 * Page Object for the assistant: the panel behind the bubble, on every signed-in page.
 *
 * There is no assistant page. The panel has two sizes, a side panel and full screen, and
 * `/assistant` is an address that lands on the dashboard and asks for the second one
 * (Beyou-Frontend, apps/web/src/components/agent/AgentWidget.tsx and assistantRoute.tsx).
 */
export class AssistantPanel {
  constructor(private readonly page: Page) {}

  readonly root = (): Locator => this.page.getByTestId("assistant-panel");

  /**
   * The floating bubble. Two buttons can carry these names: the phone bar's centre button is
   * `display: none` on a desktop viewport, so the role query resolves to the bubble alone.
   */
  readonly bubble = (): Locator =>
    this.page.getByRole("button", { name: /^(Open assistant|Assistant, something is waiting for you)$/ });

  /** The count on the bubble while approvals wait. */
  readonly badge = (): Locator => this.page.getByTestId("assistant-badge");

  readonly sizeToggle = (): Locator => this.root().getByTestId("assistant-fullscreen-toggle");

  readonly close = (): Locator => this.root().getByRole("button", { name: "Close assistant" });

  /** The message box under the thread. */
  readonly composer = (): Locator => this.root().getByPlaceholder("Message your assistant...");

  async open() {
    await this.bubble().click();
    await expect(this.root()).toBeVisible();
  }

  async expectSize(size: "panel" | "full") {
    await expect(this.root()).toHaveAttribute("data-fullscreen", size === "full" ? "true" : "false");
  }
}
