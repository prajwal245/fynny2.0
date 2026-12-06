/** Who read the lines of a statement. The AI reads; code proves; a person approves. This says which of the first two did the reading. */
import { V } from "../ui";

const TEXT = {
  rules: "Read by rules. Checked against the bank's own figures.",
  rules_remembered: "Read by rules, using a layout remembered from an earlier statement that passed its checks. Checked against the bank's own figures.",
  ai: "Read by AI, then checked by code against the bank's own figures. Its layout is remembered once the checks pass.",
} as const;

export function ReadByNote({ readBy }: { readBy?: "rules" | "rules_remembered" | "ai" }) {
  if (!readBy) return null;
  return <p data-testid="read-by" data-read-by={readBy} style={{ margin: "6px 0 0", fontSize: 12, color: V.muted, lineHeight: 1.45 }}>{TEXT[readBy]}</p>;
}
