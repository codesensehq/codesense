// SPDX-License-Identifier: MIT
/**
 * A Browser tab's body (D65, D66): the 32 px address row under the tab strip (B1), and under it the
 * stage the page sits on. The page is the browser engine's native view, not part of this page: the
 * stage sends its rect once per animation frame while the tab is shown (`browserPlace`), and the
 * engine's view follows it.
 *
 * - **Hidden** when the tab isn't shown (another tab, covered, minimised, an Expand elsewhere).
 * - **A snapshot** while the app draws over it: during a tile drag or a divider drag
 *   (`html.dragging`), and while one of the app's menus or dialogs overlaps the stage. The native
 *   view would sit on top of them, so it hides and a picture of the page stands in.
 * - **The start page** (B5) until the first address: the address field focused, and the sites
 *   recently opened.
 * - **Closed:** the page goes once the tab is in no tile (`browserClose`), and comes back on an
 *   Undo at its last address.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { hasMod } from "@/shared/lib/shortcuts/keystroke";
import { ArrowLeft, ArrowRight, Globe, Lock, RotateCw, X } from "lucide-react";

import { cn } from "@/lib/utils";
import type { TileBodyContext } from "@/shared/tiling/tile-host";

import { addressToUrl, pageTabName, SEARCH_URL, splitUrl } from "../lib/browser-address";
import {
  browserClose,
  browserGo,
  browserNavigate,
  browserOpen,
  browserPlace,
  browserSnapshot,
  type BrowserEngineStatus,
  type PageRect,
} from "../lib/browser-commands";
import { engineStatus } from "../lib/browser-engine";
import { isBrowserTabHeld } from "../lib/browser-held";
import { listenToBrowserPages, useBrowserPages } from "../lib/browser-pages";
import { lastAddressOf, recentSites, rememberAddress } from "../lib/browser-recent";
import { useBrowserLibrary, useBrowserLibrarySync } from "../lib/browser-library";
import {
  BOOKMARKS_VIRTUAL_PATH,
  HISTORY_VIRTUAL_PATH,
  openHistoryBeside,
} from "../lib/browser-open";
import { listenToBrowserShortcuts, onBrowserShortcut } from "../lib/browser-shortcuts";
import { suggest, type Suggestion } from "../lib/browser-suggest";
import { registerVirtualTab } from "@/shared/lib/virtual-viewer-registry";
import { AddressRowEnd } from "./address-row-end";
import { AddressSuggestions } from "./address-suggestions";
import { BrowserBookmarksPage } from "./browser-bookmarks-page";
import { BrowserHistoryPage } from "./browser-history-page";
import { BrowserDrivingSlot } from "./browser-driving-slot";

/** The app's own layers that can sit over a tile: the page hides under them. */
const APP_LAYERS =
  '[data-radix-popper-content-wrapper], [role="dialog"], [role="menu"], [role="listbox"]';

// History and Bookmarks are pages any tile can hold; registered here, where every Browser tab's
// body loads.
registerVirtualTab(HISTORY_VIRTUAL_PATH, "History", () => <BrowserHistoryPage />);
registerVirtualTab(BOOKMARKS_VIRTUAL_PATH, "Bookmarks", () => <BrowserBookmarksPage />);

/** Whether one of the app's layers overlaps `rect`, other than inside `stage` itself. */
function appLayerOver(rect: DOMRect, stage: HTMLElement): boolean {
  for (const el of document.querySelectorAll<HTMLElement>(APP_LAYERS)) {
    if (stage.contains(el)) continue;
    const r = el.getBoundingClientRect();
    if (
      r.width > 0 &&
      r.height > 0 &&
      r.left < rect.right &&
      r.right > rect.left &&
      r.top < rect.bottom &&
      r.bottom > rect.top
    )
      return true;
  }
  return false;
}

const sameRect = (a: PageRect | null, b: PageRect) =>
  !!a && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

