// SPDX-License-Identifier: MIT
/**
 * Keystroke parsing, matching, display, and reserved-key detection.
 *
 * Canonical format: `Ctrl+CmdOrCtrl+Shift+Alt+<key>` (segments joined by `+`,
 * modifier order is fixed; each modifier is optional). The `key` field matches `KeyboardEvent.key`
 * values — letters are uppercased, symbols kept as-is (`","`, `"\\"`),
 * named keys kept verbatim (`"Enter"`, `"ArrowUp"`).
 *
 * `CmdOrCtrl` is platform-aware: on macOS it maps to the `Cmd` (meta)
 * modifier; on other platforms to `Ctrl`. This matches Tauri's
 * accelerator convention, even though we do not use Tauri accelerators
 * in the menu (menu labels render without shortcut hints — see C.16
 * story for rationale).
 *
 * `Ctrl` is the ⌃ key held together with ⌘, for macOS chords such as ⌃⌥⌘→. It is
 * only ever written beside `CmdOrCtrl`, matches only on macOS, and leaves every
 * keystroke without it matching exactly as before (`hasMod` still folds Ctrl into
 * `CmdOrCtrl` there).
 */

export interface KeystrokeParts {
  /** ⌃ held with ⌘ (macOS only); left out means not held. Never set without `cmdOrCtrl`. */
  ctrl?: boolean;
  cmdOrCtrl: boolean;
  shift: boolean;
  alt: boolean;
  /** `KeyboardEvent.key` value; letters uppercased. */
  key: string;
}

/**
 * Map of symbol-key characters → their layout-independent `event.code`
 * values. macOS rewrites `event.key` for these symbols when Option is
 * held (e.g. `Opt+]` → `’`, `Opt+[` → `“`, `Opt+\` → `«`), so matching
 * by `event.key` alone misses any `Cmd+Opt+symbol` keystroke. The
 * matcher falls back to `event.code` for any expected key that has an
 * entry here. Letters and digits are covered separately by
 * `alnumCode`, but only for macOS ⌘⌥ chords (Option rewrites them too:
 * `Opt+1` → `¡`, `Opt+G` → `©`).
 */
export const SYMBOL_KEY_TO_CODE: Record<string, string> = {
  "[": "BracketLeft",
  "]": "BracketRight",
  "{": "BracketLeft",
  "}": "BracketRight",
  "\\": "Backslash",
  "|": "Backslash",
  ";": "Semicolon",
  ":": "Semicolon",
  "'": "Quote",
  '"': "Quote",
  ",": "Comma",
  "<": "Comma",
  ".": "Period",
  ">": "Period",
  "/": "Slash",
  "?": "Slash",
  "`": "Backquote",
  "~": "Backquote",
  "=": "Equal",
  "+": "Equal",
  "-": "Minus",
  _: "Minus",
};

/**
 * Reverse of `SYMBOL_KEY_TO_CODE`: maps an `event.code` to the
 * unshifted canonical key character for that physical key. Used by
 * `keystrokeFromEvent` to recover the canonical key when macOS Option
 * rewrites the produced character. Only unshifted variants are listed
 * — shift state is preserved separately via `KeystrokeParts.shift`.
 */
const SYMBOL_CODE_TO_KEY: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Backquote: "`",
  Equal: "=",
  Minus: "-",
};

/**
 * The layout-independent `event.code` of a letter or digit key
 * (`"G"` → `"KeyG"`, `"1"` → `"Digit1"`), or undefined for any other key.
 */
