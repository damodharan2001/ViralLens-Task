import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { describeChatFailure, type ChatTarget } from "../src/lib/llm.js";

const openai: ChatTarget = { choice: "openai", client: {} as OpenAI, model: "gpt-4o-mini" };
const local: ChatTarget = { choice: "local", client: {} as OpenAI, model: "qwen2.5-8k" };
const err = (Cls: typeof OpenAI.APIError, status: number, body: object, msg: string) =>
  new (Cls as any)(status, body, msg, new Headers());

describe("describeChatFailure", () => {
  it("no credit: says to add credit or switch, not 'something went wrong'", () => {
    const e = err(OpenAI.RateLimitError, 429, { type: "insufficient_quota", code: "insufficient_quota" }, "429 You have no credits remaining.");
    const { message } = describeChatFailure(e, openai);
    expect(message).toMatch(/no credit/);
    expect(message).toMatch(/Local AI/);
  });

  it("rejected key: says to replace it", () => {
    const e = err(OpenAI.AuthenticationError, 401, {}, "Incorrect API key provided: sk-proj-abc***wxyz.");
    expect(describeChatFailure(e, openai).message).toMatch(/Replace it/);
  });

  it("never logs or shows the (partial) key OpenAI echoes back", () => {
    const e = err(OpenAI.AuthenticationError, 401, {}, "Incorrect API key provided: sk-proj-abc***wxyz.");
    const { message, log } = describeChatFailure(e, openai);
    expect(log).not.toContain("abc***wxyz");
    expect(message).not.toContain("sk-proj");
  });

  it("local timeout: says it was slow and what to do", () => {
    const e = new OpenAI.APIConnectionTimeoutError();
    const { message } = describeChatFailure(e, local);
    expect(message).toMatch(/took too long/);
    expect(message).toMatch(/OpenAI/);
  });

  it("local server down: says to check Ollama", () => {
    const e = new OpenAI.APIConnectionError({ message: "fetch failed" });
    expect(describeChatFailure(e, local).message).toMatch(/Ollama is running/);
  });

  it("other local model failures stay generic", () => {
    const e = err(OpenAI.InternalServerError, 500, {}, "boom");
    expect(describeChatFailure(e, local).message).toBe("Something went wrong while answering. Try again.");
  });
});
