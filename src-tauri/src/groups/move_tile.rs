// SPDX-License-Identifier: MIT
//! [`GroupStore::move_tile`]: a tile moves from one group file of the store to another, the one
//! write every cross-window move goes through (the Move to ▸ menu, a drop and an agent's
//! `tile_move`).
//!
//! Both files are planned from their heads under the store's one lock, so a refusal writes
//! nothing. The target is written first (`place`, or the zone's `splitAt`), then the source
//! (`close`), each as the caller's [`Writer`] and compare-and-set at its `baseRev`. A person's
//! stale base is rebased, an agent's is a conflict naming the head. A crash or a failed source
//! write leaves the tile in two files, never in none; the next move of it finds it already in
//! the target and writes only the source's removal.

use super::ops::{leaf_node, KitOp, Target};
use super::shape::{OwnerKind, SavedNode};
use super::store::{
    plan_write, root_problem, Body, GroupStore, Head, Placed, Planned, StoreError, StoreWrite,
    Writer,
};

/// One tile's move between two files of the store.
#[derive(Debug, Clone, PartialEq)]
pub struct TileMove {
    pub from: String,
    pub from_owner: OwnerKind,
    pub from_rev: u64,
    pub to: String,
    pub to_owner: OwnerKind,
    /// The target's `baseRev`; `None` reads its head under the lock (the menu).
    pub to_rev: Option<u64>,
    pub leaf_id: String,
    /// Where in the target the tile lands; `None` appends it.
    pub zone: Option<Target>,
}

/// Which of the two files a refusal is about.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    From,
    To,
}

/// A refused move: nothing was written, unless `after_target` (the source's write failed).
#[derive(Debug, Clone, PartialEq)]
pub struct MoveError {
    pub side: Side,
    pub error: StoreError,
}

impl From<StoreError> for MoveError {
    /// A store failure outside the plans (a lock, a path, a write) is about the source, the
    /// last file written.
    fn from(error: StoreError) -> Self {
        Self {
            side: Side::From,
            error,
        }
    }
}

/// What a move wrote: the source's removal, and the target's placement unless the target
/// already held the tile.
#[derive(Debug, Clone, PartialEq)]
pub struct Moved {
    pub from: Placed,
    pub to: Option<Placed>,
}

impl GroupStore {
    /// Moves the tile `mv.leaf_id` from `mv.from` to `mv.to`, written as `writer`. Refused with
    /// `TilesOff` before any disk access when the flag is off, with `InvalidOp` when the two
    /// are one file, and as [`StoreError::NotFound`] when either file is gone. A target that
    /// already holds the tile is left as it is (`Moved::to` is `None`).
    pub fn move_tile(&self, mv: &TileMove, writer: &Writer) -> Result<Moved, MoveError> {
        if !self.tiles {
            return Err(StoreError::TilesOff.into());
        }
        if mv.from == mv.to {
            return Err(MoveError {
                side: Side::To,
                error: StoreError::InvalidOp("a tile moves between two files".into()),
            });
        }
        let to_path = self.path_of(&mv.to).map_err(|error| MoveError {
            side: Side::To,
            error,
        })?;
        let from_path = self.path_of(&mv.from)?;
        let (to, from) =
            self.transact_pair(to_path, from_path, |to_path, to, from_path, from| {
                plan_move(mv, writer, (to_path, to), (from_path, from))
            })?;
        Ok(Moved {
            from: placed_of(from)?,
            to: to.map(placed_of).transpose()?,
        })
    }
}

fn placed_of(planned: Planned) -> Result<Placed, MoveError> {
    planned
        .placed
        .ok_or_else(|| StoreError::Io("the write placed nothing".into()).into())
}

fn side(side: Side) -> impl Fn(StoreError) -> MoveError {
    move |error| MoveError { side, error }
}

/// The tree of a file that is there to move from or to.
fn tree_of(head: &Head, at: Side) -> Result<Option<&SavedNode>, MoveError> {
    match head {
        Head::File(loaded) => Ok(loaded.file.root.as_ref()),
        Head::Unreadable => Err(side(at)(StoreError::Unreadable)),
        Head::Absent | Head::Deleted(_) => Err(side(at)(StoreError::NotFound)),
    }
}

