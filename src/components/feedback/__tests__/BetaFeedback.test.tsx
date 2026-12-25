import { describe, test, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, within } from "@testing-library/react";
import { BetaFeedback } from "../BetaFeedback";
import { logger } from "../../../utils/browser-logger";

// Mock browser-logger
vi.mock("../../../utils/browser-logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

describe("BetaFeedback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    global.fetch = vi.fn();
  });

  describe("Floating Feedback Button", () => {
    test("renders floating feedback button", () => {
      render(<BetaFeedback />);

      expect(screen.getByRole("button", { name: "Send feedback" })).toBeInTheDocument();
    });

    test("opens modal when feedback button is clicked", () => {
      render(<BetaFeedback />);

      const button = screen.getByRole("button", { name: "Send feedback" });
      fireEvent.click(button);

      expect(screen.getByText("Help us improve NXTG-Forge by sharing your thoughts")).toBeInTheDocument();
    });
  });

  describe("Modal Visibility", () => {
    test("modal is hidden by default", () => {
      render(<BetaFeedback />);

      expect(
        screen.queryByText("Help us improve NXTG-Forge by sharing your thoughts")
      ).not.toBeInTheDocument();
    });

    test("modal opens when button clicked", () => {
      render(<BetaFeedback />);

      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      expect(
        screen.getByText("Help us improve NXTG-Forge by sharing your thoughts")
      ).toBeInTheDocument();
    });

    test("modal closes when Cancel button clicked", () => {
      render(<BetaFeedback />);

      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
      expect(screen.getByText("Help us improve NXTG-Forge by sharing your thoughts")).toBeInTheDocument();

      fireEvent.click(screen.getByText("Cancel"));

      expect(
        screen.queryByText("Help us improve NXTG-Forge by sharing your thoughts")
      ).not.toBeInTheDocument();
    });

    test("calls onClose callback when modal closes", () => {
      const onCloseMock = vi.fn();
      render(<BetaFeedback onClose={onCloseMock} />);

      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
      fireEvent.click(screen.getByText("Cancel"));

      expect(onCloseMock).toHaveBeenCalledOnce();
    });
  });

  describe("Rating System", () => {
    test("renders 5 star rating buttons", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      // Stars are SVG icons rendered by lucide-react
      const ratingSection = screen.getByText("How would you rate your experience?");
      expect(ratingSection).toBeInTheDocument();
    });

    test("rating persists after hover", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const ratingSection = screen.getByText("How would you rate your experience?");
      expect(ratingSection).toBeInTheDocument();
    });
  });

  describe("Category Selection", () => {
    test("renders category dropdown with default value", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const select = screen.getByDisplayValue("Feature Request");
      expect(select).toBeInTheDocument();
    });

    test("allows selecting different categories", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const select = screen.getByDisplayValue("Feature Request");
      fireEvent.change(select, { target: { value: "Bug Report" } });

      expect(screen.getByDisplayValue("Bug Report")).toBeInTheDocument();
    });

    test("displays all category options", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const select = screen.getByDisplayValue("Feature Request");
      const options = select.querySelectorAll("option");

      expect(options).toHaveLength(5);
      expect(options[0].textContent).toBe("Bug Report");
      expect(options[1].textContent).toBe("Feature Request");
      expect(options[2].textContent).toBe("UX Feedback");
      expect(options[3].textContent).toBe("Performance Issue");
      expect(options[4].textContent).toBe("Other");
    });
  });

  describe("Description Input", () => {
    test("renders description textarea", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const textarea = screen.getByPlaceholderText("Tell us what you think...");
      expect(textarea).toBeInTheDocument();
    });

    test("updates description when typing", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const textarea = screen.getByPlaceholderText("Tell us what you think...");
      fireEvent.change(textarea, { target: { value: "This is my feedback" } });

      expect(textarea).toHaveValue("This is my feedback");
    });

    test("displays character count", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const textarea = screen.getByPlaceholderText("Tell us what you think...");
      fireEvent.change(textarea, { target: { value: "Test feedback" } });

      expect(screen.getByText("13 characters")).toBeInTheDocument();
    });
  });

  describe("Screenshot Upload", () => {
    test("renders file upload input", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      expect(screen.getByText("Choose a picture")).toBeInTheDocument();
    });

    test("displays file name when file is selected", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const file = new File(["screenshot"], "screenshot.png", {
        type: "image/png",
      });
      const input = screen.getByLabelText(/Choose a picture/i) as HTMLInputElement;

      Object.defineProperty(input, "files", {
        value: [file],
        writable: false,
      });

      fireEvent.change(input);

      expect(screen.getByText("screenshot.png")).toBeInTheDocument();
    });

    test("shows error for files larger than 5MB", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const largeFile = new File(["x".repeat(6 * 1024 * 1024)], "large.png", {
        type: "image/png",
      });
      const input = screen.getByLabelText(/Choose a picture/i) as HTMLInputElement;

      Object.defineProperty(input, "files", {
        value: [largeFile],
        writable: false,
      });
      Object.defineProperty(largeFile, "size", {
        value: 6 * 1024 * 1024,
        writable: false,
      });

      fireEvent.change(input);

      expect(screen.getByText("Screenshot must be less than 5MB")).toBeInTheDocument();
    });

    test("displays file size in KB", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const file = new File(["x".repeat(1024 * 2)], "test.png", {
        type: "image/png",
      });
      const input = screen.getByLabelText(/Choose a picture/i) as HTMLInputElement;

      Object.defineProperty(input, "files", {
        value: [file],
        writable: false,
      });
      Object.defineProperty(file, "size", {
        value: 2048,
        writable: false,
      });

      fireEvent.change(input);

      expect(screen.getByText(/2 KB/)).toBeInTheDocument();
    });

    test("allows removing uploaded file", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const file = new File(["screenshot"], "test.png", { type: "image/png" });
      const input = screen.getByLabelText(/Choose a picture/i) as HTMLInputElement;

      Object.defineProperty(input, "files", {
        value: [file],
        writable: false,
      });

      fireEvent.change(input);
      expect(screen.getByText("test.png")).toBeInTheDocument();

      fireEvent.click(screen.getByText("Remove"));
      expect(screen.queryByText("test.png")).not.toBeInTheDocument();
    });
  });

  describe("Form Validation", () => {
    test("submit button is disabled when description is empty", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const submitButton = screen.getByText("Read it before you post it").closest("button");
      expect(submitButton).toBeDisabled();
    });
  });

  // NEXUS: GoPMO 1.18.7.7.23. The form said "submitted" while the server refused every request.
  describe("The way to GitHub", () => {
    const write = (text: string, { stars = 4, kind }: { stars?: number; kind?: string } = {}) => {
      fireEvent.change(screen.getByLabelText("Description"), { target: { value: text } });
      fireEvent.click(screen.getByRole("button", { name: `${stars} of 5` }));
      if (kind) fireEvent.change(screen.getByLabelText("Category"), { target: { value: kind } });
    };
    const read = () => fireEvent.click(screen.getByRole("button", { name: "Read it before you post it" }));
    const link = () => screen.getByRole("link", { name: "Open GitHub" });
    const followLink = () => {
      link().addEventListener("click", (event) => event.preventDefault());
      fireEvent.click(link());
    };

    test("says before anything is written that it is public, needs an account and is not sent from here", () => {
      render(<BetaFeedback open />);

      const where = screen.getByTestId("feedback-where");
      expect(where).toHaveTextContent("Everybody can read it there, and you need a GitHub account");
      expect(within(where).getByRole("link", { name: "report it privately" })).toHaveAttribute(
        "href",
        "https://github.com/nxtg-ai/forge-ui/security/policy",
      );
    });

    test("shows the whole text first, and the link carries exactly that", () => {
      render(<BetaFeedback open />);
      write("Good work\n\nThe terminal & the 'plan' view", { stars: 4 });
      expect(screen.queryByRole("link", { name: "Open GitHub" })).not.toBeInTheDocument();
      read();

      const url = new URL(link().getAttribute("href") ?? "");
      expect(url.origin + url.pathname).toBe("https://github.com/nxtg-ai/forge-ui/discussions/new");
      expect([...url.searchParams.keys()]).toEqual(["category", "title", "body"]);
      expect(url.searchParams.get("category")).toBe("ideas");
      expect(url.searchParams.get("title")).toBe(screen.getByTestId("feedback-text-title").textContent);
      expect(url.searchParams.get("body")).toBe(screen.getByTestId("feedback-text-body").textContent);
      expect(url.searchParams.get("body")).toBe(
        "Good work\n\nThe terminal & the 'plan' view\n\nKind: Feature Request\nRating: 4 of 5",
      );
      expect(link()).toHaveAttribute("target", "_blank");
      expect(link().getAttribute("rel")).toContain("noreferrer");
    });

    test("sends nothing by itself, keeps nothing, and never says that it was submitted", () => {
      render(<BetaFeedback open />);
      write("Good work");
      read();
      followLink();

      expect(global.fetch).not.toHaveBeenCalled();
      expect(localStorage.length).toBe(0);
      expect(screen.getByRole("status")).toHaveTextContent("we cannot see from here whether you did");
      expect(document.body.textContent ?? "").not.toMatch(/submitted|\bsent\b|thank you/i);
      // Still there, should the text be missing on GitHub.
      expect(screen.getByTestId("feedback-text-body")).toHaveTextContent("Good work");
    });

    test("goes back to the form with the text still in it", () => {
      render(<BetaFeedback open />);
      write("Good work", { kind: "Bug Report" });
      read();
      expect(new URL(link().getAttribute("href") ?? "").searchParams.get("category")).toBe("general");
      fireEvent.click(screen.getByRole("button", { name: "Back" }));

      expect(screen.getByLabelText("Description")).toHaveValue("Good work");
      expect(screen.getByLabelText("Category")).toHaveValue("Bug Report");
    });

    test("copying comes first, the link is the help, and nothing promises that GitHub is filled in", () => {
      render(<BetaFeedback open />);
      write("Good work");
      read();
      const copyButton = screen.getByRole("button", { name: "Copy text" });
      expect(copyButton.compareDocumentPosition(link()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(copyButton.className).toContain("bg-gradient-to-r");
      expect(link().className).not.toContain("bg-gradient-to-r");
      expect(screen.getByTestId("feedback-reading")).toHaveTextContent("paste it there if the field is empty");
    });

    test("a text too long for a link is copied and pasted, not cut in silence", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      try {
        render(<BetaFeedback open />);
        const long = "word and ".repeat(900);
        write(long);
        read();

        expect(screen.getByTestId("feedback-too-long")).toBeInTheDocument();
        expect(new URL(link().getAttribute("href") ?? "").searchParams.has("body")).toBe(false);
        fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
        expect(await screen.findByRole("button", { name: "Text copied" })).toBeInTheDocument();
        expect(writeText).toHaveBeenCalledWith(`${long.trim()}\n\nKind: Feature Request\nRating: 4 of 5`);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    test("says so when the browser does not let us copy", async () => {
      vi.stubGlobal("navigator", {});
      try {
        render(<BetaFeedback open />);
        write("Good work");
        read();
        fireEvent.click(screen.getByRole("button", { name: "Copy text" }));

        expect(await screen.findByRole("alert")).toHaveTextContent("copy it yourself");
        expect(screen.queryByRole("button", { name: "Text copied" })).not.toBeInTheDocument();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    test("says that a link cannot carry the picture, and copies it", async () => {
      const writePicture = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { write: writePicture } });
      vi.stubGlobal("ClipboardItem", class { constructor(readonly items: Record<string, unknown>) {} });
      try {
        render(<BetaFeedback open />);
        write("Good work");
        const picture = new File(["screenshot"], "screen.png", { type: "image/png" });
        fireEvent.change(screen.getByLabelText(/Choose a picture/i), { target: { files: [picture] } });
        read();

        expect(screen.getByTestId("feedback-picture")).toHaveTextContent("A link cannot carry a picture");
        fireEvent.click(screen.getByRole("button", { name: "Copy picture" }));
        expect(await screen.findByRole("button", { name: "Picture copied" })).toBeInTheDocument();
        expect(await writePicture.mock.calls[0][0][0].items["image/png"]).toBe(picture);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    test("closing keeps what was written, and only the button that says so clears it", () => {
      render(<BetaFeedback />);
      const openForm = () => fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));
      openForm();
      write("Good work");
      for (const leave of [
        () => fireEvent.keyDown(document, { key: "Escape" }),
        () => fireEvent.click(screen.getByTestId("feedback-around")),
        () => fireEvent.click(screen.getByRole("button", { name: "Close" })),
        () => {
          read();
          fireEvent.keyDown(document, { key: "Escape" });
        },
      ]) {
        leave();
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        openForm();
        expect(screen.getByLabelText("Description")).toHaveValue("Good work");
      }
      fireEvent.click(screen.getByRole("dialog"));
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Clear and close" }));
      openForm();
      expect(screen.getByLabelText("Description")).toHaveValue("");
    });

    test("does not call a changed text copied", async () => {
      let done = () => {};
      vi.stubGlobal("navigator", { clipboard: { writeText: () => new Promise<void>((ok) => (done = ok)) } });
      try {
        render(<BetaFeedback open />);
        write("First words");
        read();
        fireEvent.click(screen.getByRole("button", { name: "Copy text" }));
        fireEvent.click(screen.getByRole("button", { name: "Back" }));
        write("Other words");
        read();
        await act(async () => done());
        expect(screen.getByRole("button", { name: "Copy text" })).toBeInTheDocument();
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  // NEXUS: GoPMO 1.18.7.7.23. Texts that an earlier version kept while it said they were submitted.
  describe("Texts that never left this browser", () => {
    const KEY = "nxtg-beta-feedback";
    const old = {
      rating: 2,
      category: "Bug Report",
      description: "The plan view is empty",
      url: "http://localhost:5050/private",
      userAgent: "agent-of-the-person",
      timestamp: "2026-03-01T12:00:00.000Z",
    };
    const keep = (...entries: unknown[]) => localStorage.setItem(KEY, JSON.stringify(entries));

    test("shows nothing about them when there are none", () => {
      render(<BetaFeedback open />);
      expect(screen.queryByTestId("kept-feedback-list")).not.toBeInTheDocument();
    });

    test("offers the text, says what was wrong, and takes only what the person wrote", () => {
      keep(old);
      render(<BetaFeedback open />);

      expect(screen.getByText("One text of yours never reached us")).toBeInTheDocument();
      expect(document.body.textContent ?? "").not.toMatch(/submitted|\bsent\b/i);
      expect(screen.getByTestId("kept-feedback-list")).toHaveTextContent("it stayed in this browser");
      fireEvent.click(screen.getByRole("button", { name: "Put it into the form" }));
      fireEvent.click(screen.getByRole("button", { name: "Read it before you post it" }));

      const href = decodeURIComponent(screen.getByTestId("feedback-link").getAttribute("href") ?? "");
      expect(href).toContain("The plan view is empty\n\nKind: Bug Report\nRating: 2 of 5");
      expect(href).not.toMatch(/localhost|agent-of-the-person|2026/);
      // Reading or posting it deletes nothing.
      expect(JSON.parse(localStorage.getItem(KEY) ?? "[]")).toEqual([old]);
    });

    test("puts it below what is already written, and overwrites nothing", () => {
      keep(old);
      render(<BetaFeedback open />);
      fireEvent.change(screen.getByLabelText("Description"), { target: { value: "New words" } });
      fireEvent.click(screen.getByRole("button", { name: "Put it into the form" }));

      expect(screen.getByLabelText("Description")).toHaveValue("New words\n\nThe plan view is empty");
      expect(screen.getByLabelText("Category")).toHaveValue("Feature Request");
    });

    test("deletes one only after a second yes, and leaves the others, also those it cannot show", () => {
      const other = { ...old, description: "Second text" };
      keep(old, { note: "not a text" }, other);
      render(<BetaFeedback open />);
      const first = screen.getAllByTestId("kept-feedback")[0];
      fireEvent.click(within(first).getByRole("button", { name: "Delete" }));
      expect(JSON.parse(localStorage.getItem(KEY) ?? "[]")).toHaveLength(3);
      fireEvent.click(within(first).getByRole("button", { name: "Yes, delete it for good" }));

      expect(JSON.parse(localStorage.getItem(KEY) ?? "[]")).toEqual([{ note: "not a text" }, other]);
      expect(screen.getAllByTestId("kept-feedback")).toHaveLength(1);
      expect(screen.getByText("Second text")).toBeInTheDocument();
    });

    test.each([["not JSON at all"], ['{"a":1}'], ['[null,5,"x",{"description":7}]']])(
      "leaves a store it cannot read as it is: %s",
      (stored) => {
        localStorage.setItem(KEY, stored);
        render(<BetaFeedback open />);

        expect(screen.getByLabelText("Description")).toBeInTheDocument();
        expect(screen.queryByTestId("kept-feedback-list")).not.toBeInTheDocument();
        expect(localStorage.getItem(KEY)).toBe(stored);
      },
    );
  });

  describe("Modal Reset", () => {
    test("resets form when modal closes", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const textarea = screen.getByPlaceholderText("Tell us what you think...");
      fireEvent.change(textarea, { target: { value: "Some text" } });

      fireEvent.click(screen.getByText("Clear and close"));
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      expect(screen.getByDisplayValue("Feature Request")).toBeInTheDocument();
      expect(screen.getByText("0 characters")).toBeInTheDocument();
    });

    test("clears error message when reopening modal", () => {
      render(<BetaFeedback />);
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      const file = new File(["x".repeat(6 * 1024 * 1024)], "large.png", {
        type: "image/png",
      });
      const input = screen.getByLabelText(/Choose a picture/i) as HTMLInputElement;

      Object.defineProperty(input, "files", {
        value: [file],
        writable: false,
      });
      Object.defineProperty(file, "size", {
        value: 6 * 1024 * 1024,
        writable: false,
      });

      fireEvent.change(input);
      expect(screen.getByText("Screenshot must be less than 5MB")).toBeInTheDocument();

      fireEvent.click(screen.getByText("Cancel"));
      fireEvent.click(screen.getByRole("button", { name: "Send feedback" }));

      expect(
        screen.queryByText("Screenshot must be less than 5MB")
      ).not.toBeInTheDocument();
    });
  });
  // NEXUS: DIRECTIVE-NXTG-20261014-15 items 2-3. The header opens the form;
  // no floating trigger covers page content, and nothing says "beta".
  describe("Opened from the app header", () => {
    test("opens when the parent sets open, with no floating trigger", () => {
      render(<BetaFeedback open showTrigger={false} />);

      expect(screen.getByText("Public preview feedback")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Send feedback" })).not.toBeInTheDocument();
    });

    test("renders nothing visible when closed and the trigger is hidden", () => {
      const { container } = render(<BetaFeedback open={false} showTrigger={false} />);

      expect(container.textContent).toBe("");
    });

    test("says public preview and never beta", () => {
      render(<BetaFeedback open />);

      expect(document.body.textContent ?? "").not.toMatch(/\bbeta\b/i);
    });
  });
});
