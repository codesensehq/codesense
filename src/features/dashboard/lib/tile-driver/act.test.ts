// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from "vitest";

import { act, parseKey, type ActEnv } from "./act";
import { FieldOwners } from "./field-owners";
import { RefRegistry } from "./refs";
import { snapshot, type SnapshotNode } from "./snapshot";

const FAST: ActEnv = {
  timing: { highlightMs: 0, charMs: 0, longTextMs: 0, settleMs: 0 },
};

function mount(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.appendChild(root);
  const refs = new RefRegistry();
  const flat = (nodes: SnapshotNode[]): SnapshotNode[] =>
    nodes.flatMap((n) => [n, ...flat(n.children ?? [])]);
  const ref = (name: string) => {
    const node = flat(snapshot(root, refs).elements).find(
      (n) => n.name === name || n.text === name,
    );
    if (!node) throw new Error(`no node ${name}`);
    return node.ref;
  };
  return { root, refs, ref };
}
afterEach(() => {
  document.body.innerHTML = "";
});

/** The person's focus outside the tile: the host's chat composer. */
function personTypingOutside(): HTMLTextAreaElement {
  const composer = document.createElement("textarea");
  composer.setAttribute("aria-label", "Chat");
  document.body.appendChild(composer);
  composer.focus();
  return composer;
}

/** `event` as the browser marks a person's input. */
function trusted<E extends Event>(event: E): E {
  Object.defineProperty(event, "isTrusted", { value: true });
  return event;
}

