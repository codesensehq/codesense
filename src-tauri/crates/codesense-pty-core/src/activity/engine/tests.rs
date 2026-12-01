// SPDX-License-Identifier: MIT
// Declared by the unix transport, a `cfg_attr` path the cfg ratchet guard does not
// follow; the attribute below tells it this file is test code.
#![cfg(test)]
use super::*;
use crate::agent_cli::{orion::Orion, AgentCliAdapter};
use std::io::{Read, Write};
use std::net::{Shutdown, TcpListener};
use std::os::unix::net::{UnixListener, UnixStream};

fn strings(values: &[&str]) -> Vec<OsString> {
    values.iter().map(OsString::from).collect()
}

#[test]
fn a_cli_on_an_engine_is_spawned_through_the_helper_with_both_of_its_forms() {
    let arguments = strings(&["--no-daemon", "-c", "hooks.Stop=[]", "--", "hi"]);
    let argv = launch_argv(
        "/host/activity-helper".as_ref(),
        AgentCli::Codex,
        "/bin/codex".as_ref(),
        &arguments,
    );
    assert_eq!(argv[0], "/host/activity-helper");
    let launch = launch_of(&argv).unwrap();
    let endpoint = format!("unix://{CHANNEL_ENDPOINT}");
    assert_eq!(
        launch,
        EngineLaunch {
            provider: AgentCli::Codex,
            serves_at: false,
            end_on_loss: false,
            program: "/bin/codex".into(),
            engine: ["-c", "hooks.Stop=[]", "app-server", "--listen", &endpoint]
                .map(String::from)
                .to_vec(),
            attached: ["-c", "hooks.Stop=[]", "--remote", &endpoint]
                .map(String::from)
                .to_vec(),
            standalone: ["--no-daemon", "-c", "hooks.Stop=[]"]
                .map(String::from)
                .to_vec(),
            operands: ["--", "hi"].map(String::from).to_vec(),
        }
    );
}

/// What Codex's TUI refuses, or cannot resolve, beside `--remote` (checked against Codex
/// 0.162.1): an extra root, a writable-roots override, and an MCP server it names only in
/// part (an inherited project server switched off is `{enabled=false}`, with no transport).
const REFUSED_BESIDE_REMOTE: &[&str] = &[
    "--add-dir",
    "sandbox_workspace_write.writable_roots",
    "mcp_servers",
];

#[test]
fn a_team_workspace_codex_launch_attaches_its_tui_with_nothing_it_refuses() {
    // A scoped team-workspace launch: its servers switched off and its relay added, then
    // the team content root.
    let arguments = strings(&[
        "--no-daemon",
        "-c",
        "mcp_servers={\"codesense\"={enabled=false},\"codesense_scope_1\"={command=\"/bridge\"}}",
        "-c",
        "hooks.Stop=[]",
        "--add-dir",
        "/Users/me/team's content",
        "--",
        "list the team content",
    ]);
    let argv = launch_argv(
        "/host/activity-helper".as_ref(),
        AgentCli::Codex,
        "/bin/codex".as_ref(),
        &arguments,
    );
    let launch = launch_of(&argv).unwrap();
    for option in &launch.attached {
        assert!(
            !REFUSED_BESIDE_REMOTE
                .iter()
                .any(|refused| option.contains(refused)),
            "{option}"
        );
    }
    assert!(launch
        .engine
        .iter()
        .any(|option| option
            == "sandbox_workspace_write.writable_roots=[\"/Users/me/team's content\"]"));
    assert!(launch
        .engine
        .iter()
        .any(|option| option.starts_with("mcp_servers=")));
    // Should its engine not come up, it runs on its own with its extra root as given.
    let standalone: Vec<OsString> = launch.standalone.iter().map(OsString::from).collect();
    assert_eq!(standalone, arguments[..7]);
}

#[test]
fn a_cli_on_no_engine_or_a_run_that_takes_none_is_spawned_as_given() {
    let as_given = |cli: AgentCli, arguments: Vec<OsString>| {
        let argv = launch_argv(
            "/host/activity-helper".as_ref(),
            cli,
            "/bin/cli".as_ref(),
            &arguments,
        );
        assert_eq!(argv[0], "/bin/cli");
        assert_eq!(argv[1..], arguments[..]);
    };
    // Claude runs on no engine; a one-shot Codex has no TUI to attach.
    as_given(AgentCli::Claude, strings(&["--model", "m", "--", "hi"]));
    as_given(AgentCli::Codex, strings(&["exec", "go"]));
    // An argv that is not UTF-8 can't be handed to the helper.
    use std::os::unix::ffi::OsStringExt;
    as_given(
        AgentCli::Codex,
        vec![OsString::from_vec(vec![0xff]), OsString::from("hi")],
    );
}

