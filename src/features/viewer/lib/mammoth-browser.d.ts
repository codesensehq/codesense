// SPDX-License-Identifier: MIT
// The browser build of mammoth is the same library as the package's main file, bundled for a
// page or a worker (it reads a file from an ArrayBuffer), and ships without its own types.
declare module "mammoth/mammoth.browser" {
  import mammoth from "mammoth";
  export default mammoth;
}
