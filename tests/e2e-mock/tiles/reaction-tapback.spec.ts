// SPDX-License-Identifier: MIT
import { expect, test, type Locator, type Page } from "@playwright/test";

/**
 * Reactions as tapbacks (frontend mock backend): a small round bubble over the message bubble's
 * top outer corner (top-left on your own messages, top-right on everyone else's), labelled
 * "‹emoji› by ‹names›", with a count when more than one person used the emoji, a click that lists
 * who reacted, and the bubbles' colours in both themes. Checked on the agent chat's thread and on
 * the workspace chat (Party's rows), with a thread read answered here.
 */

const AGENT_TAB = "sess-login-lead";
const MINE = "acme/widgets#1";
const THEIRS = "acme/widgets#2";
const CODE_MINE = "acme/widgets#3";
const CODE_THEIRS = "acme/widgets#4";

const reactionsOf = (id: number) =>
  id === 1
    ? [{ emoji: "👍", reactors: ["lead"] }]
    : id === 2
      ? [
          { emoji: "🎉", reactors: ["human", "lead"] },
          { emoji: "🦀", reactors: ["lead"] },
        ]
      : [];

async function bootOverlay(page: Page, scheme: "light" | "dark" = "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
  await page.addInitScript(
    ({ reactions }) => {
      const now = Date.now();
      const text = (id: number) =>
        id === 3 || id === 4
          ? `line ${id} with \`inline code\` and [a link](https://example.com/${id})`
          : `line ${id}: ${"lorem ipsum dolor sit amet ".repeat(4)}`;
      const make = (handle: string) => ({
        handle,
        roles: [],
        messages: [1, 2, 3, 4].map((id) => {
          const mine = id === 1 || id === 3;
          return {
            id,
            team: { org: "acme", team: "widgets" },
            from: mine ? "human" : handle,
            fromName: mine ? "You" : "lead",
            to: mine ? handle : "human",
            toName: mine ? "lead" : "You",
            toRole: null,
            text: text(id),
            contentType: "markdown",
            createdAtMs: now - (5 - id) * 60_000,
            inReplyTo: null,
            via: null,
            replyTo: null,
            summary: null,
            unread: false,
            delivery: null,
            reactions: (reactions as Record<number, unknown>)[id] ?? [],
          };
        }),
      });
      type Internals = { invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown> };
      let inner: Internals | undefined;
      Object.defineProperty(window, "__TAURI_INTERNALS__", {
        configurable: true,
        get: () => inner,
        set: (v: Internals) => {
          const orig = v.invoke.bind(v);
          v.invoke = (cmd, args) => {
            if (cmd === "list_role_chat") return Promise.resolve(undefined);
            return cmd === "list_session_inbox" || cmd === "list_thread_inbox"
              ? Promise.resolve(make(String(args?.handle ?? args?.session ?? "x")))
              : orig(cmd, args);
          };
          inner = v;
        },
      });
    },
    { reactions: { 1: reactionsOf(1), 2: reactionsOf(2) } },
  );
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.goto("/?agents=team");
  await page.getByRole("button", { name: "Full screen" }).click();
  await page.getByTestId(`chat-cli-switch-${AGENT_TAB}-chat`).click();
  const overlay = page.getByTestId("chat-overlay");
  await expect(overlay.locator(`[data-mid="${THEIRS}"]`)).toBeAttached();
  return {
    row: (mid: string) => overlay.locator(`[data-mid="${mid}"]`),
    bubble: (mid: string) => overlay.locator(`[data-mid="${mid}"] .bub`),
  };
}

type Box = { x: number; y: number; width: number; height: number };
const box = async (l: Locator): Promise<Box> => (await l.boundingBox())!;

/** The tapback overlaps `corner` of the bubble, half over it, up and out of the corner. */
function expectOnCorner(tb: Box, bub: Box, corner: "top-left" | "top-right") {
  const cx = tb.x + tb.width / 2;
  const cy = tb.y + tb.height / 2;
  const cornerX = corner === "top-left" ? bub.x : bub.x + bub.width;
  // Its middle is within a few px of the corner, and it reaches out past both edges.
  expect(Math.abs(cx - cornerX)).toBeLessThan(10);
  expect(Math.abs(cy - bub.y)).toBeLessThan(10);
  expect(tb.y).toBeLessThan(bub.y);
  if (corner === "top-left") expect(tb.x).toBeLessThan(bub.x);
  else expect(tb.x + tb.width).toBeGreaterThan(bub.x + bub.width);
  expect(tb.y + tb.height).toBeGreaterThan(bub.y);
}

