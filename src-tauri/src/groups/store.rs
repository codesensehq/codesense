// SPDX-License-Identifier: MIT
//! The group store: the one reader and writer of group files.
//!
//! A group file lives in the person's private layer, per context repo and local profile:
//! `users/<profile>/scratch/orgs/<owner>/<repo>/config/groups/<id>.json` in the Scratch space,
//! outside `content/`, so it never shows as private content and never pushes. The scratch repo
//! excludes the folder and the folder holds a `.gitignore` of `*`, so its git status stays clean.
//!
//! - **One write entry.** [`GroupStore::write`] runs a writer's kit ops; [`GroupStore::commit`]
//!   puts or deletes a file whole. Both check the tiles flag first and, with the flag off, return
//!   before touching the disk.
//! - **One lock, a per-file `rev`.** A write applies when its `baseRev` is the file's head `rev`,
//!   read from the file under the lock; otherwise it is a [`StoreError::Conflict`] that names the
//!   head and changes nothing. The one exception is a person's write, which is rebased onto the
//!   head and wins unless one of its ops can't run there; when an agent's write since its base
//!   touched that op's tile keys, it is a [`StoreError::Collided`] naming them, and the store's
//!   collision hook hears it. The writes since a base are kept in memory, so a rebase never
//!   crosses a restart, a whole-file commit or another process's write.
//! - **Two app processes.** Every write also holds a lock on the folder's `.lock` file across
//!   reading the head and replacing the file.
//! - **A tile lives in one file.** A move between two files names itself in `.move.json` before
//!   its first write and removes it after its second, under the folder lock. A crash or a failed
//!   second write leaves it, and the next load finishes the move: the target keeps the tile and
//!   the source's copy is closed ([`PairIntent`]).
//! - **Tombstones.** A delete leaves a tombstone holding the `rev`, so a recreate continues from
//!   it and a client holding an old `baseRev` never passes.
//! - **Atomic, owner-only writes** through `write_json_atomic_private`, under the watcher's
//!   suppression, so a resize raises no content change.
//! - **Repair on load is in memory.** A load drops leaves whose ref is structurally invalid
//!   (unparseable or refused by the leaf-id grammar) and keeps every well-formed ref, resolved or
//!   not. The file changes only with the next real write, which carries the repair and bumps
//!   `rev` once.
//! - **"Can't be read."** A file that fails to parse, has another version or isn't this shape is
//!   listed with that reason and never rewritten: every write to it is refused before
//!   compare-and-set runs.
//! - **Paths.** An id is `[a-z0-9-]{1,64}`, never `index`; its file is `config/groups/<id>.json`,
//!   checked to stay in that folder with no symlink followed on the way.
//! - **Window pins.** `config/groups/index.json` holds each window's pins under
//!   `windows.<label>.pins`, at most [`PINS_MAX`], read and written only through
//!   [`GroupStore::window_pins`] and [`GroupStore::set_window_pins`]. An entry for a window that
//!   isn't open is kept, and every other key in the file is written back as it was.

use std::borrow::Cow;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use super::leaf_id::{leaf_ref_problem, Layer};
use super::ops::{apply, apply_closed, touched_keys, KitOp, OpFailed};
use super::shape::{ClosedEntry, GroupFile, OwnerKind, SavedNode, Tombstone, CLOSED_KEPT, VERSION};
use super::tile_key::tile_key;
use crate::context_repo::scratch_space::{self, ScratchOrgSpace};
use crate::domain::Principal;

/// The folder under a space's `config/` that holds the group files.
const GROUPS_DIR: &str = "groups";
/// The scratch repo's exclude entries for the group folder of a space, one per org layout
/// (`orgs/<owner>/<repo>` and a one-segment `orgs/<name>`). Each leads with `/`, so it is
/// anchored to the repo root and a user's own `config/groups` folder elsewhere stays tracked.
pub const GROUPS_EXCLUDES: [&str; 2] = ["/orgs/*/*/config/groups/", "/orgs/*/config/groups/"];
/// The reason a file that can't be loaded is listed with.
pub const UNREADABLE: &str = "can't be read";

const ID_MAX: usize = 64;
const FILE_SUFFIX: &str = ".json";

/// The group folder's lock file, which every app process locks around a write.
const LOCK_FILE: &str = ".lock";
/// The group folder's record of a two-file move in progress ([`PairIntent`]). Its stem is no
/// valid id, so it is never listed.
const INTENT_FILE: &str = ".move.json";
/// The group folder's file of window pins, and the id its stem would be.
const INDEX_FILE: &str = "index.json";
const INDEX_ID: &str = "index";
/// The most pins a window holds.
pub const PINS_MAX: usize = 64;
/// The longest window label the pins file keys.
const LABEL_MAX: usize = 128;

/// How many writes per file the store remembers for a rebase.
const HISTORY_MAX: usize = 64;

/// The one lock every group write holds.
static WRITE: Mutex<()> = Mutex::new(());
/// Per group file, the last writes [`GroupStore::write`] placed, oldest first. In memory only: a
/// restart, a [`GroupStore::commit`] or another process's write leaves a gap, and a person's
/// write on a base before the gap is a plain conflict.
static HISTORY: Mutex<BTreeMap<PathBuf, VecDeque<Placed>>> = Mutex::new(BTreeMap::new());

/// A space's group folder.
pub fn groups_dir(space: &ScratchOrgSpace) -> PathBuf {
    space.config_dir().join(GROUPS_DIR)
}

/// Whether a path under the scratch repo, as segments, is in a space's group folder
/// (`orgs/<owner>/<repo>/config/groups/…`, or `orgs/<name>/config/groups/…` for a one-segment org).
pub fn is_group_path(parts: &[String]) -> bool {
    let at = |start: usize| {
        parts.len() >= start + 2
            && parts[start] == crate::context_repo::CONFIG_DIR
            && parts[start + 1] == GROUPS_DIR
    };
    parts.first().is_some_and(|first| first == "orgs") && (at(2) || at(3))
}

/// Why a store call did nothing.
#[derive(Debug, Clone, PartialEq)]
pub enum StoreError {
    /// The tiles flag is off: the store writes nothing.
    TilesOff,
    /// The id is not `[a-z0-9-]{1,64}`.
    InvalidId(String),
    /// The path is not a plain file in a plain folder (a symlink, or not a folder).
    Refused(String),
    /// The file can't be read, so it is never written.
    Unreadable,
    /// The write's `baseRev` is not the head; nothing changed.
    Conflict {
        current_revision: u64,
    },
    /// A person's rebased op can't run because an agent's write since its `baseRev` touched one
    /// of its tile keys; the agent's write stays and nothing changed.
    Collided(Collision),
    /// The tree holds a ref or a split the store refuses; nothing changed.
    InvalidTree(String),
    /// An op the store doesn't run, or one that can't run on the head it was sent for.
    InvalidOp(String),
    /// No such group.
    NotFound,
    /// A window already holds [`PINS_MAX`] pins; nothing changed.
    PinsFull,
    Io(String),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TilesOff => f.write_str("tiles are off"),
            Self::InvalidId(id) => write!(f, "{id:?} is not a group id"),
            Self::Refused(why) => write!(f, "refused: {why}"),
            Self::Unreadable => f.write_str(UNREADABLE),
            Self::Conflict { current_revision } => {
                write!(f, "the group changed; it is at revision {current_revision}")
            }
            Self::Collided(collision) => write!(
                f,
                "an agent changed {} since; the group is at revision {}",
                collision.keys.join(", "),
                collision.current_revision
            ),
            Self::InvalidTree(why) => write!(f, "refused: {why}"),
            Self::InvalidOp(why) => write!(f, "refused: {why}"),
            Self::NotFound => f.write_str("no such group"),
            Self::PinsFull => write!(f, "a window holds at most {PINS_MAX} pins"),
            Self::Io(why) => f.write_str(why),
        }
    }
}

/// A write through the one entry.
#[derive(Debug, Clone, PartialEq)]
pub enum Change {
    Put {
        owner: OwnerKind,
        root: Option<SavedNode>,
    },
    Delete,
}

