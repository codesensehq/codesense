// SPDX-License-Identifier: MIT
import "./staged-image-chip.css";
import { formatBytes } from "@/shared/lib/side-frame";
import type { IngestedImage } from "@/tauri/commands";

/** What a composer shows for a dropped, pasted or picked file: the image it staged, or the
 *  file it refused because it isn't an image. */
export type StagedFile =
  | { kind: "image"; image: IngestedImage }
  | { kind: "refused"; name: string };

/** The refusal chip's text for a file named `name`. */
const refusedText = (name: string) => `${truncateMiddle(name)} · only images can be sent here`;

/** `name` with its middle cut out past `max` characters, so the extension stays visible. */
function truncateMiddle(name: string, max = 32): string {
  if (name.length <= max) return name;
  const keep = max - 1;
  const tail = Math.ceil(keep / 2);
  return `${name.slice(0, keep - tail)}…${name.slice(name.length - tail)}`;
}

function RemoveIcon(): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      aria-hidden="true"
    >
      <path d="m4 4 8 8M12 4l-8 8" strokeLinecap="round" />
    </svg>
  );
}

/**
 * The staged file in a composer: an image's thumbnail, name and size with a remove button,
 * or, for a file that isn't an image, a red line saying so with the same button. Both
 * composers use it.
 */
export function StagedImageChip({
  staged,
  onRemove,
  testId,
}: {
  staged: StagedFile;
  onRemove: () => void;
  /** The chip's test id for an image; a refused file's is `<testId>-refused`. */
  testId: string;
}): React.JSX.Element {
  if (staged.kind === "refused") {
    return (
      <div className="cs-gif gs gs--refused" data-testid={`${testId}-refused`} role="status">
        <div className="gs-f">
          <span className="gs-help" title={staged.name}>
            <span>{refusedText(staged.name)}</span>
          </span>
        </div>
        <button type="button" className="gs-rm" aria-label="Remove file" onClick={onRemove}>
          <RemoveIcon />
        </button>
      </div>
    );
  }
  const { image } = staged;
  return (
    <div className="cs-gif gs" data-testid={testId}>
      <div className="gs-media">
        <div className="gs-thumb" role="img" aria-label={`Image: ${image.alt}`}>
          <img alt="" src={image.preview} draggable={false} />
          <button type="button" className="gs-x" aria-label="Remove image" onClick={onRemove}>
            <RemoveIcon />
          </button>
        </div>
      </div>
      <div className="gs-f">
        <span className="gs-help">
          <span title={image.alt}>{truncateMiddle(image.alt)}</span>
          <span>{formatBytes(image.bytes)}</span>
        </span>
      </div>
    </div>
  );
}
