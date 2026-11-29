import { test, expect } from "../fixtures/auth";
import type { Page } from "@playwright/test";
import {
  addNotebookNode,
  apiOrigin,
  createHighlightRaw,
  createNotebookTopic,
  fetchBookFileUrl,
  fetchHighlights,
  fetchSources,
  loginUser,
  newApiContext,
  registerUser,
  uploadBookPdf,
  waitForSourceReady,
} from "../support/apiClient";
import { bookPdf } from "../support/bookPdf";
import { makeUser } from "../support/testData";

/**
 * The book reader: a PDF the server keeps, read in the study room.
 *
 * Everything runs against the real backend except the tutor's answer, which is stubbed on the
 * chat route alone, so a green run proves the stored file, the signed link with Range, the
 * highlights and the passage a question carries all agree between the screens and the server.
 */

const REPLICATION = "Replication keeps a copy of the same data on several machines.";

/** A topic page with the fixture book uploaded and fully read. */
async function pageWithBook(api: { ctx: import("@playwright/test").APIRequestContext; accessToken: string }) {
  const topic = await createNotebookTopic(api.ctx, api.accessToken, "Distributed systems");
  const node = await addNotebookNode(api.ctx, api.accessToken, topic.id, "Replication");
  const pageId = node.pageId!;
  const uploaded = await uploadBookPdf(api.ctx, api.accessToken, pageId, bookPdf(), "ddia-sample.pdf");
  expect(uploaded.hasFile).toBe(true);
  const source = await waitForSourceReady(api.ctx, api.accessToken, pageId, uploaded.id);
  expect(source.pageCount).toBe(3);
  return { pageId, source };
}

/** Selects `text` inside the text layer of one page, the way a mouse drag would. */
async function selectInBook(page: Page, pageNumber: number, text: string) {
  const layer = page.getByTestId(`book-page-${pageNumber}`);
  await expect(layer.getByText(text, { exact: false }).first()).toBeVisible();
  await layer.evaluate((root, wanted) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let start: { node: Text; offset: number } | null = null;
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const value = node.textContent ?? "";
      const at = value.indexOf(wanted);
      if (at >= 0) {
        start = { node: node as Text, offset: at };
        break;
      }
    }
    if (!start) throw new Error(`text not found in the text layer: ${wanted}`);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(start.node, start.offset + wanted.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const rect = range.getBoundingClientRect();
    // A mouse drag ends with pointerup, which is when the reader reads the selection.
    start.node.parentElement!.dispatchEvent(new PointerEvent("pointerup", {
      bubbles: true, clientX: rect.right, clientY: rect.bottom, pointerType: "mouse",
    }));
  }, text);
}

async function openBook(page: Page, pageId: string, sourceId: string, p?: number) {
  await page.goto(`/notebook/${pageId}/study?view=book&book=${sourceId}${p ? `&p=${p}` : ""}`);
  const setup = page.getByTestId("setup-start");
  // A room that was never set up opens on its setup; the defaults are fine here.
  if (await setup.isVisible().catch(() => false)) await setup.click();
  await expect(page.getByTestId("book-reader")).toBeVisible();
}