/// Who a write comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Writer {
    /// A person, through the window with this label.
    Person { window: String },
    /// An agent, through the MCP session with this id.
    Agent { session: String },
    /// The app itself, for this reason.
    System { kind: String },
}

/// A write through [`GroupStore::write`]: kit ops on the tree at `base_rev`, leaving a file of
/// `owner`.
#[derive(Debug, Clone, PartialEq)]
pub struct StoreWrite {
    pub writer: Writer,
    pub base_rev: u64,
    pub owner: OwnerKind,
    pub ops: Vec<KitOp>,
}

/// A group's head: its `rev`, its tree, and what closed in it, newest last.
pub type GroupHeadOf = (u64, Option<SavedNode>, Vec<ClosedEntry>);

/// A write the store placed: its `rev`, its writer and the tile keys its ops touched. A rename's
/// rewrite also records each ref it renamed, old then new, so a person's op on an older base
/// that names the old ref is rebased onto the new one.
#[derive(Debug, Clone, PartialEq)]
pub struct Placed {
    pub rev: u64,
    pub by: Writer,
    pub keys: Vec<String>,
    pub renamed: Vec<(String, String)>,
}

/// A person's rebased op that met an agent's write: the head's `rev`, the person op's
/// `base_rev`, the tile keys both touched and the agents that wrote them.
#[derive(Debug, Clone, PartialEq)]
pub struct Collision {
    pub current_revision: u64,
    pub base_rev: u64,
    pub keys: Vec<String>,
    pub agents: Vec<Writer>,
}

/// Told of every [`Collision`] once, before the write returns it.
pub type CollisionHook = std::sync::Arc<dyn Fn(&Collision) + Send + Sync>;

/// A loaded file, repaired in memory, and the refs the repair dropped.
#[derive(Debug, Clone, PartialEq)]
pub struct Loaded {
    pub file: GroupFile,
    pub dropped: Vec<String>,
}

/// One listed group: its file, or [`UNREADABLE`].
#[derive(Debug, Clone, PartialEq)]
pub struct Listed {
    pub id: String,
    pub file: Result<GroupFile, &'static str>,
}

/// A move of the tile `leaf_id` between two files, kept in [`INTENT_FILE`] while its writes run:
/// `first` is written first (the target), then `second` (the source).
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PairIntent {
    pub(super) first: String,
    pub(super) second: String,
    pub(super) leaf_id: String,
}

/// What a group's path holds.
pub(super) enum Head {
    Absent,
    Deleted(u64),
    File(Loaded),
    Unreadable,
}

/// What a planned write lays down.
pub(super) enum Body {
    File(GroupFile),
    Tombstone(Tombstone),
}

/// A write planned from the head, before anything is written.
pub(super) struct Planned {
    pub(super) rev: u64,
    pub(super) body: Body,
    pub(super) placed: Option<Placed>,
}

/// One profile's group files for one context repo.
pub struct GroupStore {
    home: PathBuf,
    principal: Principal,
    org: String,
    space: ScratchOrgSpace,
    scratch_root: PathBuf,
    pub(super) tiles: bool,
    suppression: Option<crate::content_engine::SuppressionHandle>,
    collision_hook: Option<CollisionHook>,
}

impl GroupStore {
    /// The store of `principal`'s private layer for the context repo `org_slug`. Path math only:
    /// it creates nothing. `tiles` is the session's tiles flag (`tiles_enabled()`).
    pub fn at(
        home: &Path,
        principal: &Principal,
        org_slug: &str,
        tiles: bool,
    ) -> Result<Self, StoreError> {
        let space = scratch_space::org_space_at(home, principal, org_slug)
            .map_err(|e| StoreError::Refused(e.to_string()))?;
        Ok(Self {
            home: home.to_path_buf(),
            principal: principal.clone(),
            org: org_slug.to_string(),
            space,
            scratch_root: scratch_space::scratch_root(home, principal),
            tiles,
            suppression: None,
            collision_hook: None,
        })
    }

    /// Writes under the watcher's suppression, so the app's own write raises no change event.
    pub fn with_suppression(mut self, handle: crate::content_engine::SuppressionHandle) -> Self {
        self.suppression = Some(handle);
        self
    }

    /// The context repo this store holds the groups of, so a view of them is keyed by it.
    pub fn org(&self) -> &str {
        &self.org
    }

    /// The home folder and the person the store's private layer belongs to.
    pub(super) fn owner(&self) -> (&Path, &Principal) {
        (&*self.home, &self.principal)
    }

    /// Whether this store runs with tiles on.
    pub fn tiles(&self) -> bool {
        self.tiles
    }

    /// Tells `hook` of each collision a person's write meets.
    pub fn with_collision_hook(mut self, hook: CollisionHook) -> Self {
        self.collision_hook = Some(hook);
        self
    }