function alnumCode(key: string): string | undefined {
  if (/^[A-Z]$/.test(key)) return `Key${key}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return undefined;
}

/** Reverse of `alnumCode`: the canonical letter/digit for a `KeyX` / `DigitN` code. */
function alnumFromCode(code: string): string | undefined {
  const m = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code);
  return m ? (m[1] ?? m[2]) : undefined;
}

/**
 * True when running on macOS. Evaluated at call time so tests can
 * override `navigator.platform` per-case (the const form would bake the
 * test-runner's platform in at module load).
 */
export function isMac(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.platform === "string" &&
    /Mac/i.test(navigator.platform)
  );
}

/** The four modifier flags of a keyboard or mouse event; a flag left out counts as not held. */
export type ModifierState = Partial<
  Pick<KeyboardEvent | MouseEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">
>;

/** Meta or Ctrl: the `CmdOrCtrl` modifier of a keyboard shortcut. */
export function hasMod(e: ModifierState): boolean {
  return !!(e.metaKey || e.ctrlKey);
}

/** Whether a ⌃⌘ chord fires here: on macOS only, so a key hint for one shows nothing elsewhere. */
export function ctrlCmdChordsFire(): boolean {
  return isMac();
}

/** Meta and Ctrl held together: the modifiers a `Ctrl` keystroke names. */
export function hasCtrlAndCmd(e: ModifierState): boolean {
  return !!(e.metaKey && e.ctrlKey);
}

/** Whether a binding names the ⌃ modifier; an unparseable one (such as a "+" key capture) does not. */
export function namesCtrl(keystroke: string): boolean {
  try {
    return parseKeystroke(keystroke).ctrl === true;
  } catch {
    return false;
  }
}

/** A keystroke that names Ctrl with Cmd while this OS has no such chord, so it could never fire. */
export function isCtrlChordUnavailable(keystroke: string): boolean {
  return !isMac() && namesCtrl(keystroke);
}

/** The Meta key itself: a macOS Cmd feature that stays Cmd-only. */
export function hasCmd(e: ModifierState): boolean {
  return !!e.metaKey;
}

/** Meta on macOS, Ctrl elsewhere: the platform modifier for mouse gestures such as Cmd+click. */
export function hasPlatformMod(e: ModifierState): boolean {
  return !!(isMac() ? e.metaKey : e.ctrlKey);
}

/** Any of Meta, Ctrl, Alt or Shift is held. */
export function hasAnyModifier(e: ModifierState): boolean {
  return !!(e.metaKey || e.ctrlKey || e.altKey || e.shiftKey);
}

/** Any of Meta, Ctrl or Alt is held (Shift alone does not make a command chord). */
export function hasCommandModifier(e: ModifierState): boolean {
  return !!(e.metaKey || e.ctrlKey || e.altKey);
}

/**
 * The four modifier flags out of a posted message (a frame's key data), or `null` when
 * any of them is not a boolean.
 */
export function modifiersFrom(
  data: Record<string, unknown>,
): Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> | null {
  const { metaKey, ctrlKey, altKey, shiftKey } = data;
  if (
    typeof metaKey !== "boolean" ||
    typeof ctrlKey !== "boolean" ||
    typeof altKey !== "boolean" ||
    typeof shiftKey !== "boolean"
  )
    return null;
  return { metaKey, ctrlKey, altKey, shiftKey };
}

/**
 * A keydown built from `init` whose `getModifierState("AltGraph")` answers `init.modifierAltGraph`;
 * every other name answers as the event itself does. happy-dom ignores `modifierAltGraph` and
 * answers AltGraph with the Alt key's state, so without this a rebuilt Ctrl+Alt key would look
 * like AltGr in tests and not in a webview.
 */
export function keydownEvent(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", init);
  const native = event.getModifierState.bind(event);
  const altGraph = init.modifierAltGraph === true;
  Object.defineProperty(event, "getModifierState", {
    value: (name: string) => (name === "AltGraph" ? altGraph : native(name)),
  });
  return event;
}

/** Whether `key` is a Latin letter; a sign or a letter of another script is not. */
export function isLatinLetter(key: string): boolean {
  return /^\p{Script=Latin}$/u.test(key);
}

/**
 * Whether `e` types a letter that is not Latin on the physical key `code` (a Cyrillic or Greek
 * layout's letter on W's place). A Latin letter or a sign there is that layout's own key, never
 * the key `code` names on a QWERTY board.
 */
export function isNonLatinLetterOn(e: { key?: string; code?: string }, code: string): boolean {
  const key = typeof e.key === "string" ? e.key.toLowerCase() : "";
  return e.code === code && /^\p{L}$/u.test(key) && !isLatinLetter(key);
}

/** Parse a canonical keystroke string into its parts. Throws on invalid input. */
export function parseKeystroke(str: string): KeystrokeParts {
  const segments = str.split("+").map((s) => s.trim());
  const parts: KeystrokeParts = { cmdOrCtrl: false, shift: false, alt: false, key: "" };
  let keySet = false;

  for (const seg of segments) {
    if (seg === "Ctrl") {
      parts.ctrl = true;
    } else if (seg === "CmdOrCtrl") {
      parts.cmdOrCtrl = true;
    } else if (seg === "Shift") {
      parts.shift = true;
    } else if (seg === "Alt") {
      parts.alt = true;
    } else if (seg.length > 0) {
      if (keySet) {
        throw new Error(`Invalid keystroke "${str}": multiple non-modifier keys`);
      }
      parts.key = normalizeKey(seg);
      keySet = true;
    }
  }

  if (!keySet) {
    throw new Error(`Invalid keystroke "${str}": missing key`);
  }
  if (parts.ctrl && !parts.cmdOrCtrl) {
    throw new Error(`Invalid keystroke "${str}": Ctrl needs CmdOrCtrl`);
  }
  return parts;
}

/** Format parts back into canonical `Ctrl+CmdOrCtrl+Shift+Alt+X` form. */
export function formatKeystroke(parts: KeystrokeParts): string {
  const segments: string[] = [];
  if (parts.ctrl) segments.push("Ctrl");
  if (parts.cmdOrCtrl) segments.push("CmdOrCtrl");
  if (parts.shift) segments.push("Shift");
  if (parts.alt) segments.push("Alt");
  segments.push(parts.key);
  return segments.join("+");
}

/**
 * Render a keystroke for human display. On macOS, compact glyph form
 * (`⌘⇧P`); on other platforms, `Ctrl+Shift+P`. An empty input returns
 * an empty string so callers that resolve from an unknown action id
 * (e.g., stale persisted state after a downgrade) don't crash.
 */
export function formatKeystrokeDisplay(str: string): string {
  if (!str) return "";
  const parts = parseKeystroke(str);
  return formatModifiersDisplay(parts) + displayKey(parts.key);
}

/**
 * The modifiers of a chord, ready to prefix its key: `⌘⇧` on macOS,
 * `Ctrl+Shift+` elsewhere; `""` when none is held. ⌃ held with ⌘ comes first:
 * `⌃⌘⌥` on macOS, `Ctrl+Meta+Alt+` elsewhere (where `CmdOrCtrl` alone is Ctrl).
 */
export function formatModifiersDisplay(mods: Omit<KeystrokeParts, "key">): string {
  if (isMac())
    return `${mods.ctrl ? "⌃" : ""}${mods.cmdOrCtrl ? "⌘" : ""}${mods.shift ? "⇧" : ""}${mods.alt ? "⌥" : ""}`;
  const names: string[] = [];
  if (mods.ctrl) names.push("Ctrl", "Meta");
  else if (mods.cmdOrCtrl) names.push("Ctrl");
  if (mods.shift) names.push("Shift");
  if (mods.alt) names.push("Alt");
  return names.map((n) => `${n}+`).join("");
}

/**
 * Render a chord held with the Control key itself, for a handler that reads
 * `e.ctrlKey` on every platform (`⌃G` on macOS, `Ctrl+G` elsewhere). Display
 * only: `str` is a canonical keystroke without `CmdOrCtrl` (`"G"`,
 * `"Shift+Tab"`); a binding's ⌃ held with ⌘ is the `Ctrl` modifier instead.
 */
export function formatControlDisplay(str: string): string {
  if (!str) return "";
  const parts = parseKeystroke(str);
  const control = isMac() ? "⌃" : "Ctrl+";
  return control + formatModifiersDisplay({ ...parts, cmdOrCtrl: false }) + displayKey(parts.key);
}

/**
 * A hint for a key only the Meta key serves (`hasCmd`, `isCmdW`): the chord on
 * macOS, and `""` elsewhere, where Ctrl would do nothing and no hint shows.
 */
export function formatMetaOnlyDisplay(str: string): string {
  return isMac() ? formatKeystrokeDisplay(str) : "";
}

/** A modifier a click hint names. */
export type ClickModifier = "CmdOrCtrl" | "Shift" | "Alt";

/** A modifier+click gesture for a hint: `⌥-click` on macOS, `Alt+click` elsewhere. */
export function formatModifierClick(mod: ClickModifier): string {
  if (isMac()) return `${{ CmdOrCtrl: "⌘", Shift: "⇧", Alt: "⌥" }[mod]}-click`;
  return `${mod === "CmdOrCtrl" ? "Ctrl" : mod}+click`;
}

/**
 * A keystroke as an `aria-keyshortcuts` value (`Meta+Shift+P` on macOS,
 * `Control+Shift+P` elsewhere), so assistive tech announces it apart from the
 * control's name. A `Ctrl` keystroke names both keys (`Control+Meta+…`). An
 * empty input returns an empty string.
 */
export function ariaKeyshortcuts(str: string): string {
  if (!str) return "";
  const parts = parseKeystroke(str);
  const mods: string[] = [];
  if (parts.ctrl) mods.push("Control", "Meta");
  else if (parts.cmdOrCtrl) mods.push(isMac() ? "Meta" : "Control");
  if (parts.shift) mods.push("Shift");
  if (parts.alt) mods.push("Alt");
  return [...mods, parts.key].join("+");
}

/**
 * Build a canonical keystroke string from a `KeyboardEvent`. Used by the
 * settings capture UI when the user presses a key combination to bind.
 * Returns `null` if the event is a bare modifier press (no key yet).
 *
 * Symmetric with `matchesKeystroke`'s `event.code` fallback: when Alt
 * is held AND the rewritten character is not a symbol the matcher
 * already understands, fall back to the canonical key char derived
 * from `event.code` so the captured rebind round-trips. Without this,
 * rebinding to `Cmd+Opt+]` would write `CmdOrCtrl+Alt+’` to settings
 * and the matcher would never fire against the user's keystroke.
 *
 * Meta and Ctrl held together build a `Ctrl` keystroke on every platform, so the
 * capture UI can refuse one off macOS, where it never matches.
 */
export function keystrokeFromEvent(event: KeyboardEvent): string | null {
  if (
    event.key === "Control" ||
    event.key === "Meta" ||
    event.key === "Shift" ||
    event.key === "Alt"
  ) {
    return null;
  }
  const normalizedKey = normalizeKey(event.key);
  const key =
    event.altKey && SYMBOL_KEY_TO_CODE[normalizedKey] === undefined
      ? (SYMBOL_CODE_TO_KEY[event.code] ??
        (event.metaKey && isMac() ? alnumFromCode(event.code) : undefined) ??
        normalizedKey)
      : normalizedKey;
  const ctrl = hasCtrlAndCmd(event);
  const parts: KeystrokeParts = {
    ctrl,
    cmdOrCtrl: ctrl || (isMac() ? event.metaKey : event.ctrlKey),
    shift: event.shiftKey,
    alt: event.altKey,
    key,
  };
  return formatKeystroke(parts);
}

export interface MatchOptions {
  /** On macOS, `CmdOrCtrl` means ⌘ only: a Control chord never matches, and nor does a
   *  `Ctrl` keystroke. For keys claimed from a terminal, where ⌃-chords are shell input
   *  (⌃T, ⌃F, ⌃K…). */
  macCmdOnly?: boolean;
}

/** Whether a `KeyboardEvent` matches the parsed keystroke. */
export function matchesKeystroke(
  event: KeyboardEvent,
  keystroke: string,
  options: MatchOptions = {},
): boolean {
  let expected: KeystrokeParts;
  try {
    expected = parseKeystroke(keystroke);
  } catch {
    return false;
  }
  // Off macOS, AltGr reports as Ctrl+Alt while it types a character: never a shortcut.
  if (!isMac() && event.getModifierState?.("AltGraph")) return false;
  // `CmdOrCtrl` matches either Meta or Ctrl — Tauri / Electron's
  // `CommandOrControl` accelerator convention. A strict per-platform
  // check via `isMac()` breaks under Playwright (Desktop Chrome's UA
  // reports `Win32` regardless of host OS) and is also user-hostile
  // for users on remapped keyboards.
  if (expected.ctrl) {
    // ⌃ held with ⌘: macOS only, never from a terminal, and both keys held.
    if (!ctrlCmdChordsFire() || options.macCmdOnly || !hasCtrlAndCmd(event)) return false;
  } else {
    const actualCmdOrCtrl = hasMod(event);
    if (actualCmdOrCtrl !== expected.cmdOrCtrl) return false;
    if (options.macCmdOnly && expected.cmdOrCtrl && isMac() && (!event.metaKey || event.ctrlKey))
      return false;
  }
  if (event.shiftKey !== expected.shift) return false;
  if (event.altKey !== expected.alt) return false;
  if (normalizeKey(event.key) === expected.key) return true;
  // Layout-independent fallback for symbol keys that macOS rewrites
  // under Option (Cmd+Opt+] etc).
  const expectedCode = SYMBOL_KEY_TO_CODE[expected.key];
  if (expectedCode !== undefined && event.code === expectedCode) return true;
  // macOS Option rewrites letters and digits as well (`Cmd+Opt+1` reports `¡`), so
  // a ⌘⌥ chord on one falls back to its physical key. Only there: elsewhere Ctrl+Alt
  // is AltGr, whose produced character is authoritative.
  const alnum = expected.alt && event.metaKey && isMac() ? alnumCode(expected.key) : undefined;
  return alnum !== undefined && event.code === alnum;
}

/** Reserved-key reason, surfaced by the settings UI inline error. */
export interface ReservedKeyReason {
  readonly message: string;
}

/** The backquote key as a keystroke names it: `` ` ``, its shifted `~`, or its code. */
function isBackquote(key: string): boolean {
  return key === "`" || key === "~" || key === "Backquote";
}

