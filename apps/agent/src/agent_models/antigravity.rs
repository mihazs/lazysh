//! Antigravity (`agy`): read-only until a real run is observed (#3928). The session's model comes from its hooks (`modelName`);
//! `agy models`, the `/model` picker and `/effort` are documented but their output and read-back lines are not recorded here
//! (no `agy` binary on the dev host), so nothing is typed into a pane. A checked version turns this into a dialog adapter.
use super::{Capability, ModelAdapter, ModelAgent, ModelList, Target};
use crate::Result;

pub(super) struct Antigravity;
impl ModelAdapter for Antigravity {
    fn list(&self, _: &Target) -> Result<ModelList> {
        Ok(ModelList::new(
            ModelAgent::Antigravity,
            None,
            Vec::new(),
            Capability::read_only("none", "unsupported_version"),
        ))
    }
}