    /// The groups, by id, each with its file or [`UNREADABLE`]. Tombstones are skipped. Reads only.
    pub fn list(&self) -> Result<Vec<Listed>, StoreError> {
        self.check_folders()?;
        let entries = match std::fs::read_dir(self.group_dir()) {
            Ok(entries) => entries,
            Err(e) if std::io::Error::kind(&e) == std::io::ErrorKind::NotFound => {
                return Ok(vec![])
            }
            Err(e) => return Err(StoreError::Io(e.to_string())),
        };
        let mut listed = vec![];
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Some(id) = name.strip_suffix(FILE_SUFFIX) else {
                continue;
            };
            if id_problem(id).is_some() {
                continue;
            }
            let file = match read_head(&std::fs::DirEntry::path(&entry)) {
                Head::Absent | Head::Deleted(_) => continue,
                Head::File(loaded) => Ok(loaded.file),
                Head::Unreadable => Err(UNREADABLE),
            };
            listed.push(Listed {
                id: id.to_string(),
                file,
            });
        }
        listed.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(listed)
    }

    /// The group `id`, repaired in memory. Reads only: a repair reaches the file with the next
    /// write. A move a crash cut short is finished first ([`Self::finish_cut_move`]).
    pub fn load(&self, id: &str) -> Result<Loaded, StoreError> {
        GroupStore::finish_cut_move(self);
        let path = self.group_file(id)?;
        match read_head(&path) {
            Head::Absent | Head::Deleted(_) => Err(StoreError::NotFound),
            Head::File(loaded) => Ok(loaded),
            Head::Unreadable => Err(StoreError::Unreadable),
        }
    }

    /// The group `id`'s head for a client: `None` when it never existed, its `rev` and no tree
    /// when it was deleted (a new file continues from that `rev`), else its `rev`, tree and
    /// closed list, repaired in memory. Reads only, once a move a crash cut short is finished
    /// ([`Self::finish_cut_move`]).
    pub fn group_head(&self, id: &str) -> Result<Option<GroupHeadOf>, StoreError> {
        GroupStore::finish_cut_move(self);
        let path = self.group_file(id)?;
        match read_head(&path) {
            Head::Absent => Ok(None),
            Head::Deleted(rev) => Ok(Some((rev, None, vec![]))),
            Head::File(loaded) => Ok(Some((
                loaded.file.rev,
                loaded.file.root,
                loaded.file.closed,
            ))),
            Head::Unreadable => Err(StoreError::Unreadable),
        }
    }

    /// Puts or deletes the group `id` whole when `base_rev` is its head `rev` (0 for a group that
    /// never existed, the tombstone's for a deleted one). Returns the new `rev`. It records no
    /// writer, so a person's write on an older base can't be rebased across it.
    pub fn commit(&self, id: &str, base_rev: u64, change: Change) -> Result<u64, StoreError> {
        if !self.tiles {
            return Err(StoreError::TilesOff);
        }
        let path = self.group_file(id)?;
        if let Change::Put {
            root: Some(root), ..
        } = &change
        {
            if let Some(why) = root_problem(root) {
                return Err(StoreError::InvalidTree(why));
            }
        }
        let planned = self.transact(path, |_, head| {
            let (head_rev, live, closed) = match head {
                Head::Unreadable => return Err(StoreError::Unreadable),
                Head::Absent => (0, false, vec![]),
                Head::Deleted(rev) => (*rev, false, vec![]),
                Head::File(loaded) => (loaded.file.rev, true, loaded.file.closed.clone()),
            };
            if matches!(change, Change::Delete) && !live {
                return Err(StoreError::NotFound);
            }
            if base_rev != head_rev {
                return Err(StoreError::Conflict {
                    current_revision: head_rev,
                });
            }
            let rev = next_rev(head_rev)?;
            let body = match &change {
                Change::Put { owner, root } => Body::File(GroupFile {
                    version: VERSION,
                    owner: *owner,
                    rev,
                    root: root.clone(),
                    closed,
                }),
                Change::Delete => Body::Tombstone(Tombstone {
                    version: VERSION,
                    deleted: true,
                    rev,
                }),
            };
            Ok(Planned {
                rev,
                body,
                placed: None,
            })
        })?;
        Ok(planned.rev)
    }

    /// Runs `write.ops` on the group `id` and writes the tree they leave: the entry for every
    /// writer. At the head `rev` the ops run on the head. On an older `baseRev`, a person's ops
    /// are rebased onto the head and win, each ref a rename since renamed as that rename wrote
    /// it; an agent's or the system's write is a
    /// [`StoreError::Conflict`]. A rebased op that can't run is a [`StoreError::Collided`] when an
    /// agent's write since `baseRev` touched one of its tile keys, and a plain conflict otherwise
    /// (or when the store holds no record of every write since `baseRev`). Nothing is written on
    /// any refusal.
    pub fn write(&self, id: &str, write: StoreWrite) -> Result<Placed, StoreError> {
        if !self.tiles {
            return Err(StoreError::TilesOff);
        }
        let path = self.group_file(id)?;
        if Vec::is_empty(&write.ops) {
            return Err(StoreError::InvalidOp(
                "a write holds one or more ops".into(),
            ));
        }
        if write
            .ops
            .iter()
            .any(|op| matches!(op, KitOp::Pin { .. } | KitOp::Unpin { .. }))
        {
            return Err(StoreError::InvalidOp(
                "a pin is not a tree op; the window's pins hold it".into(),
            ));
        }
        let planned = self
            .transact(path, |path, head| plan_write(path, head, &write))
            .inspect_err(|error| {
                if let (StoreError::Collided(collision), Some(hook)) = (error, &self.collision_hook)
                {
                    hook(collision);
                }
            })?;
        planned
            .placed
            .ok_or_else(|| StoreError::Io("the write placed nothing".into()))
    }

    /// The pins of the window labelled `label`, oldest first: the one read of `windows.*`. A
    /// window with no entry has none. Reads only: a key the leaf-id grammar refuses is left out
    /// here and stays in the file until the window's next write of its pins.
    ///
    /// The file is the context repo's, so a person who switches org sees that org's pins for the
    /// window. One profile-wide record replaces it when the windows' own registry imports it.
    pub fn window_pins(&self, label: &str) -> Result<Vec<String>, StoreError> {
        if let Some(why) = label_problem(label) {
            return Err(StoreError::Refused(why));
        }
        let path = self.index_file()?;
        let index = read_index(&path)?;
        let mut pins: Vec<String> = vec![];
        if let Some(entry) = BTreeMap::get(&index.windows, label) {
            for key in &entry.pins {
                if Result::is_ok(&tile_key(key, Layer::Private)) {
                    pins.push(key.clone());
                }
            }
        }
        Ok(pins)
    }

    /// Replaces the pins of the window labelled `label` with `pins`, in one write: the one write
    /// of `windows.*`. Refused with the tiles flag off, past [`PINS_MAX`], for a key pinned twice
    /// or one the leaf-id grammar refuses, and for a pins file that can't be read, which is never
    /// rewritten. Every other window's entry and every other key stay as they were.
    pub fn set_window_pins(&self, label: &str, pins: Vec<String>) -> Result<(), StoreError> {
        if !self.tiles {
            return Err(StoreError::TilesOff);
        }
        if let Some(why) = label_problem(label) {
            return Err(StoreError::Refused(why));
        }
        if pins.len() > PINS_MAX {
            return Err(StoreError::PinsFull);
        }
        for (at, key) in pins.iter().enumerate() {
            if let Err(why) = tile_key(key, Layer::Private) {
                return Err(StoreError::InvalidOp(why));
            }
            if pins[..at].contains(key) {
                return Err(StoreError::InvalidOp(format!("{key:?} is pinned twice")));
            }
        }
        let _write = WRITE
            .lock()
            .map_err(|_| StoreError::Io("the group store is unavailable".into()))?;
        read_index(&self.index_file()?)?;
        scratch_space::open_group_space(&self.home, &self.principal, &self.org, self.tiles)
            .map_err(|e| StoreError::Io(e.to_string()))?;
        let _folder = self.lock_folder()?;
        let path = self.index_file()?;
        let mut index = read_index(&path)?;
        let entry = index.windows.entry(String::from(label)).or_default();
        entry.pins = pins;
        self.write_json(&path, &index)
    }

    /// The pins file, its folders and itself checked.
    fn index_file(&self) -> Result<PathBuf, StoreError> {
        self.checked_path(self.group_dir().join(INDEX_FILE))
    }

    /// Plans a write from the head under the process lock and, when the plan passes, plans it
    /// again under the folder's lock, which another process takes too, and writes it. The first
    /// plan refuses before the space's folders are made.
    fn transact(
        &self,
        path: PathBuf,
        plan: impl Fn(&Path, &Head) -> Result<Planned, StoreError>,
    ) -> Result<Planned, StoreError> {
        let planned = self.transact_if(path, |path, head| Result::map(plan(path, head), Some))?;
        Option::ok_or_else(planned, || {
            StoreError::Io("the write planned nothing".into())
        })
    }

    /// [`Self::transact`] for a plan that may find nothing to write: `Ok(None)` writes nothing.
    fn transact_if(
        &self,
        path: PathBuf,
        plan: impl Fn(&Path, &Head) -> Result<Option<Planned>, StoreError>,
    ) -> Result<Option<Planned>, StoreError> {
        let _write = WRITE
            .lock()
            .map_err(|_| StoreError::Io("the group store is unavailable".into()))?;
        let path = self.checked_path(path)?;
        if Option::is_none(&plan(&path, &read_head(&path))?) {
            return Ok(None);
        }
        scratch_space::open_group_space(&self.home, &self.principal, &self.org, self.tiles)
            .map_err(|e| StoreError::Io(e.to_string()))?;
        let _folder = self.lock_folder()?;
        let path = self.checked_path(path)?;
        let Some(planned) = plan(&path, &read_head(&path))? else {
            return Ok(None);
        };
        match &planned.body {
            Body::File(file) => self.write_json(&path, file)?,
            Body::Tombstone(tombstone) => self.write_json(&path, tombstone)?,
        }
        record(&path, planned.placed.clone());
        Ok(Some(planned))
    }

    /// [`Self::transact`] for two files of this store under one process lock and one folder
    /// lock: `plan` reads both heads (the first file's, then the second's) and plans both
    /// writes, nothing is written when it refuses, and then the first is written and the second.
    /// The first plan is `None` when only the second writes. When both write, `intent` is saved
    /// before the first write and removed after the second, so a crash between them or a failed
    /// second write leaves it for [`Self::finish_pair`].
    pub(super) fn transact_pair<E: From<StoreError>>(
        &self,
        first: PathBuf,
        second: PathBuf,
        intent: &PairIntent,
        plan: impl Fn(&Path, &Head, &Path, &Head) -> Result<(Option<Planned>, Planned), E>,
    ) -> Result<(Option<Planned>, Planned), E> {
        let _write = WRITE
            .lock()
            .map_err(|_| StoreError::Io("the group store is unavailable".into()))?;
        let first = self.checked_path(first)?;
        let second = self.checked_path(second)?;
        plan(&first, &read_head(&first), &second, &read_head(&second))?;
        scratch_space::open_group_space(&self.home, &self.principal, &self.org, self.tiles)
            .map_err(|e| StoreError::Io(e.to_string()))?;
        let _folder = self.lock_folder()?;
        let first = self.checked_path(first)?;
        let second = self.checked_path(second)?;
        let (one, two) = plan(&first, &read_head(&first), &second, &read_head(&second))?;
        if let Some(one) = &one {
            GroupStore::write_json(self, &GroupStore::intent_path(self)?, intent)?;
            self.write_planned(&first, one)?;
        }
        self.write_planned(&second, &two)?;
        // Both files are written: an intent left behind finds nothing to finish.
        if let Err(e) = GroupStore::drop_intent(self) {
            log::warn!(target: "group_store", "a finished move's intent not removed: {e}");
        }
        Ok((one, two))
    }

    /// Finishes the move a crash or a failed second write cut short, if [`INTENT_FILE`] names
    /// one: under both locks, `plan` gets the intent, the second file's path and both heads,
    /// its plan for the second file (if any) is written, and the intent is removed. An intent
    /// that can't be read or names a bad id is removed with nothing written. `Ok(false)` when
    /// there was none.
    pub(super) fn finish_pair(
        &self,
        plan: impl Fn(&PairIntent, &Path, &Head, &Head) -> Result<Option<Planned>, StoreError>,
    ) -> Result<bool, StoreError> {
        let path = GroupStore::intent_path(self)?;
        if Result::is_err(&std::fs::symlink_metadata(&path)) {
            return Ok(false);
        }
        let _write = WRITE
            .lock()
            .map_err(|_| StoreError::Io("the group store is unavailable".into()))?;
        let _folder = GroupStore::lock_folder(self)?;
        let path = GroupStore::intent_path(self)?;
        let intent: Option<PairIntent> = match std::fs::read(&path) {
            Ok(bytes) => Result::ok(serde_json::from_slice::<PairIntent>(&bytes)),
            Err(_) => None,
        };
        if let Some(intent) = &intent {
            let first = GroupStore::group_file(self, &intent.first);
            let second = GroupStore::group_file(self, &intent.second);
            if let (Ok(first), Ok(second)) = (first, second) {
                let to = read_head(&first);
                let from = read_head(&second);
                if let Some(planned) = plan(intent, &second, &to, &from)? {
                    GroupStore::write_planned(self, &second, &planned)?;
                }
            }
        }
        GroupStore::drop_intent(self)?;
        Ok(true)
    }

    /// The path of [`INTENT_FILE`], checked like a group file's.
    pub(super) fn intent_path(&self) -> Result<PathBuf, StoreError> {
        GroupStore::checked_path(self, Path::join(&GroupStore::group_dir(self), INTENT_FILE))
    }

    /// Removes [`INTENT_FILE`]; none there is fine.
    fn drop_intent(&self) -> Result<(), StoreError> {
        match std::fs::remove_file(GroupStore::intent_path(self)?) {
            Ok(()) => Ok(()),
            Err(e) if std::io::Error::kind(&e) == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(StoreError::Io(e.to_string())),
        }
    }

    /// Lays down `planned` at `path` and records it, as [`Self::transact_if`] does.
    fn write_planned(&self, path: &Path, planned: &Planned) -> Result<(), StoreError> {
        match &planned.body {
            Body::File(file) => self.write_json(path, file)?,
            Body::Tombstone(tombstone) => self.write_json(path, tombstone)?,
        }
        record(path, planned.placed.clone());
        Ok(())
    }

    /// The path of the group file `id`, checked.
    pub(super) fn path_of(&self, id: &str) -> Result<PathBuf, StoreError> {
        self.group_file(id)
    }

    /// Maps every tile ref of the group `id`, in its tree and its closed list, through `map`
    /// (`None` keeps a ref), in one compare-and-set write by `writer` on the head read under the
    /// lock. A tab that two tiles hold once mapped is dropped from the later one, as a load
    /// repairs it, and so is a closed tile's later copy of a tab two of its tabs map onto.
    /// `Ok(None)` when no ref changed or the group is gone; nothing is written then.
    /// The write is recorded, so a person's write on an older base is rebased across it. It
    /// doesn't check the tiles flag: its one caller, `rewrite_refs`, does.
    pub(super) fn map_refs(
        &self,
        id: &str,
        writer: &Writer,
        map: &dyn Fn(&str) -> Option<String>,
    ) -> Result<Option<Placed>, StoreError> {
        let path = self.group_file(id)?;
        let planned = self.transact_if(path, |_, head| {
            let loaded = match head {
                Head::Unreadable => return Err(StoreError::Unreadable),
                Head::Absent | Head::Deleted(_) => return Ok(None),
                Head::File(loaded) => loaded,
            };
            let mut renamed: Vec<(String, String)> = vec![];
            let mut root: Option<SavedNode> = Option::clone(&loaded.file.root);
            if let Some(root) = &mut root {
                map_node_refs(root, map, &mut renamed);
            }
            let mut closed: Vec<ClosedEntry> = Vec::clone(&loaded.file.closed);
            for entry in &mut closed {
                map_closed_refs(entry, map, &mut renamed);
            }
            if Vec::is_empty(&renamed) {
                return Ok(None);
            }
            let mut keys: Vec<String> = vec![];
            for (_, to) in &renamed {
                if !<[String]>::contains(&keys, to) {
                    Vec::push(&mut keys, Clone::clone(to));
                }
            }
            if let Some(root) = &mut root {
                drop_repeated_tabs(root, &mut vec![]);
                if let Some(why) = root_problem(root) {
                    return Err(StoreError::InvalidTree(why));
                }
            }
            for entry in &mut closed {
                drop_closed_repeats(entry);
            }
            Vec::retain(&mut closed, |entry| {
                Option::is_none(&closed_entry_problem(entry))
            });
            let rev = next_rev(loaded.file.rev)?;
            Ok(Some(Planned {
                rev,
                body: Body::File(GroupFile {
                    version: VERSION,
                    owner: loaded.file.owner,
                    rev,
                    root,
                    closed,
                }),
                placed: Some(Placed {
                    rev,
                    by: Writer::clone(writer),
                    keys,
                    renamed,
                }),
            }))
        })?;
        Ok(Option::and_then(planned, |planned| planned.placed))
    }

    /// Maps every window's pins through `map` (`None` keeps a pin), in one write of the pins
    /// file. A pin the leaf-id grammar refuses once mapped keeps its old ref, and a pin that maps
    /// onto one the window already holds is dropped. `Ok(false)` when no pin changed or there is
    /// no pins file; nothing is written then. Like [`Self::map_refs`], it leaves the tiles flag
    /// to its caller.
    pub(super) fn map_pins(
        &self,
        map: &dyn Fn(&str) -> Option<String>,
    ) -> Result<bool, StoreError> {
        let _write = Result::map_err(Mutex::lock(&WRITE), |_| {
            StoreError::Io("the group store is unavailable".into())
        })?;
        let path = self.index_file()?;
        if Result::is_err(&std::fs::symlink_metadata(&path)) {
            return Ok(false);
        }
        let _folder = self.lock_folder()?;
        let path = self.index_file()?;
        let mut index = read_index(&path)?;
        let mut changed = false;
        for entry in BTreeMap::values_mut(&mut index.windows) {
            let mut pins: Vec<String> = vec![];
            for pin in std::mem::take(&mut entry.pins) {
                let pin = match map(&pin) {
                    Some(to) if Result::is_ok(&tile_key(&to, Layer::Private)) => {
                        changed = true;
                        to
                    }
                    _ => pin,
                };
                if <[String]>::contains(&pins, &pin) {
                    changed = true;
                } else {
                    Vec::push(&mut pins, pin);
                }
            }
            entry.pins = pins;
        }
        if !changed {
            return Ok(false);
        }
        self.write_json(&path, &index)?;
        Ok(true)
    }

    /// The group folder's lock file, opened without following a link and locked: held while a
    /// write reads the head and replaces the file, so two app processes never interleave.
    fn lock_folder(&self) -> Result<std::fs::File, StoreError> {
        let path = self.group_dir().join(LOCK_FILE);
        let mut options = std::fs::OpenOptions::new();
        std::fs::OpenOptions::write(&mut options, true);
        std::fs::OpenOptions::truncate(&mut options, false);
        std::fs::OpenOptions::create(&mut options, true);
        let file = codesense_platform::fs::open_nofollow(&mut options, &path)
            .map_err(|e| StoreError::Refused(format!("the group folder's lock: {e}")))?;
        codesense_platform::fs::lock_exclusive(&file)
            .map_err(|e| StoreError::Io(format!("the group folder's lock: {e}")))?;
        Ok(file)
    }

    fn group_dir(&self) -> PathBuf {
        groups_dir(&self.space)
    }

    /// The existing file of a valid `id`, its folders and itself checked, to show where it is.
    /// Reads nothing in it and writes nothing.
    pub fn file_to_reveal(&self, id: &str) -> Result<PathBuf, StoreError> {
        let path = self.group_file(id)?;
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => Ok(path),
            _ => Err(StoreError::Refused("no such group file".into())),
        }
    }

    /// The file of a valid `id`, its folders and itself checked.
    fn group_file(&self, id: &str) -> Result<PathBuf, StoreError> {
        if let Some(why) = id_problem(id) {
            return Err(StoreError::InvalidId(why));
        }
        let path = self.group_dir().join(format!("{id}{FILE_SUFFIX}"));
        self.checked_path(path)
    }

    /// `path` once its folders and itself are checked: inside the group folder, and no existing
    /// part a symlink.
    fn checked_path(&self, path: PathBuf) -> Result<PathBuf, StoreError> {
        if path.parent() != Some(self.group_dir().as_path()) {
            return Err(StoreError::Refused(
                "the path leaves the group folder".into(),
            ));
        }
        self.check_folders()?;
        match std::fs::symlink_metadata(&path) {
            Ok(meta) if meta.file_type().is_symlink() => {
                Err(StoreError::Refused("the group file is a symlink".into()))
            }
            _ => Ok(path),
        }
    }

    /// Every existing folder from the scratch repo down to the group folder is a real folder.
    fn check_folders(&self) -> Result<(), StoreError> {
        let dir = self.group_dir();
        let relative = dir
            .strip_prefix(&self.scratch_root)
            .map_err(|_| StoreError::Refused("the group folder leaves the scratch space".into()))?;
        let mut at = self.scratch_root.clone();
        for component in relative.components() {
            let Component::Normal(part) = component else {
                return Err(StoreError::Refused(
                    "the group folder is not normalized".into(),
                ));
            };
            at.push(part);
            match std::fs::symlink_metadata(&at) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    return Err(StoreError::Refused(format!(
                        "{} is a symlink",
                        std::path::Path::to_string_lossy(&at)
                    )))
                }
                Ok(meta) if !std::fs::Metadata::is_dir(&meta) => {
                    return Err(StoreError::Refused(format!(
                        "{} is not a folder",
                        std::path::Path::to_string_lossy(&at)
                    )))
                }
                Ok(_) => {}
                Err(_) => return Ok(()),
            }
        }
        Ok(())
    }

    fn write_json<T: serde::Serialize>(&self, path: &Path, value: &T) -> Result<(), StoreError> {
        let tmp = path.with_extension("json.tmp");
        let _quiet = self.suppression.as_ref().map(|handle| {
            crate::content_engine::Suppression::new(handle, [path.to_path_buf(), tmp])
        });
        crate::shared::json_io::write_json_atomic_private(path, value)
            .map_err(|e| StoreError::Io(e.to_string()))
    }
}

