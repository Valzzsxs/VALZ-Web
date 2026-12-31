//! VALZ Web Flasher. The protocol and flash policy also build on native Rust.
pub mod ameba;
pub mod protocol;
pub mod target;

#[cfg(target_arch = "wasm32")]
mod engine;
#[cfg(test)]
mod tests;