/** The point (just inside the tapback's top outer corner) hits the tapback: nothing clips it. */
async function expectNotClipped(page: Page, tb: Locator, corner: "top-left" | "top-right") {
  const b = await box(tb);
  const x = corner === "top-left" ? b.x + 5 : b.x + b.width - 5;
  const hit = await page.evaluate(
    ([px, py]) => document.elementFromPoint(px!, py!)?.closest(".ibx-tapback") !== null,
    [x, b.y + 12],
  );
  expect(hit).toBe(true);
}

test.describe("tapbacks on the agent chat's thread", () => {
  test("sit on the bubble's top-left corner on your message, top-right on another's @p1", async ({
    page,
  }) => {
    const { row, bubble } = await bootOverlay(page);
    const mine = row(MINE).locator(".ibx-tapback");
    await expect(mine).toHaveCount(1);
    expectOnCorner(await box(mine), await box(bubble(MINE)), "top-left");
    await expectNotClipped(page, mine, "top-left");
    const theirs = row(THEIRS).locator(".ibx-tapback");
    await expect(theirs).toHaveCount(2);
    expectOnCorner(await box(theirs.last()), await box(bubble(THEIRS)), "top-right");
    await expectNotClipped(page, theirs.last(), "top-right");
    // Side by side, in that corner.
    const [a, b] = [await box(theirs.nth(0)), await box(theirs.nth(1))];
    expect(Math.abs(a.y - b.y)).toBeLessThan(1);
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + 0.5);
  });

  test("are labelled by emoji and names, and count only more than one reactor @p1", async ({
    page,
  }) => {
    const { row } = await bootOverlay(page);
    const tapbacks = row(THEIRS).locator(".ibx-tapback");
    await expect(tapbacks.nth(0)).toHaveAttribute("aria-label", /^🎉 by you and /);
    await expect(tapbacks.nth(1)).toHaveAttribute("aria-label", /^🦀 by (?!you)/);
    await expect(tapbacks.nth(0).getByTestId("tapback-count")).toHaveText("2");
    await expect(tapbacks.nth(1).getByTestId("tapback-count")).toHaveCount(0);
    await expect(row(MINE).locator(".ibx-tapback").getByTestId("tapback-count")).toHaveCount(0);
  });

  test("take focus, show a focus ring, and open the names with Enter or Space @p1", async ({
    page,
  }) => {
    const { row } = await bootOverlay(page);
    const tb = row(THEIRS).locator(".ibx-tapback").first();
    // Moved there from the text box, so the browser shows the focus ring as it does for the keys.
    await page.getByTestId("chat-overlay").getByRole("textbox").click();
    await page.keyboard.press("ArrowLeft");
    await tb.focus();
    await page.keyboard.press("Shift");
    await expect(tb).toBeFocused();
    // The rule that draws the ring is there (every engine), and drawn where the engine takes this
    // focus as the keyboard's (WebKit's focus() from a script may not).
    const rule = await page.evaluate(() => {
      for (const sheet of document.styleSheets)
        for (const r of sheet.cssRules)
          if (r instanceof CSSStyleRule && r.selectorText === ".ibx-tapback:focus-visible")
            return r.cssText;
      return null;
    });
    expect(rule).toMatch(/outline: 2px solid/);
    if (await tb.evaluate((el) => el.matches(":focus-visible"))) {
      const ring = await tb.evaluate((el) => {
        const s = getComputedStyle(el);
        return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
      });
      expect(ring.style).toBe("solid");
      expect(ring.width).toBeGreaterThanOrEqual(2);
    }

    const names = row(THEIRS).getByRole("group", { name: "Reacted 🎉" });
    await page.keyboard.press("Enter");
    await expect(names).toBeVisible();
    await expect(names.getByRole("listitem")).toHaveText(["you", "lead"]);
    await page.keyboard.press("Escape");
    await expect(names).toHaveCount(0);
    await expect(tb).toBeFocused();
    await page.keyboard.press("Space");
    await expect(names).toBeVisible();
    // Mine is on it: the toggle is offered, and takes it back.
    await expect(names.getByRole("button", { name: "Remove your reaction" })).toBeVisible();
  });

  test("on your own message, a click lists names and offers no way to add one @p1", async ({
    page,
  }) => {
    const { row } = await bootOverlay(page);
    await row(MINE).locator(".ibx-tapback").click();
    const names = row(MINE).getByRole("group", { name: "Reacted 👍" });
    await expect(names).toBeVisible();
    await expect(names.getByRole("listitem")).toHaveText(["lead"]);
    await expect(names.getByRole("button")).toHaveCount(0);
    await expect(row(MINE).getByRole("button", { name: /^React to/ })).toHaveCount(0);
  });

  test("keep the add button and the All emoji picker reachable on another's message @p1", async ({
    page,
  }) => {
    const { row } = await bootOverlay(page);
    await row(CODE_THEIRS).hover();
    await row(CODE_THEIRS)
      .getByRole("button", { name: /^React to/ })
      .click();
    await row(CODE_THEIRS).getByRole("button", { name: "All emoji" }).click();
    const picker = page.getByRole("dialog", { name: "All emoji" });
    await expect(picker).toBeVisible();
    // In view, inside the thread's list.
    const [pb, lb] = [
      await box(picker),
      await box(page.getByTestId("chat-overlay").getByTestId("ibx-msgs")),
    ];
    expect(pb.x).toBeGreaterThanOrEqual(lb.x - 1);
    expect(pb.x + pb.width).toBeLessThanOrEqual(lb.x + lb.width + 1);
    expect(pb.y).toBeGreaterThanOrEqual(lb.y - 1);
    expect(pb.y + pb.height).toBeLessThanOrEqual(lb.y + lb.height + 1);
  });
});