#[test]
fn an_engine_serves_at_its_socket_or_a_link_to_it_and_both_go_when_it_ends() {
    let dir = tempfile::tempdir().unwrap();
    let real = dir.path().join("real.sock");
    let _listener = std::os::unix::net::UnixListener::bind(&real).unwrap();
    // Codex on Linux names its endpoint by a link to a socket of its own.
    let linked = dir.path().join("engine-linked.sock");
    std::os::unix::fs::symlink(&real, &linked).unwrap();
    assert!(is_socket(&real));
    assert!(is_socket(&linked));
    // A link to nothing, or to a file that is no socket, is no engine.
    let plain = dir.path().join("plain");
    std::fs::write(&plain, b"").unwrap();
    let to_plain = dir.path().join("engine-plain.sock");
    std::os::unix::fs::symlink(&plain, &to_plain).unwrap();
    assert!(!is_socket(&to_plain));
    assert!(!is_socket(&dir.path().join("engine-missing.sock")));
    remove_socket(&linked);
    assert!(std::fs::symlink_metadata(&linked).is_err());
    remove_socket(&real);
    assert!(!real.exists());
    // Nothing else is removed.
    remove_socket(&plain);
    assert!(plain.exists());
}

fn publication_rig(kind: &str) -> (tempfile::TempDir, PathBuf, Publication) {
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let endpoint = dir.path().join("engine-test.sock");
    let source = Orion
        .channel(&[format!("--serves-at={kind}")])
        .unwrap()
        .serves_at;
    assert!(source.is_some());
    let publication = publish_endpoint(&endpoint, Some(dir.path()), source).unwrap();
    (dir, endpoint, publication)
}

fn peer(endpoint: &Path) -> UnixStream {
    let stream = UnixStream::connect(endpoint).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream
}

#[test]
fn serves_at_is_preserved_in_the_helper_launch_without_serializing_a_resolver() {
    for kind in ["unix", "tcp"] {
        let launch = engine_launch(
            &Orion,
            crate::agent_cli::orion::ORION,
            "/bin/orion".as_ref(),
            &strings(&[&format!("--serves-at={kind}"), "--", "hello"]),
        )
        .unwrap();
        assert!(launch.serves_at);
        assert_eq!(launch.operands, ["--", "hello"]);
        let raw = serde_json::to_string(&launch).unwrap();
        assert_eq!(serde_json::from_str::<EngineLaunch>(&raw).unwrap(), launch);
    }
}

#[test]
fn serves_at_unix_links_a_later_socket_and_cleanup_keeps_the_target() {
    let (dir, endpoint, publication) = publication_rig("unix");
    assert!(!is_socket(&endpoint));
    let target = dir.path().join("orion.sock");
    let listener = UnixListener::bind(&target).unwrap();
    assert!(is_socket(&endpoint));
    let mut client = peer(&endpoint);
    let (mut server, _) = listener.accept().unwrap();
    client.write_all(b"ping").unwrap();
    let mut bytes = [0; 4];
    server.read_exact(&mut bytes).unwrap();
    assert_eq!(&bytes, b"ping");
    drop(publication);
    assert!(std::fs::symlink_metadata(endpoint).is_err());
    assert!(is_socket(&target));
}

#[test]
fn serves_at_tcp_resolves_each_connection_and_copies_both_half_closed_directions() {
    let (dir, endpoint, publication) = publication_rig("tcp");
    // Discovery does not exist yet: refuse this connection, retaining the listener.
    let mut rejected = peer(&endpoint);
    assert!(matches!(rejected.read(&mut [0]), Ok(0)));
    for response in [b"first".as_slice(), b"second".as_slice()] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        std::fs::write(
            dir.path().join("orion.addr"),
            listener.local_addr().unwrap().to_string(),
        )
        .unwrap();
        let response = response.to_vec();
        let expected = response.clone();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut request = Vec::new();
            stream.read_to_end(&mut request).unwrap();
            assert_eq!(request, b"ping");
            stream.write_all(&response).unwrap();
            stream.shutdown(Shutdown::Write).unwrap();
        });
        let mut client = peer(&endpoint);
        client.write_all(b"ping").unwrap();
        client.shutdown(Shutdown::Write).unwrap();
        let mut answer = Vec::new();
        client.read_to_end(&mut answer).unwrap();
        assert_eq!(answer, expected);
        server.join().unwrap();
    }
    drop(publication);
    assert!(!endpoint.exists());
}

