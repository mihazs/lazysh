// Copyright 2026 lazysh contributors. SPDX-License-Identifier: Apache-2.0
#[path = "../common/src/claude_mirrored_prompt.rs"]
mod claude_mirrored_prompt;
#[path = "../common/src/claude_rewind.rs"]
pub(crate) mod claude_rewind;
#[path = "../common/src/codex_async_question.rs"]
mod codex_async_question;
#[path = "../common/src/codex_blocking_question.rs"]
mod codex_blocking_question;
#[path = "../common/src/codex_empty_prompt.rs"]
mod codex_empty_prompt;
pub(crate) mod deadline;
pub(crate) mod input_mark;
pub(crate) mod prompt;
pub(crate) mod protocol;
pub(crate) mod session_generation;
#[cfg(test)]
mod session_generation_tests;
pub(crate) mod startup;
pub(crate) mod state;
#[path = "../common/src/terminal_ink.rs"]
mod terminal_ink;

pub(crate) fn preparation_stale(stage: PreparationStage) -> &'static str {
    if std::env::var_os("LAZYSH_GUARD_FIXTURE_DIAGNOSTICS").as_deref()
        == Some(std::ffi::OsStr::new("1"))
    {
        eprintln!("LAZYSH_GUARD_PREP_STAGE={}", stage.name());
    }
    "guard_stale"
}

pub(crate) enum PreparationStage {
    ApiDeadline,
    Owner,
    Sequence,
    Client,
    Preparation,
    Cancelled,
    Target,
}
impl PreparationStage {
    fn name(self) -> &'static str {
        match self {
            Self::ApiDeadline => "api-deadline",
            Self::Owner => "owner",
            Self::Sequence => "sequence",
            Self::Client => "client",
            Self::Preparation => "preparation",
            Self::Cancelled => "authority-or-cancelled",
            Self::Target => "target",
        }
    }
}