describe("act", () => {
  it("clicks with the pointer and mouse sequence, never taking the person's focus", async () => {
    const composer = personTypingOutside();
    const { root, refs, ref } = mount(`<button>Open</button>`);
    const button = root.querySelector("button")!;
    const seen: string[] = [];
    for (const type of ["pointerdown", "mousedown", "focus", "pointerup", "mouseup", "click"])
      button.addEventListener(type, () => seen.push(type));
    const result = await act(root, refs, { action: "click", ref: ref("Open") }, FAST);
    expect(result).toMatchObject({ status: "ok", target: { role: "button", name: "Open" } });
    expect(seen).toEqual(["pointerdown", "mousedown", "pointerup", "mouseup", "click"]);
    expect(document.activeElement).toBe(composer);
  });

  it("types through the native setter with key and input events per character", async () => {
    const { root, refs, ref } = mount(`<input aria-label="Search" value="old">`);
    const input = root.querySelector("input")!;
    // A React-style tracker: an own `value` property that would hide a plain assignment.
    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
    const setter = vi.fn((v: string) => proto.set!.call(input, v));
    Object.defineProperty(HTMLInputElement.prototype, "value", { ...proto, set: setter });
    const events: string[] = [];
    for (const type of ["keydown", "keypress", "input", "keyup", "change"])
      input.addEventListener(type, (e) => events.push(`${type}:${(e as KeyboardEvent).key ?? ""}`));
    try {
      const result = await act(
        root,
        refs,
        { action: "type", ref: ref("Search"), text: "ab" },
        FAST,
      );
      expect(result).toMatchObject({ status: "ok", typed: 2 });
    } finally {
      Object.defineProperty(HTMLInputElement.prototype, "value", proto);
    }
    expect(input.value).toBe("ab");
    expect(setter).toHaveBeenCalled();
    expect(events.filter((e) => !e.startsWith("input"))).toEqual([
      "keydown:a",
      "keypress:a",
      "keyup:a",
      "keydown:b",
      "keypress:b",
      "keyup:b",
      "change:",
    ]);
    expect(events.filter((e) => e.startsWith("input"))).toHaveLength(3);
  });

  it("submits the form after typing when asked", async () => {
    const { root, refs, ref } = mount(`<form><input aria-label="Query"></form>`);
    const submitted = vi.fn((e: Event) => e.preventDefault());
    root.querySelector("form")!.addEventListener("submit", submitted);
    await act(root, refs, { action: "type", ref: ref("Query"), text: "x", submit: true }, FAST);
    expect(submitted).toHaveBeenCalledTimes(1);
  });

  it("paces typing unless instant, a word at a time for long text", async () => {
    const { root, refs, ref } = mount(`<textarea aria-label="Body"></textarea>`);
    const sleep = vi.fn(() => Promise.resolve());
    const env: ActEnv = { sleep, timing: { highlightMs: 300, charMs: 50, settleMs: 0 } };
    await act(root, refs, { action: "type", ref: ref("Body"), text: "hello" }, env);
    const typing = sleep.mock.calls.map((c) => (c as unknown as [number])[0]);
    expect(typing).toEqual([300, 50, 50, 50, 50, 50, 0]);
    sleep.mockClear();
    const long = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    await act(root, refs, { action: "type", ref: ref("Body"), text: long }, env);
    expect(sleep.mock.calls.length).toBe(1 + 40 + 1);
    sleep.mockClear();
    await act(root, refs, { action: "type", ref: ref("Body"), text: "fast", pace: "instant" }, env);
    expect(sleep.mock.calls.map((c) => (c as unknown as [number])[0])).toEqual([300, 0]);
    expect((root.querySelector("textarea") as HTMLTextAreaElement).value).toBe("fast");
  });

  it("yields to the person: trusted input on the field stops typing and keeps their text", async () => {
    const { root, refs, ref } = mount(`<input aria-label="Subject">`);
    const input = root.querySelector("input")!;
    let steps = 0;
    const sleep = async () => {
      steps++;
      if (steps === 4) {
        // The person types: a trusted event, as a real key press is.
        input.value += "!";
        const event = new Event("input", { bubbles: true });
        Object.defineProperty(event, "isTrusted", { value: true });
        input.dispatchEvent(event);
      }
    };
    const result = await act(
      root,
      refs,
      { action: "type", ref: ref("Subject"), text: "Hello there" },
      { sleep, timing: { highlightMs: 1, charMs: 1, settleMs: 0 } },
    );
    expect(result).toMatchObject({ status: "yielded", reason: "person-editing", typed: 3 });
    expect(input.value).toBe("Hel!");
  });

  it("yields when the person presses a key in the same field", async () => {
    const { root, refs, ref } = mount(`<input aria-label="To">`);
    const to = root.querySelector("input")!;
    let steps = 0;
    const sleep = async () => {
      if (++steps === 2) to.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "x" })));
    };
    const result = await act(
      root,
      refs,
      { action: "type", ref: ref("To"), text: "abc" },
      { sleep, timing: { highlightMs: 1, charMs: 1 } },
    );
    expect(result).toMatchObject({ status: "yielded", typed: 1 });
  });

  it("keeps the host composer's focus through a paced fill", async () => {
    const composer = personTypingOutside();
    const { root, refs, ref } = mount(`<textarea aria-label="Message"></textarea>`);
    const focusMoves = vi.fn();
    root.addEventListener("focusin", focusMoves);
    const result = await act(
      root,
      refs,
      { action: "type", ref: ref("Message"), text: "See you at 3" },
      { sleep: () => Promise.resolve(), timing: { highlightMs: 1, charMs: 1, settleMs: 0 } },
    );
    expect(result).toMatchObject({ status: "ok", typed: 12 });
    expect(root.querySelector("textarea")!.value).toBe("See you at 3");
    expect(document.activeElement).toBe(composer);
    expect(focusMoves).not.toHaveBeenCalled();
  });

  it("finishes the fill while the person types in another tile, and moving focus is no yield", async () => {
    const composer = personTypingOutside();
    const { root, refs, ref } = mount(`<input aria-label="Subject"><input aria-label="Cc">`);
    const subject = root.querySelector("input")!;
    let steps = 0;
    const sleep = async () => {
      steps++;
      // The person types in the chat: trusted keys and input, on another element.
      composer.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "h", bubbles: true })));
      composer.dispatchEvent(trusted(new Event("input", { bubbles: true })));
      // And focus leaving the field without the driver is not the person taking it over.
      if (steps === 2)
        subject.dispatchEvent(trusted(new FocusEvent("focusout", { bubbles: true })));
    };
    const result = await act(
      root,
      refs,
      { action: "type", ref: ref("Subject"), text: "Lunch" },
      { sleep, timing: { highlightMs: 1, charMs: 1, settleMs: 0 } },
    );
    expect(result).toMatchObject({ status: "ok", typed: 5 });
    expect(subject.value).toBe("Lunch");
    expect(document.activeElement).toBe(composer);
  });

  it("types into a contenteditable only when the person's focus is already in the tile", async () => {
    const composer = personTypingOutside();
    const { root, refs, ref } = mount(`<div contenteditable="true" aria-label="Body"></div>`);
    const body = root.querySelector("div")!;
    expect(
      await act(root, refs, { action: "type", ref: ref("Body"), text: "hi" }, FAST),
    ).toMatchObject({ status: "refused", reason: "needs-focus" });
    expect(document.activeElement).toBe(composer);
    expect(body.textContent).toBe("");
    // With the person's focus in the tile, the driver may place the caret there.
    body.focus();
    expect(
      (await act(root, refs, { action: "type", ref: ref("Body"), text: "hi" }, FAST)).status,
    ).toBe("ok");
  });

  it("reports its steps: outlining the target, acting, typing progress and done", async () => {
    const { root, refs, ref } = mount(`<input aria-label="Subject">`);
    const input = root.querySelector("input")!;
    const steps: [string, Element | null, unknown][] = [];
    await act(
      root,
      refs,
      { action: "type", ref: ref("Subject"), text: "Hi" },
      { ...FAST, onStep: (step, element, progress) => steps.push([step, element, progress]) },
    );
    expect(steps).toEqual([
      ["moving", input, undefined],
      ["acting", input, undefined],
      ["acting", input, { typed: 1, total: 2 }],
      ["acting", input, { typed: 2, total: 2 }],
      ["done", input, { typed: 2, total: 2 }],
    ]);
  });

  it("reports a yield as its own step, with how far typing got", async () => {
    const { root, refs, ref } = mount(`<input aria-label="To">`);
    const to = root.querySelector("input")!;
    const steps: string[] = [];
    let n = 0;
    const result = await act(
      root,
      refs,
      { action: "type", ref: ref("To"), text: "abc" },
      {
        timing: { highlightMs: 1, charMs: 1 },
        sleep: async () => {
          if (++n === 2) to.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "x" })));
        },
        onStep: (step, _el, progress) => steps.push(`${step}:${progress?.typed ?? ""}`),
      },
    );
    expect(result.status).toBe("yielded");
    expect(steps).toEqual(["moving:", "acting:", "acting:1", "yielded:1"]);
  });

  it("stops at the next character once its agent is paused, keeping the text so far", async () => {
    const { root, refs, ref } = mount(`<input aria-label="Subject">`);
    const input = root.querySelector("input")!;
    let paused = false;
    let n = 0;
    const result = await act(
      root,
      refs,
      { action: "type", ref: ref("Subject"), text: "Hello" },
      {
        timing: { highlightMs: 1, charMs: 1, settleMs: 0 },
        sleep: async () => {
          if (++n === 3) paused = true;
        },
        paused: () => paused,
      },
    );
    expect(result).toMatchObject({ status: "paused", typed: 2 });
    expect(input.value).toBe("He");
  });

  it("does nothing when its agent is paused before it acts", async () => {
    const { root, refs, ref } = mount(`<button>Send</button>`);
    const click = vi.fn();
    root.querySelector("button")!.addEventListener("click", click);
    const result = await act(
      root,
      refs,
      { action: "click", ref: ref("Send") },
      { ...FAST, paused: () => true },
    );
    expect(result).toMatchObject({ status: "paused", typed: 0 });
    expect(click).not.toHaveBeenCalled();
  });

  it("a field the person typed into while the agent filled it stays theirs", async () => {
    const { root, refs, ref } = mount(`<input aria-label="Subject">`);
    const input = root.querySelector("input")!;
    const owners = new FieldOwners();
    let n = 0;
    const first = await act(
      root,
      refs,
      { action: "type", ref: ref("Subject"), text: "Hello" },
      {
        timing: { highlightMs: 1, charMs: 1, settleMs: 0 },
        sleep: async () => {
          if (++n === 3) {
            input.value += "!";
            input.dispatchEvent(trusted(new Event("input", { bubbles: true })));
          }
        },
        owners,
      },
    );
    expect(first.status).toBe("yielded");
    const kept = input.value;
    const steps: string[] = [];
    const again = await act(
      root,
      refs,
      { action: "type", ref: ref("Subject"), text: "Overwrite" },
      { ...FAST, owners, onStep: (step) => steps.push(step) },
    );
    expect(again).toMatchObject({ status: "yielded", reason: "person-editing", typed: 0 });
    expect(input.value).toBe(kept);
    expect(steps).toEqual(["yielded"]);
    const node = snapshot(root, refs, { owners }).elements.find((e) => e.name === "Subject");
    expect(node?.owner).toBe("person");
  });

  it("a field the agent filled becomes the person's when they type in it, until they empty it", async () => {
    const { root, refs, ref } = mount(`<textarea aria-label="Body"></textarea>`);
    const body = root.querySelector("textarea")!;
    const owners = new FieldOwners();
    const fill = (text: string) =>
      act(root, refs, { action: "type", ref: ref("Body"), text }, { ...FAST, owners });
    expect((await fill("Draft")).status).toBe("ok");
    // The agent's own typing never takes it.
    expect(owners.owns(body)).toBe(false);
    body.dispatchEvent(trusted(new KeyboardEvent("keydown", { key: "x" })));
    body.value = "Draft, edited";
    body.dispatchEvent(trusted(new Event("input", { bubbles: true })));
    expect(owners.owns(body)).toBe(true);
    expect((await fill("Mine")).status).toBe("yielded");
    expect(body.value).toBe("Draft, edited");
    // Emptied by the person: handed back.
    body.value = "";
    body.dispatchEvent(trusted(new Event("input", { bubbles: true })));
    expect(owners.owns(body)).toBe(false);
    expect((await fill("Again")).status).toBe("ok");
    expect(body.value).toBe("Again");
  });

  it("answers stale for an unknown or removed ref, and never guesses", async () => {
    const { root, refs, ref } = mount(`<button>Gone</button>`);
    const gone = ref("Gone");
    root.innerHTML = `<button>Gone</button>`;
    const click = vi.fn();
    root.querySelector("button")!.addEventListener("click", click);
    expect(await act(root, refs, { action: "click", ref: gone }, FAST)).toEqual({
      status: "stale",
      message: "stale: re-read",
    });
    expect(await act(root, refs, { action: "click", ref: "e999" }, FAST)).toMatchObject({
      status: "stale",
    });
    expect(click).not.toHaveBeenCalled();
  });

  it("does not touch a confirm control until the engine's policy allowed it", async () => {
    const { root, refs, ref } = mount(`<button data-cs-confirm="req-7">Approve</button>`);
    const click = vi.fn();
    root.querySelector("button")!.addEventListener("click", click);
    const approve = ref("Approve");
    expect(await act(root, refs, { action: "click", ref: approve }, FAST)).toEqual({
      status: "confirm",
      target: { ref: approve, role: "button", name: "Approve", confirm: true, request: "req-7" },
    });
    expect(click).not.toHaveBeenCalled();
    // Hovering or scrolling it is not acting on it.
    expect((await act(root, refs, { action: "hover", ref: approve }, FAST)).status).toBe("ok");
    const allowed = await act(
      root,
      refs,
      { action: "click", ref: approve, confirmAllowed: true },
      FAST,
    );
    expect(allowed.status).toBe("ok");
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("selects an option by label or value, and names the options it lacks", async () => {
    const { root, refs, ref } = mount(
      `<select aria-label="Sort"><option value="new">Newest</option><option value="old">Oldest</option></select>`,
    );
    const select = root.querySelector("select")!;
    const composer = personTypingOutside();
    const changed = vi.fn();
    select.addEventListener("change", changed);
    expect(
      (await act(root, refs, { action: "select", ref: ref("Sort"), option: "Oldest" }, FAST))
        .status,
    ).toBe("ok");
    expect(select.value).toBe("old");
    await act(root, refs, { action: "select", ref: ref("Sort"), option: "new" }, FAST);
    expect(select.value).toBe("new");
    expect(changed).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(composer);
    expect(
      await act(root, refs, { action: "select", ref: ref("Sort"), option: "Top" }, FAST),
    ).toMatchObject({
      status: "invalid",
      message: "no option Top; options: Newest, Oldest",
    });
  });

  it("presses keys on the focused element, Enter activating a button and Tab moving focus", async () => {
    const { root, refs, ref } = mount(`<button>First</button><button>Second</button>`);
    const [first, second] = Array.from(root.querySelectorAll("button"));
    const click = vi.fn();
    first.addEventListener("click", click);
    await act(root, refs, { action: "press", ref: ref("First"), key: "Enter" }, FAST);
    expect(click).toHaveBeenCalledTimes(1);
    first.focus();
    const keys: string[] = [];
    first.addEventListener("keydown", (e) => keys.push(e.key));
    await act(root, refs, { action: "press", key: "Tab" }, FAST);
    expect(keys).toEqual(["Tab"]);
    expect(document.activeElement).toBe(second);
    // A Tab with the person's focus outside the tile would take it from them: refused, unsent.
    const composer = personTypingOutside();
    expect(
      await act(root, refs, { action: "press", ref: ref("Second"), key: "Tab" }, FAST),
    ).toMatchObject({ status: "refused", reason: "needs-focus" });
    expect(keys).toEqual(["Tab"]);
    expect(document.activeElement).toBe(composer);
  });

  it("hovers and scrolls by ref", async () => {
    const { root, refs, ref } = mount(`<button>Menu</button>`);
    const button = root.querySelector("button")!;
    const over = vi.fn();
    button.addEventListener("mouseover", over);
    expect((await act(root, refs, { action: "hover", ref: ref("Menu") }, FAST)).status).toBe("ok");
    expect(over).toHaveBeenCalled();
    expect(
      (await act(root, refs, { action: "scroll", ref: ref("Menu"), mayDrive: true }, FAST)).status,
    ).toBe("ok");
    expect(
      (await act(root, refs, { action: "scroll", direction: "down", mayDrive: true }, FAST)).status,
    ).toBe("ok");
  });

  it("outlines the target for the action and removes the outline after", async () => {
    const { root, refs, ref } = mount(`<button>Go</button>`);
    const removed = vi.fn();
    const highlight = vi.fn(() => removed);
    await act(root, refs, { action: "click", ref: ref("Go") }, { ...FAST, highlight });
    expect(highlight).toHaveBeenCalledWith(root.querySelector("button"));
    expect(removed).toHaveBeenCalledTimes(1);
  });

  it("refuses what it cannot do", async () => {
    const { root, refs, ref } = mount(`<button>Plain</button>`);
    expect(
      await act(root, refs, { action: "type", ref: ref("Plain"), text: "x" }, FAST),
    ).toMatchObject({
      status: "invalid",
      message: "that element takes no text",
    });
    expect(await act(root, refs, { action: "click" }, FAST)).toMatchObject({ status: "invalid" });
  });

  it("parses keys with modifiers", () => {
    expect(parseKey("Shift+Tab")).toMatchObject({ key: "Tab", modifiers: { shift: true } });
    expect(parseKey("Control++")).toMatchObject({ key: "+", modifiers: { ctrl: true } });
    expect(parseKey("a").modifiers).toEqual({ shift: false, ctrl: false, alt: false, meta: false });
  });
});

