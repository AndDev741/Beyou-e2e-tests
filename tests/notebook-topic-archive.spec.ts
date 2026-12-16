import { test, expect } from "../fixtures/auth";
import type { APIRequestContext } from "@playwright/test";
import {
  addNotebookNode,
  archiveStudyCycle,
  createNotebookCard,
  createNotebookTopic,
  createStudyCycle,
  createStudyCycleRaw,
  dueCardIds,
  everyDay,
  fetchDueCardsRaw,
  fetchNotebookHome,
  fetchNotebookPage,
  linkNotebookNode,
  loginUser,
  newApiContext,
  registerUser,
  setTopicArchived,
  type StudyCycleConfig,
} from "../support/apiClient";
import { makeUser } from "../support/testData";

type Api = { ctx: APIRequestContext; accessToken: string };

/**
 * Reviewing one topic's cards, and archiving a topic.
 *
 * A topic's queue holds the cards of the pages whose home is that topic. A page another topic
 * shows on its board stays in its own topic's queue, so "review just this one" never touches a
 * card that belongs to another topic. An archived topic leaves the home, its counts and the
 * general review, keeps its cards for a review from inside it, and comes back whole. A topic an
 * active study cycle plans cannot be archived, and an archived one cannot join a cycle.
 */

/** Two topics with one card each, and B's page shown on A's board. */
async function twoTopics(api: Api) {
  const law = await createNotebookTopic(api.ctx, api.accessToken, "Law");
  const computing = await createNotebookTopic(api.ctx, api.accessToken, "Computing");
  const contracts = await addNotebookNode(api.ctx, api.accessToken, law.id, "Contracts");
  const networks = await addNotebookNode(api.ctx, api.accessToken, computing.id, "Networks");
  const linked = await linkNotebookNode(api.ctx, api.accessToken, law.id, networks.pageId!);
  expect(linked.ok(), await linked.text()).toBe(true);
  const lawCard = await createNotebookCard(api.ctx, api.accessToken, contracts.pageId!, "Offer + acceptance?", "A contract");
  const computingCard = await createNotebookCard(api.ctx, api.accessToken, networks.pageId!, "Layer of IP?", "Network");
  return { law, computing, lawCard, computingCard };
}

const config = (topics: string[]): StudyCycleConfig => ({
  name: "Exam prep",
  defaultMode: "TIME",
  maxBlockMinutes: 90,
  days: everyDay(120),
  topics: topics.map((topicId) => ({ topicId, importance: 3, mastery: 3, minutesOverride: null })),
});

async function stranger(): Promise<Api> {
  const user = makeUser();
  const ctx = await newApiContext();
  await registerUser(ctx, user);
  const { accessToken } = await loginUser(ctx, { email: user.email, password: user.password });
  return { ctx, accessToken };
}

test.describe("one topic's review (API)", () => {
  test("a topic's queue holds its own cards, and a page it links from another topic stays in that topic's", async ({ api }) => {
    const { law, computing, lawCard, computingCard } = await twoTopics(api);

    expect(await dueCardIds(api.ctx, api.accessToken, { topicId: law.id })).toEqual([lawCard.id]);
    expect(await dueCardIds(api.ctx, api.accessToken, { topicId: computing.id })).toEqual([computingCard.id]);
    // The page scope still follows the board, linked page included, as before.
    expect(new Set(await dueCardIds(api.ctx, api.accessToken, { scopePageId: law.id }))).toEqual(new Set([lawCard.id, computingCard.id]));
    expect(new Set(await dueCardIds(api.ctx, api.accessToken))).toEqual(new Set([lawCard.id, computingCard.id]));
  });

  test("a topic queue takes a topic, one scope at a time, and only the owner's", async ({ api }) => {
    const { law } = await twoTopics(api);
    const both = await fetchDueCardsRaw(api.ctx, api.accessToken, { topicId: law.id, scopePageId: law.id });
    expect(both.status()).toBe(400);
    expect((await both.json()).errorKey).toBe("INVALID_REQUEST");

    const other = await stranger();
    const notOwned = await fetchDueCardsRaw(other.ctx, other.accessToken, { topicId: law.id });
    expect(notOwned.status()).toBe(400);
    expect((await notOwned.json()).errorKey).toBe("NOTEBOOK_PAGE_NOT_OWNED");
    await other.ctx.dispose();
  });
});

