import type { APIRequestContext } from "@playwright/test";
import { test, expect } from "../fixtures/auth";
import { makeUser } from "../support/testData";
import {
  connectFakeGoogle,
  decideApproval,
  exportUserData,
  fetchPushOutbox,
  fetchPushStatus,
  fetchPushStatusUnsigned,
  forgetPushDevice,
  loginUser,
  putPushDeviceBody,
  queueSampleApprovals,
  registerPushDevice,
  registerUser,
  runPushReminder,
} from "../support/apiClient";

/**
 * Phone notifications for the assistant: a phone hands over its token, and the server tells it
 * when proposals have been waiting for a yes.
 *
 * Why this file exists: a notification is shown on a locked screen and travels through
 * somebody else's service, so what it says and who it reaches are the whole feature. The rules
 * worth pinning are that the words carry a count and nothing a proposal says, that a proposal
 * is announced once, that a phone which left an account hears nothing more about it, that a
 * token belongs to one account at a time and moves with the phone, and that the token never
 * comes back out of the server.
 *
 * API only. The phone is the only client with this switch and Playwright drives a browser, so
 * the screens are covered by the phone's own tests. The stack runs a stand-in for Firebase
 * (`push.fake=true`) that keeps what each token was sent, the reminder's timer is off and both
 * of its waits are zero, so a spec queues proposals, runs the reminder by hand and reads the
 * stand-in's outbox. Proposals come from a test-only route, since no model is there to queue
 * one. The note of the assistant's own check is held by the backend's tests: it needs a model.
 */

/** A word no other test uses: in a proposal's title, and in the token of this test's phone. */
const tag = () => `t${crypto.randomUUID().slice(0, 8)}`;

const phoneToken = (word: string) => `e2e-phone-${word}-${crypto.randomUUID()}`;

/** A second account, signed in. */
async function stranger(ctx: APIRequestContext): Promise<string> {
  const user = makeUser();
  await registerUser(ctx, user);
  return (await loginUser(ctx, user)).accessToken;
}

test.describe("phone notifications for the assistant", () => {
  test("the server says it can send", async ({ api }) => {
    expect(await fetchPushStatus(api.ctx, api.accessToken)).toEqual({ available: true });
  });

  test("a phone hears once that something waits, in words that give nothing away", async ({ api }) => {
    const word = tag();
    const token = phoneToken(word);
    expect((await registerPushDevice(api.ctx, api.accessToken, token)).status()).toBe(204);
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "ACT", gmail: "ACT" });
    const { pending } = await queueSampleApprovals(api.ctx, api.accessToken, word);
    expect(pending).toHaveLength(3);

    await runPushReminder(api.ctx, api.accessToken);

    const sent = await fetchPushOutbox(api.ctx, api.accessToken, token);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      title: "Beyou",
      body: "3 things from the assistant are waiting for your OK.",
      data: { kind: "APPROVALS_WAITING" },
      channel: "assistant",
    });
    // The event is "Dentist <tag>" and the email goes to ana@example.com. None of it travels.
    const everything = JSON.stringify(sent);
    expect(everything).not.toContain(word);
    expect(everything).not.toContain("Dentist");
    expect(everything).not.toContain("example.com");

    // The same three proposals are not announced again, however often the timer runs.
    await runPushReminder(api.ctx, api.accessToken);
    await runPushReminder(api.ctx, api.accessToken);
    expect(await fetchPushOutbox(api.ctx, api.accessToken, token)).toHaveLength(1);
  });

  test("a proposal already answered is not announced", async ({ api }) => {
    const word = tag();
    const token = phoneToken(word);
    await registerPushDevice(api.ctx, api.accessToken, token);
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "ACT", gmail: "ACT" });
    const { pending } = await queueSampleApprovals(api.ctx, api.accessToken, word);
    for (const row of pending) {
      expect((await decideApproval(api.ctx, api.accessToken, row.id, "reject")).ok()).toBe(true);
    }

    await runPushReminder(api.ctx, api.accessToken);

    expect(await fetchPushOutbox(api.ctx, api.accessToken, token)).toEqual([]);
  });

  test("a phone that switched off hears nothing", async ({ api }) => {
    const word = tag();
    const token = phoneToken(word);
    await registerPushDevice(api.ctx, api.accessToken, token);
    expect((await forgetPushDevice(api.ctx, api.accessToken, token)).status()).toBe(204);
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "ACT", gmail: "ACT" });
    await queueSampleApprovals(api.ctx, api.accessToken, word);

    await runPushReminder(api.ctx, api.accessToken);

    expect(await fetchPushOutbox(api.ctx, api.accessToken, token)).toEqual([]);
    // Forgetting twice, or a token the server never had, is not an error for a phone.
    expect((await forgetPushDevice(api.ctx, api.accessToken, token)).status()).toBe(204);
  });

  test("a token belongs to one account at a time and moves with the phone", async ({ api }) => {
    const word = tag();
    const token = phoneToken(word);
    await registerPushDevice(api.ctx, api.accessToken, token);
    await connectFakeGoogle(api.ctx, api.accessToken, { calendar: "ACT", gmail: "ACT" });

    // The same phone signs in as somebody else and turns its notifications on there.
    const other = await stranger(api.ctx);
    expect((await registerPushDevice(api.ctx, other, token)).status()).toBe(204);

    // What waits for the first account is no longer this phone's business.
    await queueSampleApprovals(api.ctx, api.accessToken, word);
    await runPushReminder(api.ctx, api.accessToken);
    expect(await fetchPushOutbox(api.ctx, api.accessToken, token)).toEqual([]);

    // And the first account cannot take the phone off the second one.
    expect((await forgetPushDevice(api.ctx, api.accessToken, token)).status()).toBe(204);
    await connectFakeGoogle(api.ctx, other, { calendar: "ACT", gmail: "ACT" });
    await queueSampleApprovals(api.ctx, other, tag());
    await runPushReminder(api.ctx, other);
    const sent = await fetchPushOutbox(api.ctx, other, token);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toBe("3 things from the assistant are waiting for your OK.");
  });

  test("a token that cannot be one is refused", async ({ api }) => {
    for (const bad of ["", "   ", "two words", "x".repeat(4097)]) {
      const response = await registerPushDevice(api.ctx, api.accessToken, bad);
      expect(response.status(), `token ${JSON.stringify(bad.slice(0, 12))}`).toBe(400);
    }
    const noPlatform = await putPushDeviceBody(api.ctx, api.accessToken, { token: phoneToken(tag()) });
    expect(noPlatform.status()).toBe(400);
  });

  test("the export lists the phone and never its token", async ({ api }) => {
    const token = phoneToken(tag());
    await registerPushDevice(api.ctx, api.accessToken, token);

    const exported = await exportUserData(api.ctx, api.accessToken);

    const phones = exported.pushDevices as { platform: string; registeredAt: string; lastSeenAt: string }[];
    expect(phones).toHaveLength(1);
    expect(phones[0].platform).toBe("ANDROID");
    expect(Date.parse(phones[0].registeredAt)).not.toBeNaN();
    expect(Date.parse(phones[0].lastSeenAt)).not.toBeNaN();
    expect(JSON.stringify(exported)).not.toContain(token);
  });

  test("nobody is told anything without signing in", async ({ api }) => {
    const unsigned = await putPushDeviceBody(api.ctx, null, { token: phoneToken(tag()), platform: "ANDROID" });
    expect([401, 403]).toContain(unsigned.status());
    expect([401, 403]).toContain((await fetchPushStatusUnsigned(api.ctx)).status());
  });
});