/// The pins file: each window's entry by label, and any other key as it was read.
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
struct Index {
    #[serde(default)]
    windows: BTreeMap<String, WindowEntry>,
    #[serde(flatten)]
    rest: serde_json::Map<String, serde_json::Value>,
}

/// One window's entry: its pins, and any other key as it was read.
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
struct WindowEntry {
    #[serde(default)]
    pins: Vec<String>,
    #[serde(flatten)]
    rest: serde_json::Map<String, serde_json::Value>,
}

/// The pins file at `path`: empty when there is none, [`StoreError::Unreadable`] when it isn't a
/// plain file holding that shape. Never follows a symlink.
fn read_index(path: &Path) -> Result<Index, StoreError> {
    match std::fs::symlink_metadata(path) {
        Err(e) if std::io::Error::kind(&e) == std::io::ErrorKind::NotFound => {
            return Ok(Index::default())
        }
        Ok(meta) if meta.is_file() => {}
        _ => return Err(StoreError::Unreadable),
    }
    let bytes = std::fs::read(path).map_err(|_| StoreError::Unreadable)?;
    serde_json::from_slice::<Index>(&bytes).map_err(|_| StoreError::Unreadable)
}

/// Why `label` is not a window label (`[A-Za-z0-9-/:_]{1,128}`, as Tauri names a window), or
/// `None`.
fn label_problem(label: &str) -> Option<String> {
    let valid = !str::is_empty(label)
        && label.len() <= LABEL_MAX
        && !label
            .chars()
            .any(|c| !(c.is_ascii_alphanumeric() || matches!(c, '-' | '/' | ':' | '_')));
    (!valid).then(|| format!("{label:?} is not a window label"))
}