test.describe("archiving a topic (API)", () => {
  test("an archived topic leaves the home and the general review, keeps its own queue, and comes back whole", async ({ api }) => {
    const { law, computing, lawCard, computingCard } = await twoTopics(api);

    const archived = await setTopicArchived(api.ctx, api.accessToken, law.id, true);
    expect(archived.status()).toBe(204);
    // A state to be in: asking again changes nothing and is not an error.
    expect((await setTopicArchived(api.ctx, api.accessToken, law.id, true)).status()).toBe(204);

    const home = await fetchNotebookHome(api.ctx, api.accessToken);
    expect(home.topics.map((t) => t.id)).toEqual([computing.id]);
    expect(home.archived.map((t) => [t.id, t.cardsDue])).toEqual([[law.id, 1]]);
    expect(home.review.byTopic.map((t) => t.topicId)).toEqual([computing.id]);
    expect(home.review.due).toBe(1);
    expect(await dueCardIds(api.ctx, api.accessToken)).toEqual([computingCard.id]);
    expect(await dueCardIds(api.ctx, api.accessToken, { topicId: law.id })).toEqual([lawCard.id]);
    const page = await (await fetchNotebookPage(api.ctx, api.accessToken, law.id)).json();
    expect(page.topicArchivedAt).toBeTruthy();

    expect((await setTopicArchived(api.ctx, api.accessToken, law.id, false)).status()).toBe(204);

    const back = await fetchNotebookHome(api.ctx, api.accessToken);
    expect(new Set(back.topics.map((t) => t.id))).toEqual(new Set([law.id, computing.id]));
    expect(back.archived).toEqual([]);
    expect(back.review.due).toBe(2);
    expect(new Set(await dueCardIds(api.ctx, api.accessToken))).toEqual(new Set([lawCard.id, computingCard.id]));
    expect((await (await fetchNotebookPage(api.ctx, api.accessToken, law.id)).json()).topicArchivedAt).toBeNull();
  });

  test("only a topic is archived, and only by its owner", async ({ api }) => {
    const law = await createNotebookTopic(api.ctx, api.accessToken, "Law");
    const node = await addNotebookNode(api.ctx, api.accessToken, law.id, "Contracts");

    const page = await setTopicArchived(api.ctx, api.accessToken, node.pageId!, true);
    expect(page.status()).toBe(400);
    expect((await page.json()).errorKey).toBe("NOTEBOOK_TOPIC_REQUIRED");

    const other = await stranger();
    const notOwned = await setTopicArchived(other.ctx, other.accessToken, law.id, true);
    expect(notOwned.status()).toBe(400);
    expect((await notOwned.json()).errorKey).toBe("NOTEBOOK_PAGE_NOT_OWNED");
    await other.ctx.dispose();
    expect((await fetchNotebookHome(api.ctx, api.accessToken)).archived).toEqual([]);
  });

  test("a topic an active study cycle plans is not archived, and an archived one joins no cycle", async ({ api }) => {
    const law = await createNotebookTopic(api.ctx, api.accessToken, "Law");
    const cycle = await createStudyCycle(api.ctx, api.accessToken, config([law.id]));

    const refused = await setTopicArchived(api.ctx, api.accessToken, law.id, true);
    expect(refused.status()).toBe(409);
    const body = await refused.json();
    expect(body.errorKey).toBe("NOTEBOOK_TOPIC_IN_CYCLE");
    expect(body.details).toMatchObject({ cycleId: cycle.id, cycleName: "Exam prep" });

    expect((await archiveStudyCycle(api.ctx, api.accessToken, cycle.id)).ok()).toBe(true);
    expect((await setTopicArchived(api.ctx, api.accessToken, law.id, true)).status()).toBe(204);

    const joining = await createStudyCycleRaw(api.ctx, api.accessToken, config([law.id]));
    expect(joining.status()).toBe(409);
    expect(await joining.json()).toMatchObject({ errorKey: "NOTEBOOK_TOPIC_ARCHIVED", details: { topicId: law.id } });
  });
});

test.describe("one topic's review and archiving (UI)", () => {
  test("the home opens a review of one topic, and a topic goes to the archived list and back", async ({ authedPage: page, api }) => {
    const { law } = await twoTopics(api);

    await page.goto("/notebook");
    const links = page.getByTestId("notebook-review-topic-link");
    await expect(links).toHaveCount(2);
    await page.getByRole("link", { name: "Review only Law, 1 due" }).click();

    await expect(page).toHaveURL(new RegExp(`/notebook/review\\?topic=${law.id}$`));
    await expect(page.getByTestId("notebook-review-topic")).toHaveText("Only Law");
    await expect(page.getByText("Offer + acceptance?")).toBeVisible();
    await expect(page.getByText("1 / 1")).toBeVisible();

    await page.goto(`/notebook/${law.id}`);
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByTestId("topic-archive").click();
    await expect(page.getByTestId("topic-archived-banner")).toBeVisible();

    await page.goto("/notebook");
    await expect(page.getByTestId("topic-card")).toHaveCount(1);
    await expect(page.getByTestId("notebook-review-topics")).toHaveCount(0);
    const archived = page.getByTestId("notebook-archived");
    await archived.getByText("Archived").click();
    await expect(archived.getByTestId("archived-topic")).toContainText("Law");
    await archived.getByTestId("archived-topic-restore").click();

    await expect(page.getByTestId("topic-card")).toHaveCount(2);
    await expect(page.getByTestId("notebook-archived")).toHaveCount(0);
  });
});
