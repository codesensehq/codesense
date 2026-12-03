// Timers inside macro bodies: three fail in placement. `weird!` parses as neither expressions
// nor statements.
async fn poll(app: tauri::AppHandle) {
    let mut ticks = log!(tokio::time::interval(std::time::Duration::from_secs(1)));
    weird!(=> std::thread::spawn(move || run(&app)));
    loop {
        weird!(=> tokio::time::sleep(std::time::Duration::from_millis(500)));
    }
}
