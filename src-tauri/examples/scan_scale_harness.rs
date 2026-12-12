// SPDX-License-Identifier: MIT
//! Scan scale harness: how the classic pipeline list and the file view behave as
//! a content tree grows. All logic is in `codesense_lib::perf_support::scan_scale`;
//! this is a thin shell that parses the options, runs, prints the table and
//! exits nonzero on any error.
//!
//! Run on generated trees (the default sizes are 10k, 50k, 100k and 150k files):
//! `cargo run -p codesense --release --features bench-support --example scan_scale_harness -- --generate 10000,100000 --runs 3 --json scan-scale.json`
//!
//! Run on an existing content dir, read-only (`--mutate-copy <empty dir>` adds
//! the mutation scenarios and the file view's edits, run on a copy outside the
//! root; the copy has no `.git`, so its `edit_ms` runs no git status and the
//! generated trees' `edit_ms` is the one to read for edit latency):
//! `... --example scan_scale_harness -- --root <content dir> --runs 3`
//!
//! The `scan-scale-harness.yml` workflow uploads a macOS build. A downloaded
//! artifact loses its exec bit, and a browser download is quarantined, so run
//! `chmod +x scan_scale_harness` and, after a browser download,
//! `xattr -d com.apple.quarantine scan_scale_harness` before
//! `./scan_scale_harness --root <content dir> --runs 3`.
//!
//! The JSON (`--json <file>`) is one object:
//!
//! ```text
//! { "runs": K, "seed": S, "trees": [ {
//!     "source": "generated" | "root", "files", "stories", "docs",
//!     "classic": [ { "scenario": "cold" | "warm" | "relaunch" | "edit_1" | "edit_10"
//!                    | "edit_100" | "add_1" | "delete_1",
//!                    "p50_ms", "p95_ms", "over_10s",
//!                    "runs": [ { "ms", "hits", "inline", "stale", "over_10s",
//!                                relaunch only: "load_ms", "file_bytes", "snapshot_ms",
//!                                "write_ms" } ] } ],
//!     "html" (as a person lists the tree), and "html_team" (as the app lists a team's
//!     folder, the team its caller; a generated tree's only, null on a --root run):
//!             { "dirty",
//!               "first_paint": { "paint_ms", "warm_p50_ms", "warm_p95_ms", "fill_ms",
//!                                "edit_ms", "rows", "files_read" },
//!               "folders": [ { "folder", "rows", "files_read", "cold_ms", "list_p50_ms",
//!                              "list_p95_ms", "warm_files_read",
//!                              "split":  { "enumerate_ms", "admit_ms", "stat_ms", "build_ms",
//!                                          "total_ms", "canonicalizes",
//!                                          "canonicalizes_per_row" },
//!                              "whole":  { "pathspec", "paths", "p50_ms", "p95_ms" },
//!                              "scoped": { "pathspec", "paths", "p50_ms", "p95_ms" } } ],
//!               "row_meta_len" }
//! } ] }
//! ```

use codesense_lib::perf_support::scan_scale::{run, Args};

fn main() {
    let args = match Args::parse(std::env::args().skip(1)) {
        Ok(args) => args,
        Err(error) => {
            eprintln!("{error}");
            std::process::exit(2);
        }
    };
    match run(&args) {
        Ok(report) => print!("{}", report.table()),
        Err(error) => {
            eprintln!("scan scale harness failed: {error}");
            std::process::exit(1);
        }
    }
}