#[test]
fn serves_at_tcp_preserves_websocket_upgrade_path_subprotocol_and_frames() {
    use tungstenite::client::IntoClientRequest;
    let (dir, endpoint, _publication) = publication_rig("tcp");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    std::fs::write(
        dir.path().join("orion.addr"),
        listener.local_addr().unwrap().to_string(),
    )
    .unwrap();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut socket = tungstenite::accept_hdr(
            stream,
            |request: &tungstenite::handshake::server::Request,
             mut response: tungstenite::handshake::server::Response| {
                assert_eq!(request.uri().path(), "/api/ws");
                assert_eq!(request.headers()["Sec-WebSocket-Protocol"], "orion-v1");
                response
                    .headers_mut()
                    .insert("Sec-WebSocket-Protocol", "orion-v1".parse().unwrap());
                Ok(response)
            },
        )
        .unwrap();
        let message = socket.read().unwrap();
        assert_eq!(message.to_text().unwrap(), "opaque rpc");
        socket.send(message).unwrap();
    });
    let mut request = "ws://localhost/api/ws".into_client_request().unwrap();
    request
        .headers_mut()
        .insert("Sec-WebSocket-Protocol", "orion-v1".parse().unwrap());
    let (mut client, response) = tungstenite::client(request, peer(&endpoint)).unwrap();
    assert_eq!(response.headers()["Sec-WebSocket-Protocol"], "orion-v1");
    client
        .send(tungstenite::Message::Text("opaque rpc".into()))
        .unwrap();
    assert_eq!(client.read().unwrap().to_text().unwrap(), "opaque rpc");
    server.join().unwrap();
}

#[test]
fn stopping_a_tcp_publication_closes_active_connections_and_removes_only_its_socket() {
    let (dir, endpoint, publication) = publication_rig("tcp");
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    std::fs::write(
        dir.path().join("orion.addr"),
        listener.local_addr().unwrap().to_string(),
    )
    .unwrap();
    let mut client = peer(&endpoint);
    let (mut server, _) = listener.accept().unwrap();
    server
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    drop(publication);
    assert_eq!(client.read(&mut [0]).unwrap(), 0);
    assert_eq!(server.read(&mut [0]).unwrap(), 0);
    assert!(!endpoint.exists());
    assert!(dir.path().join("orion.addr").exists());
}

// A child test process runs the real keeper; only adapter lookup is substituted, as it
// is for an ActivityOwner running Orion. Nothing is installed in the user's environment.
#[test]
fn keeper_process_fixture() {
    let Ok(raw) = std::env::var("CODESENSE_TEST_KEEPER_LAUNCH") else {
        return;
    };
    let endpoint = std::env::var_os("CODESENSE_TEST_KEEPER_ENDPOINT").unwrap();
    std::process::exit(keep_engine_with(
        &[endpoint, raw.into()],
        crate::agent_cli::orion::adapters,
    ));
}

/// An engine that serves on `<home>/orion.sock` (`unix`) or on a TCP port it names in
/// `<home>/orion.addr` (`tcp`), marks itself serving by creating `<home>/ready` (in one
/// step, so it is never seen half made), echoes one client and waits. A `stubborn` one
/// ignores SIGTERM, so its keeper stops it only by killing it once [`ENGINE_STOP`] is up.
const ENGINE: &str = r#"
import os, pathlib, signal, socket, sys
home, kind = pathlib.Path(sys.argv[1]), sys.argv[2]
if sys.argv[3:] == ['stubborn']: signal.signal(signal.SIGTERM, signal.SIG_IGN)
s = socket.socket(socket.AF_UNIX if kind == 'unix' else socket.AF_INET)
s.bind(str(home / 'orion.sock') if kind == 'unix' else ('127.0.0.1', 0))
s.listen()
if kind == 'tcp': (home / 'orion.addr').write_text('127.0.0.1:' + str(s.getsockname()[1]))
(home / 'ready').touch()
c, _ = s.accept()
c.sendall(c.recv(1024))
c.close()
signal.pause()
"#;

