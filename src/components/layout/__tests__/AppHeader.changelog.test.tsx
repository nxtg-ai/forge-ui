import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AppHeader } from "../AppHeader";

const minimal = {
  showEngagementSelector: false,
  showPanelToggles: false,
  showConnectionStatus: false,
  showNavigation: false,
  showProjectSwitcher: false,
};

describe("AppHeader changelog button", () => {
  it("opens changelog when clicked", () => {
    const onChangelogClick = vi.fn();
    render(<AppHeader {...minimal} onChangelogClick={onChangelogClick} />);

    const button = screen.getByTestId("app-changelog-btn");
    expect(button).toHaveAccessibleName("What's new");
    fireEvent.click(button);
    expect(onChangelogClick).toHaveBeenCalledTimes(1);
  });

  it("is absent when no handler is given", () => {
    render(<AppHeader {...minimal} />);

    expect(screen.queryByTestId("app-changelog-btn")).not.toBeInTheDocument();
  });
});
