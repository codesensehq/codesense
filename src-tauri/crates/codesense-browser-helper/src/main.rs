// SPDX-License-Identifier: MIT
//! The browser engine's helper process. CEF starts each of its subprocesses (GPU, renderer,
//! plugin and utility) as this program, from a helper app inside the CodeSense bundle
//! (`Contents/Frameworks/CodeSense Helper*.app`), and it runs CEF's process for the `--type` it
//! was given.
//!
//! Built only with the `engine` feature on macOS; without it, it does nothing.

fn main() {
    #[cfg(all(target_os = "macos", feature = "engine"))]
    std::process::exit(engine::run());
}

#[cfg(all(target_os = "macos", feature = "engine"))]
mod engine {
    use cef::{api_hash, args::Args, execute_process, library_loader::LibraryLoader, sys, App};

    /// Loads the engine's framework beside the helper app, then runs the subprocess.
    pub fn run() -> i32 {
        let Ok(exe) = std::env::current_exe() else { return 1 };
        let loader = LibraryLoader::new(&exe, true);
        if !loader.load() {
            eprintln!("browser helper: the browser engine's framework didn't load");
            return 1;
        }
        let _ = api_hash(sys::CEF_API_VERSION_LAST, 0);
        let args = Args::new();
        execute_process(Some(args.as_main_args()), None::<&mut App>, std::ptr::null_mut())
    }
}
