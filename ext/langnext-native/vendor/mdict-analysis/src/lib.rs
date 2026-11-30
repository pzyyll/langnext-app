//! Bounded reader for MDict dictionary (`.mdx`) and resource (`.mdd`) files.
//!
//! This is a modified copy of `pzyyll/mdict-analysis-rs` revision
//! `3bf852296b9e9500ef97c353c027f092501db144`, used under the MIT license.
//! The original command line front end and iterator API were removed; all
//! parsing paths now return errors instead of panicking and apply [`Limits`]
//! before allocating or decompressing. See `NOTICE` for the change list.

pub mod error;
pub mod limits;
pub mod pure_salsa20;
pub mod readmdict;
pub mod ripemd128;

pub use error::{Error, Result};
pub use limits::Limits;
pub use readmdict::{MDict, Mdd, Mdx, Passcode, MDD, MDX};