/// The real keeper of [`ENGINE`] serving as `kind` from `home`, at `endpoint`, run by
/// `cli`: this test binary itself, or a program that runs it as its last arguments.
fn keeper_run_by(
    mut cli: Command,
    home: &Path,
    kind: &str,
    stubborn: bool,
    endpoint: &Path,
) -> Command {
    let mut engine = vec![
        "-c".into(),
        ENGINE.into(),
        home.to_str().unwrap().into(),
        kind.into(),
    ];
    if stubborn {
        engine.push("stubborn".into());
    }
    let launch = EngineLaunch {
        provider: crate::agent_cli::orion::ORION,
        serves_at: true,
        end_on_loss: false,
        program: "/usr/bin/python3".into(),
        engine,
        standalone: vec![format!("--serves-at={kind}")],
        attached: vec![],
        operands: vec![],
    };
    cli.arg(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "activity::engine::transport::tests::keeper_process_fixture",
            "--nocapture",
        ])
        .env(
            "CODESENSE_TEST_KEEPER_LAUNCH",
            serde_json::to_string(&launch).unwrap(),
        )
        .env("CODESENSE_TEST_KEEPER_ENDPOINT", endpoint)
        .env("ORION_HOME", home)
        .stdin(Stdio::null())
        .stdout(Stdio::piped());
    cli
}

/// How long a test waits on a keeper's own signal (its engine's line, its engine serving,
/// its exit) before calling it lost: a guard against a hang, never a bound a keeper is
/// held to.
const LOST: Duration = Duration::from_secs(60);

/// Why a keeper named no engine.
#[derive(Debug, PartialEq)]
enum Unnamed {
    /// It closed its stdout first: it exited.
    Exited,
    /// It said nothing for [`LOST`].
    Silent,
}

/// The engine a keeper names on its `stdout`, read whole: the first line, ended by its
/// newline, whose last word parses as start_engine parses the keeper's line, after the
/// test harness's own lines. Read to the end on a thread of its own either way, so the
/// keeper (and its harness) never writes to a closed pipe.
fn engine_named(stdout: impl Read + Send + 'static) -> Result<u32, Unnamed> {
    let (named, engine) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut named = Some(named);
        let mut stdout = io::BufReader::new(stdout);
        let mut line = Vec::new();
        while stdout
            .read_until(b'\n', &mut line)
            .is_ok_and(|read| read > 0)
        {
            // Only a whole line: an unterminated one at the end is no line the keeper wrote.
            let pid = line
                .strip_suffix(b"\n")
                .map(String::from_utf8_lossy)
                .and_then(|line| {
                    let word = line.split_whitespace().last()?;
                    word.trim().parse::<u32>().ok()
                });
            if let (Some(pid), Some(sender)) = (pid, &named) {
                let _ = sender.send(pid);
                named = None;
            }
            line.clear();
        }
    });
    engine.recv_timeout(LOST).map_err(|lost| match lost {
        std::sync::mpsc::RecvTimeoutError::Disconnected => Unnamed::Exited,
        std::sync::mpsc::RecvTimeoutError::Timeout => Unnamed::Silent,
    })
}

/// The pid of the engine a keeper started, named on the keeper's `stdout` once it is
/// published.
fn named(stdout: impl Read + Send + 'static) -> u32 {
    match engine_named(stdout) {
        Ok(engine) => engine,
        Err(Unnamed::Exited) => panic!("keeper exited before naming its engine"),
        Err(Unnamed::Silent) => panic!("keeper never named its engine"),
    }
}