/** macOS cycles an app's windows with ⌘` and back with ⌘⇧`, so Shift doesn't free it. Both
 *  `isReservedKeystroke` and `isReservedForDashboardCommand` refuse it. */
function macWindowCycleReason(str: string): ReservedKeyReason | null {
  if (!isMac()) return null;
  let parts: KeystrokeParts;
  try {
    parts = parseKeystroke(str);
  } catch {
    return null;
  }
  if (!parts.cmdOrCtrl || parts.ctrl || parts.alt || !isBackquote(parts.key)) return null;
  return { message: "macOS reserves ⌘` for cycling windows" };
}

/** What macOS does with ⌃⌘ and these keys, held with nothing else. */
const MAC_CTRL_CMD_CHORDS: Readonly<Record<string, string>> = {
  Q: "locking the screen",
  F: "full screen",
  Space: "the emoji picker",
  D: "looking up a word",
};

/** macOS's own ⌃⌘ chords: lock screen, full screen, the emoji picker and look up. */
function macCtrlCmdReason(parts: KeystrokeParts): ReservedKeyReason | null {
  if (!isMac() || !parts.ctrl || !parts.cmdOrCtrl || parts.shift || parts.alt) return null;
  const what = MAC_CTRL_CMD_CHORDS[parts.key];
  return what ? { message: `macOS reserves ⌃⌘${parts.key} for ${what}` } : null;
}