/// The `rev` after `head_rev`.
fn next_rev(head_rev: u64) -> Result<u64, StoreError> {
    head_rev
        .checked_add(1)
        .ok_or_else(|| StoreError::Io("the group's revision is at its limit".into()))
}

/// The file `write` leaves on `head`, or why it leaves none.
pub(super) fn plan_write(path: &Path, head: &Head, write: &StoreWrite) -> Result<Planned, StoreError> {
    let (head_rev, root, closed) = match head {
        Head::Unreadable => return Err(StoreError::Unreadable),
        Head::Absent => (0, None, vec![]),
        Head::Deleted(rev) => (*rev, None, vec![]),
        Head::File(loaded) => (
            loaded.file.rev,
            loaded.file.root.clone(),
            loaded.file.closed.clone(),
        ),
    };
    // A person's write on an older base runs renamed across the renames since, and is checked
    // as it will run.
    let since = if write.base_rev < head_rev && matches!(write.writer, Writer::Person { .. }) {
        placed_since(path, write.base_rev, head_rev)
    } else {
        None
    };
    let ops: Cow<'_, [KitOp]> = match &since {
        Some(since)
            if Iterator::any(&mut <[Placed]>::iter(since), |placed| {
                !Vec::is_empty(&placed.renamed)
            }) =>
        {
            Cow::Owned(Iterator::collect(Iterator::map(
                <[KitOp]>::iter(&write.ops),
                |op| renamed_op(op, since),
            )))
        }
        _ => Cow::Borrowed(Vec::as_slice(&write.ops)),
    };
    if let Some(why) = Iterator::find_map(&mut <[KitOp]>::iter(&ops), closed_op_problem) {
        return Err(StoreError::InvalidOp(why));
    }
    let stale = StoreError::Conflict {
        current_revision: head_rev,
    };
    let (mut root, closed, keys) = if write.base_rev == head_rev {
        run(root, closed, &ops).map_err(|failed| {
            StoreError::InvalidOp(format!(
                "an op can't run on the group: {}",
                failed.keys.join(", ")
            ))
        })?
    } else {
        let Some(since) = since else {
            return Err(stale);
        };
        match run(root, closed, &ops) {
            Ok(done) => done,
            Err(failed) => {
                let agent_keys: BTreeSet<&str> = since
                    .iter()
                    .filter(|placed| matches!(placed.by, Writer::Agent { .. }))
                    .flat_map(|placed| placed.keys.iter().map(String::as_str))
                    .collect();
                let collided: Vec<String> = failed
                    .keys
                    .into_iter()
                    .filter(|key| agent_keys.contains(&**key))
                    .collect();
                if Vec::is_empty(&collided) {
                    return Err(stale);
                }
                let mut agents: Vec<Writer> = vec![];
                for placed in since {
                    let met = matches!(placed.by, Writer::Agent { .. })
                        && placed.keys.iter().any(|key| collided.contains(key));
                    if met && !agents.contains(&placed.by) {
                        agents.push(placed.by);
                    }
                }
                return Err(StoreError::Collided(Collision {
                    current_revision: head_rev,
                    base_rev: write.base_rev,
                    keys: collided,
                    agents,
                }));
            }
        }
    };
    // A tile placed, or a tab another window listed, takes its ref from a tile that held it as a
    // tab: the first holder keeps it, as a load keeps it.
    if let Some(root) = &mut root {
        drop_repeated_tabs(root, &mut vec![]);
    }
    if let Some(why) = root.as_ref().and_then(root_problem) {
        return Err(StoreError::InvalidTree(why));
    }
    let rev = next_rev(head_rev)?;
    Ok(Planned {
        rev,
        body: Body::File(GroupFile {
            version: VERSION,
            owner: write.owner,
            rev,
            root,
            closed,
        }),
        placed: Some(Placed {
            rev,
            by: write.writer.clone(),
            keys,
            renamed: vec![],
        }),
    })
}

