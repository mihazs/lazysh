//! The multiplexer protocol on top of `lazysh-host-base`: what each multiplexer prints, how it is parsed, and the validated
//! command lines that drive it. Everything here is a pure function over strings or a plain type, so it compiles and tests
//! without Tauri, an SSH stack or a running multiplexer.
pub mod herdr;
pub mod tmux;
pub mod tmux_server;
pub mod zellij;
