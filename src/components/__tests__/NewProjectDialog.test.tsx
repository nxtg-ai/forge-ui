/** NEXUS: GoPMO 1.18.7.7.23. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CreatedProject } from "../../hooks/useProjects";
import { NewProjectDialog } from "../NewProjectDialog";

const CREATED = { project: { id: "b", displayName: "Shop" }, needsVision: true } as CreatedProject;

const show = (over: Partial<React.ComponentProps<typeof NewProjectDialog>> = {}) => {
  const props = { openFolder: "/work/a", openFolderListed: false, onCreate: vi.fn().mockResolvedValue(CREATED), onDone: vi.fn(), onClose: vi.fn(), ...over };
  render(<NewProjectDialog {...props} />);
  return props;
};
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const submit = () => fireEvent.click(screen.getByTestId("new-project-submit"));

describe("NewProjectDialog", () => {
  it("takes the name from the folder until the person types one", () => {
    show();
    type("new-project-path", "/work/my-shop");
    expect(screen.getByTestId("new-project-name")).toHaveValue("my-shop");
    type("new-project-name", "Shop");
    type("new-project-path", "/work/other");
    expect(screen.getByTestId("new-project-name")).toHaveValue("Shop");
  });

  it("adds the project and the open folder, and hands on what came of it", async () => {
    const { onCreate, onDone } = show();
    expect(screen.getByTestId("new-project-keep")).toHaveTextContent("/work/a");
    type("new-project-path", " /work/my-shop ");
    submit();
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(CREATED));
    expect(onCreate).toHaveBeenCalledWith({ name: "my-shop", path: "/work/my-shop", keepOpenFolder: true });
  });

  it("leaves the open folder out when the box is cleared, or when it is in the list already", async () => {
    const { onCreate } = show();
    fireEvent.click(screen.getByRole("checkbox"));
    type("new-project-path", "/work/b");
    submit();
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ keepOpenFolder: false })));
  });

  it("has no question about the open folder when that is in the list", () => {
    show({ openFolderListed: true });
    expect(screen.queryByTestId("new-project-keep")).not.toBeInTheDocument();
  });

  it("shows the reason of a refusal and keeps what was typed", async () => {
    const { onDone } = show({ onCreate: vi.fn().mockRejectedValue(new Error("This is not a folder: /work/b")) });
    type("new-project-path", "/work/b");
    submit();
    expect(await screen.findByRole("alert")).toHaveTextContent("This is not a folder: /work/b");
    expect(screen.getByTestId("new-project-path")).toHaveValue("/work/b");
    expect(screen.getByTestId("new-project-submit")).toBeEnabled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it("goes on only after the person has read a warning", async () => {
    const created = { ...CREATED, warning: "/work/a is not in the list: reason" };
    const { onDone, onClose } = show({ onCreate: vi.fn().mockResolvedValue(created) });
    type("new-project-path", "/work/b");
    submit();
    expect(await screen.findByTestId("new-project-warning")).toHaveTextContent("Shop is added and open.");
    expect(screen.getByTestId("new-project-warning")).toHaveTextContent("/work/a is not in the list: reason");
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Continue"));
    expect(onDone).toHaveBeenCalledWith(created);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes with Cancel and with Escape, and adds nothing", () => {
    const { onCreate, onClose } = show();
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onCreate).not.toHaveBeenCalled();
  });
});
