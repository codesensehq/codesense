// SPDX-License-Identifier: MIT
//! Office documents (`.docx`, `.xlsx`) read and edited in place. A [`Package`] opens the zip
//! behind a guard and writes back only the parts an edit changes, copying every other part raw,
//! so whatever this crate does not understand (styles, comments, charts, macros) survives
//! byte-identical. `docx` and `xlsx` read and edit their own parts on top of it; `delimited` reads
//! and writes `.csv` and `.tsv` tables; `calc` computes a workbook's formulas.

pub mod calc;
pub mod delimited;
pub mod docx;
pub mod package;
pub mod xlsx;

#[cfg(any(test, feature = "testutil"))]
pub mod testutil;

pub use package::{Guard, OfficeError, Package};
