// SPDX-License-Identifier: MIT
import { act, render } from "@testing-library/react";
import { useContext, useEffect } from "react";
import { expect, it, vi } from "vitest";

type Handler = (event: { payload: { confirmId: string; allow: boolean } }) => void;
const heard = vi.hoisted(() => ({ handler: null as Handler | null }));
vi.mock("@/shared/windows/listen-scoped", () => ({
  listenScoped: vi.fn((_event: string, _scope: string, handler: Handler) => {
    heard.handler = handler;
    return Promise.resolve(() => {});
  }),
}));

import { VerbConfirmationProvider } from "./verb-confirmation-provider";
import { VerbConfirmationContext, type Approval } from "./verb-confirmation-context";

function Asker({ id, onAnswer }: { id: string; onAnswer: (a: Approval) => void }) {
  const request = useContext(VerbConfirmationContext);
  useEffect(() => {
    void request({
      id,
      caller: {
        kind: "private",
        frameId: "frame-1",
        principal: "human",
        dashboard: "apps/gmail/tiles/inbox.html",
        slot: "center",
        team: null,
        scope: "private",
      },
      verb: "app.call",
      args: { verb: "send_draft" },
      allowAlways: false,
    } as never).then(onAnswer);
  }, [request, id, onAnswer]);
  return null;
}

it("an answer given in the agent's question settles its sheet once, and the first answer wins", async () => {
  const first = vi.fn();
  const second = vi.fn();
  render(
    <VerbConfirmationProvider>
      <Asker id="confirm-1" onAnswer={first} />
      <Asker id="confirm-2" onAnswer={second} />
    </VerbConfirmationProvider>,
  );
  // The second request, not at the head of the queue, settled from the ask: Decline.
  await act(async () => heard.handler!({ payload: { confirmId: "confirm-2", allow: false } }));
  expect(second).toHaveBeenCalledWith("cancel");
  // The first, approved there; a repeat answer or an unknown id does nothing.
  await act(async () => heard.handler!({ payload: { confirmId: "confirm-1", allow: true } }));
  await act(async () => heard.handler!({ payload: { confirmId: "confirm-1", allow: false } }));
  await act(async () => heard.handler!({ payload: { confirmId: "nope", allow: true } }));
  expect(first).toHaveBeenCalledTimes(1);
  expect(first).toHaveBeenCalledWith("once");
  expect(second).toHaveBeenCalledTimes(1);
});