export function BrowserTileBody({
  tileKey,
  context,
}: {
  tileKey: string;
  context: Pick<TileBodyContext, "visible" | "reportLoading" | "opens">;
}) {
  const [status, setStatus] = useState<BrowserEngineStatus | null>(null);
  const page = useBrowserPages((s) => s.pages[tileKey]);
  // The start page shows until the first address; a tab reopened by an Undo goes back to its last.
  const [start, setStart] = useState(() => lastAddressOf(tileKey) === null);
  const [snapshot, setSnapshot] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const opened = useRef(false);
  // The engine starts on the first tab (a moment; longer while a dialog holds the app).
  const [starting, setStarting] = useState(false);
  const [retry, setRetry] = useState(0);
  const { visible, reportLoading, opens } = context;

  useEffect(() => {
    reportLoading(false);
    listenToBrowserPages();
    let live = true;
    void engineStatus().then((s) => live && setStatus(s));
    return () => {
      live = false;
    };
  }, [reportLoading]);

  // Open the page once the engine is known to be here, and again when the tab shows after its page
  // went (a close and an Undo).
  useEffect(() => {
    if (!status?.available || opened.current || !visible) return;
    opened.current = true;
    setStarting(true);
    let live = true;
    let timer: number | undefined;
    void browserOpen(tileKey, lastAddressOf(tileKey) ?? undefined).then(
      () => live && setStarting(false),
      () => {
        opened.current = false;
        // Still starting, or it can't: the engine's status says which. Try again while it can.
        void engineStatus().then((s) => {
          if (!live) return;
          if (s.available) {
            timer = window.setTimeout(() => setRetry((n) => n + 1), 1000);
          } else {
            setStarting(false);
            setStatus(s);
          }
        });
      },
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [status, tileKey, opens, visible, retry]);

  // The page goes when its tab is in no tile any more; an unmount is a close too.
  useEffect(() => {
    if (visible) return;
    const timer = window.setInterval(() => {
      if (opened.current && !isBrowserTabHeld(tileKey)) {
        opened.current = false;
        void browserClose(tileKey);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [visible, tileKey]);
  useEffect(
    () => () => {
      if (opened.current) void browserClose(tileKey);
    },
    [tileKey],
  );

  // Remember where the tab is, for the start page's list and for an Undo. A page that went
  // somewhere (an agent drove it before the tab showed) is shown instead of the start page.
  useEffect(() => {
    if (!page?.url || page.url === "about:blank") return;
    rememberAddress(tileKey, page.url);
    setStart(false);
  }, [tileKey, page?.url]);

  // Keep the page on the stage, once per frame while the tab is shown.
  const placed = useRef<{ rect: PageRect | null; shown: boolean; picturing: boolean }>({
    rect: null,
    shown: false,
    picturing: false,
  });
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !status?.available) return;
    const last = placed.current;
    if (!visible) {
      last.shown = false;
      last.rect = null;
      void browserPlace(tileKey, { x: 0, y: 0, w: 0, h: 0 }, false).catch(() => {});
      return;
    }
    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      if (last.picturing) return;
      const r = stage.getBoundingClientRect();
      const rect = { x: r.left, y: r.top, w: r.width, h: r.height };
      const covered =
        document.documentElement.classList.contains("dragging") || appLayerOver(r, stage);
      const want = !start && rect.w > 0 && rect.h > 0 && !covered;
      if (last.shown && !want && covered) {
        // Picture the page before it hides, so the stage shows it while the app is over it.
        last.picturing = true;
        void browserSnapshot(tileKey)
          .then((picture) => setSnapshot(picture))
          .catch(() => {})
          .finally(() => {
            last.shown = false;
            last.picturing = false;
          });
        return;
      }
      if (want === last.shown && (!want || sameRect(last.rect, rect))) return;
      last.rect = rect;
      last.shown = want;
      void browserPlace(tileKey, rect, want).catch(() => {});
      // The page is back over the stage: the picture under it can go on the next frame.
      if (want) requestAnimationFrame(() => setSnapshot(null));
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [visible, start, status, tileKey]);

  const go = useCallback(
    (text: string, search = false) => {
      const url = search ? SEARCH_URL + encodeURIComponent(text.trim()) : addressToUrl(text);
      if (!url) return;
      setStart(false);
      rememberAddress(tileKey, url);
      void browserNavigate(tileKey, url).catch(() => {});
    },
    [tileKey],
  );

  if (status && !status.available) {
    return (
      <div data-browser-tile={tileKey} className="flex h-full flex-col">
        <AddressRow tileKey={tileKey} disabled onGo={() => {}} />
        <div className="flex flex-1 items-center justify-center p-6 text-center text-xs text-muted-foreground">
          {status.reason ?? "The browser engine isn't in this build."}
        </div>
      </div>
    );
  }

  return (
    <div
      data-browser-tile={tileKey}
      className="flex h-full min-h-0 flex-col"
      onKeyDown={(e) => {
        if (hasMod(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "y") {
          e.preventDefault();
          openHistoryBeside(tileKey);
        }
      }}
    >
      <AddressRow tileKey={tileKey} focusOnMount={start} onGo={go} />
      <div ref={stageRef} data-browser-stage="" className="relative min-h-0 flex-1 bg-background">
        {start ? (
          <StartPage onGo={go} />
        ) : starting ? (
          <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
            Starting the browser…
          </div>
        ) : snapshot ? (
          <img
            src={snapshot}
            alt={pageTabName(page)}
            data-browser-snapshot=""
            className="pointer-events-none absolute inset-0 h-full w-full object-cover object-left-top"
          />
        ) : null}
      </div>
    </div>
  );
}

/** The 32 px row: back, forward, reload or stop, the lock or "Not secure", and the address. */
function AddressRow({
  tileKey,
  disabled = false,
  focusOnMount = false,
  onGo,
}: {
  tileKey: string;
  disabled?: boolean;
  focusOnMount?: boolean;
  onGo(text: string, search?: boolean): void;
}) {
  const page = useBrowserPages((s) => s.pages[tileKey]);
  const [editing, setEditing] = useState<string | null>(null);
  const [picked, setPicked] = useState(-1);
  const field = useRef<HTMLInputElement>(null);
  useBrowserLibrarySync();
  const bookmarks = useBrowserLibrary((s) => s.bookmarks);
  const history = useBrowserLibrary((s) => s.history);
  // Typed text, not the page's own address shown when the field took focus.
  const typed = editing !== null && editing !== (page?.url ?? "") ? editing : "";
  const suggestions = useMemo(
    () => (typed ? suggest(typed, bookmarks, history) : []),
    [typed, bookmarks, history],
  );
  useEffect(() => {
    if (focusOnMount) field.current?.focus();
  }, [focusOnMount]);
  // ⌘L in the page: the cursor goes to the address field. ⌘Y in the page: History.
  useEffect(() => {
    listenToBrowserShortcuts();
    return onBrowserShortcut(tileKey, (action) => {
      if (action === "address") field.current?.focus();
      else openHistoryBeside(tileKey);
    });
  }, [tileKey]);
  const pick = (s: Suggestion) => {
    onGo(s.kind === "search" ? s.text : s.url, s.kind === "search");
    setEditing(null);
    setPicked(-1);
    field.current?.blur();
  };
  const url = page?.url && page.url !== "about:blank" ? page.url : "";
  const { secure } = splitUrl(url);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const chosen = suggestions[picked];
    if (chosen) return pick(chosen);
    onGo(editing ?? "");
    setEditing(null);
    field.current?.blur();
  };
  const navButton =
    "flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground disabled:pointer-events-none disabled:opacity-40";
  return (
    <div
      data-browser-address-row=""
      className="flex h-8 shrink-0 items-center gap-1 border-b border-border px-1.5"
    >
      <button
        type="button"
        aria-label="Back"
        title="Back"
        className={navButton}
        disabled={disabled || !page?.canBack}
        onClick={() => void browserGo(tileKey, "back")}
      >
        <ArrowLeft size={14} />
      </button>
      <button
        type="button"
        aria-label="Forward"
        title="Forward"
        className={navButton}
        disabled={disabled || !page?.canForward}
        onClick={() => void browserGo(tileKey, "forward")}
      >
        <ArrowRight size={14} />
      </button>
      <button
        type="button"
        aria-label={page?.loading ? "Stop" : "Reload"}
        title={page?.loading ? "Stop" : "Reload"}
        className={navButton}
        disabled={disabled || !url}
        onClick={() => void browserGo(tileKey, page?.loading ? "stop" : "reload")}
      >
        {page?.loading ? <X size={14} /> : <RotateCw size={13} />}
      </button>
      <form
        onSubmit={submit}
        className="relative flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-muted/60 px-2 focus-within:ring-1 focus-within:ring-ring"
      >
        {url && editing === null ? (
          secure ? (
            <Lock size={11} aria-label="Secure" className="shrink-0 text-muted-foreground" />
          ) : secure === false ? (
            <span
              data-browser-not-secure=""
              className="shrink-0 rounded bg-destructive/15 px-1 text-[10px] font-semibold text-destructive"
            >
              Not secure
            </span>
          ) : null
        ) : null}
        <input
          ref={field}
          data-browser-address=""
          aria-label="Address"
          spellCheck={false}
          disabled={disabled}
          placeholder="Search or type an address"
          className={cn(
            "min-w-0 flex-1 truncate bg-transparent text-xs outline-none placeholder:text-muted-foreground",
            editing === null && "text-foreground/90",
          )}
          value={editing ?? url}
          onFocus={(e) => {
            setEditing(url);
            requestAnimationFrame(() => e.target.select());
          }}
          onBlur={() => {
            setEditing(null);
            setPicked(-1);
          }}
          onChange={(e) => {
            setEditing(e.target.value);
            setPicked(-1);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              if (suggestions.length === 0) return;
              e.preventDefault();
              const step = e.key === "ArrowDown" ? 1 : -1;
              // -1 is the field's own text; the rows are 0 to n-1.
              const n = suggestions.length + 1;
              setPicked((p) => ((p + 1 + step + n) % n) - 1);
              return;
            }
            if (e.key === "Escape") {
              setEditing(null);
              e.currentTarget.blur();
            }
          }}
        />
        <AddressSuggestions suggestions={suggestions} picked={picked} onPick={pick} />
      </form>
      <BrowserDrivingSlot tile={tileKey} />
      <AddressRowEnd tile={tileKey} />
    </div>
  );
}

/** A new tab's page (B5): the sites this app opened recently. */
function StartPage({ onGo }: { onGo(text: string): void }) {
  const sites = recentSites();
  return (
    <div data-browser-start="" className="flex h-full flex-col items-center overflow-auto p-8">
      <div className="w-full max-w-md">
        <h3 className="mb-2.5 text-[13px] font-medium text-muted-foreground">Recent sites</h3>
        {sites.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Type an address or a search above. Sites you open show here.
          </p>
        ) : (
          <ul className="grid grid-cols-2 gap-1.5">
            {sites.map((url) => (
              <li key={url}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md border border-border px-2 py-1.5 text-left text-xs hover:bg-foreground/[0.05]"
                  onClick={() => onGo(url)}
                >
                  <Globe size={13} className="shrink-0 text-muted-foreground" />
                  <span className="truncate">{splitUrl(url).host}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
