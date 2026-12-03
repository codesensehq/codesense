// SPDX-License-Identifier: MIT
/** An unread count as a badge shows it: the number, capped at "99+". */
export const countLabel = (n: number) => (n > 99 ? "99+" : n);