/**
 * Blocked only without additional modifiers (`⌘⇧Q` is NOT blocked), except macOS's ⌘` and
 * ⌘⇧` (window cycling), which Shift doesn't free.
 *
 * Platform-specific (macOS only): Q / M / H / Tab / Space — reserved by the OS — and ⌃⌘ with
 * Q / F / Space / D (lock screen, full screen, emoji, look up).
 * Universal (all platforms): W (app-bound tab/Settings close), and
 * C / V / X / Z / A — clipboard + undo + select-all. These are so
 * near-universally expected that rebinding them is almost certainly
 * a mistake.
 *
 * `⌘F/S/P/N` are NOT blocked — they're legitimately contested across
 * apps and the user may want to override them.
 */
export function isReservedKeystroke(str: string): ReservedKeyReason | null {
  let parts: KeystrokeParts;
  try {
    parts = parseKeystroke(str);
  } catch {
    return null;
  }
  const windowCycle = macWindowCycleReason(str);
  if (windowCycle) return windowCycle;
  const ctrlCmd = macCtrlCmdReason(parts);
  if (ctrlCmd) return ctrlCmd;
  if (!parts.cmdOrCtrl || parts.ctrl || parts.shift || parts.alt) return null;

  const primary = isMac() ? "⌘" : "Ctrl+";
  const osReservedPrefix = isMac() ? "macOS reserves" : "reserved by the OS:";

  switch (parts.key) {
    case "Q":
      if (!isMac()) return null;
      return { message: `${osReservedPrefix} ${primary}Q for Quit` };
    case "M":
      if (!isMac()) return null;
      return { message: `${osReservedPrefix} ${primary}M for Minimize` };
    case "H":
      if (!isMac()) return null;
      return { message: `${osReservedPrefix} ${primary}H for Hide` };
    case "W":
      return { message: `${primary}W is used by the app to close tabs and Settings` };
    case "C":
      return { message: `${primary}C is reserved for Copy` };
    case "V":
      return { message: `${primary}V is reserved for Paste` };
    case "X":
      return { message: `${primary}X is reserved for Cut` };
    case "Z":
      return { message: `${primary}Z is reserved for Undo` };
    case "A":
      return { message: `${primary}A is reserved for Select All` };
    case "Tab":
      if (!isMac()) return null;
      return { message: `${osReservedPrefix} ${primary}Tab for switching apps` };
    case "Space":
      if (!isMac()) return null;
      return { message: `${osReservedPrefix} ${primary}Space for Spotlight` };
    default:
      return null;
  }
}

