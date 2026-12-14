import { useEffect, useState } from "react";
import { listSignupHelpers } from "@/lib/salesPublic.functions";
import { V } from "../ui";

export const HELPED_KEY = "fh_helped_by";
export const getHelpedBy = (): string | undefined => {
  try {
    return localStorage.getItem(HELPED_KEY) || undefined;
  } catch {
    return undefined;
  }
};

/** The last, optional question of the sign-up form. Hidden when there is nobody to choose from. */
export function HelpedByField() {
  const [helpers, setHelpers] = useState<{ handle: string; name: string }[]>([]);
  const [value, setValue] = useState(() => getHelpedBy() ?? "");
  useEffect(() => {
    let live = true;
    void listSignupHelpers().then((r) => live && setHelpers(r.helpers)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  if (!helpers.length) return null;
  const pick = (v: string) => {
    setValue(v);
    try {
      if (v) localStorage.setItem(HELPED_KEY, v);
      else localStorage.removeItem(HELPED_KEY);
    } catch {
      /* the answer is optional; losing it costs nothing */
    }
  };
  return (
    <label style={{ display: "block", fontSize: 12.5, color: V.body, marginTop: 4 }}>
      Did someone from FynHelp help you? <span style={{ color: V.muted }}>(optional)</span>
      <select className="v2-input" style={{ marginTop: 4 }} value={value} onChange={(e) => pick(e.target.value)} aria-label="Did someone from FynHelp help you? (optional)">
        <option value="">No one in particular</option>
        {helpers.map((h) => <option key={h.handle} value={h.handle}>{h.name}</option>)}
      </select>
    </label>
  );
}
