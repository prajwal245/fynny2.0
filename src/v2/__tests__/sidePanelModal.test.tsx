import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SidePanel } from "../components/kit/Kit";

describe("SidePanel (the Decide screen)", () => {
  it("is announced as a modal, so the help prompt counts each opening and waits while it is open (DH-36)", () => {
    render(<SidePanel open onClose={() => {}} title="Decide">x</SidePanel>);
    const d = screen.getByRole("dialog", { name: "Decide" });
    expect(d.getAttribute("aria-modal")).toBe("true");
  });
});
