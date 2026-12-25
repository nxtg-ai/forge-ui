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
    expect(screen.queryByText(/%|Strategic Vision/)).toBeNull();
    expect(screen.getByText("Confidence: not measured")).toBeInTheDocument();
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
    expect(screen.queryByText(/%/)).toBeNull();
    expect(screen.getByText("Confidence: not measured")).toBeInTheDocument();
    save("Sell shoes");
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many requests");
  });

  // GoPMO 1.18.7.7.23: up to v3.5.23 our own setup wrote 100 into every new project.
  it.each([
    ["the 100 of our setup", { confidence: 100, updatedBy: "/frg-init wizard" }, null],
    ["another number after our setup", { confidence: 60, updatedBy: "/frg-init wizard" }, "60%"],
    ["a person's 100", { confidence: 100, updatedBy: "Ana" }, "100%"],
    ["a number out of range", { confidence: 250 }, null],
    ["the sample's 75 beside a new directive", { ...SAMPLE, directive: "Sell" }, null],
    ["no number", { confidence: "high" }, null],
  ])("shows a confidence only when a person wrote it: %s", (_name, constitution, shown) => {
    render(<ConstitutionCard constitution={{ directive: "Sell", ...constitution } as never} />);
    if (shown) {
      expect(screen.getByText(shown)).toBeInTheDocument();
      expect(screen.getByText("Confidence, as written in governance.json")).toBeInTheDocument();
    } else {
      expect(screen.getByText("Confidence: not measured")).toBeInTheDocument();
      expect(screen.queryByText(/%/)).toBeNull();
    }
  });

  // GoPMO 1.18.7.7.23: a panel is taken away when it closes, and when the window gets narrow.
  it("keeps an unsaved directive for its own project until it is saved", async () => {
    const field = () => screen.getByTestId("constitution-directive-input");
    setOpenFolder("/work/a");
    const first = render(<ConstitutionCard constitution={{}} />);
    fireEvent.change(field(), { target: { value: "Sell" } });
    first.unmount();
    setOpenFolder("/work/b");
    const other = render(<ConstitutionCard constitution={{}} />);
    expect(field()).toHaveValue("");
    other.unmount();
    setOpenFolder("/work/a");
    const again = render(<ConstitutionCard constitution={{}} />);
    expect(field()).toHaveValue("Sell");
    answer(true, { success: true });
    save("Sell shoes");
    await waitFor(() => expect(apiFetch).toHaveBeenCalledWith("/api/governance/directive", expect.objectContaining({ body: JSON.stringify({ directive: "Sell shoes", forFolder: "/work/a" }) })));
    await waitFor(() => expect(screen.getByTestId("constitution-directive-save")).toBeEnabled());
    again.unmount();
    render(<ConstitutionCard constitution={{}} />);
    expect(field()).toHaveValue("");
    setOpenFolder(undefined);
  });

  it("shows a person's own values and asks for nothing", () => {
    render(<ConstitutionCard constitution={{ ...SAMPLE, directive: "Sell shoes", confidence: 0 }} />);
    expect(screen.getByText("Sell shoes")).toBeInTheDocument();
    expect(screen.getByText("0%")).toBeInTheDocument();
    expect(screen.queryByTestId("constitution-sample-notice")).toBeNull();
    expect(screen.queryByTestId("constitution-directive-input")).toBeNull();
  });
});
