import { test, expect } from "../fixtures/auth";
import { AssistantPanel } from "../pages/AssistantPanel";
import { connectFakeGoogle, queueSampleApprovals } from "../support/apiClient";

/**
 * One assistant, behind the bubble, in two sizes.
 *
 * Why this file exists: for a few hours on 2026-12-11 the chat also had a page of its own, with
 * an item in the sidebar and sign-in landing on it. The owner's answer was that the bubble on
 * every page is the assistant and a page beside it is a second entry to the same thing. So the
 * page went, and what only the page had moved into the panel: full screen as a size the person
 * picks, the tray of things waiting, and the way into Connected apps. These tests hold that
 * shape, because each half is easy to bring back by accident: a nav item is one line, and a
 * panel that cannot show the tray sends people looking for a page again.
 */
test.describe("The assistant is the bubble", () => {
  // Wide enough for the desktop shell: the sidebar and the floating bubble.
  test.use({ viewport: { width: 1280, height: 800 } });

  test("no page and no nav item: the bubble opens a side panel that grows to full screen", async ({
    authedPage,
  }) => {
    const page = authedPage;
    const assistant = new AssistantPanel(page);
    await page.goto("/habits");

    await test.step("the sidebar has no Assistant item", async () => {
      await expect(page.getByRole("link", { name: "Habits" }).first()).toBeVisible();
      await expect(page.getByRole("link", { name: /^Assistant/ })).toHaveCount(0);
    });

    await test.step("the bubble opens the side panel over the page", async () => {
      await assistant.open();
      await assistant.expectSize("panel");
      await expect(assistant.composer()).toBeVisible();
      await expect(page).toHaveURL(/\/habits$/);
      // A side column: the page beside it is still there to read.
      const box = await assistant.root().boundingBox();
      expect(box?.width).toBeLessThan(600);
    });

    await test.step("the header button takes it to the whole screen, on the same page", async () => {
      await assistant.sizeToggle().click();
      await assistant.expectSize("full");
      const box = await assistant.root().boundingBox();
      expect(box?.width).toBe(1280);
      expect(box?.height).toBe(800);
      await expect(page).toHaveURL(/\/habits$/);
      await expect(assistant.composer()).toBeVisible();
    });

    await test.step("the size is remembered after a reload", async () => {
      await page.reload();
      // A reload closes the panel; the bubble opens it the way it was left.
      await expect(assistant.root()).toHaveCount(0);
      await assistant.open();
      await assistant.expectSize("full");
    });

    await test.step("Escape steps back one size, then closes", async () => {
      await page.keyboard.press("Escape");
      await assistant.expectSize("panel");
      await page.keyboard.press("Escape");
      await expect(assistant.root()).toHaveCount(0);
      await expect(assistant.bubble()).toBeVisible();
    });
  });

  /**
   * `/assistant` survives as an address, for mail links and the return from Google. It has no
   * page: it lands on the dashboard with the panel in full screen, and it is spent once.
   */
  test("/assistant lands on the dashboard with the assistant in full screen, once", async ({ authedPage }) => {
    const page = authedPage;
    const assistant = new AssistantPanel(page);

    await page.goto("/assistant");

    await expect(page).toHaveURL(/\/dashboard$/);
    await assistant.expectSize("full");
    await expect(assistant.composer()).toBeVisible();

    // Closing leaves the dashboard as it is, and a reload does not open the assistant again.
    await assistant.close().click();
    await expect(assistant.root()).toHaveCount(0);
    await page.reload();
    await expect(assistant.bubble()).toBeVisible();
    await expect(assistant.root()).toHaveCount(0);

    // Coming through the address did not change the size the bubble opens in.
    await assistant.open();
    await assistant.expectSize("panel");
  });

  /**
   * What used to need the page: the count of things waiting and the tray to answer them. The
   * count sits on the bubble and the tray inside the side panel, so a person approves from the
   * page they are on.
   */
  test("the bubble counts what is waiting, and the side panel answers it without leaving the page", async ({
    authedPage,
    api,
  }) => {
    const page = authedPage;
    const assistant = new AssistantPanel(page);
    const word = `t${crypto.randomUUID().slice(0, 8)}`;
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "ACT", gmail: "ACT" });
    await queueSampleApprovals(api.ctx, api.accessToken, word);

    await page.goto("/routines");
    await expect(assistant.badge()).toHaveText("3");

    await assistant.open();
    await assistant.expectSize("panel");
    await expect(page.getByTestId("approvals-tray-title")).toHaveAttribute("data-count", "3");

    const task = assistant.root().getByTestId("approval-card").filter({ hasText: `Buy a gift ${word}` });
    await task.getByTestId("approval-approve").click();
    await expect(task).toHaveAttribute("data-status", "DONE");
    await expect(page.getByTestId("approvals-tray-title")).toHaveAttribute("data-count", "2");
    await expect(page).toHaveURL(/\/routines$/);

    // Connected apps opens from the panel's header too.
    await assistant.root().getByTestId("assistant-connections-open").click();
    await expect(page.getByTestId("connected-apps")).toHaveAttribute("data-connected", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("connected-apps")).toHaveCount(0);
    // Escape closed the dialog and left the assistant where it was.
    await assistant.expectSize("panel");

    await assistant.close().click();
    await expect(assistant.badge()).toHaveText("2");
  });
});
