# OpenCode Infinite

OpenCode Infinite keeps an OpenCode chat working when the free-tier allowance runs out. Instead of showing a visible `continue`, it changes the exit IP, checks the new route on a disposable session, and resumes the same conversation.

There are **two desktop versions**. They share the same engine and the same recovery behaviour; they differ in how the window is built.

| | **Rune** (native) | **Electron** (classic) |
|---|---|---|
| Shell | Rust, drawn by `rune` | Chromium + Electron |
| Install | unzip, one executable | installer for each platform |
| Current | **2.61.0** | **2.2.32** (release v2.60.31) |
| Package | `opencode-rune-win-x64.zip` (181 MB) | `OpenCode-Infinite-Desktop.exe` (299 MB) |
| Unpacked | about 500 MB | about 1.6 GB |
| Terminal launchers | not shipped with it | `OpenCode Infinite.bat`, `opencode-infinite.sh` |
| Guide | [docs/versions/rune.md](docs/versions/rune.md) | [docs/versions/electron.md](docs/versions/electron.md) |

Both versions talk to the same CLI sidecar and use the same connection modes, so a fix in the engine lands in both.

## Quick start

| I want… | Use… |
|---|---|---|
| The small, fast desktop app | **Rune**, download the zip from the [latest release](https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest), unzip it, run `opencode-desktop.exe` |
| The Electron app with its own installer | **Electron desktop**, run `OpenCode-Infinite-Desktop.exe` |
| A single file that runs in a terminal | `OpenCode Infinite.bat` on Windows or `opencode-infinite.sh` on Linux |
| To continue a chat after a free-tier limit | either desktop with **Auto** enabled |

Verify a download against `SHA256SUMS` before running it.

## Documentation

- [Repo map](docs/repo-map.md) — every top-level path, and which version it belongs to.
- [Rune version](docs/versions/rune.md) — install, the bottom bar, settings, troubleshooting.
- [Electron version](docs/versions/electron.md) — the installer, the terminal launchers, platforms.
- [Build from source](docs/build.md) — both versions, from one checkout.
- [Releases and update feeds](docs/releases.md) — why some files live at the repository root.

## Contents of the release

| System | File | Version |
|---|---|---|
| Windows 10/11 x64 | [`opencode-rune-win-x64.zip`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.61.0/opencode-rune-win-x64.zip) | Rune **2.61.0** |
| Linux x64 | [`opencode-rune-linux-x64.tar.gz`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.61.0/opencode-rune-linux-x64.tar.gz) | Rune **2.61.0** |
| Windows 10/11 x64 | [`OpenCode-Infinite-Desktop.exe`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite-desktop/2.60.31/OpenCode-Infinite-Desktop.exe) | Electron **2.2.32** |
| Windows 10/11 x64 | [`OpenCode Infinite.bat`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/OpenCode-Infinite.bat) | launcher **2.60.28** |
| Linux x64 | [`opencode-infinite.sh`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-infinite.sh) | launcher **linux-0.4.9** |
| Debian / Ubuntu x64 | [`opencode-desktop-linux-amd64.deb`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-linux-amd64.deb) | Electron **2.2.32** |
| Fedora / RHEL x64 | [`opencode-desktop-linux-x86_64.rpm`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-linux-x86_64.rpm) | Electron **2.2.32** |
| Linux x64 (portable) | [`opencode-desktop-linux-x86_64.AppImage`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-linux-x86_64.AppImage) | Electron **2.2.32** |
| macOS 13+ Apple Silicon | [`opencode-desktop-mac-arm64.app.tar`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-mac-arm64.app.tar) | Electron **2.2.32** |
| macOS 13+ Intel | [`opencode-desktop-mac-x64.app.tar`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-mac-x64.app.tar) | Electron **2.2.32** |

The Rune build is Windows and Linux x64 only. The Electron desktop and the terminal launchers cover Windows, Linux and macOS as listed above. Neither desktop installer is code-signed: verify the SHA-256 before running it.

## Security and privacy

Nothing is collected and nothing is phoned home. The app talks to the model providers you configure and, when a limit is hit, to the tunnel you picked. Credentials stay on disk in the OpenCode profile (`auth.json`, `service.json`) and are never sent anywhere else.

## Credits

OpenCode Infinite is an independent project built around [OpenCode](https://github.com/anomalyco/opencode). OpenCode, DeepAI and OmniRoute are separate projects with their own terms. The native shell is built on `rune`.

## License

MIT. See [LICENSE](LICENSE).