/// `node` with each ref mapped through `map`, each (old, new) pair pushed to `renamed` once.
fn map_node_refs(
    node: &mut SavedNode,
    map: &dyn Fn(&str) -> Option<String>,
    renamed: &mut Vec<(String, String)>,
) {
    match node {
        SavedNode::Leaf {
            id,
            workspace_id,
            tabs,
            active,
        } => {
            map_ref(id, map, renamed);
            map_ref(workspace_id, map, renamed);
            for tab in <[String]>::iter_mut(tabs) {
                map_ref(tab, map, renamed);
            }
            if !str::is_empty(active) {
                map_ref(active, map, renamed);
            }
        }
        SavedNode::Split { children, .. } => {
            for child in children {
                map_node_refs(child, map, renamed);
            }
        }
    }
}

/// A closed entry with each ref mapped through `map`, as [`map_node_refs`] maps a tree.
fn map_closed_refs(
    entry: &mut ClosedEntry,
    map: &dyn Fn(&str) -> Option<String>,
    renamed: &mut Vec<(String, String)>,
) {
    match entry {
        ClosedEntry::Tile {
            tile_key,
            tabs,
            active,
            ..
        } => {
            map_ref(tile_key, map, renamed);
            for tab in <[String]>::iter_mut(tabs) {
                map_ref(tab, map, renamed);
            }
            map_ref(active, map, renamed);
        }
        ClosedEntry::Tab { tile_key, tab, .. } => {
            map_ref(tile_key, map, renamed);
            map_ref(tab, map, renamed);
        }
    }
}

/// Keeps the first of a closed tile's tabs that a rewrite mapped onto the same ref, so the entry
/// stays valid and reopenable.
fn drop_closed_repeats(entry: &mut ClosedEntry) {
    if let ClosedEntry::Tile { tabs, .. } = entry {
        let mut kept: Vec<String> = vec![];
        for tab in std::mem::take(tabs) {
            if !<[String]>::contains(&kept, &tab) {
                Vec::push(&mut kept, tab);
            }
        }
        *tabs = kept;
    }
}

/// `leaf` replaced by what `map` maps it to, when that is a ref the leaf-id grammar admits.
fn map_ref(
    leaf: &mut String,
    map: &dyn Fn(&str) -> Option<String>,
    renamed: &mut Vec<(String, String)>,
) {
    let Some(to) = map(leaf) else {
        return;
    };
    if to == *leaf || Option::is_some(&leaf_ref_problem(&to, Layer::Private)) {
        return;
    }
    let pair = (std::mem::replace(leaf, Clone::clone(&to)), to);
    if !<[(String, String)]>::contains(renamed, &pair) {
        Vec::push(renamed, pair);
    }
}

/// `op` with each ref a rename in `since` wrote renamed, rename by rename in order, so a chain
/// of renames (a to b, then b to c) reaches its last ref. A closed tile's tabs renamed onto one
/// keep the first, as [`GroupStore::map_refs`] stored the entry, so a forget or a reopen still
/// matches it.
fn renamed_op(op: &KitOp, since: &[Placed]) -> KitOp {
    let mut op = Clone::clone(op);
    for placed in since {
        for named in op_refs_mut(&mut op) {
            let found = Iterator::find(&mut <[(String, String)]>::iter(&placed.renamed), |pair| {
                pair.0 == *named
            });
            if let Some((_, new)) = found {
                *named = Clone::clone(new);
            }
        }
    }
    if let KitOp::Remember { entry } | KitOp::Forget { entry } | KitOp::Reopen { entry, .. } =
        &mut op
    {
        drop_closed_repeats(entry);
    }
    op
}

/// Every ref `op` names, its closed entry's included: what a rename renames in a person's op
/// rebased across it. It isn't [`touched_keys`], which reads the tree for a resize or an
/// even-out and leaves a closed entry's refs out.
fn op_refs_mut(op: &mut KitOp) -> Vec<&mut String> {
    match op {
        KitOp::Place { leaf_id }
        | KitOp::Close { leaf_id }
        | KitOp::CloseToNeighbour { leaf_id }
        | KitOp::Pin { leaf_id }
        | KitOp::Unpin { leaf_id } => vec![leaf_id],
        KitOp::SplitAt {
            target_leaf_id,
            leaf_id,
            ..
        } => vec![target_leaf_id, leaf_id],
        KitOp::Move { leaf_id, target } => vec![leaf_id, &mut target.leaf_id],
        KitOp::Swap { a, b } => vec![a, b],
        KitOp::Replace { from, to } => vec![from, to],
        KitOp::Remember { entry } | KitOp::Forget { entry } => entry_refs_mut(entry),
        KitOp::Reopen { entry, leaf_id } => {
            let mut refs = entry_refs_mut(entry);
            Vec::push(&mut refs, leaf_id);
            refs
        }
        KitOp::Tabs {
            leaf_id,
            tabs,
            active,
        } => {
            let mut refs = vec![leaf_id, active];
            Extend::extend(&mut refs, <[String]>::iter_mut(tabs));
            refs
        }
        KitOp::Resize { .. } | KitOp::EvenOut { .. } => vec![],
    }
}

/// Every ref a closed entry names.
fn entry_refs_mut(entry: &mut ClosedEntry) -> Vec<&mut String> {
    match entry {
        ClosedEntry::Tile {
            tile_key,
            tabs,
            active,
            ..
        } => {
            let mut refs = vec![tile_key, active];
            Extend::extend(&mut refs, <[String]>::iter_mut(tabs));
            refs
        }
        ClosedEntry::Tab { tile_key, tab, .. } => vec![tile_key, tab],
    }
}

/// What a write's tree, closed list and tile keys are.
type Ran = (Option<SavedNode>, Vec<ClosedEntry>, Vec<String>);

/// `ops` run in turn on `root` and `closed`, and every tile key they touched, in order.
fn run(
    mut root: Option<SavedNode>,
    mut closed: Vec<ClosedEntry>,
    ops: &[KitOp],
) -> Result<Ran, OpFailed> {
    let mut keys: Vec<String> = vec![];
    for op in ops {
        for key in touched_keys(root.as_ref(), op) {
            if !keys.contains(&key) {
                keys.push(key);
            }
        }
        root = apply(root, op)?;
        apply_closed(&mut closed, op);
    }
    Ok((root, closed, keys))
}

/// Records the write just placed at `path`; `None` (a write with no record) forgets the file's
/// history, so no rebase crosses it.
fn record(path: &Path, placed: Option<Placed>) {
    let mut history = HISTORY
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    match placed {
        None => {
            history.remove(path);
        }
        Some(placed) => {
            let writes = history.entry(path.to_path_buf()).or_default();
            writes.push_back(placed);
            while writes.len() > HISTORY_MAX {
                writes.pop_front();
            }
        }
    }
}

/// Every write placed at `path` after `base_rev` up to `head_rev`, or `None` when the history
/// misses one.
fn placed_since(path: &Path, base_rev: u64, head_rev: u64) -> Option<Vec<Placed>> {
    let history = HISTORY
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let since: Vec<Placed> = history
        .get(path)?
        .iter()
        .filter(|placed| placed.rev > base_rev)
        .cloned()
        .collect();
    let whole = Iterator::all(&mut since.iter().zip(base_rev + 1..), |(placed, rev)| {
        placed.rev == rev
    }) && <[Placed]>::last(&since).map(|placed| placed.rev) == Some(head_rev);
    whole.then_some(since)
}

