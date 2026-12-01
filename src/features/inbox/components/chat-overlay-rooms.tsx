// SPDX-License-Identifier: MIT
import { useRef } from "react";

/**
 * An agent tile's chat head switch between its rooms: Dev, the agent's own chat with you, and
 * Party, its workspace's room. A radio group on the Chat | CLI switch's segments; the arrow keys
 * move the choice and keep the focus here.
 */
export function ChatOverlayRooms({
  party,
  onChange,
}: {
  party: boolean;
  onChange: (party: boolean) => void;
}) {
  const refs = useRef<{ dev: HTMLButtonElement | null; party: HTMLButtonElement | null }>({
    dev: null,
    party: null,
  });
  const onArrow = (e: React.KeyboardEvent) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    onChange(!party);
    refs.current[party ? "dev" : "party"]?.focus();
  };
  const segment = (name: "Dev" | "Party", checked: boolean, key: "dev" | "party") => (
    <button
      type="button"
      role="radio"
      ref={(el) => {
        refs.current[key] = el;
      }}
      aria-checked={checked}
      tabIndex={checked ? 0 : -1}
      className="ibx-sw-seg"
      onClick={() => onChange(key === "party")}
      onKeyDown={onArrow}
    >
      {name}
    </button>
  );
  return (
    <div
      role="radiogroup"
      aria-label="Room"
      className="ibx-sw"
      data-labels="true"
      data-keeps-focus=""
      data-testid="chat-overlay-rooms"
    >
      {segment("Dev", !party, "dev")}
      {segment("Party", party, "party")}
    </div>
  );
}
