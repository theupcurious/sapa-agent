/**
 * Provider selection. The loop is provider-neutral; this picks who serves the model.
 *
 *   PROVIDER=anthropic   Claude via the Messages API (ANTHROPIC_API_KEY or `ant auth login`)
 *   PROVIDER=openrouter  Any OpenRouter model, e.g. DeepSeek (OPENROUTER_API_KEY)
 *
 * Unset: OpenRouter when OPENROUTER_API_KEY is set, otherwise Anthropic.
 */
import Anthropic from "@anthropic-ai/sdk";
import { anthropicCaller, type ModelCaller, type ModelConfig } from "./loop";
import { ModelApiError, openrouterCaller } from "./openrouter";

export type ProviderName = "anthropic" | "openrouter";

export function providerName(): ProviderName {
  const p = process.env.PROVIDER?.toLowerCase();
  if (p === "anthropic" || p === "openrouter") return p;
  return process.env.OPENROUTER_API_KEY ? "openrouter" : "anthropic";
}

const DEFAULT_MODEL: Record<ProviderName, string> = {
  anthropic: "claude-opus-5-5",
  openrouter: "deepseek/deepseek-v4.1-flash-1017",
};

export function modelConfig(): ModelConfig {
  const effort = process.env.EFFORT;
  return {
    model: process.env.MODEL || DEFAULT_MODEL[providerName()],
    effort: effort === "medium" || effort === "high" || effort === "xhigh" || effort === "max" ? effort : "low",
    ...(process.env.CHECK_MODEL ? { checkModel: process.env.CHECK_MODEL } : {}),
  };
}

export function judgeModel(): string {
  return process.env.JUDGE_MODEL || DEFAULT_MODEL[providerName()];
}

export function createCaller(): ModelCaller {
  return providerName() === "openrouter" ? openrouterCaller() : anthropicCaller();
}

/** A short, user-safe description of a model API failure. */
export function describeModelError(error: unknown): string {
  if (error instanceof ModelApiError) {
    if (error.status === 401 || error.status === 403) return "The server's OpenRouter credentials are missing or invalid.";
    if (error.status === 402) return "The OpenRouter account is out of credits.";
    if (error.status === 429) return "The model is busy right now. Please retry in a moment.";
    if (error.status === 400) return `Model request rejected: ${error.message}`;
    return `Model API error (${error.status ?? "stream"}): ${error.message}`;
  }
  if (error instanceof Anthropic.AuthenticationError) return "The server's Anthropic credentials are missing or invalid.";
  if (error instanceof Anthropic.RateLimitError) return "The model is busy right now. Please retry in a moment.";
  if (error instanceof Anthropic.BadRequestError) return `Model request rejected: ${error.message}`;
  if (error instanceof Anthropic.APIError) return `Model API error (${error.status ?? "network"}).`;
  if (error instanceof Anthropic.AnthropicError) return `Anthropic client error: ${error.message}`;
  return "Something went wrong. Please try again.";
}

export function isAuthError(error: unknown): boolean {
  return (error instanceof ModelApiError && (error.status === 401 || error.status === 403)) || error instanceof Anthropic.AuthenticationError;
}
