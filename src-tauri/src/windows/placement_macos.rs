// SPDX-License-Identifier: MIT
//! The screen observer's AppKit adapter: the one file of the monitor follow-up with OS code.
//!
//! On macOS, [`ObserverHost`] registers its block for
//! `NSApplicationDidChangeScreenParametersNotification` through `NSNotificationCenter` on the
//! main operation queue, so the step and its applies run on the main thread. Elsewhere the host
//! registers nothing: the window-event hook's own trigger is the only runner there.

use super::placement::{ObserverHost, ObserverQueue, ScreenBlock};

/// The host `.setup()` registers the screen observer through.
pub fn screen_observer_host() -> ScreenObserverHost {
    ScreenObserverHost
}

/// Whether the caller is on the main thread; `false` where there is no AppKit.
pub fn on_main_thread() -> bool {
    platform::on_main_thread()
}

pub struct ScreenObserverHost;

impl ObserverHost for ScreenObserverHost {
    fn observe_screens(&self, queue: ObserverQueue, block: ScreenBlock) {
        platform::observe_screens(queue, block);
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use std::ptr::NonNull;

    use block2::RcBlock;
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplicationDidChangeScreenParametersNotification;
    use objc2_foundation::{NSNotification, NSNotificationCenter, NSOperationQueue};

    use super::super::placement::{ObserverQueue, ScreenBlock};

    pub(super) fn observe_screens(queue: ObserverQueue, run: ScreenBlock) {
        let ObserverQueue::Main = queue;
        let block = RcBlock::new(move |_: NonNull<NSNotification>| run());
        let center = NSNotificationCenter::defaultCenter();
        let main = NSOperationQueue::mainQueue();
        // SAFETY: the name is AppKit's own constant, no sender object is passed, the main queue
        // has no further requirements, and the block only captures `Send + Sync` state.
        let token = unsafe {
            NSNotificationCenter::addObserverForName_object_queue_usingBlock(
                &center,
                Some(NSApplicationDidChangeScreenParametersNotification),
                None,
                Some(&main),
                &block,
            )
        };
        // The observer lives as long as the app: it is registered once and never removed.
        std::mem::forget(token);
    }

    pub(super) fn on_main_thread() -> bool {
        Option::is_some(&MainThreadMarker::new())
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    use super::super::placement::{ObserverQueue, ScreenBlock};

    pub(super) fn observe_screens(_: ObserverQueue, _: ScreenBlock) {}

    pub(super) fn on_main_thread() -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_adapter_registers_and_a_test_thread_is_not_main() {
        ObserverHost::observe_screens(
            &screen_observer_host(),
            ObserverQueue::Main,
            Box::new(|| {}),
        );
        assert!(!on_main_thread());
    }
}