/// The target's plan (`None` when it already holds the tile) and the source's, from both heads.
fn plan_move(
    mv: &TileMove,
    writer: &Writer,
    (to_path, to): (&std::path::Path, &Head),
    (from_path, from): (&std::path::Path, &Head),
) -> Result<(Option<Planned>, Planned), MoveError> {
    let moved = tree_of(from, Side::From)?
        .and_then(|root| leaf_node(root, &mv.leaf_id))
        .ok_or_else(|| MoveError {
            side: Side::From,
            error: StoreError::InvalidOp(format!("{:?} is not in the window's file", mv.leaf_id)),
        })?;
    let target_root = tree_of(to, Side::To)?;
    let already_there = target_root.is_some_and(|root| leaf_node(root, &mv.leaf_id).is_some());
    let placed = if already_there {
        None
    } else {
        let head_rev = match to {
            Head::File(loaded) => loaded.file.rev,
            _ => 0,
        };
        let op = match &mv.zone {
            Some(zone) => KitOp::SplitAt {
                target_leaf_id: zone.leaf_id.clone(),
                axis: zone.axis,
                side: zone.side,
                leaf_id: mv.leaf_id.clone(),
            },
            None => KitOp::Place {
                leaf_id: mv.leaf_id.clone(),
            },
        };
        let write = StoreWrite {
            writer: writer.clone(),
            base_rev: mv.to_rev.unwrap_or(head_rev),
            owner: mv.to_owner,
            ops: vec![op],
        };
        let mut planned = plan_write(to_path, to, &write).map_err(side(Side::To))?;
        carry_tabs(&mut planned, &moved).map_err(side(Side::To))?;
        Some(planned)
    };
    let close = StoreWrite {
        writer: writer.clone(),
        base_rev: mv.from_rev,
        owner: mv.from_owner,
        ops: vec![KitOp::Close {
            leaf_id: mv.leaf_id.clone(),
        }],
    };
    let removed = plan_write(from_path, from, &close).map_err(side(Side::From))?;
    Ok((placed, removed))
}

/// Gives the tile the target's write placed the tabs and active tab it had in the source: a
/// `place` or `splitAt` makes a leaf of its id alone.
fn carry_tabs(planned: &mut Planned, moved: &SavedNode) -> Result<(), StoreError> {
    let (
        SavedNode::Leaf {
            id, tabs, active, ..
        },
        Body::File(file),
    ) = (moved, &mut planned.body)
    else {
        return Ok(());
    };
    if tabs.is_empty() {
        return Ok(());
    }
    if let Some(root) = &mut file.root {
        set_tabs(root, id, tabs, active);
        if let Some(why) = root_problem(root) {
            return Err(StoreError::InvalidTree(why));
        }
    }
    Ok(())
}

