/** The card copes with a project that recorded nothing. NEXUS: GoPMO 1.18.7.7.22. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConstitutionCard } from "../ConstitutionCard";
import { setOpenFolder } from "../../../services/open-folder";
import { apiFetch } from "../../../utils/api-fetch";

vi.mock("../../../utils/api-fetch", () => ({ apiFetch: vi.fn() }));
const SAMPLE = {
  directive: "Build and ship NXTG-Forge — AI-powered development governance",
  vision: ["Multi-agent orchestration via MCP", "Real-time governance dashboard", "Quality gates that guide, not block"],
  status: "EXECUTION" as const,
  confidence: 75,
};
const answer = (ok: boolean, body: object) => vi.mocked(apiFetch).mockResolvedValue({ ok, json: async () => body } as Response);
const save = (text: string) => {
  fireEvent.change(screen.getByTestId("constitution-directive-input"), { target: { value: text } });
  fireEvent.click(screen.getByTestId("constitution-directive-save"));
};
afterEach(() => vi.mocked(apiFetch).mockReset());

describe("ConstitutionCard", () => {
  it.each([["nothing", {}], ["what the orchestrator writes", { principles: [], constraints: [] }]])("shows no made-up value for %s, and offers to write a directive", async (_name, constitution) => {
    answer(true, { success: true });
    render(<ConstitutionCard constitution={constitution} />);
    expect(screen.getByText("No directive yet")).toBeInTheDocument();
    expect(screen.queryByText(/%|Strategic Vision|Confidence/)).toBeNull();
    save("Sell shoes");
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/governance/directive", expect.objectContaining({ method: "PUT", body: JSON.stringify({ directive: "Sell shoes" }) })));
  });

  // GoPMO 1.18.7.7.23
  it("names the project that was open when the person began to write", async () => {
    answer(true, { success: true });
    render(<ConstitutionCard constitution={{}} />);
    setOpenFolder("/work/a");
    fireEvent.change(screen.getByTestId("constitution-directive-input"), { target: { value: "Sell" } });
    // Another window opens b, and this one hears of it in the middle of the sentence.
    setOpenFolder("/work/b");
    save("Sell shoes");
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/governance/directive", expect.objectContaining({ body: JSON.stringify({ directive: "Sell shoes", forFolder: "/work/a" }) })));
    setOpenFolder(undefined);
  });

  it("says that the old sample is ours, and says when saving failed", async () => {
    answer(false, { error: "Too many requests" });
    render(<ConstitutionCard constitution={SAMPLE} />);
    expect(screen.getByTestId("constitution-sample-notice")).toHaveTextContent("not about your project");
    expect(screen.queryByText(/%|Confidence/)).toBeNull();
    save("Sell shoes");
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many requests");
  });

  it("shows a person's own values and asks for nothing", () => {
    render(<ConstitutionCard constitution={{ ...SAMPLE, directive: "Sell shoes", confidence: 0 }} />);
    expect(screen.getByText("Sell shoes")).toBeInTheDocument();
    expect(screen.getByText("0%")).toBeInTheDocument();
    expect(screen.queryByTestId("constitution-sample-notice")).toBeNull();
    expect(screen.queryByTestId("constitution-directive-input")).toBeNull();
  });
});
