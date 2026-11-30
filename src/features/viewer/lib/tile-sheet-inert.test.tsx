// SPDX-License-Identifier: MIT
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

import { inertUnderSheets } from "./tile-sheet-inert";

/** A dialog, open while `open`. */
function Sheet({ open, alert = false }: { open: boolean; alert?: boolean }) {
  return alert ? (
    <AlertDialog open={open}>
      <AlertDialogContent aria-describedby={undefined}>
        <AlertDialogTitle>Sure?</AlertDialogTitle>
      </AlertDialogContent>
    </AlertDialog>
  ) : (
    <Dialog open={open}>
      <DialogContent aria-describedby={undefined}>
        <DialogTitle>Inbox</DialogTitle>
      </DialogContent>
    </Dialog>
  );
}

let host: HTMLElement;
let tab: HTMLButtonElement;
let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.body.appendChild(document.createElement("div"));
  tab = host.appendChild(document.createElement("button"));
  tab.focus();
  stop = inertUnderSheets(host);
});
afterEach(() => {
  stop();
  cleanup();
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("the tiles under a sheet", () => {
  it.each([false, true])(
    "are inert while a sheet is open, and focus returns to the tile on close (alert %s)",
    (alert) => {
      const { rerender } = render(<Sheet open alert={alert} />);
      expect(host.hasAttribute("inert")).toBe(true);
      // Going inert drops focus from the tile; the sheet then holds it.
      act(() => tab.blur());
      rerender(<Sheet open={false} alert={alert} />);
      expect(host.hasAttribute("inert")).toBe(false);
      act(() => {
        (document.activeElement as HTMLElement | null)?.blur();
        vi.runAllTimers();
      });
      expect(document.activeElement).toBe(tab);
    },
  );

  it("stays inert until the last of two sheets closes", () => {
    const { rerender } = render(
      <>
        <Sheet open />
        <Sheet open alert />
      </>,
    );
    rerender(
      <>
        <Sheet open={false} />
        <Sheet open alert />
      </>,
    );
    expect(host.hasAttribute("inert")).toBe(true);
    rerender(
      <>
        <Sheet open={false} />
        <Sheet open={false} alert />
      </>,
    );
    expect(host.hasAttribute("inert")).toBe(false);
  });

  it("leaves focus the sheet handed elsewhere, and takes none it never had", () => {
    const outside = document.body.appendChild(document.createElement("button"));
    const { rerender } = render(<Sheet open />);
    rerender(<Sheet open={false} />);
    act(() => {
      outside.focus();
      vi.runAllTimers();
    });
    expect(document.activeElement).toBe(outside);

    outside.focus();
    rerender(<Sheet open />);
    rerender(<Sheet open={false} />);
    act(() => {
      outside.blur();
      vi.runAllTimers();
    });
    expect(document.activeElement).not.toBe(tab);
  });

  it("is live again once stopped, a closed sheet never counting", () => {
    render(<Sheet open={false} />);
    expect(host.hasAttribute("inert")).toBe(false);
    render(<Sheet open />);
    stop();
    expect(host.hasAttribute("inert")).toBe(false);
  });
});