// The text and its bubble: WCAG contrast from the computed colours, in both themes.
async function contrastOf(el: Locator, ground: Locator = el) {
  return el.evaluate(
    (node, groundHandle) => {
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      const rgba = (css: string): [number, number, number, number] => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = "#000";
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        return [r!, g!, b!, a! / 255];
      };
      // The ground's colour: its own background laid over those of its ancestors.
      const groundOf = (start: Element): [number, number, number] => {
        const layers: [number, number, number, number][] = [];
        for (let e: Element | null = start; e; e = e.parentElement) {
          const c = rgba(getComputedStyle(e).backgroundColor);
          if (c[3] > 0) layers.push(c);
          if (c[3] === 1) break;
        }
        let out: [number, number, number] = [255, 255, 255];
        for (const [r, g, b, a] of layers.reverse())
          out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a)];
        return out;
      };
      const lum = ([r, g, b]: number[]) => {
        const f = (v: number) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!);
      };
      const fg = rgba(getComputedStyle(node).color);
      const bg = groundOf((groundHandle as Element) ?? node);
      const mixed: [number, number, number] = [
        fg[0] * fg[3] + bg[0] * (1 - fg[3]),
        fg[1] * fg[3] + bg[1] * (1 - fg[3]),
        fg[2] * fg[3] + bg[2] * (1 - fg[3]),
      ];
      const [hi, lo] = [lum(mixed), lum(bg)].sort((a, b) => b - a);
      return (hi! + 0.05) / (lo! + 0.05);
    },
    await ground.elementHandle(),
  );
}

for (const scheme of ["light", "dark"] as const) {
  test(`bubble text reads at 4.5:1 on yours and on everyone else's (${scheme}) @p1`, async ({
    page,
  }) => {
    const { row, bubble } = await bootOverlay(page, scheme);
    await expect(page.locator("html")).toHaveClass(
      scheme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
    );
    for (const mid of [MINE, THEIRS, CODE_MINE, CODE_THEIRS]) {
      // Read until the theme's colours have settled; the 4.5:1 floor itself is unchanged.
      await expect
        .poll(() => contrastOf(row(mid).locator(".bub .inbox-md p").first(), bubble(mid)), {
          message: `${mid} text`,
        })
        .toBeGreaterThanOrEqual(4.5);
    }
    // Yours is blue (a blue channel above red), theirs a neutral step off the chat.
    const [own, other] = await Promise.all(
      [MINE, THEIRS].map((mid) =>
        bubble(mid).evaluate((el) => getComputedStyle(el).backgroundColor),
      ),
    );
    expect(own).not.toBe(other);
    // Code and links inside a bubble stay readable; links are underlined.
    for (const mid of [CODE_MINE, CODE_THEIRS]) {
      const code = row(mid).locator(".bub code");
      expect(await contrastOf(code), `${mid} code`).toBeGreaterThanOrEqual(4.5);
      const link = row(mid).locator(".bub a");
      expect(await contrastOf(link, bubble(mid)), `${mid} link`).toBeGreaterThanOrEqual(4.5);
    }
    await expect(row(CODE_MINE).locator(".bub a")).toHaveCSS("text-decoration-line", "underline");
    // The tapback is cut out of the bubble by a ring in the chat's colour.
    const ring = await row(THEIRS)
      .locator(".ibx-tapback")
      .first()
      .evaluate((el) => getComputedStyle(el).boxShadow);
    expect(ring).toMatch(/\b2px\b/);
  });
}

