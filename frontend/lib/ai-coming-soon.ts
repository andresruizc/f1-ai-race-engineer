/**
 * Public / free-tier deploys: set `NEXT_PUBLIC_AI_COMING_SOON=true` at build time.
 * AI surfaces stay visible but faded with a “Coming soon” overlay; LLM API calls stay off.
 */
export function readAiComingSoonFlag(): boolean {
  return process.env.NEXT_PUBLIC_AI_COMING_SOON === "true";
}
