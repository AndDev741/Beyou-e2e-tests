import { createHash, randomBytes } from "node:crypto";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { apiUrl } from "./apiClient";

/**
 * An outside agent, done by hand: the steps Claude or ChatGPT go through to reach a person's
 * Beyou over MCP. It knows one thing at the start, the MCP address, and learns the rest from the
 * server, so a spec that uses it also proves that the addresses the server gives out work.
 */

/** Where this "agent" listens. No program is there: the page's request to it is answered by Playwright. */
const CALLBACK = "http://127.0.0.1:41739/callback";

export interface Agent {
  name: string;
  clientId: string;
  verifier: string;
  state: string;
  /** The consent page with the request on it, as a path of the web app under test. */
  consentPath: string;
  endpoints: { token: string; issuer: string; resource: string };
}

export interface ToolAnswer {
  text: string;
  isError: boolean;
}

/** From the bare address to a consent page: the 401, the two documents, the registration. */
export async function introduceAgent(ctx: APIRequestContext, name: string): Promise<Agent> {
  const refused = await ctx.post(`${apiUrl()}/mcp`, { data: {} });
  expect(refused.status()).toBe(401);
  const metadata = /resource_metadata="([^"]+)"/.exec(refused.headers()["www-authenticate"] ?? "")?.[1];
  const resource = await (await ctx.get(metadata as string)).json();
  const issuer = resource.authorization_servers[0] as string;
  const server = await (await ctx.get(`${issuer}/.well-known/oauth-authorization-server`)).json();

  const registered = await ctx.post(server.registration_endpoint, {
    data: { client_name: name, redirect_uris: [CALLBACK] },
  });
  expect(registered.status()).toBe(201);
  const clientId = (await registered.json()).client_id as string;

  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(8).toString("hex");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state,
    resource: resource.resource,
  });
  // The path only: the stack under test may serve the web app on another port than FRONTEND_URL says.
  const consentPath = `${new URL(server.authorization_endpoint).pathname}?${query}`;
  return {
    name,
    clientId,
    verifier,
    state,
    consentPath,
    endpoints: { token: server.token_endpoint, issuer: server.issuer, resource: resource.resource },
  };
}

/** Presses a button on the consent page and answers what the agent receives at its own address. */
export async function answerConsent(page: Page, testId: string): Promise<URLSearchParams> {
  await page.route(`${CALLBACK}**`, (route) => route.fulfill({ contentType: "text/plain", body: "back at the agent" }));
  await page.getByTestId(testId).click();
  await page.waitForURL(`${CALLBACK}**`);
  return new URL(page.url()).searchParams;
}

/** Trades the code for an access token. */
export async function tradeCode(ctx: APIRequestContext, agent: Agent, answer: URLSearchParams): Promise<string> {
  expect(answer.get("state")).toBe(agent.state);
  expect(answer.get("iss")).toBe(agent.endpoints.issuer);
  const response = await ctx.post(agent.endpoints.token, {
    form: {
      grant_type: "authorization_code",
      client_id: agent.clientId,
      code: answer.get("code") as string,
      redirect_uri: CALLBACK,
      code_verifier: agent.verifier,
      resource: agent.endpoints.resource,
    },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).access_token as string;
}

/** One MCP message. Answers the raw response, for the specs that expect a refusal. */
export function sendToMcp(ctx: APIRequestContext, token: string, method: string, params: object = {}) {
  return ctx.post(`${apiUrl()}/mcp`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method, params },
  });
}

export async function listTools(ctx: APIRequestContext, token: string): Promise<string[]> {
  const response = await sendToMcp(ctx, token, "tools/list");
  expect(response.ok()).toBe(true);
  return (await response.json()).result.tools.map((tool: { name: string }) => tool.name);
}

export async function callTool(
  ctx: APIRequestContext,
  token: string,
  name: string,
  args: object = {},
): Promise<ToolAnswer> {
  const response = await sendToMcp(ctx, token, "tools/call", { name, arguments: args });
  expect(response.ok()).toBe(true);
  const { result } = await response.json();
  return { text: result.content[0].text, isError: result.isError };
}
