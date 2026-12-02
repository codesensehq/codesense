// Seeded: polling the monitor list on a timer.
async fn poll(app: tauri::AppHandle) {
    let mut ticks = tokio::time::interval(std::time::Duration::from_secs(1));
    std::thread::spawn(move || run(&app));
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        ticks.tick().await;
    }
}
