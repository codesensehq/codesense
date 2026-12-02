// SPDX-License-Identifier: MIT
import { Smile } from "lucide-react";
import { InfoTip } from "@/components/ui/tooltip";

/** A composer's tool button with its name as a tooltip, on hover and on keyboard focus. */
export function ComposeTip({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <InfoTip label={label} side="top">
      {children}
    </InfoTip>
  );
}

/** The GIF button's glyph, in both composers. */
export function GifIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="2" y="5" width="20" height="14" rx="2.5" />
      <text x="12" y="15.6" textAnchor="middle">
        GIF
      </text>
    </svg>
  );
}

/** The emoji button `useEmojiCompose` drives: pressed while its picker is open. */
export function EmojiButton({
  ref,
  className,
  open,
  disabled = false,
  onClick,
  onKeyDown,
}: {
  ref: React.Ref<HTMLButtonElement>;
  className: string;
  open: boolean;
  disabled?: boolean;
  onClick: () => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}): React.JSX.Element {
  return (
    <ComposeTip label="Add emoji">
      <button
        ref={ref}
        type="button"
        className={className}
        aria-label="Add emoji"
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={onClick}
        onKeyDown={onKeyDown}
      >
        <Smile aria-hidden />
      </button>
    </ComposeTip>
  );
}
