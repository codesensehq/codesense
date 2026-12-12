// SPDX-License-Identifier: MIT
import { vi, describe, it, expect, beforeEach } from "vitest";
import { render, screen, act, fireEvent } from "@testing-library/react";

// Mock the heavy engine so the canvas's reload behavior (AC-2/AC-3) can be
// exercised headless. The fake Excalidraw registers an imperative API and
// surfaces the `onChange` so a test can simulate a user edit; the version
// helpers are stand-ins whose only contract is "different elements → different
// signature".
// The fake API tracks the committed scene so `getSceneElements/getAppState/
// getFiles` reflect what `updateScene` (merge) + `addFiles` (union) left —
// mirroring how the real engine reports post-apply state.
let appliedElements: { id: string }[] = [];
let appliedAppState: Record<string, unknown> = {};
let appliedFiles: Record<string, unknown> = {};
const updateScene = vi.fn(
  (data: {
    elements?: { id: string }[];
    appState?: Record<string, unknown>;
    captureUpdate?: unknown;
  }) => {
    if (data.elements) appliedElements = data.elements;
    if (data.appState) appliedAppState = { ...appliedAppState, ...data.appState };
  },
);
const addFiles = vi.fn((files: { id: string }[]) => {
  for (const f of files) appliedFiles[f.id] = f;
});
const fakeApi = {
  updateScene,
  addFiles,
  getSceneElements: () => appliedElements,
  getAppState: () => appliedAppState,
  getFiles: () => appliedFiles,
};
let latestOnChange: ((els: unknown, appState: unknown, files: unknown) => void) | null = null;

vi.mock("@excalidraw/excalidraw/index.css", () => ({}));
vi.mock("@excalidraw/excalidraw", () => ({
  Excalidraw: (props: {
    excalidrawAPI?: (api: typeof fakeApi) => void;
    onChange?: (els: unknown, appState: unknown, files: unknown) => void;
  }) => {
    props.excalidrawAPI?.(fakeApi);
    latestOnChange = props.onChange ?? null;
    return <div data-testid="fake-excalidraw" />;
  },
  serializeAsJSON: (els: unknown) => JSON.stringify(els),
  hashElementsVersion: (els: { id: string }[]) => `h:${els.map((e) => e.id).join(",")}`,
  CaptureUpdateAction: { NEVER: "never", IMMEDIATELY: "immediately", EVENTUALLY: "eventually" },
}));

