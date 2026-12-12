// SPDX-License-Identifier: MIT
/**
 * Whether one of the app's own layers sits over a Browser tab's page. The page is a native view
 * above the app, so under a menu, a dialog, a confirm, a list or a toast it hides and a picture
 * of it stands in (`browser-tile-body.tsx`). A tooltip never counts: it comes and goes as the pointer moves over
 * the address row's buttons, and hiding the page for it made the page flash.
 */

/** The app's own layers that can sit over a tile: popovers, dialogs and confirms, menus, lists
 *  and toasts. */
const APP_LAYERS =
  '[data-radix-popper-content-wrapper], [role="dialog"], [role="alertdialog"], [role="menu"], ' +
  '[role="listbox"], [data-sonner-toast]';

/** Whether one of the app's layers overlaps `rect`, other than inside `stage` itself or a
 *  tooltip. */
export function appLayerOver(
  rect: DOMRect,
  stage: HTMLElement,
  root: ParentNode = document,
): boolean {
  for (const el of root.querySelectorAll<HTMLElement>(APP_LAYERS)) {
    if (stage.contains(el) || isTooltip(el)) continue;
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

/** A popper wrapper that holds a tooltip (Radix puts `role="tooltip"` inside its content). */
const isTooltip = (el: HTMLElement) =>
  el.getAttribute("role") === "tooltip" || !!el.querySelector('[role="tooltip"]');

/** How long the page may stay shown over an app layer while its picture is taken. */
export const PICTURE_WAIT_MS = 300;

/** `picture`, calling `hide` once it has taken longer than `waitMs`: the page under an app layer
 *  hides at once then, rather than stay shown over the app until a slow (or never answering)
 *  engine sends the picture. The picture still counts when it comes. */
export function hideIfSlow<T>(
  picture: Promise<T>,
  hide: () => void,
  waitMs = PICTURE_WAIT_MS,
): Promise<T> {
  const timer = setTimeout(hide, waitMs);
  return picture.finally(() => clearTimeout(timer));
}
