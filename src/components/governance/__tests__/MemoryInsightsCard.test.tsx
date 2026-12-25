// NEXUS: GoPMO 1.18.7.7.23. The card shows the first notes of a file and says how many it leaves out.
import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const mockApiFetch = vi.hoisted(() => vi.fn());
vi.mock("../../../utils/api-fetch", () => ({ apiFetch: mockApiFetch }));
vi.mock("../../../services/ws-manager", () => ({ wsManager: { subscribe: () => () => {} } }));

import { MemoryInsightsCard } from "../MemoryInsightsCard";

const section = (title: string, more: number) => ({ title, items: [`${title} note`], type: "rule", more });
const show = (sections: object[], moreSections: number) => {
  mockApiFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, data: { hasMemory: true, sections, moreSections, totalRules: 9, totalDecisions: 0, lastModified: null } }),
  });
  render(<MemoryInsightsCard />);
};

it("says what it leaves out", async () => {
  show([section("Bread", 3), section("Shoes", 0)], 2);
  expect(await screen.findByText("and 3 more")).toBeInTheDocument();
  expect(screen.getAllByText(/^and \d+ more$/)).toHaveLength(1);
  expect(screen.getByText("2 more sections in the file")).toBeInTheDocument();
});

it("says nothing of it when all is there", async () => {
  show([section("Bread", 0)], 0);
  expect(await screen.findByText("Bread note")).toBeInTheDocument();
  expect(screen.queryByText(/more/)).not.toBeInTheDocument();
});
