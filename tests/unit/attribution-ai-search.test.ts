import { describe, expect, it } from "vitest";
import { classifyChannel } from "@/lib/attribution";

describe("AI search visits (plan task 8.1)", () => {
  it("ChatGPT's own utm_source, with no medium, is AI search", () => {
    expect(classifyChannel({ source: "chatgpt.com" })).toBe("ai-search");
  });
  it("referrals from the answer engines are AI search, and gemini.google.com is not ordinary search", () => {
    for (const host of ["chatgpt.com", "chat.openai.com", "www.perplexity.ai", "claude.ai", "gemini.google.com", "copilot.microsoft.com"]) {
      expect(classifyChannel({ referrerHost: host })).toBe("ai-search");
    }
    expect(classifyChannel({ referrerHost: "www.google.com" })).toBe("organic-search");
  });
  it("a paid campaign that happens to name one of them stays paid, and other channels are unchanged", () => {
    expect(classifyChannel({ source: "perplexity", medium: "cpc" })).not.toBe("ai-search");
    expect(classifyChannel({ medium: "email", source: "newsletter" })).toBe("email");
    expect(classifyChannel({ referrerHost: "www.linkedin.com" })).toBe("organic-social");
    expect(classifyChannel({})).toBe("direct");
  });
});