describe("an agent's target comes into view only inside a tile the person sees", () => {
  /** A scrollable box: its overflow, its content height and its box, as jsdom cannot lay out. */
  function scroller(el: HTMLElement, box: { top: number; height: number }) {
    el.style.overflowY = "auto";
    Object.defineProperty(el, "clientHeight", { configurable: true, value: box.height });
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: box.height * 4 });
    el.getBoundingClientRect = () =>
      ({ top: box.top, bottom: box.top + box.height, height: box.height }) as DOMRect;
    const scrollBy = vi.fn();
    (el as HTMLElement & { scrollBy: unknown }).scrollBy = scrollBy;
    return scrollBy;
  }
  /** `el` drawn at `top`, `height` tall. */
  const at = (el: Element, top: number, height = 20) => {
    el.getBoundingClientRect = () => ({ top, bottom: top + height, height }) as DOMRect;
  };
  const quiet = { ...FAST, personActive: () => false };

  /** A host tile: the app's own scroll area around a tile whose list scrolls. */
  function hostTile() {
    const app = document.createElement("div");
    document.body.appendChild(app);
    const { root, refs, ref } = mount(
      `<div id="list"><button>First</button><button>Far below</button></div>`,
    );
    app.appendChild(root);
    const list = root.querySelector<HTMLElement>("#list")!;
    const far = root.querySelectorAll("button")[1];
    const appScroll = scroller(app, { top: 0, height: 800 });
    const listScroll = scroller(list, { top: 100, height: 200 });
    at(far, 900);
    // Laid out: the tile is on screen (jsdom draws nothing, so it says so).
    far.getClientRects = () => [{}] as unknown as DOMRectList;
    return { root, refs, ref, far, appScroll, listScroll };
  }

  it("in a tile the person sees, the target glides into the tile's own view, never the app's", async () => {
    const { root, refs, ref, far, appScroll, listScroll } = hostTile();
    far.scrollIntoView = vi.fn();
    const clicked = vi.fn();
    far.addEventListener("click", clicked);
    expect((await act(root, refs, { action: "click", ref: ref("Far below") }, quiet)).status).toBe(
      "ok",
    );
    // Centred, smoothly: its middle (910) to the list's middle (200). Any agent, on a visible tile.
    expect(listScroll).toHaveBeenCalledWith({ top: 710, behavior: "smooth" });
    expect(clicked).toHaveBeenCalledOnce();
    expect(far.scrollIntoView).not.toHaveBeenCalled();
    expect(appScroll).not.toHaveBeenCalled();
  });

  it("under reduced motion the target comes into view at once", async () => {
    const { root, refs, ref, listScroll } = hostTile();
    const media = vi
      .spyOn(window, "matchMedia")
      .mockReturnValue({ matches: true } as unknown as MediaQueryList);
    await act(root, refs, { action: "hover", ref: ref("Far below") }, quiet);
    expect(listScroll).toHaveBeenCalledWith({ top: 710, behavior: "auto" });
    media.mockRestore();
  });

  it("a tile not on screen, or the person's hand in the tile, scrolls nothing; the action still runs", async () => {
    const hidden = hostTile();
    hidden.far.getClientRects = () => [] as unknown as DOMRectList;
    const clicked = vi.fn();
    hidden.far.addEventListener("click", clicked);
    await act(hidden.root, hidden.refs, { action: "click", ref: hidden.ref("Far below") }, quiet);
    expect(hidden.listScroll).not.toHaveBeenCalled();
    expect(clicked).toHaveBeenCalledOnce();

    const busy = hostTile();
    await act(
      busy.root,
      busy.refs,
      { action: "click", ref: busy.ref("Far below") },
      { ...FAST, personActive: () => true },
    );
    expect(busy.listScroll).not.toHaveBeenCalled();
    expect(busy.appScroll).not.toHaveBeenCalled();
  });

  it("show points at a target: into view and outlined, with nothing dispatched", async () => {
    const { root, refs, ref, far, listScroll } = hostTile();
    const events = vi.fn();
    for (const type of ["pointerdown", "mousedown", "click", "mouseover", "focus", "keydown"])
      far.addEventListener(type, events);
    const outlined = vi.fn(() => () => {});
    const result = await act(
      root,
      refs,
      { action: "show", ref: ref("Far below") },
      { ...quiet, highlight: outlined },
    );
    expect(result).toMatchObject({ status: "ok", target: { name: "Far below" } });
    expect(listScroll).toHaveBeenCalledWith({ top: 710, behavior: "smooth" });
    expect(outlined).toHaveBeenCalledWith(far);
    expect(events).not.toHaveBeenCalled();
  });

  it("any other agent's scroll is refused and moves nothing", async () => {
    const { root, refs, ref, appScroll, listScroll } = hostTile();
    expect(await act(root, refs, { action: "scroll", ref: ref("Far below") }, quiet)).toMatchObject(
      { status: "refused", reason: "not-talking-to", target: { name: "Far below" } },
    );
    expect(await act(root, refs, { action: "scroll", direction: "down" }, quiet)).toEqual({
      status: "refused",
      reason: "not-talking-to",
    });
    expect(listScroll).not.toHaveBeenCalled();
    expect(appScroll).not.toHaveBeenCalled();
  });

  it("an explicit scroll moves the tile's own scroller, and never the app around a host tile", async () => {
    const { root, refs, ref, appScroll, listScroll } = hostTile();
    expect(
      (await act(root, refs, { action: "scroll", ref: ref("Far below"), mayDrive: true }, quiet))
        .status,
    ).toBe("ok");
    // Centred: its middle (910) to the list's middle (200).
    expect(listScroll).toHaveBeenCalledWith({ top: 710, behavior: "auto" });
    expect(
      (await act(root, refs, { action: "scroll", direction: "down", mayDrive: true }, quiet))
        .status,
    ).toBe("ok");
    expect(appScroll).not.toHaveBeenCalled();
  });

  it("a host tile with nothing of its own to scroll scrolls nothing at all", async () => {
    const app = document.createElement("div");
    document.body.appendChild(app);
    const appScroll = scroller(app, { top: 0, height: 800 });
    const { root, refs, ref } = mount(`<button>Alone</button>`);
    app.appendChild(root);
    expect(
      (await act(root, refs, { action: "scroll", direction: "down", mayDrive: true }, quiet))
        .status,
    ).toBe("ok");
    expect(
      (await act(root, refs, { action: "scroll", ref: ref("Alone"), mayDrive: true }, quiet))
        .status,
    ).toBe("ok");
    expect(appScroll).not.toHaveBeenCalled();
  });

  it("an agent's scroll waits while the person works in the tile, and moves nothing", async () => {
    const { root, refs, ref, appScroll, listScroll } = hostTile();
    const busy = { ...FAST, personActive: (r: Element) => r === root };
    expect(
      await act(root, refs, { action: "scroll", ref: ref("Far below"), mayDrive: true }, busy),
    ).toMatchObject({
      status: "yielded",
      reason: "person-active",
      target: { name: "Far below" },
    });
    expect(
      await act(root, refs, { action: "scroll", direction: "up", mayDrive: true }, busy),
    ).toEqual({
      status: "yielded",
      reason: "person-active",
    });
    expect(listScroll).not.toHaveBeenCalled();
    expect(appScroll).not.toHaveBeenCalled();
  });
});

