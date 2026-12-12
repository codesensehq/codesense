// SPDX-License-Identifier: MIT
// The browser build of exceljs is the same library as the package's main file, prebuilt for a page
// or a worker (its own stream and buffer shims inside), and ships without its own types. It is
// imported by this path so the bundler never resolves the package's Node entry.
declare module "exceljs/dist/exceljs.min.js" {
  const ExcelJS: typeof import("exceljs");
  export default ExcelJS;
}
