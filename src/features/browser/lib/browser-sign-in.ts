// SPDX-License-Identifier: MIT
/**
 * Sign-ins the Browser can't do. Google refuses sign-in inside embedded browsers (its page says
 * "This browser or app may not be secure"), and the Browser never pretends to be another browser.
 * So a tab on Google's sign-in says so and offers the person's own browser instead.
 */

/** Google's sign-in pages: the sign-in itself, the account chooser, a site's "Sign in with
 *  Google" popup and the rejection page. */
const GOOGLE_SIGN_IN_PATHS = ["/signin", "/v3/signin", "/servicelogin", "/o/oauth2"];

/** Whether `url` is one of Google's sign-in pages (https, on `accounts.google.com`). */
export function isGoogleSignIn(url: string | undefined): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || parsed.hostname !== "accounts.google.com") return false;
  const path = parsed.pathname.toLowerCase();
  return GOOGLE_SIGN_IN_PATHS.some((p) => path === p || path.startsWith(`${p}/`));
}