describe("a click a person can watch", () => {
  it("waits for the cursor to arrive, settles, shows the press, then clicks", async () => {
    const { root, refs, ref } = mount(`<input type="checkbox" aria-label="Done">`);
    const box = root.querySelector("input")!;
    const order: string[] = [];
    box.addEventListener("click", () => order.push(`click:${box.checked}`));
    let arrive!: () => void;
    const arrived = new Promise<void>((resolve) => (arrive = resolve));
    const sleep = vi.fn(async (ms: number) => {
      order.push(`sleep:${ms}`);
    });
    const running = act(
      root,
      refs,
      { action: "click", ref: ref("Done") },
      {
        sleep,
        timing: {
          highlightMs: 0,
          settleMs: 0,
          arriveCapMs: 1_400,
          pressSettleMs: 100,
          pressLeadMs: 60,
        },
        arrived: () => {
          order.push("waiting");
          return arrived;
        },
        onStep: (step) => order.push(step),
      },
    );
    await Promise.resolve();
    // On its way: nothing pressed, nothing clicked.
    expect(order).not.toContain("acting");
    arrive();
    await running;
    const i = (s: string) => order.indexOf(s);
    expect(i("moving")).toBeLessThan(i("waiting"));
    expect(i("sleep:100")).toBeLessThan(i("acting"));
    expect(i("acting")).toBeLessThan(i("sleep:60"));
    expect(i("sleep:60")).toBeLessThan(i("click:true"));
  });

  it("never waits past the cap for a cursor that does not come", async () => {
    const { root, refs, ref } = mount(`<button>Go</button>`);
    const clicked = vi.fn();
    root.querySelector("button")!.addEventListener("click", clicked);
    const result = await act(
      root,
      refs,
      { action: "click", ref: ref("Go") },
      {
        sleep: () => Promise.resolve(),
        timing: { highlightMs: 0, settleMs: 0 },
        arrived: () => new Promise<void>(() => {}),
      },
    );
    expect(result.status).toBe("ok");
    expect(clicked).toHaveBeenCalledTimes(1);
  });
});
