// SPDX-License-Identifier: MIT
// Types for gif-picker.js, the GIF picker and staged GIF the kit's Inbox pane and the app's workspace chat composer share.
export type GifPickerAct = (verb: string, args?: Record<string, unknown>) => Promise<unknown>;
export type GifCloseReason = "pick" | "escape" | "close" | "outside" | "notNow";
export interface GifPick {
  provider: "giphy" | "klipy";
  id: string;
  url: string;
  title: string;
  alt: string;
  /** The still as a `data:image/` URL, or null when there is none. */
  previewData: string | null;
  width: number;
  height: number;
}
export interface GifPicker {
  root: HTMLElement;
  open(): void;
  close(): void;
  toggle(): void;
  isOpen(): boolean;
  destroy(): void;
}
export interface GifPickerOptions {
  act: GifPickerAct;
  /** The page's `ui:gif` state, `{consent:{<provider>:true}}`, or a function that reads it. */
  uiState?: unknown;
  onStage?: (pick: GifPick) => void;
  provider?: string | null;
  openSettings?: (() => void) | null;
  onClose?: (reason: GifCloseReason) => void;
  anchor?: HTMLElement | null;
  /** False: the host already has chat.css, so no stylesheet link is added. */
  styles?: boolean;
}
export function mountGifPicker(el: HTMLElement, options: GifPickerOptions): GifPicker;
export interface GifStageMedia {
  url: string;
  alt: string;
  provider: "giphy" | "klipy";
  providerId: string;
}
export interface GifStage {
  root: HTMLElement;
  /** The description agents read as alt text; never empty. */
  alt(): string;
  /** Edit the description, as ⋯ › Edit description does. */
  edit(): void;
  media(): GifStageMedia;
  remove(): void;
  clear(): void;
}
export interface GifStageOptions {
  pick: GifPick;
  onRemove?: () => void;
  /** Each saved description. */
  onChange?: (alt: string) => void;
  /** An edit ended with Enter (saved) or Esc (cancelled): the page moves to the message. Leaving the field saves without it. */
  onDone?: () => void;
  styles?: boolean;
}
export function mountGifStage(el: HTMLElement, options: GifStageOptions): GifStage;
export const GIF_PROVIDERS: readonly ["giphy", "klipy"];
export const GIF_DEBOUNCE_MS: number;
export const GIF_MIN_QUERY: number;
export const GIF_LIMIT: number;
export function gifConsentOf(state: unknown): Partial<Record<"giphy" | "klipy", true>>;
