# Build from source

Both desktop versions live in `opencode-app` and share the engine (`crates/infinite-core`) and the web UI (`packages/app`). Requirements:

- [Bun](https://bun.sh) 1.4 or newer.
- Rust stable with the MSVC target on Windows (or the system toolchain on Linux and macOS).
- Node.js 22 or newer for Linux and macOS packaging.
- The Windows SDK is optional and only needed for signed builds.

```bash
git clone https://gitlab.com/jekooo/opencode-infinite.git
cd opencode-infinite/opencode-app
bun install
```

## Web UI (both versions)

```bash
cd packages/app && bun run build
```

The CLI embeds `packages/app/dist`, so a UI change needs this build before either desktop picks it up.

## Rune desktop

```bash
OPENCODE_CHANNEL=latest OPENCODE_VERSION=2.61.0 \
  bun script/build-rune.ts --profile release-thin --out dist/rune
```

That builds the native shell, builds and stages the CLI sidecar, stages the Tor and WARP helpers, and leaves a runnable bundle in `dist/rune`. `--fast` forces a local build (`local` / `0.0.1`), which is what you want while iterating, as long as you are not testing the updater.

The staging step skips a CLI that is already in place. To make sure a rebuild carries a fresh sidecar, delete the staged copy first:

```powershell
Remove-Item opencode-app\dist\windows-x64\opencode-cli.exe, opencode-app\dist\windows-x64\opencode-cli.exe.version -ErrorAction SilentlyContinue
```

## Electron desktop

```bash
cd packages/desktop
OPENCODE_CHANNEL=prod bun run build
OPENCODE_CHANNEL=prod bun run pack
```

`OPENCODE_TARGET` selects the package:

| Target | Output |
|---|---|
| `windows-x64` | Windows installer |
| `linux-x64` | AppImage, deb and rpm |
| `darwin-arm64` | macOS Apple Silicon app |
| `darwin-x64` | macOS Intel app |

```bash
OPENCODE_TARGET=linux-x64 OPENCODE_CHANNEL=prod bun run build
OPENCODE_TARGET=linux-x64 OPENCODE_CHANNEL=prod bun run pack
```

The unpacked Windows app lands in `packages/desktop/dist/win-unpacked`. macOS bundles are ad-hoc signed; notarization needs an Apple Developer account.

## Tests

```bash
cd packages/app
bun run test:unit          # 2609 unit tests, the supported command for this package
```

```bash
cd opencode-app
bun run typecheck          # turbo runs the per-package typechecks
cargo test -p opencode-feature-infinite
```

`bun test` on its own is not the right entry point for `packages/app`: the package's runner sets up the DOM and module aliases the suite expects. Use `bun run test:unit`.

## Engine probes

The recovery engine has runnable probes that use the real tunnels:

```bash
cd opencode-app
cargo run -p infinite-core --example switches   # mode switching timings and ports
cargo run -p infinite-core --example reset      # reset limit: save, remove, rotate, restore
cargo run -p infinite-core --example settings   # settings round-trip audit
```

`settings` is the useful one after touching the settings screen: it writes every field, reads it back, and checks the normalized values the engine will really use. It ends by returning the profile to `NONE`, so it leaves the machine direct.