const { writeContentFileMock } = vi.hoisted(() => ({
  writeContentFileMock: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/tauri/commands", () => ({ writeContentFile: writeContentFileMock }));
vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

// Imported after the mocks so the canvas binds to them.
import { toast } from "sonner";
import { fileSaveStateOf, resetFileSaveStateForTests } from "@/shared/tiling/file-save-state";
import ExcalidrawCanvas, { type CanvasWriter } from "./excalidraw-canvas";
import type { ExcalidrawScene } from "./excalidraw-viewer";

const scene = (ids: string[], appState: Record<string, unknown> = {}): ExcalidrawScene => ({
  elements: ids.map((id) => ({ id })),
  appState,
  files: {},
});

beforeEach(() => {
  updateScene.mockReset();
  addFiles.mockReset();
  writeContentFileMock.mockReset();
  writeContentFileMock.mockResolvedValue(undefined);
  vi.mocked(toast.error).mockClear();
  appliedElements = [];
  appliedAppState = {};
  appliedFiles = {};
  latestOnChange = null;
});

describe("ExcalidrawCanvas hot-reload apply/nudge", () => {
  it("applies an external scene in place when the canvas is clean (AC-2)", () => {
    const sceneA = scene(["a"]);
    // External scene carries a persisted key (viewBackgroundColor) AND transient
    // view state (scrollX) — only the former should reach updateScene.
    const sceneB = scene(["b"], { viewBackgroundColor: "#000", scrollX: 999 });

    const { rerender } = render(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={null}
        reloadNonce={0}
      />,
    );
    expect(updateScene).not.toHaveBeenCalled();

    rerender(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={sceneB}
        reloadNonce={1}
      />,
    );

    expect(updateScene).toHaveBeenCalledTimes(1);
    const arg = updateScene.mock.calls[0][0];
    expect(arg.elements).toEqual(sceneB.elements);
    expect(arg.captureUpdate).toBe("never"); // remote write stays out of undo
    // Viewport preserved: persisted key applied, transient view state dropped.
    expect(arg.appState).toEqual({ viewBackgroundColor: "#000" });
    expect(arg.appState).not.toHaveProperty("scrollX");
    // No nudge banner — it applied silently.
    expect(screen.queryByText(/changed outside codesense/i)).not.toBeInTheDocument();
  });

  it("nudges instead of clobbering when the user has unsaved edits (AC-3)", () => {
    const sceneA = scene(["a"]);
    const sceneB = scene(["b"]);

    const { rerender } = render(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={null}
        reloadNonce={0}
      />,
    );

    // Simulate a local edit so the live scene diverges from disk (dirty).
    act(() => latestOnChange?.([{ id: "a" }, { id: "c" }], {}, {}));

    rerender(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={sceneB}
        reloadNonce={1}
      />,
    );

    // Must NOT auto-apply over the user's work.
    expect(updateScene).not.toHaveBeenCalled();
    const banner = screen.getByText(/changed outside codesense/i);
    expect(banner).toBeInTheDocument();

    // Accepting the nudge applies the external scene.
    fireEvent.click(screen.getByRole("button", { name: /load theirs/i }));
    expect(updateScene).toHaveBeenCalledTimes(1);
    expect(updateScene.mock.calls[0][0].elements).toEqual(sceneB.elements);
    expect(screen.queryByText(/changed outside codesense/i)).not.toBeInTheDocument();
  });

  describe("save lock: the version the canvas adopted", () => {
    // A worktree-like writer: it holds the disk text and refuses a write whose
    // base isn't what's on disk (the backend's sha lock, compared as text).
    function lockingWriter(initial: string) {
      const state = { disk: initial };
      const writeText = vi.fn(async (_path: string, content: string, base: string | null) => {
        if (base !== state.disk) throw new Error("The file changed on disk.");
        state.disk = content;
      });
      const writer: CanvasWriter = { writeText, writeBinary: vi.fn().mockResolvedValue(undefined) };
      return { state, writeText, writer };
    }
    const json = (ids: string[]) => JSON.stringify(ids.map((id) => ({ id })));
    const V1 = json(["a"]);
    const V2 = json(["b"]);

    it("a dirty canvas holds its save while the bar shows, and Keep mine saves over the newer version", async () => {
      vi.useFakeTimers();
      try {
        const { state, writeText, writer } = lockingWriter(V1);
        const { rerender } = render(
          <ExcalidrawCanvas
            filePath="/x.excalidraw"
            scene={scene(["a"])}
            sourceText={V1}
            externalScene={null}
            reloadNonce={0}
            writer={writer}
          />,
        );
        act(() => latestOnChange?.([{ id: "a" }, { id: "c" }], {}, {}));
        // An agent writes v2 while the canvas is dirty: nudge, nothing applied.
        state.disk = V2;
        rerender(
          <ExcalidrawCanvas
            filePath="/x.excalidraw"
            scene={scene(["a"])}
            sourceText={V1}
            externalScene={scene(["b"])}
            externalText={V2}
            reloadNonce={1}
            writer={writer}
          />,
        );
        expect(screen.getByText(/changed outside codesense/i)).toBeInTheDocument();

        await act(() => vi.advanceTimersByTimeAsync(3000));

        // Autosave waits: nothing is written over the newer version, and nothing is refused.
        expect(writeText).not.toHaveBeenCalled();
        expect(state.disk).toBe(V2);
        expect(toast.error).not.toHaveBeenCalled();
        expect(screen.getByText(/changed outside codesense/i)).toBeInTheDocument();

        await act(async () => {
          fireEvent.click(screen.getByRole("button", { name: /keep mine/i }));
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(writeText).toHaveBeenCalledWith("/x.excalidraw", json(["a", "c"]), V2);
        expect(state.disk).toBe(json(["a", "c"]));
        expect(screen.queryByText(/changed outside codesense/i)).not.toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("after Reload, the next save is locked to the version reloaded", async () => {
      vi.useFakeTimers();
      try {
        const { state, writeText, writer } = lockingWriter(V1);
        const { rerender } = render(
          <ExcalidrawCanvas
            filePath="/x.excalidraw"
            scene={scene(["a"])}
            sourceText={V1}
            externalScene={null}
            reloadNonce={0}
            writer={writer}
          />,
        );
        act(() => latestOnChange?.([{ id: "a" }, { id: "c" }], {}, {}));
        state.disk = V2;
        rerender(
          <ExcalidrawCanvas
            filePath="/x.excalidraw"
            scene={scene(["a"])}
            sourceText={V1}
            externalScene={scene(["b"])}
            externalText={V2}
            reloadNonce={1}
            writer={writer}
          />,
        );
        act(() => {
          fireEvent.click(screen.getByRole("button", { name: /load theirs/i }));
        });
        act(() => latestOnChange?.([{ id: "b" }, { id: "d" }], {}, {}));
        await act(() => vi.advanceTimersByTimeAsync(2000));

        expect(writeText).toHaveBeenLastCalledWith("/x.excalidraw", json(["b", "d"]), V2);
        expect(state.disk).toBe(json(["b", "d"]));
      } finally {
        vi.useRealTimers();
      }
    });

    it("an edit made while a write is in flight still saves, locked to the content written", async () => {
      vi.useFakeTimers();
      try {
        const { state, writeText, writer } = lockingWriter(V1);
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const inner = writeText.getMockImplementation()!;
        writeText.mockImplementationOnce(async (path, content, base) => {
          await gate;
          return inner(path, content, base);
        });
        render(
          <ExcalidrawCanvas
            filePath="/x.excalidraw"
            scene={scene(["a"])}
            sourceText={V1}
            externalScene={null}
            reloadNonce={0}
            writer={writer}
          />,
        );
        act(() => latestOnChange?.([{ id: "a" }, { id: "b" }], {}, {}));
        await act(() => vi.advanceTimersByTimeAsync(1100));
        expect(writeText).toHaveBeenCalledTimes(1);
        // Still drawing while the first write is in flight.
        act(() => latestOnChange?.([{ id: "a" }, { id: "b" }, { id: "c" }], {}, {}));
        await act(() => vi.advanceTimersByTimeAsync(1100));
        await act(async () => {
          release();
          await vi.advanceTimersByTimeAsync(0);
        });

        expect(writeText).toHaveBeenCalledTimes(2);
        expect(writeText).toHaveBeenLastCalledWith(
          "/x.excalidraw",
          json(["a", "b", "c"]),
          json(["a", "b"]),
        );
        expect(state.disk).toBe(json(["a", "b", "c"]));
      } finally {
        vi.useRealTimers();
      }
    });

    it("a reload adopted while a write is in flight keeps its lock when that write lands", async () => {
      vi.useFakeTimers();
      try {
        const { state, writeText, writer } = lockingWriter(V1);
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const inner = writeText.getMockImplementation()!;
        // The write reaches disk at once; only its answer comes back late.
        writeText.mockImplementationOnce(async (path, content, base) => {
          await inner(path, content, base);
          await gate;
        });
        const { rerender } = render(
          <ExcalidrawCanvas
            filePath="/x.excalidraw"
            scene={scene(["a"])}
            sourceText={V1}
            externalScene={null}
            reloadNonce={0}
            writer={writer}
          />,
        );
        act(() => latestOnChange?.([{ id: "a" }, { id: "b" }], {}, {}));
        await act(() => vi.advanceTimersByTimeAsync(1100));
        expect(state.disk).toBe(json(["a", "b"]));

        // An agent writes v2 over it, and the user takes it before the
        // canvas hears back from its own write.
        state.disk = V2;
        rerender(
          <ExcalidrawCanvas
            filePath="/x.excalidraw"
            scene={scene(["a"])}
            sourceText={V1}
            externalScene={scene(["b"])}
            externalText={V2}
            reloadNonce={1}
            writer={writer}
          />,
        );
        act(() => {
          fireEvent.click(screen.getByRole("button", { name: /load theirs/i }));
        });
        await act(async () => {
          release();
          await vi.advanceTimersByTimeAsync(0);
        });

        act(() => latestOnChange?.([{ id: "b" }, { id: "d" }], {}, {}));
        await act(() => vi.advanceTimersByTimeAsync(2000));

        expect(writeText).toHaveBeenLastCalledWith("/x.excalidraw", json(["b", "d"]), V2);
        expect(state.disk).toBe(json(["b", "d"]));
      } finally {
        vi.useRealTimers();
      }
    });

    it("a no-op reload in other bytes moves the lock to those bytes", async () => {
      vi.useFakeTimers();
      try {
        const reformatted = JSON.stringify([{ id: "a" }], null, 2);
        const { state, writeText, writer } = lockingWriter(V1);
        const { rerender } = render(
          <ExcalidrawCanvas
            filePath="/x.excalidraw"
            scene={scene(["a"])}
            sourceText={V1}
            externalScene={null}
            reloadNonce={0}
            writer={writer}
          />,
        );
        // The same drawing, rewritten in other bytes.
        state.disk = reformatted;
        rerender(
          <ExcalidrawCanvas
            filePath="/x.excalidraw"
            scene={scene(["a"])}
            sourceText={V1}
            externalScene={scene(["a"])}
            externalText={reformatted}
            reloadNonce={1}
            writer={writer}
          />,
        );
        expect(updateScene).not.toHaveBeenCalled();
        act(() => latestOnChange?.([{ id: "a" }, { id: "c" }], {}, {}));
        await act(() => vi.advanceTimersByTimeAsync(2000));

        expect(writeText).toHaveBeenLastCalledWith("/x.excalidraw", json(["a", "c"]), reformatted);
        expect(state.disk).toBe(json(["a", "c"]));
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("is a no-op when the external write matches what's already on disk (AC-4 echo)", () => {
    const sceneA = scene(["a"]);

    const { rerender } = render(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={null}
        reloadNonce={0}
      />,
    );

    // An external "change" that parses to the same content we already hold.
    rerender(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={scene(["a"])}
        reloadNonce={1}
      />,
    );

    expect(updateScene).not.toHaveBeenCalled();
    expect(screen.queryByText(/changed outside codesense/i)).not.toBeInTheDocument();
  });

  it("cancels a pending local save when a reload is accepted, so it can't clobber the applied scene", () => {
    vi.useFakeTimers();
    try {
      const sceneA = scene(["a"]);
      const sceneB = scene(["b"]);
      const { rerender } = render(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={sceneA}
          externalScene={null}
          reloadNonce={0}
        />,
      );

      // Local edit → schedules a debounced save of the user's content.
      act(() => latestOnChange?.([{ id: "a" }, { id: "c" }], {}, {}));
      // External write while dirty → nudge.
      rerender(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={sceneA}
          externalScene={sceneB}
          reloadNonce={1}
        />,
      );
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: /load theirs/i }));
      });

      // Drain the debounce window: the queued local save must have been
      // cancelled, so the user's superseded edits never reach disk.
      act(() => vi.advanceTimersByTime(2000));
      expect(writeContentFileMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not write the merged scene back to disk after an apply (echo no-op across appState merge)", () => {
    vi.useFakeTimers();
    try {
      const sceneA = scene(["a"]);
      const { rerender } = render(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={sceneA}
          externalScene={null}
          reloadNonce={0}
        />,
      );

      // Apply external #1 — sets a persisted appState key on the live canvas.
      rerender(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={sceneA}
          externalScene={scene(["b"], { viewBackgroundColor: "#000" })}
          reloadNonce={1}
        />,
      );
      // Apply external #2 — OMITS viewBackgroundColor; updateScene's merge
      // retains "#000", so the live state differs from the input scene.
      rerender(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={sceneA}
          externalScene={scene(["c"])}
          reloadNonce={2}
        />,
      );

      // Excalidraw fires onChange after updateScene with the committed (merged)
      // state. The baseline was seeded from that same committed state, so this
      // is a pure echo — no write-back re-introducing the retained background.
      act(() => latestOnChange?.(appliedElements, appliedAppState, appliedFiles));
      act(() => vi.advanceTimersByTime(2000));

      expect(writeContentFileMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("persists a revert made before a prior edit's save fires (the undo wins, not the abandoned edit)", () => {
    vi.useFakeTimers();
    try {
      const sceneA = scene(["a"]);
      render(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={sceneA}
          externalScene={null}
          reloadNonce={0}
        />,
      );

      // Edit to [a,b] → schedules a debounced save of [a,b].
      act(() => latestOnChange?.([{ id: "a" }, { id: "b" }], {}, {}));
      // Undo back to [a] (the on-disk baseline) before the debounce fires.
      act(() => latestOnChange?.([{ id: "a" }], {}, {}));
      // Drain the debounce: the queued [a,b] write must have been superseded by
      // the revert, so disk ends at [a] — the abandoned edit never wins.
      act(() => vi.advanceTimersByTime(2000));

      expect(writeContentFileMock).toHaveBeenCalled();
      const lastJson = writeContentFileMock.mock.calls.at(-1)?.[1];
      expect(lastJson).toBe(JSON.stringify([{ id: "a" }]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears a stale nudge when a later external write matches the disk baseline", () => {
    const sceneA = scene(["a"]);
    const sceneB = scene(["b"]);
    const { rerender } = render(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={null}
        reloadNonce={0}
      />,
    );

    // Dirty + a differing external write → nudge open.
    act(() => latestOnChange?.([{ id: "a" }, { id: "c" }], {}, {}));
    rerender(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={sceneB}
        reloadNonce={1}
      />,
    );
    expect(screen.getByText(/changed outside codesense/i)).toBeInTheDocument();

    // A newer external write reverts disk to our saved baseline (noop) → the
    // stale banner (pointing at the intermediate scene) must clear.
    rerender(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={scene(["a"])}
        reloadNonce={2}
      />,
    );
    expect(screen.queryByText(/changed outside codesense/i)).not.toBeInTheDocument();
  });

  // SW-SC-4 AC-8: the mid-draw conflict surfaces as a NON-MODAL banner — its
  // outer layer is pointer-events-none and only the banner box itself is
  // pointer-events-auto, so the canvas stays interactive (drawing continues)
  // underneath while the user decides. A modal overlay would block the UI.
  it("renders the reload nudge non-modally so the canvas stays interactive underneath (AC-8)", () => {
    const sceneA = scene(["a"]);
    const { rerender } = render(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={null}
        reloadNonce={0}
      />,
    );
    // Dirty + differing external write → nudge.
    act(() => latestOnChange?.([{ id: "a" }, { id: "c" }], {}, {}));
    rerender(
      <ExcalidrawCanvas
        filePath="/x.excalidraw"
        scene={sceneA}
        externalScene={scene(["b"])}
        reloadNonce={1}
      />,
    );

    const label = screen.getByText(/changed outside codesense/i);
    const banner = label.closest("[data-testid='outside-change-bar']")!.parentElement!; // the interactive banner box
    const overlay = banner.parentElement!; // the full-width positioning layer
    expect(overlay).toHaveClass("pointer-events-none");
    expect(banner).toHaveClass("pointer-events-auto");
    // The canvas itself is still mounted and not covered by a blocking layer.
    expect(screen.getByTestId("fake-excalidraw")).toBeInTheDocument();
  });
});

// SW-SC-4 AC-3 (co-owned delete) + AC-4 (anonymous ink): a delete is just an
// onChange with fewer elements and is persisted like any other edit — there is
// no per-shape ownership lock — and the persisted JSON carries no authorship
// metadata (it's Excalidraw's standard serializer; codesense injects nothing).
describe("ExcalidrawCanvas co-owned delete + anonymous ink", () => {
  it("persists a delete (fewer elements) with no per-shape ownership gate (AC-3)", () => {
    vi.useFakeTimers();
    try {
      const sceneAB = scene(["a", "b"]);
      render(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={sceneAB}
          externalScene={null}
          reloadNonce={0}
        />,
      );

      // Delete "b" — regardless of which party drew it; nothing blocks it.
      act(() => latestOnChange?.([{ id: "a" }], {}, {}));
      act(() => vi.advanceTimersByTime(2000));

      expect(writeContentFileMock).toHaveBeenCalledTimes(1);
      const [path, json] = writeContentFileMock.mock.calls[0];
      expect(path).toBe("/x.excalidraw");
      // The fake serializer is JSON.stringify(elements): the delete persisted
      // exactly the remaining element, proving the write reflects the deletion.
      expect(json).toBe(JSON.stringify([{ id: "a" }]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("writes the serializer output verbatim — no codesense-injected authorship (AC-4)", () => {
    vi.useFakeTimers();
    try {
      const sceneA = scene(["a"]);
      render(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={sceneA}
          externalScene={null}
          reloadNonce={0}
        />,
      );

      // Elements deliberately carry arbitrary fields. The guard is that the
      // component persists exactly what `serializeAsJSON` produced — it neither
      // strips fields nor wraps/annotates them with authorship. (Anonymity of
      // the on-disk shape is then Excalidraw's serializer contract, which has
      // no author field — codesense adds nothing around it.) The fake
      // serializer is `JSON.stringify(elements)`, so verbatim pass-through means
      // the written JSON parses back to exactly the input elements.
      const elements = [
        { id: "a", type: "rectangle" },
        { id: "b", type: "text" },
      ];
      act(() => latestOnChange?.(elements, {}, {}));
      act(() => vi.advanceTimersByTime(2000));

      const json = writeContentFileMock.mock.calls.at(-1)?.[1] as string;
      // Verbatim pass-through: no fields added (authorship/provenance) or removed.
      expect(JSON.parse(json)).toEqual(elements);
      expect(json).not.toMatch(/author|createdBy|provenance|owner/i);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("ExcalidrawCanvas save state", () => {
  const draw = () => act(() => latestOnChange?.([{ id: "a" }, { id: "b" }], {}, {}));

  it("reads Edited on a change, Saving… while it writes, then Saved", async () => {
    vi.useFakeTimers();
    resetFileSaveStateForTests();
    try {
      let release: () => void = () => {};
      writeContentFileMock.mockReturnValueOnce(new Promise<void>((r) => (release = r)));
      render(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={scene(["a"])}
          externalScene={null}
          reloadNonce={0}
        />,
      );
      draw();
      expect(fileSaveStateOf("/x.excalidraw").kind).toBe("edited");
      await act(() => vi.advanceTimersByTimeAsync(1100));
      expect(fileSaveStateOf("/x.excalidraw").kind).toBe("saving");
      await act(async () => {
        release();
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fileSaveStateOf("/x.excalidraw").kind).toBe("saved");
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the error in words when the write fails", async () => {
    vi.useFakeTimers();
    resetFileSaveStateForTests();
    try {
      writeContentFileMock.mockRejectedValueOnce(new Error("disk full"));
      render(
        <ExcalidrawCanvas
          filePath="/x.excalidraw"
          scene={scene(["a"])}
          externalScene={null}
          reloadNonce={0}
        />,
      );
      draw();
      await act(() => vi.advanceTimersByTimeAsync(1100));
      const state = fileSaveStateOf("/x.excalidraw");
      expect(state.kind).toBe("error");
      expect(state.kind === "error" && state.message).toContain("disk full");
    } finally {
      vi.useRealTimers();
    }
  });
});