/** A chord a host keeps from dashboard commands, as a default and as a rebind. */
export interface ReservedChord {
  keystroke: string;
  /** Who keeps it: the OS or the app around the dashboard. */
  owner: "os" | "app";
  /** What the chord does there, as Settings names it. */
  reason: string;
}

/** The environment hosting dashboards; each keeps its own chords. */
export type DashboardHost = "desktop";

/** The chords each host keeps from dashboard commands. Data, so another host (a
 *  browser, say) brings its own list. Only the desktop app exists today. */
export const HOST_RESERVED_CHORDS: Record<DashboardHost, readonly ReservedChord[]> = {
  desktop: [
    { keystroke: "CmdOrCtrl+Q", owner: "os", reason: "Quit" },
    { keystroke: "CmdOrCtrl+W", owner: "app", reason: "Close Tab" },
    { keystroke: "CmdOrCtrl+H", owner: "os", reason: "Hide" },
    { keystroke: "CmdOrCtrl+M", owner: "os", reason: "Minimize" },
    { keystroke: "CmdOrCtrl+Tab", owner: "os", reason: "Switch Apps" },
    { keystroke: "CmdOrCtrl+Space", owner: "os", reason: "Spotlight" },
    { keystroke: "CmdOrCtrl+A", owner: "os", reason: "Select All" },
    { keystroke: "CmdOrCtrl+C", owner: "os", reason: "Copy" },
    { keystroke: "CmdOrCtrl+V", owner: "os", reason: "Paste" },
    { keystroke: "CmdOrCtrl+X", owner: "os", reason: "Cut" },
    { keystroke: "CmdOrCtrl+Z", owner: "os", reason: "Undo" },
  ],
};

