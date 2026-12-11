// SPDX-License-Identifier: MIT
/**
 * Where the address row shows who drives the page (B8): "‹Name› is driving" with Take over, while
 * an agent acts in the tab; nothing otherwise.
 */
import { BrowserDriving } from "@/features/presence/components/browser-driving";

export function BrowserDrivingSlot({ tile }: { tile: string }) {
  return <BrowserDriving tile={tile} />;
}
