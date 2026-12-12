import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { accessibilityViolations } from "../test/supervision";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

function Opener({ children }: { children: (close: () => void) => React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <button type="button">Elsewhere</button>
      {open ? children(() => setOpen(false)) : null}
    </>
  );
}

const footer = (onClose: () => void, action = "Save") => (
  <>
    <Button onClick={onClose}>Cancel</Button>
    <Button type="submit" variant="primary">
      {action}
    </Button>
  </>
);

describe("a dialog opened from the keyboard", () => {
  it("starts on the first field of a form, not on Close", async () => {
    const { container } = render(
      <Dialog title="Rename" onClose={() => undefined} footer={footer(() => undefined)}>
        <label>
          Name <input />
        </label>
        <label>
          Notes <textarea />
        </label>
      </Dialog>,
    );
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
    expect(await accessibilityViolations(container)).toEqual([]);
  });

  it("starts on the safe choice of a destructive confirmation", () => {
    render(
      <Dialog
        title="Delete the session?"
        destructive
        onClose={() => undefined}
        footer={footer(() => undefined, "Delete")}
      >
        <label>
          <input type="checkbox" /> Also delete its history
        </label>
      </Dialog>,
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
  });

  it("starts on the title when there is nothing to fill in", () => {
    render(
      <Dialog title="Copy your token now" onClose={() => undefined} footer={<Button>Done</Button>}>
        <p>It is shown once.</p>
      </Dialog>,
    );
    expect(screen.getByRole("heading", { name: "Copy your token now" })).toHaveFocus();
  });

  it("takes the focus back when its content is replaced, as a form by its result", async () => {
    function Steps() {
      const [done, setDone] = useState(false);
      return done ? (
        <Dialog title="Copy your token now" onClose={() => undefined} footer={<Button>Done</Button>}>
          <input readOnly aria-label="Token" value="abt_secret" />
        </Dialog>
      ) : (
        <Dialog title="Create a token" onClose={() => undefined}>
          <button type="button" onClick={() => setDone(true)}>
            Create
          </button>
        </Dialog>
      );
    }
    render(<Steps />);
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByRole("textbox", { name: "Token" })).toHaveFocus();
  });

  it("keeps a field chosen by the dialog itself, and skips hidden inputs", () => {
    render(
      <Dialog title="Import" onClose={() => undefined}>
        <input type="file" className="hidden" aria-label="File" />
        <input aria-label="First" />
        <input aria-label="Chosen" data-autofocus />
      </Dialog>,
    );
    expect(screen.getByRole("textbox", { name: "Chosen" })).toHaveFocus();
  });

  it("keeps Tab and Shift+Tab inside the dialog", async () => {
    const user = userEvent.setup();
    render(
      <Dialog title="Rename" onClose={() => undefined} footer={footer(() => undefined)}>
        <input aria-label="Name" />
      </Dialog>,
    );
    const name = screen.getByRole("textbox", { name: "Name" });
    const close = screen.getByRole("button", { name: "Close" });
    const save = screen.getByRole("button", { name: "Save" });
    expect(name).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.tab();
    expect(save).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(save).toHaveFocus();
  });

  it("closes on Escape unless it is busy, and gives focus back to what opened it", async () => {
    const user = userEvent.setup();
    const busy = vi.fn();
    render(
      <Opener>
        {(close) => (
          <Dialog title="Rename" onClose={close} footer={footer(close)}>
            <input aria-label="Name" />
          </Dialog>
        )}
      </Opener>,
    );
    const open = screen.getByRole("button", { name: "Open" });
    await user.click(open);
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus();
    screen.getByRole("dialog").dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(await screen.findByRole("button", { name: "Open" })).toHaveFocus();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    render(
      <Dialog title="Saving" dismissible={false} onClose={busy}>
        <p>Wait.</p>
      </Dialog>,
    );
    screen.getByRole("dialog").dispatchEvent(new Event("cancel", { cancelable: true }));
    expect(busy).not.toHaveBeenCalled();
  });

  it("does not take focus back from what the dialog handed it to", async () => {
    const user = userEvent.setup();
    render(
      <Opener>
        {(close) => (
          <Dialog
            title="New session"
            onClose={close}
            onSubmit={() => {
              screen.getByRole("button", { name: "Elsewhere" }).focus();
              close();
            }}
            footer={footer(close, "Create")}
          >
            <input aria-label="Name" />
          </Dialog>
        )}
      </Opener>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByRole("button", { name: "Elsewhere" })).toHaveFocus();
  });

  it("handles a dialog opened from another one on its own", async () => {
    const user = userEvent.setup();
    function Nested() {
      const [inner, setInner] = useState(false);
      return (
        <Dialog title="Settings" onClose={() => undefined}>
          <button type="button" onClick={() => setInner(true)}>
            Add agent
          </button>
          {inner ? (
            <Dialog
              title="Add an agent"
              onClose={() => setInner(false)}
              footer={footer(() => setInner(false), "Add")}
            >
              <input aria-label="Command" />
            </Dialog>
          ) : null}
        </Dialog>
      );
    }
    render(<Nested />);
    await user.click(screen.getByRole("button", { name: "Add agent" }));
    const command = screen.getByRole("textbox", { name: "Command" });
    expect(command).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getAllByRole("button", { name: "Close" }).at(-1)).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Add agent" })).toHaveFocus();
  });
});