/// Why `id` is not a group id, or `None`.
fn id_problem(id: &str) -> Option<String> {
    let valid = !str::is_empty(id)
        && id.len() <= ID_MAX
        && !is_device_name(id)
        && id != INDEX_ID
        && !id
            .chars()
            .any(|c| !(c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-'));
    (!valid).then(|| format!("{id:?}: a group id is [a-z0-9-]{{1,64}}, never {INDEX_ID:?}"))
}

/// A Windows device name (`con`, `prn`, `aux`, `nul`, `com0`-`com9`, `lpt0`-`lpt9`). Windows maps
/// it to the device whatever the extension, so `nul.json` is not a file. Refused on every
/// platform, so a file written on one machine stays loadable on another. An id holds no dot, so
/// the whole id is the stem.
fn is_device_name(id: &str) -> bool {
    let id = id.to_ascii_lowercase();
    let numbered = |prefix: &str| {
        id.strip_prefix(prefix)
            .is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit())
    };
    matches!(&*id, "con" | "prn" | "aux" | "nul") || numbered("com") || numbered("lpt")
}

/// Why a saved leaf is refused: its `id` and `workspaceId` differ, or the ref isn't valid in the
/// private layer. The one leaf rule, shared by the write check and the load repair.
fn leaf_problem(id: &str, workspace_id: &str) -> Option<String> {
    if id != workspace_id {
        return Some(format!(
            "a leaf's id {id:?} and workspaceId {workspace_id:?} differ"
        ));
    }
    leaf_ref_problem(id, Layer::Private)
}

/// The most tabs one tile holds.
const TABS_MAX: usize = 64;

/// Why a leaf's tabs are refused: more than [`TABS_MAX`], a repeated or refused ref, no tab for
/// the tile's own ref `id`, or an active tab that isn't one of them. With no tabs there is no
/// active tab.
fn tabs_problem(id: &str, tabs: &[String], active: &str) -> Option<String> {
    if <[String]>::is_empty(tabs) {
        return (!str::is_empty(active)).then(|| format!("an active tab {active:?} with no tabs"));
    }
    if tabs.len() > TABS_MAX {
        return Some(format!("a tile holds at most {TABS_MAX} tabs"));
    }
    if !Iterator::any(&mut tabs.iter(), |tab| tab == id) {
        return Some(format!("the tile's own ref {id:?} is not one of its tabs"));
    }
    for (at, tab) in Iterator::enumerate(tabs.iter()) {
        if tabs[..at].contains(tab) {
            return Some(format!("the tab {tab:?} is listed twice"));
        }
        if let Some(why) = leaf_ref_problem(tab, Layer::Private) {
            return Some(why);
        }
    }
    (!tabs.iter().any(|tab| tab == active))
        .then(|| format!("the active tab {active:?} is not one of the tile's tabs"))
}

/// Why a split's shape is refused: fewer than two children, not one size per child, or a size
/// that is not a finite number of 0 or more. The one split rule, shared as `leaf_problem` is.
fn split_problem(children: usize, sizes: &[f64]) -> Option<String> {
    if children < 2 {
        return Some("a split has two or more children".into());
    }
    if sizes.len() != children {
        return Some("a split has one size per child".into());
    }
    sizes
        .iter()
        .any(|s| !s.is_finite() || *s < 0.0)
        .then(|| "a size is a finite number, 0 or more".into())
}

/// Why the store refuses `node`, or `None`.
fn tree_problem(node: &SavedNode) -> Option<String> {
    match node {
        SavedNode::Leaf {
            id,
            workspace_id,
            tabs,
            active,
        } => leaf_problem(id, workspace_id).or_else(|| tabs_problem(id, tabs, active)),
        SavedNode::Split {
            children, sizes, ..
        } => {
            split_problem(children.len(), sizes).or_else(|| children.iter().find_map(tree_problem))
        }
    }
}

/// Why the store refuses a closed entry: a ref the leaf rule refuses, a tile's tabs that aren't
/// one to [`TABS_MAX`] refs listed once with the shown one among them, or a place whose index is
/// not one of its sizes. A file's entry that fails is dropped on load; an op's is refused.
fn closed_entry_problem(entry: &ClosedEntry) -> Option<String> {
    match entry {
        ClosedEntry::Tab { tile_key, tab, .. } => {
            Option::or_else(leaf_ref_problem(tile_key, Layer::Private), || {
                leaf_ref_problem(tab, Layer::Private)
            })
        }
        ClosedEntry::Tile {
            tile_key,
            tabs,
            active,
            place,
            ..
        } => {
            if let Some(why) = leaf_ref_problem(tile_key, Layer::Private) {
                return Some(why);
            }
            if <[String]>::is_empty(tabs) {
                return Some("a closed tile holds one or more tabs".into());
            }
            // Its own ref may be one of its tabs or not: a tile renamed for its tab is not.
            let own = if tabs.contains(active) {
                active
            } else {
                &tabs[0]
            };
            if let Some(why) = tabs_problem(own, tabs, active) {
                return Some(why);
            }
            place.as_ref().and_then(|place| {
                (place.index as usize >= place.sizes.len()
                    || split_problem(place.sizes.len(), &place.sizes).is_some())
                .then(|| {
                    "a closed tile's place has one size per child, its index one of them".into()
                })
            })
        }
    }
}

/// Why a closed-list op is refused: its entry is. A reopen's ref is checked as the op is read.
fn closed_op_problem(op: &KitOp) -> Option<String> {
    match op {
        KitOp::Remember { entry } | KitOp::Forget { entry } | KitOp::Reopen { entry, .. } => {
            closed_entry_problem(entry)
        }
        _ => None,
    }
}

/// Why the store refuses a tree: a node it refuses, or a tab two tiles both hold.
pub(super) fn root_problem(root: &SavedNode) -> Option<String> {
    Option::or_else(tree_problem(root), || {
        first_repeated_tab(root, &mut vec![]).map(|tab| format!("the tab {tab:?} is in two tiles"))
    })
}

/// A tile's tabs: its listed ones, or its own ref when it lists none.
fn tabs_of<'a>(id: &'a String, tabs: &'a [String]) -> &'a [String] {
    if <[String]>::is_empty(tabs) {
        std::slice::from_ref(id)
    } else {
        tabs
    }
}

/// The first tab a tile holds that an earlier tile in `node` (or in `seen`) holds too.
fn first_repeated_tab<'a>(node: &'a SavedNode, seen: &mut Vec<&'a String>) -> Option<&'a String> {
    match node {
        SavedNode::Leaf { id, tabs, .. } => {
            for tab in tabs_of(id, tabs) {
                if seen.contains(&tab) {
                    return Some(tab);
                }
                seen.push(tab);
            }
            None
        }
        SavedNode::Split { children, .. } => {
            for child in children {
                if let Some(tab) = first_repeated_tab(child, seen) {
                    return Some(tab);
                }
            }
            None
        }
    }
}

/// `root` with each tab that another tile holds dropped and named, as the write check refuses it:
/// another tile's own ref, or a tab an earlier tile lists. A tile keeps its own ref, and its active
/// tab falls back to it when that tab is dropped.
fn drop_repeated_tabs(root: &mut SavedNode, dropped: &mut Vec<String>) {
    let mut seen = vec![];
    own_refs(root, &mut seen);
    drop_repeats(root, &mut seen, dropped);
}

/// Every tile's own ref in `node`.
fn own_refs(node: &SavedNode, out: &mut Vec<String>) {
    match node {
        SavedNode::Leaf { id, .. } => out.push(id.clone()),
        SavedNode::Split { children, .. } => {
            for child in children {
                own_refs(child, out);
            }
        }
    }
}

fn drop_repeats(node: &mut SavedNode, seen: &mut Vec<String>, dropped: &mut Vec<String>) {
    match node {
        SavedNode::Leaf {
            id, tabs, active, ..
        } => {
            for tab in std::mem::take(tabs) {
                if tab == *id {
                    tabs.push(tab);
                } else if seen.contains(&tab) {
                    dropped.push(tab);
                } else {
                    seen.push(tab.clone());
                    tabs.push(tab);
                }
            }
            if !<[String]>::is_empty(tabs) && !tabs.contains(active) {
                *active = id.clone();
            }
        }
        SavedNode::Split { children, .. } => {
            for child in children {
                drop_repeats(child, seen, dropped);
            }
        }
    }
}

/// What `path` holds, never following a symlink.
fn read_head(path: &Path) -> Head {
    match std::fs::symlink_metadata(path) {
        Err(e) if std::io::Error::kind(&e) == std::io::ErrorKind::NotFound => return Head::Absent,
        Ok(meta) if meta.is_file() => {}
        _ => return Head::Unreadable,
    }
    Result::ok(std::fs::read(path))
        .and_then(|bytes| Result::ok(serde_json::from_slice::<serde_json::Value>(&bytes)))
        .and_then(|value| parse_head(&value))
        .unwrap_or(Head::Unreadable)
}

/// A file's head, or `None` when it can't be read.
fn parse_head(value: &serde_json::Value) -> Option<Head> {
    let object = value.as_object()?;
    if object.get("version")?.as_u64()? != u64::from(VERSION) {
        return None;
    }
    if object.contains_key("deleted") {
        let tombstone: Tombstone = Result::ok(serde_json::from_value(value.clone()))?;
        return tombstone.deleted.then_some(Head::Deleted(tombstone.rev));
    }
    if object
        .keys()
        .any(|k| !matches!(&**k, "version" | "owner" | "rev" | "root" | "closed"))
    {
        return None;
    }
    let owner: OwnerKind = Result::ok(serde_json::from_value(object.get("owner")?.clone()))?;
    let rev = object.get("rev")?.as_u64()?;
    let mut dropped = vec![];
    let mut root = match object.get("root")? {
        serde_json::Value::Null => None,
        node => repair(node, &mut dropped)?,
    };
    if let Some(root) = &mut root {
        drop_repeated_tabs(root, &mut dropped);
    }
    let closed = closed_of(object.get("closed"));
    Some(Head::File(Loaded {
        file: GroupFile {
            version: VERSION,
            owner,
            rev,
            root,
            closed,
        },
        dropped,
    }))
}

/// A file's closes, the last [`CLOSED_KEPT`] of them. An entry that isn't the shape is dropped
/// rather than making the file unreadable: losing a reopen is better than losing the layout.
fn closed_of(value: Option<&serde_json::Value>) -> Vec<ClosedEntry> {
    let entries: Vec<ClosedEntry> = value
        .and_then(serde_json::Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|entry| Result::ok(serde_json::from_value(entry.clone())))
        .filter(|entry| closed_entry_problem(entry).is_none())
        .collect();
    // The oldest past the cap go, but never a minimized tile (`ops::apply_closed`).
    let mut over = entries.len().saturating_sub(CLOSED_KEPT);
    entries
        .into_iter()
        .filter(|entry| {
            if over > 0 && !matches!(entry, ClosedEntry::Tile { minimized: true, .. }) {
                over -= 1;
                return false;
            }
            true
        })
        .collect()
}

/// `node` with its structurally invalid leaves dropped, its splits collapsed as the kit's
/// `parseMosaicNode` does. `Ok(None)`: nothing is left. `None`: the tree isn't this shape, so
/// the file can't be read.
fn repair(node: &serde_json::Value, dropped: &mut Vec<String>) -> Option<Option<SavedNode>> {
    let object = node.as_object()?;
    match serde_json::Value::as_str(object.get("kind")?)? {
        "leaf" => {
            if object
                .keys()
                .any(|k| !matches!(&**k, "kind" | "id" | "workspaceId" | "tabs" | "active"))
            {
                return None;
            }
            let id = object.get("id").and_then(serde_json::Value::as_str);
            let workspace_id = object
                .get("workspaceId")
                .and_then(serde_json::Value::as_str);
            let (mut tabs, active) = repair_tabs(object, dropped)?;
            match (id, workspace_id) {
                (Some(id), Some(workspace_id)) if leaf_problem(id, workspace_id).is_none() => {
                    // A tile's own ref is always one of its tabs: the first when it was missing.
                    if !<[String]>::is_empty(&tabs) && !Iterator::any(&mut tabs.iter(), |t| t == id)
                    {
                        tabs.insert(0, String::from(id));
                        if tabs.len() > TABS_MAX {
                            dropped.extend(tabs.pop());
                        }
                    }
                    Some(Some(SavedNode::Leaf {
                        id: id.to_string(),
                        workspace_id: workspace_id.to_string(),
                        tabs,
                        active,
                    }))
                }
                _ => {
                    dropped.push(id.or(workspace_id).unwrap_or("").to_string());
                    Some(None)
                }
            }
        }
        "split" => {
            if object
                .keys()
                .any(|k| !matches!(&**k, "kind" | "axis" | "children" | "sizes"))
            {
                return None;
            }
            let axis = Result::ok(serde_json::from_value(object.get("axis")?.clone()))?;
            let children = object.get("children")?.as_array()?;
            let sizes = object.get("sizes")?.as_array()?;
            let numbers: Vec<f64> = sizes
                .iter()
                .map(serde_json::Value::as_f64)
                .collect::<Option<_>>()?;
            if split_problem(children.len(), &numbers).is_some() {
                return None;
            }
            let mut kept = vec![];
            for (child, size) in children.iter().zip(numbers) {
                if let Some(child) = repair(child, dropped)? {
                    kept.push((child, size));
                }
            }
            if kept.len() == children.len() {
                let (children, sizes) = kept.into_iter().unzip();
                return Some(Some(SavedNode::Split {
                    axis,
                    children,
                    sizes,
                }));
            }
            if kept.len() < 2 {
                return Some(kept.pop().map(|(child, _)| child));
            }
            let (children, sizes): (Vec<SavedNode>, Vec<f64>) = kept.into_iter().unzip();
            Some(Some(SavedNode::Split {
                axis,
                children,
                sizes: normalized(&sizes),
            }))
        }
        _ => None,
    }
}

/// A leaf's tabs with the refused ones dropped, and its active tab: kept when it is still one of
/// them, else the first, and named as dropped. A repeat is dropped as a refused tab is, and past
/// [`TABS_MAX`] the rest are. `None`: `tabs` or `active` isn't this shape, so the file can't be read.
fn repair_tabs(
    object: &serde_json::Map<String, serde_json::Value>,
    dropped: &mut Vec<String>,
) -> Option<(Vec<String>, String)> {
    let listed = match object.get("tabs") {
        None => vec![],
        Some(tabs) => tabs
            .as_array()?
            .iter()
            .map(|tab| serde_json::Value::as_str(tab).map(str::to_string))
            .collect::<Option<Vec<_>>>()?,
    };
    let active = match object.get("active") {
        None => "",
        Some(active) => serde_json::Value::as_str(active)?,
    };
    let mut tabs: Vec<String> = vec![];
    for tab in listed {
        if tabs.len() < TABS_MAX
            && !tabs.contains(&tab)
            && leaf_ref_problem(&tab, Layer::Private).is_none()
        {
            tabs.push(tab);
        } else {
            dropped.push(tab);
        }
    }
    let active = if tabs.iter().any(|tab| tab == active) {
        active.to_string()
    } else {
        // A shown tab that is gone is named with the dropped tabs, once.
        if !str::is_empty(active) && !Iterator::any(&mut dropped.iter(), |tab| tab == active) {
            dropped.push(String::from(active));
        }
        <[String]>::first(&tabs).cloned().unwrap_or_default()
    };
    Some((tabs, active))
}

/// `sizes` scaled to sum to 100, or an even split when they sum to 0 (the kit's rule).
fn normalized(sizes: &[f64]) -> Vec<f64> {
    let sum: f64 = sizes.iter().sum();
    if sum <= 0.0 {
        return vec![100.0 / sizes.len() as f64; sizes.len()];
    }
    sizes.iter().map(|s| s / sum * 100.0).collect()
}

#[cfg(test)]
#[path = "store_tests.rs"]
mod tests;