/// Waits until a published engine started from `home` serves at `endpoint`, while `running`
/// says its keeper's CLI still runs: the keeper publishes once its engine runs, which may not
/// serve yet.
fn serving(home: &Path, endpoint: &Path, mut running: impl FnMut() -> bool) {
    let deadline = Instant::now() + LOST;
    while !home.join("ready").exists() || !is_socket(endpoint) {
        assert!(running(), "keeper exited before its engine served");
        assert!(Instant::now() < deadline, "engine never served");
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// The pid of the engine a keeper started from `home`, named on the keeper's `stdout` once
/// it is published at `endpoint`, and returned once the engine serves there, while
/// `running` says its keeper's CLI still runs.
fn published(
    stdout: impl Read + Send + 'static,
    home: &Path,
    endpoint: &Path,
    running: impl FnMut() -> bool,
) -> u32 {
    let engine = named(stdout);
    serving(home, endpoint, running);
    engine
}

/// Asks `keeper` to end and waits until it has, calling `watch` as it waits: it ends its
/// engine first, however long that takes. Never killed here; one still running after
/// [`LOST`] fails the test. How long it took.
fn end(keeper: &mut std::process::Child, mut watch: impl FnMut()) -> Duration {
    let asked = Instant::now();
    // SAFETY: signalling our own child, which we then reap.
    unsafe {
        libc::kill(keeper.id() as i32, libc::SIGTERM);
    }
    while keeper.try_wait().unwrap().is_none() {
        watch();
        assert!(asked.elapsed() < LOST, "keeper never ended");
        std::thread::sleep(Duration::from_millis(10));
    }
    asked.elapsed()
}

/// A keeper this test runs, and its engine once found: ended when dropped, should the row
/// fail before the keeper ends. A keeper still running is stopped as a host stops it, and
/// killed at [`KEEPER_STOP`]; a stubborn engine outlives a killed keeper, so it is killed
/// too.
struct Keeper(std::process::Child, Option<Process>);

impl Drop for Keeper {
    fn drop(&mut self) {
        if let Ok(None) = self.0.try_wait() {
            stop(&mut self.0, KEEPER_STOP);
        }
        if let Some(engine) = self.1 {
            if Process::runs(engine) {
                // SAFETY: signalling the engine this row's keeper started, checked by its start.
                unsafe {
                    libc::kill(engine.pid as i32, libc::SIGKILL);
                }
            }
        }
    }
}

/// The real keeper of [`ENGINE`] serving as `kind` from `home` at `endpoint`, run by this
/// test binary through `env`, which execs it (this process is its CLI), once its engine
/// serves; and that engine. The guard holds the engine from the moment the keeper names it,
/// so a row that fails while the engine starts leaves none either.
fn serving_keeper(home: &Path, kind: &str, stubborn: bool, endpoint: &Path) -> (Keeper, Process) {
    let child = keeper_run_by(Command::new("/usr/bin/env"), home, kind, stubborn, endpoint)
        .spawn()
        .unwrap();
    let mut keeper = Keeper(child, None);
    let stdout = keeper.0.stdout.take().unwrap();
    let engine = Process::inspect(named(stdout)).expect("the engine runs");
    // The keeper's own child, so the guard never signals a pid reused since it was named.
    assert_eq!(engine.parent, keeper.0.id());
    keeper.1 = Some(engine);
    serving(home, endpoint, || keeper.0.try_wait().unwrap().is_none());
    (keeper, engine)
}

/// A keeper's stdout as a pipe hands it over: one chunk per read, and then its end.
struct Chunks(std::collections::VecDeque<&'static [u8]>);

impl Read for Chunks {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let Some(chunk) = self.0.pop_front() else {
            return Ok(0);
        };
        let (now, later) = chunk.split_at(chunk.len().min(buf.len()));
        buf[..now.len()].copy_from_slice(now);
        if !later.is_empty() {
            self.0.push_front(later);
        }
        Ok(now.len())
    }
}

#[test]
fn a_keepers_engine_is_read_whole_from_its_line_and_an_early_exit_is_told_apart() {
    // The harness's lines first; on a one-thread runner its test line ends in the pid,
    // which arrives in two reads.
    let split = Chunks(
        [
            b"\nrunning 1 test\n".as_slice(),
            b"test keeper_process_fixture ... 12".as_slice(),
            b"345\n".as_slice(),
        ]
        .into(),
    );
    assert_eq!(engine_named(split), Ok(12345));
    // A keeper that exits before naming its engine closes its stdout; a last line it never
    // ended names none.
    let exited = Chunks([b"\nrunning 1 test\n".as_slice(), b"12345".as_slice()].into());
    assert_eq!(engine_named(exited), Err(Unnamed::Exited));
}

#[test]
fn the_real_keeper_publishes_unix_and_tcp_and_reaps_its_engine_when_stopped() {
    // A stubborn engine makes its keeper wait out ENGINE_STOP and kill it: the slowest
    // stop a keeper has.
    for (kind, stubborn) in [("unix", false), ("tcp", false), ("unix", true)] {
        let dir = tempfile::tempdir_in("/tmp").unwrap();
        let endpoint = dir.path().join("engine-keeper.sock");
        let (mut keeper, engine) = serving_keeper(dir.path(), kind, stubborn, &endpoint);
        let pid = engine.pid;
        // The echo comes from the engine, straight through a unix endpoint (a symlink to its
        // socket) or through the keeper's relay for tcp. A loaded runner can hold either past
        // peer's 5 s: only LOST bounds it, as every other wait on the keeper.
        let mut client: UnixStream = peer(&endpoint);
        UnixStream::set_read_timeout(&client, Some(LOST)).unwrap();
        UnixStream::set_write_timeout(&client, Some(LOST)).unwrap();
        client.write_all(b"roundtrip").unwrap();
        let mut answer = [0; 9];
        client.read_exact(&mut answer).unwrap();
        assert_eq!(&answer, b"roundtrip");
        let took = end(&mut keeper.0, || {
            // The keeper reaps its engine before it drops the publication, so a host that
            // finds the endpoint gone never finds the engine still running.
            if std::fs::symlink_metadata(&endpoint).is_err() {
                assert!(
                    Process::inspect(pid).is_none(),
                    "endpoint gone before engine"
                );
            }
        });
        if stubborn {
            // A lower bound only: its keeper killed it, which it does once ENGINE_STOP is up.
            assert!(took >= ENGINE_STOP, "a stubborn engine ended in {took:?}");
        }
        // Reported, not checked: a host kills a keeper still running at KEEPER_STOP.
        eprintln!("{kind}, stubborn {stubborn}: ended in {took:?} of {KEEPER_STOP:?}");
        assert!(std::fs::symlink_metadata(&endpoint).is_err());
        assert!(Process::inspect(pid).is_none(), "engine outlived keeper");
    }
}

#[test]
fn a_dropped_keeper_leaves_no_engine_when_its_row_fails() {
    // A row that fails with its stubborn engine serving: the keeper is killed outright, as
    // the guard's stop kills one still running at KEEPER_STOP, and leaves the engine running.
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let endpoint = dir.path().join("engine-keeper.sock");
    let (mut keeper, engine) = serving_keeper(dir.path(), "unix", true, &endpoint);
    std::process::Child::kill(&mut keeper.0).unwrap();
    std::process::Child::wait(&mut keeper.0).unwrap();
    // The orphan is real: nothing but the guard ends this engine (stdin null, no parent-death
    // signal, ignoring SIGTERM, blocked in accept), so without its kill the wait below fails.
    assert!(Process::runs(engine), "the engine ended with its keeper");
    drop(keeper);
    // Killed by the guard, and then reaped by whichever process adopted it.
    let deadline = Instant::now() + LOST;
    while Process::runs(engine) {
        assert!(
            Instant::now() < deadline,
            "the engine outlived its dropped keeper"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn the_real_keeper_ends_its_engine_once_the_cli_that_started_it_is_gone() {
    /// The CLI, and the keeper and engine once found: killed when dropped, should the row
    /// fail before the keeper ends them.
    struct Left(std::process::Child, Vec<Process>);
    impl Drop for Left {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
            for process in self.1.iter().filter(|process| process.runs()) {
                // SAFETY: signalling a process this row started, checked by its start.
                unsafe {
                    libc::kill(process.pid as i32, libc::SIGKILL);
                }
            }
        }
    }
    let dir = tempfile::tempdir_in("/tmp").unwrap();
    let endpoint = dir.path().join("engine-keeper.sock");
    // A CLI that runs the keeper as its child and is killed alone, keeper left running.
    let mut shell = Command::new("/bin/sh");
    shell.args(["-c", r#""$0" "$@" & wait"#]);
    let mut cli = Left(
        keeper_run_by(shell, dir.path(), "unix", false, &endpoint)
            .spawn()
            .unwrap(),
        Vec::new(),
    );
    let stdout = cli.0.stdout.take().unwrap();
    let engine = published(stdout, dir.path(), &endpoint, || {
        cli.0.try_wait().unwrap().is_none()
    });
    let engine = Process::inspect(engine).expect("the engine runs");
    let keeper = Process::inspect(engine.parent).expect("the keeper runs");
    cli.1.extend([keeper, engine]);
    assert_eq!(keeper.parent, cli.0.id());
    cli.0.kill().unwrap();
    cli.0.wait().unwrap();
    let deadline = Instant::now() + KEEPER_POLL * 4 + KEEPER_STOP;
    while keeper.runs() || engine.runs() || endpoint.exists() {
        assert!(Instant::now() < deadline, "the keeper outlived its CLI");
        std::thread::sleep(Duration::from_millis(10));
    }
}