// The workspace chat (a story's chat and Party's rows): the gif-composer harness draws the real chat.
async function bootWorkspaceChat(page: Page, scheme: "light" | "dark" = "dark") {
  await page.emulateMedia({ colorScheme: scheme });
  await page.addInitScript((t) => localStorage.setItem("theme", t), scheme);
  await page.addInitScript(() => {
    type Internals = { invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown> };
    let inner: Internals | undefined;
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      configurable: true,
      get: () => inner,
      set: (v: Internals) => {
        const orig = v.invoke.bind(v);
        v.invoke = async (cmd, args) => {
          const res = await orig(cmd, args);
          if (cmd !== "workspace_chat_read") return res;
          const read = res as { messages: Record<string, unknown>[] };
          const at = (id: number, from: string, text: string, reactions: unknown[]) => ({
            messageId: id,
            workspaceId: args?.workspaceId,
            from,
            fromName: from === "human" ? "You" : from,
            createdAtMs: Date.UTC(2026, 10, 29, 9, 0) + id * 60_000,
            text,
            kind: "chat",
            reactions,
          });
          return {
            ...read,
            messages: [
              at(1, "builder", "The search box is wired to the provider.", [
                { emoji: "🎉", reactors: ["human", "reviewer"] },
                { emoji: "🦀", reactors: ["reviewer"] },
              ]),
              at(2, "human", "Thanks, ship it when green.", [
                { emoji: "👍", reactors: ["builder"] },
              ]),
              at(3, "builder", "Plain `code` and [a link](https://example.com).", []),
              at(4, "human", "Plain `code` and [a link](https://example.com).", []),
            ],
            headId: 4,
          };
        };
        inner = v;
      },
    });
  });
  await page.setViewportSize({ width: 1200, height: 800 });
  const q = new URLSearchParams({
    harness: "gif-composer",
    host: "tile",
    w: "540",
    h: "620",
    theme: scheme,
    consent: "1",
    fail: "0",
  });
  await page.goto(`/?${q}`);
  const rows = page.getByTestId("workspace-chat-message");
  await expect(rows).toHaveCount(4);
  return {
    row: (n: number) => rows.nth(n - 1),
    bubble: (n: number) => rows.nth(n - 1).locator(".wc-msg__content"),
  };
}

test.describe("tapbacks on the workspace chat", () => {
  test("sit on the bubble's top-right corner on another's, top-left on yours @p1", async ({
    page,
  }) => {
    const { row, bubble } = await bootWorkspaceChat(page);
    const theirs = row(1).locator(".ibx-tapback");
    await expect(theirs).toHaveCount(2);
    expectOnCorner(await box(theirs.last()), await box(bubble(1)), "top-right");
    await expectNotClipped(page, theirs.last(), "top-right");
    const mine = row(2).locator(".ibx-tapback");
    expectOnCorner(await box(mine), await box(bubble(2)), "top-left");
    await expectNotClipped(page, mine, "top-left");
    // Yours sits to the right of theirs.
    expect((await box(bubble(2))).x).toBeGreaterThan((await box(bubble(1))).x);
  });

  test("are labelled, counted, focusable and open the names with Enter @p1", async ({ page }) => {
    const { row } = await bootWorkspaceChat(page);
    const tb = row(1).locator(".ibx-tapback").first();
    await expect(tb).toHaveAttribute("aria-label", /^🎉 by you and reviewer$/);
    await expect(tb.getByTestId("tapback-count")).toHaveText("2");
    await tb.focus();
    await page.keyboard.press("Enter");
    await expect(row(1).getByRole("group", { name: "Reacted 🎉" })).toBeVisible();
  });

  for (const scheme of ["light", "dark"] as const) {
    test(`bubble text reads at 4.5:1 on yours and on everyone else's (${scheme}) @p1`, async ({
      page,
    }) => {
      const { row, bubble } = await bootWorkspaceChat(page, scheme);
      await expect(page.locator("html")).toHaveClass(
        scheme === "dark" ? /\bdark\b/ : /^(?!.*\bdark\b)/,
      );
      for (const n of [1, 2, 3, 4]) {
        const ratio = await contrastOf(row(n).locator(".wc-msg__content p").first(), bubble(n));
        expect(ratio, `row ${n} text`).toBeGreaterThanOrEqual(4.5);
      }
      for (const n of [3, 4]) {
        expect(await contrastOf(row(n).locator("code")), `row ${n} code`).toBeGreaterThanOrEqual(
          4.5,
        );
        expect(
          await contrastOf(row(n).locator("a"), bubble(n)),
          `row ${n} link`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
