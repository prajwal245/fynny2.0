/**
 * The one FAQ block. The answers are in the HTML even when a question is collapsed (<details>), and pages pass the same list to faqLd()
 * for their FAQPage data, so the visible text and the structured data cannot differ.
 */
export function Faq({ items }: { items: readonly (readonly [string, string])[] }) {
  return (
    <div className="fh-faq">
      {items.map(([q, a]) => (
        <details key={q}>
          <summary>{q}</summary>
          <p>{a}</p>
        </details>
      ))}
    </div>
  );
}
