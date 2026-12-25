/** The mission a person types stays theirs, and names the project it is for. NEXUS: GoPMO 1.18.7.7.23. */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setOpenFolder } from "../../../services/open-folder";
import { EditableMission } from "../EditableMission";

const onSave = vi.fn();
const field = (mission: string, isEditing = true) => (
  <EditableMission mission={mission} isEditing={isEditing} onSave={onSave} onCancel={vi.fn()} onStartEdit={vi.fn()} isLocked={false} />
);
const input = () => screen.getByTestId("vision-mission-input");
const type = (text: string) => fireEvent.change(input(), { target: { value: text } });
const save = () => fireEvent.click(screen.getByTestId("vision-mission-save-btn"));

beforeEach(() => setOpenFolder("/work/a"));
afterEach(() => (setOpenFolder(undefined), onSave.mockReset()));

it("keeps the text and its project when another window opens a different one", () => {
  const { rerender } = render(field("Mission of a"));
  type("New words for a");
  setOpenFolder("/work/b");
  rerender(field("Mission of b"));
  expect(input()).toHaveValue("New words for a");
  save();
  expect(onSave).toHaveBeenCalledWith("New words for a", "/work/a");
});

it("shows the other mission when nothing was typed yet, and takes what is typed then for that project", () => {
  const { rerender } = render(field("Mission of a"));
  setOpenFolder("/work/b");
  rerender(field("Mission of b"));
  expect(input()).toHaveValue("Mission of b");
  type("New words for b");
  save();
  expect(onSave).toHaveBeenCalledWith("New words for b", "/work/b");
});

it("begins anew after a cancel", () => {
  const { rerender } = render(field("Mission of a"));
  type("Not wanted");
  rerender(field("Mission of a", false));
  rerender(field("Mission of a"));
  expect(input()).toHaveValue("Mission of a");
});
