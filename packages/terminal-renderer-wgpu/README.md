# lazysh-terminal-renderer-wgpu

wgpu implementation of the [Terminal Renderer API](../../docs/architecture/native-rendering.md#terminal-renderer-api)
([#1324](https://github.com/mihazs/lazysh/issues/1324), epic [#1302](https://github.com/mihazs/lazysh/issues/1302)).
The app's renderer host drives it ([#2215](https://github.com/mihazs/lazysh/issues/2215),
[renderer host](../../docs/architecture/native-rendering.md#renderer-host)), but no platform surface calls the host yet:
the Android surface is [#1327](https://github.com/mihazs/lazysh/issues/1327). Real fonts
([#1325](https://github.com/mihazs/lazysh/issues/1325)), cursor blink, scale changes and loss recovery
([#1326](https://github.com/mihazs/lazysh/issues/1326)) are in.

What it does, and where the tests that show it live:

| Property | How | Test |
| --- | --- | --- |
| Same pixels as the CPU reference renderer and the Renderer API's golden PNGs | `layout::row_draws` becomes instanced quads (one pipeline, 32 bytes per instance), glyph masks come from an atlas | `tests/vs_reference.rs` |
| Dirty-row batching | The target persists; a frame submits the instances of the rows that changed (backgrounds merged into runs, the theme background dropped) in one pass | `tests/frames.rs`, `tests/vs_reference.rs` |
| No frames while idle | `needs_draw()` is false and `draw()` touches nothing for an unchanged screen; `GpuStats::submissions` counts what was submitted | `an_unchanged_screen_submits_nothing_and_asks_for_no_frame` |
| Bounded GPU memory | A fixed-size atlas of one- and two-cell slots with LRU eviction (`src/atlas.rs`); a frame with more distinct glyphs than slots is drawn in several passes; the instance buffer is capped | `memory_has_an_upper_bound_under_glyph_churn`, `an_atlas_smaller_than_the_screen_draws_the_same_pixels`, unit tests in `src/atlas.rs` |
| Explicit cleanup | `destroy` destroys every buffer and texture, then reads the driver's counters | `destroy_releases_the_buffers_and_textures_it_created` |
| Capability fallbacks | `Policy` ranks backends (Vulkan then OpenGL ES on Android and Linux, Metal on Apple, Direct3D 12 then Vulkan on Windows); software adapters are refused unless allowed; no usable adapter is `RenderError::Unsupported`, not a loss, and `probe` answers the same question without a renderer (the app's check before it offers native), naming a machine with only a refused software rasterizer as having no hardware GPU | `src/adapter.rs` unit tests, `tests/frames.rs` |
| Device loss | `resume` builds a new device from core state; a loss reported by a device that was already replaced is ignored; a reset the renderer was not told about is learned from the device | `a_lost_device_recovers_from_a_snapshot`, `tests/lifecycle.rs` (five losses, identical pixels, resource counts, bounded time) |
| Cursor blink | `wants_blink_timer()` and the host-side `BlinkClock`: one timer for every session, none for a steady or hidden cursor; a phase is one row in one pass | `tests/lifecycle.rs` (virtual time) |
| Display scale and refresh rate | `CellMetrics::scaled` and `set_appearance` + `resize` repaint from the held screen; `FramePacer` draws at most once per refresh | `tests/lifecycle.rs`, goldens at 2x and 3x |
| Fonts, fallback and grapheme clusters | `Target::with_fonts(FontLibrary)`: the host registers font bytes per family and style, `Appearance::font_families` orders them (preferred family, then the fallback list; unknown names skipped, other registered families last; `FontLibrary::restrict` limits a family such as the imported CJK font to its Unicode ranges, as `fonts.ts` does, so it never draws Latin text from the primary font). A cluster takes the first family that has all its scalars (a color face for emoji presentation), is shaped alone with `swash` (GPOS marks, GSUB ZWJ, flag and keycap sequences), fitted to the cells the core gave it (shrunk if wider, centered if narrower) on one baseline, and rasterized unhinted. Coverage goes to the `R8` atlas, color glyphs to a separate `RGBA8` atlas. Bold and italic use the family's faces, else are synthesized. `set_fonts` swaps fonts live | `tests/text.rs`, goldens `tests/golden/text_*.png` |
| Fonts of the machine | `FontLibrary::system(families)` searches the platform's font directories (Android, Linux, macOS and iOS; none yet on Windows), reading only each file's table directory, `name` table and `head.macStyle`, and registers the installed families the list names with their styles, the platform's monospace font under a generic name (`monospace`), the bundled subset of DejaVu Sans Mono ([`fonts/`](fonts/README.md)), one CJK font, any installed font for a CJK script still undrawn, and one emoji font. Font files are mapped, not read into the heap (Apple Color Emoji is about 180 MB); iOS's `emjc` emoji bitmaps are drawn by CoreText. A machine with no font draws with the bundled one | `the_fonts_of_a_directory_are_found_by_family_and_style_and_drawn_like_registered_ones`, `a_generic_family_is_the_machines_monospace_and_a_machine_without_fonts_draws_the_bundled_one`, `a_chosen_font_file_is_mapped_not_read_into_the_heap`, `a_cjk_font_the_names_do_not_list_draws_the_scripts_left_undrawn`, `apple_fonts_draw_color_emoji_japanese_chinese_and_korean` (macOS and iOS simulator), `a_mac_draws_japanese_chinese_and_korean_with_its_own_font` (macOS) |
| Selection highlight | the layout's selection overlay; a drag redraws only the rows it changes | `a_selection_drag_redraws_only_the_rows_it_changes_and_matches_the_reference` |

The surface is an offscreen texture (`Target`), which is what the tests and examples read back with `read_image`.
`Target::on_window` adds a window, given as raw `raw-window-handle` handles (`Window::new`, unsafe: the caller keeps
them valid until the renderer is destroyed): `present` then copies the texture to the window's swapchain. No test
presents on a window, because no host that runs these tests has a display; the first platform surface proves it.
Without a `FontLibrary` glyphs are the reference renderer's dot patterns, which is what the pixel-for-pixel parity tests
against the CPU renderer use; with one they are real glyphs and the checks are the text tests and goldens (within 2 per
channel, because the GPU blends the last bit). The fonts of those tests are subsets, see [`tests/fonts`](tests/fonts/README.md).
A renderer draws with the bytes in its `FontLibrary` and looks nothing up while drawing. `FontLibrary::system` builds
that library from the machine for a host with no font bytes of its own; the fonts a user imported live in the WebView's
storage and are the host's to add ([#2223](https://github.com/mihazs/lazysh/issues/2223)).

## Build and test

The app depends on this crate by path behind its optional `native-terminal` feature
([#2201](https://github.com/mihazs/lazysh/issues/2201)), so the root `Cargo.lock` pins wgpu as well as this crate's
own lock file, which only the tests below use: bump wgpu in both. The `native-terminal-bridge` CI job compiles the
app with it, fails if a build without the feature would compile wgpu, and runs the renderer host's tests.

The crate depends on `../terminal-runtime`, which builds libghostty-vt with Zig, so build from a copy outside the
checkout with `herdr-upstream`, `terminal-runtime` and this crate as siblings, as the `herdr-native` CI job does
(see the runtime README). The tests need a GPU adapter and **fail without one** instead of skipping, because a
skipped correctness check looks like a pass. CI has none, so it installs Mesa's software Vulkan (lavapipe) and the
tests use `Policy::for_platform().with_software()`; the shipping policy refuses software adapters.
The report-only `terminal-macos` job runs the same tests on `macos-latest` on Metal, the only backend of the Apple
policy. The hosted runner's adapter is `Apple Paravirtual device`, a virtual machine's GPU (`IntegratedGpu`, backend
Metal, as the log of `on_apple_the_renderer_runs_on_metal` prints it), so a pass there is not a measurement of a real
Mac's GPU or drivers.
The `terminal-windows` job runs the same tests on `windows-latest`, which has no GPU either, on Direct3D 12 with the WARP software adapter (`windows_draws_on_direct3d_12_even_where_the_only_adapter_is_warp` asserts the backend and the job prints the adapter). The job puts a pinned `Microsoft.Direct3D.WARP`
beside the test binaries (`.github/scripts/windows-warp.sh`): the runner's own WARP crashes with `STATUS_ACCESS_VIOLATION`
inside `d3d10warp.dll` when tests draw in parallel. A crashed test leaves a minidump in the
`terminal-windows-crash-dumps` artifact, whose exception record names the faulting module.
Both jobs also print what the app's device probe costs on their host (`tests/probe_cost.rs`, which holds it to the app's 2 s budget).

```sh
cargo +1.96.1 test --locked
cargo +1.96.1 run --release --example wgpu_bench       # pipeline cost against the CPU reference renderer
cargo +1.96.1 run --release --example renderer_stats   # idle, atlas, memory and churn counters
cargo +1.96.1 run --release --example text_stats       # glyph cache hit rate and text time with real fonts
```

`UPDATE_GOLDEN=1 cargo test --test renderer` in the runtime crate rewrites the goldens both renderers are compared with;
`UPDATE_GOLDEN=1 cargo test --test text` here rewrites `tests/golden/text_*.png` (look at them before committing).