test.describe("notebook book reader", () => {
  test("a book opens from its source row, a highlight is stored and comes back after a reload", async ({ authedPage: page, api }) => {
    const { pageId, source } = await pageWithBook(api);

    await page.goto(`/notebook/${pageId}/study`);
    await page.getByTestId("setup-start").click();
    await page.getByTestId("study-source-row").filter({ hasText: "ddia-sample" }).getByTestId("study-source-read").click();
    await expect(page.getByTestId("book-reader")).toBeVisible();
    await expect(page.getByTestId("book-page-1")).toContainText("A reliable system keeps working");

    await openBook(page, pageId, source.id, 2);
    await selectInBook(page, 2, REPLICATION);
    const toolbar = page.getByTestId("book-selection-toolbar");
    await expect(toolbar).toBeVisible();
    await toolbar.getByTestId("book-color-GREEN").click();

    await expect.poll(async () => (await fetchHighlights(api.ctx, api.accessToken, source.id)).length).toBe(1);
    const [highlight] = await fetchHighlights(api.ctx, api.accessToken, source.id);
    expect(highlight.pageNumber).toBe(2);
    expect(highlight.color).toBe("GREEN");
    expect(highlight.quote).toBe(REPLICATION);
    // Stored relative to the page, so zoom and screen size never move it.
    for (const r of highlight.rects) {
      for (const v of [r.x, r.y, r.w, r.h]) expect(v).toBeGreaterThanOrEqual(0);
      expect(r.x + r.w).toBeLessThanOrEqual(1);
      expect(r.y + r.h).toBeLessThanOrEqual(1);
    }

    // The reading position is kept: the next visit with no page in the link opens on page 2.
    await expect.poll(async () =>
      (await fetchSources(api.ctx, api.accessToken, pageId)).find((s) => s.id === source.id)?.readingPage,
    { timeout: 10_000 }).toBe(2);

    await page.reload();
    await expect(page.getByTestId("book-reader")).toBeVisible();
    await expect(page.getByTestId(`book-highlight-${highlight.id}`)).toBeVisible();

    await page.getByTestId("book-tab-highlights").click();
    await expect(page.getByTestId("book-highlight-row")).toContainText("Replication keeps a copy");
  });

  test("asking about a selection sends the passage, and the answer's citation opens the book at its page", async ({ authedPage: page, api }) => {
    const { pageId, source } = await pageWithBook(api);

    const sent: { message: string; passage?: { sourceId: string; pageNumber: number; text: string } }[] = [];
    await page.route("**/notebook/ai/pages/*/chat", async (route) => {
      const body = route.request().postDataJSON() as (typeof sent)[number];
      sent.push(body);
      await route.fulfill({
        json: {
          question: { id: "q1", role: "USER", content: body.message, citations: [], createdAt: "2026-11-30T08:00:00Z",
            passage: body.passage ? { ...body.passage, sourceTitle: "ddia-sample.pdf" } : null },
          answer: {
            id: "a1",
            role: "ASSISTANT",
            content: "Each record lives in one partition, so writes spread out [1].",
            citations: [{ n: 1, kind: "SOURCE", sourceId: source.id, chunkId: null, pageId: null, title: "ddia-sample.pdf",
              pageNumber: 3, excerpt: "Each record belongs to exactly one partition." }],
            createdAt: "2026-11-30T08:00:01Z",
          },
        },
      });
    });

    await openBook(page, pageId, source.id, 2);
    await selectInBook(page, 2, REPLICATION);
    await page.getByTestId("book-selection-toolbar").getByTestId("book-action-ask").click();

    await expect(page.getByTestId("book-passage-chip")).toContainText("Replication keeps a copy");
    await page.getByTestId("study-chat-input").fill("Why keep several copies?");
    await page.getByTestId("study-chat-send").click();

    await expect(page.getByTestId("study-answer").last()).toContainText("Each record lives in one partition");
    expect(sent).toHaveLength(1);
    expect(sent[0].message).toBe("Why keep several copies?");
    expect(sent[0].passage).toEqual({ sourceId: source.id, pageNumber: 2, text: REPLICATION });

    await page.getByTestId("study-answer").last().getByTestId("citation-1").click();
    await page.getByTestId("citation-panel").getByTestId("citation-open-book").click();
    await expect(page.getByTestId("book-page-3")).toBeInViewport();
  });

  test("the file is served only through a signed link, in ranges, and never to another account", async ({ api }) => {
    const { source } = await pageWithBook(api);

    const link = await fetchBookFileUrl(api.ctx, api.accessToken, source.id);
    expect(link.status()).toBe(200);
    const { url } = (await link.json()) as { url: string };
    expect(url.startsWith("/api/v1/notebook/book-files/")).toBe(true);

    // The link itself carries the permission: no Authorization header, the way pdf.js reads it.
    const anon = await newApiContext();
    const whole = await anon.get(`${apiOrigin()}${url}`);
    expect(whole.status()).toBe(200);
    expect(whole.headers()["content-type"]).toContain("application/pdf");
    expect((await whole.body()).subarray(0, 5).toString("latin1")).toBe("%PDF-");

    const part = await anon.get(`${apiOrigin()}${url}`, { headers: { Range: "bytes=0-99" } });
    expect(part.status()).toBe(206);
    expect(part.headers()["content-range"]).toMatch(/^bytes 0-99\/\d+$/);
    expect((await part.body()).length).toBe(100);

    const tampered = url.replace(/sig=([0-9a-f])/, (_, c: string) => `sig=${c === "0" ? "1" : "0"}`);
    expect((await anon.get(`${apiOrigin()}${tampered}`)).status()).toBe(403);
    await anon.dispose();

    // Someone else cannot get a link to it, nor mark it. Their answer is the notebook's
    // "source not found" (a 400 like every older notebook key), never a hint that it exists.
    const other = makeUser();
    const otherCtx = await newApiContext();
    await registerUser(otherCtx, other);
    const { accessToken: otherToken } = await loginUser(otherCtx, { email: other.email, password: other.password });
    const noLink = await fetchBookFileUrl(otherCtx, otherToken, source.id);
    expect(noLink.ok()).toBe(false);
    expect((await noLink.json()).errorKey).toBe("NOTEBOOK_SOURCE_NOT_FOUND");
    const refused = await createHighlightRaw(otherCtx, otherToken, source.id, {
      pageNumber: 1, rects: [{ x: 0.1, y: 0.1, w: 0.5, h: 0.02 }], quote: "A reliable system", color: "YELLOW",
    });
    expect(refused.ok()).toBe(false);
    expect((await refused.json()).errorKey).toBe("NOTEBOOK_SOURCE_NOT_FOUND");
    await otherCtx.dispose();
  });
});