fn set_tabs(node: &mut SavedNode, at: &str, with: &[String], shows: &str) {
    match node {
        SavedNode::Leaf {
            id, tabs, active, ..
        } if id == at => {
            *tabs = with.to_vec();
            *active = shows.to_owned();
        }
        SavedNode::Leaf { .. } => {}
        SavedNode::Split { children, .. } => {
            for child in children {
                set_tabs(child, at, with, shows);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::Principal;
    use crate::groups::ops::Side as ZoneSide;
    use crate::groups::shape::Axis;
    use crate::groups::store::Change;
    use tempfile::tempdir;

    const ORG: &str = "acme/ctx";

    fn store(home: &std::path::Path, tiles: bool) -> GroupStore {
        GroupStore::at(home, &Principal::from(42u64), ORG, tiles).unwrap()
    }

    fn leaf(id: &str) -> SavedNode {
        SavedNode::Leaf {
            id: id.into(),
            workspace_id: id.into(),
            tabs: vec![],
            active: String::new(),
        }
    }

    fn put(store: &GroupStore, id: &str, leaves: &[&str]) -> u64 {
        let root = match leaves {
            [] => None,
            [one] => Some(leaf(one)),
            many => Some(SavedNode::Split {
                axis: Axis::Row,
                children: many.iter().map(|l| leaf(l)).collect(),
                sizes: vec![100.0 / many.len() as f64; many.len()],
            }),
        };
        let owner = OwnerKind::Group;
        GroupStore::commit(store, id, 0, Change::Put { owner, root }).unwrap()
    }

    fn ids(store: &GroupStore, id: &str) -> Vec<String> {
        fn walk(node: &SavedNode, out: &mut Vec<String>) {
            match node {
                SavedNode::Leaf { id, .. } => out.push(id.clone()),
                SavedNode::Split { children, .. } => children.iter().for_each(|c| walk(c, out)),
            }
        }
        let mut out = vec![];
        if let Some(root) = GroupStore::load(store, id).unwrap().file.root {
            walk(&root, &mut out);
        }
        out
    }

    fn rev(store: &GroupStore, id: &str) -> u64 {
        GroupStore::load(store, id).unwrap().file.rev
    }

    fn person() -> Writer {
        Writer::Person {
            window: "main".into(),
        }
    }

    fn agent() -> Writer {
        Writer::Agent {
            session: "s1".into(),
        }
    }

    fn mv(store: &GroupStore, leaf: &str) -> TileMove {
        TileMove {
            from: "a".into(),
            from_owner: OwnerKind::Group,
            from_rev: rev(store, "a"),
            to: "b".into(),
            to_owner: OwnerKind::Group,
            to_rev: None,
            leaf_id: leaf.into(),
            zone: None,
        }
    }

    fn two(home: &std::path::Path) -> GroupStore {
        let s = store(home, true);
        put(&s, "a", &["t1", "t2"]);
        put(&s, "b", &["t3"]);
        s
    }

    #[test]
    fn both_writes_land_target_first_and_the_tile_is_in_one_file() {
        let home = tempdir().unwrap();
        let s = two(home.path());
        let moved = GroupStore::move_tile(&s, &mv(&s, "t1"), &person()).unwrap();
        assert_eq!(ids(&s, "a"), ["t2"]);
        assert_eq!(ids(&s, "b"), ["t3", "t1"]);
        assert_eq!(moved.to.unwrap().keys, ["t1"]);
        assert_eq!(moved.from.keys, ["t1"]);
    }

    #[test]
    fn a_zone_places_the_tile_beside_its_target() {
        let home = tempdir().unwrap();
        let s = two(home.path());
        let mut m = mv(&s, "t1");
        m.zone = Some(Target {
            leaf_id: "t3".into(),
            axis: Axis::Row,
            side: ZoneSide::Before,
        });
        GroupStore::move_tile(&s, &m, &person()).unwrap();
        assert_eq!(ids(&s, "b"), ["t1", "t3"]);
    }

    #[test]
    fn a_tile_keeps_its_tabs() {
        let home = tempdir().unwrap();
        let s = store(home.path(), true);
        let tabbed = SavedNode::Leaf {
            id: "t1".into(),
            workspace_id: "t1".into(),
            tabs: vec!["t1".into(), "t9".into()],
            active: "t9".into(),
        };
        GroupStore::commit(
            &s,
            "a",
            0,
            Change::Put {
                owner: OwnerKind::Group,
                root: Some(tabbed.clone()),
            },
        )
        .unwrap();
        put(&s, "b", &["t3"]);
        GroupStore::move_tile(&s, &mv(&s, "t1"), &person()).unwrap();
        let root = GroupStore::load(&s, "b").unwrap().file.root.unwrap();
        let SavedNode::Split { children, .. } = root else {
            panic!("a split")
        };
        assert_eq!(children[1], tabbed);
    }

    #[test]
    fn a_stale_target_base_rebases_for_a_person() {
        let home = tempdir().unwrap();
        let s = two(home.path());
        let stale = rev(&s, "b");
        GroupStore::write(
            &s,
            "b",
            StoreWrite {
                writer: person(),
                base_rev: stale,
                owner: OwnerKind::Group,
                ops: vec![KitOp::Place {
                    leaf_id: "t4".into(),
                }],
            },
        )
        .unwrap();
        let mut m = mv(&s, "t1");
        m.to_rev = Some(stale);
        GroupStore::move_tile(&s, &m, &person()).unwrap();
        assert_eq!(ids(&s, "b"), ["t3", "t4", "t1"]);
    }

    #[test]
    fn a_stale_target_base_is_a_conflict_for_an_agent_and_writes_nothing() {
        let home = tempdir().unwrap();
        let s = two(home.path());
        let stale = rev(&s, "b");
        GroupStore::write(
            &s,
            "b",
            StoreWrite {
                writer: person(),
                base_rev: stale,
                owner: OwnerKind::Group,
                ops: vec![KitOp::Place {
                    leaf_id: "t4".into(),
                }],
            },
        )
        .unwrap();
        let mut m = mv(&s, "t1");
        m.to_rev = Some(stale);
        let err = GroupStore::move_tile(&s, &m, &agent()).unwrap_err();
        assert_eq!(err.side, Side::To);
        assert_eq!(
            err.error,
            StoreError::Conflict {
                current_revision: stale + 1
            }
        );
        assert_eq!(ids(&s, "a"), ["t1", "t2"]);
        assert_eq!(ids(&s, "b"), ["t3", "t4"]);
    }

    #[test]
    fn a_stale_source_base_is_a_conflict_for_an_agent_and_writes_nothing() {
        let home = tempdir().unwrap();
        let s = two(home.path());
        let mut m = mv(&s, "t1");
        m.from_rev -= 1;
        let err = GroupStore::move_tile(&s, &m, &agent()).unwrap_err();
        assert_eq!(err.side, Side::From);
        assert!(matches!(err.error, StoreError::Conflict { .. }));
        assert_eq!(ids(&s, "b"), ["t3"]);
    }

    #[test]
    fn a_target_that_holds_the_tile_gets_no_write_and_the_source_loses_it() {
        let home = tempdir().unwrap();
        let s = store(home.path(), true);
        put(&s, "a", &["t1", "t2"]);
        put(&s, "b", &["t1", "t3"]);
        let before = rev(&s, "b");
        let moved = GroupStore::move_tile(&s, &mv(&s, "t1"), &person()).unwrap();
        assert_eq!(moved.to, None);
        assert_eq!(rev(&s, "b"), before);
        assert_eq!(ids(&s, "a"), ["t2"]);
    }

    #[test]
    fn a_missing_file_or_tile_is_refused_with_nothing_written() {
        let home = tempdir().unwrap();
        let s = two(home.path());
        let mut m = mv(&s, "t1");
        m.to = "gone".into();
        let err = GroupStore::move_tile(&s, &m, &person()).unwrap_err();
        assert_eq!((err.side, err.error), (Side::To, StoreError::NotFound));
        let err = GroupStore::move_tile(&s, &mv(&s, "nope"), &person()).unwrap_err();
        assert_eq!(err.side, Side::From);
        assert!(matches!(err.error, StoreError::InvalidOp(_)));
        assert_eq!(ids(&s, "a"), ["t1", "t2"]);
        assert_eq!(ids(&s, "b"), ["t3"]);
    }

    #[test]
    fn the_source_that_empties_is_left_with_no_tree() {
        let home = tempdir().unwrap();
        let s = store(home.path(), true);
        put(&s, "a", &["t1"]);
        put(&s, "b", &["t3"]);
        GroupStore::move_tile(&s, &mv(&s, "t1"), &person()).unwrap();
        assert_eq!(ids(&s, "a"), Vec::<String>::new());
        assert_eq!(ids(&s, "b"), ["t3", "t1"]);
    }

    #[test]
    fn a_failed_source_write_leaves_the_tile_in_the_target_and_the_source() {
        let home = tempdir().unwrap();
        let s = two(home.path());
        // The source file can't be replaced: a directory sits where its temp file goes.
        let dir = crate::groups::store::groups_dir(
            &crate::context_repo::scratch_space::org_space_at(
                home.path(),
                &Principal::from(42u64),
                ORG,
            )
            .unwrap(),
        );
        let source = dir.join("a.json");
        let m = mv(&s, "t1");
        let held = std::fs::read(&source).unwrap();
        std::fs::remove_file(&source).unwrap();
        std::fs::create_dir(&source).unwrap();
        let result = GroupStore::move_tile(&s, &m, &person());
        assert!(result.is_err());
        std::fs::remove_dir(&source).unwrap();
        std::fs::write(&source, held).unwrap();
        assert_eq!(ids(&s, "a"), ["t1", "t2"]);
        // The target went first: the tile is in both files, never in none.
        assert_eq!(ids(&s, "b"), ["t3", "t1"]);
    }

    #[test]
    fn the_same_file_is_refused() {
        let home = tempdir().unwrap();
        let s = two(home.path());
        let mut m = mv(&s, "t1");
        m.to = "a".into();
        assert!(GroupStore::move_tile(&s, &m, &person()).is_err());
    }

    #[test]
    fn with_the_flag_off_nothing_is_written() {
        let home = tempdir().unwrap();
        let s = store(home.path(), false);
        let m = TileMove {
            from: "a".into(),
            from_owner: OwnerKind::Group,
            from_rev: 1,
            to: "b".into(),
            to_owner: OwnerKind::Group,
            to_rev: None,
            leaf_id: "t1".into(),
            zone: None,
        };
        let err = GroupStore::move_tile(&s, &m, &person()).unwrap_err();
        assert_eq!(err.error, StoreError::TilesOff);
        assert!(!home.path().join("users").exists());
    }
}
