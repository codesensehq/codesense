// SPDX-License-Identifier: MIT
import { useRef } from "react";
import { Plus, Smile } from "lucide-react";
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

/** The "+" in a composer's box: opens a file picker filtered to images and hands the chosen
 *  file on, to be staged like a drop. A file that isn't an image can still be chosen (the
 *  picker's filter is only a hint); the composer says so on its chip. */
export function AttachButton({
  className,
  disabled = false,
  onFile,
}: {
  className: string;
  disabled?: boolean;
  onFile: (file: File) => void;
}): React.JSX.Element {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <ComposeTip label="Attach an image">
        <button
          type="button"
          className={className}
          aria-label="Attach an image"
          disabled={disabled}
          data-testid="compose-attach"
          onClick={() => input.current?.click()}
        >
          <Plus aria-hidden />
        </button>
      </ComposeTip>
      <input
        ref={input}
        type="file"
        hidden
        tabIndex={-1}
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        data-testid="compose-attach-input"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          // The same file chosen again must still fire a change.
          e.currentTarget.value = "";
          for (const file of files) onFile(file);
        }}
      />
    </>
  );
}