/** The host dashboards run in now. */
export const ACTIVE_DASHBOARD_HOST: DashboardHost = "desktop";

/** Why the active host keeps `str` from dashboard commands, or null. */
export function isReservedForDashboardCommand(str: string): ReservedKeyReason | null {
  const windowCycle = macWindowCycleReason(str);
  if (windowCycle) return windowCycle;
  const chord = HOST_RESERVED_CHORDS[ACTIVE_DASHBOARD_HOST].find((c) => c.keystroke === str);
  if (!chord) return null;
  const owner = chord.owner === "app" ? "CodeSense" : isMac() ? "macOS" : "The system";
  return { message: `${owner} uses ${formatKeystrokeDisplay(str)} for ${chord.reason}` };
}

/** Uppercase single ASCII letters and name the space bar (`" "` can't survive the
 *  `+`-joined format); leave other keys as-is. */
function normalizeKey(key: string): string {
  if (key.length === 1 && /[a-z]/.test(key)) return key.toUpperCase();
  if (key === " ") return "Space";
  return key;
}

/** Render a single key for human display. */
function displayKey(key: string): string {
  const MAP: Record<string, string> = {
    Enter: "⏎",
    Escape: "Esc",
    Tab: "⇥",
    Backspace: "⌫",
    Delete: "⌦",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
  };
  return MAP[key] ?? key;
}
