/**
 * Size limits on the client-supplied transcript. It is re-sent to the model on every tool round,
 * so it drives the cost of a request. Saved eval conversations run to a few thousand characters
 * per turn, so a normal conversation of 20 turns fits.
 */
export const MAX_BODY_CHARS = 150_000;
export const MAX_HISTORY_MESSAGES = 120;

/**
 * Customer messages in the transcript. The session token can be dropped to reset its turn count,
 * so the turn cap also counts these. Tool results are user-role messages but not customer turns.
 */
export function customerTurns(history: { role: string; content?: unknown }[]): number {
  return history.reduce((n, m) => {
    if (m.role !== "user") return n;
    if (typeof m.content === "string") return n + 1;
    if (!Array.isArray(m.content)) return n;
    return n + m.content.filter((b) => (b as { type?: unknown } | null)?.type === "text").length;
  }, 0);
}
