# OpenCode Infinite

OpenCode Infinite keeps an OpenCode chat working when the free-tier allowance runs out. Instead of showing a visible `continue`, it changes the exit IP, checks the new route on a disposable session, and resumes the same conversation.

**Latest release:** [v2.60.31](https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest) · **Desktop:** 2.2.32 · **License:** MIT

OpenCode Infinite is an independent project built around OpenCode. OpenCode, DeepAI and OmniRoute are separate projects with their own terms.

## Contents

- [Quick start](#quick-start)
- [Which file is for which system](#which-file-is-for-which-system)
- [Desktop](#desktop-recommended)
- [Terminal launcher](#terminal-launcher)
- [Connection modes](#connection-modes)
- [How a limit is recovered](#how-a-limit-is-recovered)
- [Providers](#providers)
- [Files and settings](#files-and-settings)
- [Verify downloads](#verify-downloads)
- [Security and privacy](#security-and-privacy)
- [Troubleshooting](#troubleshooting)
- [Build from source](#build-from-source)
- [Release notes](#release-notes)
- [Credits](#credits)
- [License](#license)

## Quick start

| I want… | Use… |
|---|---|
| A desktop app with buttons and settings | **OpenCode Infinite Desktop** for Windows, Linux or macOS |
| A single file that runs in a terminal | `OpenCode Infinite.bat` on Windows or `opencode-infinite.sh` on Linux |
| To continue a chat after a free-tier limit | Desktop with **Auto** enabled, or a launcher route with automatic resume |

Download from the [latest release](https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest), then verify the file with `SHA256SUMS` if you want to check the download.

## Which file is for which system

The release tag **v2.60.31** is the release line, and every desktop package in it reports **2.2.32** in **Settings › About**: Windows, Linux and macOS were rebuilt together from the same tree. The terminal launchers keep their own versions (launcher **2.60.28** on Windows, **linux-0.4.9** on Linux) because their code did not change, and they are published in the v2.60.31 package so every download link points at one release.

| System | File | What it is | Version |
|---|---|---|---|
| **Windows 10/11 x64** | [`OpenCode-Infinite-Desktop.exe`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite-desktop/2.60.31/OpenCode-Infinite-Desktop.exe) | Desktop app installer (recommended) | desktop **2.2.32** |
| **Windows 10/11 x64** | [`OpenCode Infinite.bat`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/OpenCode-Infinite.bat) | Terminal launcher, one file | launcher **2.60.28** |
| **Linux x64 (glibc)** | [`opencode-desktop-linux-x86_64.AppImage`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-linux-x86_64.AppImage) | Portable desktop app | desktop **2.2.32** |
| **Debian / Ubuntu x64** | [`opencode-desktop-linux-amd64.deb`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-linux-amd64.deb) | Desktop app package | desktop **2.2.32** |
| **Fedora / RHEL x64** | [`opencode-desktop-linux-x86_64.rpm`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-linux-x86_64.rpm) | Desktop app package | desktop **2.2.32** |
| **Linux x64** | [`opencode-infinite.sh`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-infinite.sh) | Terminal launcher | **linux-0.4.9** |
| **macOS 13+ Apple Silicon** | [`opencode-desktop-mac-arm64.app.tar`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-mac-arm64.app.tar) | Desktop app bundle | desktop **2.2.32** |
| **macOS 13+ Intel** | [`opencode-desktop-mac-x64.app.tar`](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-desktop-mac-x64.app.tar) | Desktop app bundle | desktop **2.2.32** |

There is no Windows ARM64, Linux ARM64 or macOS terminal launcher in this release. The macOS desktop bundles are ad-hoc signed, not notarized; the Windows installer is not Authenticode-signed. Every file in **v2.60.31** was built from the same commit, so all desktop packages carry the same fix.

GitLab serves the `.bat` download as `OpenCode-Infinite.bat`. `SHA256SUMS` lists it under both that name and `OpenCode Infinite.bat`, the name the launcher's self-update reads from the repository.

**Checksums:** [SHA256SUMS](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/SHA256SUMS) covers every file in this release, including `latest.yml`.

## Desktop (recommended)

Every desktop package contains the same app; only the installer format and the bundled native helpers differ. All of them report **2.2.32**.

### Windows

`OpenCode-Infinite-Desktop.exe` installs the desktop app. It does not need a terminal, the Cloudflare WARP app, WireGuard or administrator rights. The installer is not Authenticode-signed, so Windows SmartScreen may warn; verify the SHA-256 before choosing **More info › Run anyway**.

1. Install and open it.
2. Use the bottom bar: **Auto**, **None**, **Advanced**, **Status**, **Reset limit**, **Auto-rotate**, **Settings**.
3. On the first free-tier limit, Infinite changes the IP and continues the chat by itself.

### Linux

- **AppImage (any x64 glibc distribution):**

  ```bash
  chmod +x opencode-desktop-linux-x86_64.AppImage
  ./opencode-desktop-linux-x86_64.AppImage
  ```

- **Debian / Ubuntu:**

  ```bash
  sudo apt install ./opencode-desktop-linux-amd64.deb
  ```

- **Fedora / RHEL:**

  ```bash
  sudo dnf install ./opencode-desktop-linux-x86_64.rpm
  ```

The Linux desktop packages are x64 only. They use the system `warp-cli`, `tor` and `wg-quick` when those modes are selected. The built-in WARP tunnel needs no driver. If a system tool is missing, the app reports the missing prerequisite instead of pretending the route works.

### macOS

- **Apple Silicon:** `opencode-desktop-mac-arm64.app.tar`
- **Intel:** `opencode-desktop-mac-x64.app.tar`
- Extract with `tar -xf`, move `OpenCode.app` to **Applications**, then open it.
- macOS 13 or newer is required.

The app is ad-hoc signed, not notarized. On first launch, right-click **Open** or remove the quarantine flag:

```bash
xattr -dr com.apple.quarantine /Applications/OpenCode.app
```

### What the desktop includes

- **Auto:** uses the installed Cloudflare WARP client when it answers; otherwise it uses the WARP tunnel built into the app.
- **Network modes:** built-in WARP, Tor, HTTP proxy, SOCKS5, Route64, Mullvad and Windscribe. Only OpenCode uses the selected route; the browser and other apps stay direct. On Linux and macOS, Tor, Route64, Mullvad and Windscribe use their matching system tools.
- **Reset limit:** obtains a new IP without deleting the conversation.
- **Auto-rotate:** after a free limit, new IPs are tried on a temporary chat. The default is **15 attempts** (configurable from 15 to 50). The first IP that answers is used, then waiting chats resume.
- **Stop:** releases the network lock immediately if an attempt hangs.
- **No visible `continue`:** the resume is a hidden message; the temporary probe chat is deleted.
- **Red notice:** “free limit reached / changing IP” appears in the chat and in the bottom bar. The full IP and timings are shown only with **Settings › Basic › Full detail**.
- **Providers:** DeepAI and OmniRoute are normal OpenCode providers in **Settings › Providers**.
- **Updates:** the version appears in **Settings › About**; the in-app updater installs the next Infinite build from this repository.
- **Appearance:** themes, background image, text color and voice dictation.

## Terminal launcher

`OpenCode-Infinite.bat` runs the normal OpenCode on Windows with WARP, Tor, free proxies, SOCKS5, Route64, WireGuard/VPN Gate, IP search, automatic resume and a portable configuration. It is one file and needs no installation. `opencode-infinite.sh` is the equivalent Linux launcher. There is no macOS launcher; macOS users should use the desktop app.

Windows quick start:

```powershell
$d = [Environment]::GetFolderPath('Desktop')
iwr 'https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/OpenCode-Infinite.bat' -UseBasicParsing -OutFile "$d\OpenCode-Infinite.bat"
& "$d\OpenCode-Infinite.bat"
```

Linux quick start:

```bash
mkdir -p ~/.local/share/opencode-infinite
curl -fsSL 'https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/opencode-infinite.sh' \
  -o ~/.local/share/opencode-infinite/opencode-infinite.sh
bash ~/.local/share/opencode-infinite/opencode-infinite.sh
```

The launcher asks before installing anything. The desktop installer is self-contained for its default modes; optional system modes may require the matching external tool.

## Connection modes

| Mode | Desktop | Launcher | Notes |
|---|---|---|---|
| **WARP** | Auto / built-in | Yes | Cloudflare WARP in local proxy mode. A new registration gives a new exit IP. |
| **TOR** | Yes | Yes | On Windows, Tor is portable; a running Tor Browser is reused. On Linux/macOS, the system Tor is used. |
| **PROXY** | Yes | Yes | Free HTTP proxies or your own `host:port` list. Dead entries are skipped. |
| **SOCKS5** | Yes | Yes | Your SOCKS5 servers, exposed to OpenCode through a local HTTP bridge. |
| **ROUTE64** | Yes | Yes | Your WireGuard/route64 configuration, with a fixed exit. |
| **MULLVAD / WINDSCRIBE** | Yes | Yes | Rotates locations through the installed client. |
| **NONE** | Yes | Yes | Direct connection. |
| **VPN GATE** | — | Windows only | Public OpenVPN servers; needs an administrator window. |

Some modes depend on external system tools or an installed VPN client. Infinite reports a missing prerequisite instead of silently falling back to a route you did not choose.

## How a limit is recovered

1. OpenCode reports `provider.free-limit`.
2. Infinite takes the network lock and changes the exit.
3. It sends one short message on a temporary chat, through the running service, to prove the new IP can answer.
4. If the probe answers, the temporary chat is deleted and the waiting chats receive a hidden resume message.
5. If the IP is still limited, the next IP is tried, up to the configured attempts.
6. If an attempt fails or takes too long, **Stop** frees the lock without waiting for the timeout.

A limit that follows the account rather than the IP cannot be fixed by another IP. In that case, the app reports the failure instead of looping forever.

## Providers

DeepAI and OmniRoute are **not** a separate Infinite window. They live in the official provider screen, like any other OpenCode provider.

### DeepAI

**Settings › Providers › DeepAI › Add account › Login with DeepAI**

This opens the browser, receives the sign-in on `127.0.0.1`, and stores the account key for this computer. An API key can still be entered by hand.

DeepAI follows the same wire contract as DeepAI Code: the same `https://api.deepai.org/deepai_code` origin, the same lane headers, browser OAuth, check-in nonce, and the same model catalogue. OpenCode Infinite talks to the origin directly.

### OmniRoute

**Settings › Providers › OmniRoute › Add account**

Enter the server address (local or remote, for example `http://127.0.0.1:20128/v1`) and its API key. The model list is read from that server.

### Keys

Keys are **per user**, in the local `opencode.json`; they are never included in the installer or the repository.

## Files and settings

| What | Where |
|---|---|
| Desktop settings and network history | Electron `userData` folder (`infinite.json`) |
| Providers and API keys | OpenCode config directory (`opencode.json`) |
| OpenCode sessions | OpenCode's own data directory |
| Launcher settings | `%LOCALAPPDATA%\opencode-infinite\` (Windows) or `~/.config/opencode-infinite/` (Linux) |
| Infinite WARP registration | `warp-direct.json` in Infinite's state folder (Windows launcher: `%LOCALAPPDATA%\opencode-infinite\`) |
| Probe sessions | Created with the title `IP probe` and deleted after the check |

Do not share `opencode.json`, `auth.json` or the WARP registration file: they contain credentials.

## Verify downloads

Each release has its own `SHA256SUMS`. The [v2.60.31 file](https://gitlab.com/api/v4/projects/88367491/packages/generic/opencode-infinite/2.60.31/SHA256SUMS) covers every file of the release: both launchers, the Linux and macOS packages, the Windows installer and `latest.yml`.

Linux and macOS:

```bash
sha256sum -c SHA256SUMS
```

Windows PowerShell:

```powershell
Get-FileHash .\OpenCode-Infinite-Desktop.exe -Algorithm SHA256
```

Compare the result with the matching line in `SHA256SUMS`. The release uses **SHA-256**; the `sha512` value inside `latest.yml` is internal updater metadata, not the public checksum.

## Security and privacy

- The installer does **not** contain API keys. Keys are stored per user.
- State directories are created with restrictive permissions; Tor stays loopback-only.
- Support reports redact credentials and full IP addresses.
- Infinite does not delete chat history. The temporary probe chat is the only session it removes.
- Changing the exit IP changes which network OpenCode uses. It does not change your account, plan or provider terms.

Never share `opencode.json`, `auth.json`, WARP registration files or full status output that contains an IP address.

## Troubleshooting

### The limit notice stays red and the IP does not change

Open **Status › Fix connection**. It tests the available routes in order. If every route fails, the red notice says which one failed; it is not hidden behind a fake success.

### Auto-rotate runs but the chat hits the limit again

That IP was already spent. Infinite remembers used IPs and will not hand the same one back immediately. If the account itself is limited, another IP cannot help.

### WARP does not answer

The desktop uses its bundled tunnel if the Cloudflare app is missing or stopped. The app never downloads or installs WARP by itself. Open **Status** to see whether the selected engine is available.

### A provider does not appear

Use **Settings › Providers**. DeepAI needs a browser sign-in or an API key; OmniRoute needs its server address and key. The old **Status › Providers** tab no longer exists.

### The app shows a startup error from an older version

Update to desktop **2.2.31 or newer** and restart. The `ECONNREFUSED 127.0.0.1:40000` error was the Cloudflare WARP proxy port, not the OpenCode server. Deleting `service.json`, the database or your chats is not necessary. It is safe to close the error page after updating.

### The app opens a DeepAI page

That is the normal DeepAI OAuth flow: finish the sign-in and return to OpenCode. If you prefer a key, close the browser and use **Add account › API key**.

## Build from source

Requirements:

- [Bun](https://bun.sh) 1.4 or newer.
- Node.js 22 or newer for Linux and macOS packaging.
- On Windows, the Windows SDK/signing tools are optional and only needed for signed builds.

```bash
git clone https://gitlab.com/jekooo/opencode-infinite.git
cd opencode-infinite/opencode-app
bun install
cd packages/app && bun run build
cd ../desktop
OPENCODE_CHANNEL=prod bun run build
OPENCODE_CHANNEL=prod bun run pack
```

`OPENCODE_TARGET` selects the package:

| Target | Output |
|---|---|
| `windows-x64` | Windows installer |
| `linux-x64` | Linux AppImage, deb and rpm |
| `darwin-arm64` | macOS Apple Silicon app |
| `darwin-x64` | macOS Intel app |

Example:

```bash
OPENCODE_TARGET=linux-x64 OPENCODE_CHANNEL=prod bun run build
OPENCODE_TARGET=linux-x64 OPENCODE_CHANNEL=prod bun run pack
```

The unpacked Windows app is in `packages/desktop/dist/win-unpacked`. macOS builds need the matching `wireproxy` and CLI binaries; the release workflow downloads the pinned `wireproxy` build instead of committing it. macOS bundles are ad-hoc signed; notarization requires an Apple Developer account.

Tests:

```bash
cd packages/desktop
bun run typecheck
bun test src/main
```

Use an isolated test profile. Do not point the test suite at a live OpenCode profile.

## Release notes

### 2.60.31 / desktop 2.2.32 (Windows, Linux, macOS)

- Fixed `Timed out waiting for local server initialization` during startup: the renderer watchdog now honors `SIDECAR_TIMEOUT_MS` (300 s) when waiting for the local server instead of firing at 60 s, the 15 s IPC retry timer is no longer cleared by the startup phase timer, and `prepareMode` connects Tor and WARP in the background with wall-clock deadlines rather than blocking sidecar launch.
- Auto-resume now cleans trailing barren `"continue"` / auto-resume retry turns only when zero output tokens or content were produced after them, preventing stacked empty retries without reverting completed work.
- Windows, Linux and macOS are all rebuilt at **2.2.32**, so the release page no longer mixes desktop versions.
- Credit: the startup watchdog fix, the background Tor/WARP startup and the trailing-retry cleanup came from [!2](https://gitlab.com/jekooo/opencode-infinite/-/merge_requests/2) by **Richard-NDC**.

### 2.60.30 / desktop 2.2.31 (Windows)

- The startup error page can now restart the local server by itself: **Restart local server** asks the shell to bring the service up again and reloads the window.
- A failed reconnect now stops the `opencode-cli` processes an earlier run left behind and retries once before it reports the failure.
- Every asset link on this and the earlier release pages resolves again; the v2.60.28 Linux and macOS links now use the package API URLs that serve the files.

### 2.60.29 / desktop 2.2.30 (Windows)

- Fixed the composer **Compact session** button. It was disabled exactly when a compaction could run, so on a normal session the button looked inert and clicks did nothing; it now follows the same rule as `/compact`.
- Windows only: the installer is the only new file, and the in-app updater feed now serves `2.2.30` to existing `2.2.29` installs.
- Linux and macOS packages are unchanged and stay on 2.60.28.

### 2.60.28 / desktop 2.2.29

- Added a **Quick Compact** button next to the model selector. It runs the same action as `/compact` and stays disabled while there is no session, no history or no model selected, while a compaction is running, or while the IP is rotating.
- Fixed the Settings window: **Basic**, **Advanced** and **Personalization** now stay above the content instead of covering the first cards while scrolling. Switching tabs also returns to the top.
- Fixed `Server process exited with code 1` / `createRequire` on packaged builds. The bundled CLI now uses its runtime module URL instead of the build machine's `node_modules` path.
- Kept the 2.60.27 startup, provider and rotation fixes below.

### 2.60.27 / desktop 2.2.28

- Fixed the startup `Desktop IPC handler failed` / `ECONNREFUSED 127.0.0.1:40000` error: the optional CLI download no longer dies on a refused proxy, and the desktop no longer inherits the WARP/gate proxy for its own traffic.
- DeepAI and OmniRoute now live in the official **Settings › Providers** screen. DeepAI supports browser OAuth and API keys; OmniRoute supports a custom server URL and key.
- Removed the separate **Providers** button from the Status window.
- The bundled CLI is the default, so the DeepAI/OmniRoute integrations work on a fresh install. `OPENCODE_DESKTOP_CLI_AUTO=1` still opts into the vendor CLI.
- Provider settings errors are reported in the dialog instead of crashing the window.
- The startup splash has a 60-second watchdog and one IPC retry, so a lost connection answer cannot leave the logo on screen forever.
- The updater no longer auto-downgrades a newer local build to an older published release.
- **Rotation fixes:** the action lock now outlives the 4-minute action timeout; internal probes ignore ambient `HTTP_PROXY`/`HTTPS_PROXY`; a proxy must prove its exit IP before it is accepted; and a fresh WARP registration gets up to 25 seconds to answer DNS.
- **Platform fixes:** Linux uses the system `warp-cli`, `tor` and `wg-quick`; macOS gets the correct per-architecture `wireproxy`, node-pty and bundled CLI; Windows keeps the portable Tor and tunnel binaries.
- macOS builds are available as ad-hoc signed `opencode-desktop-mac-arm64.app.tar` and `opencode-desktop-mac-x64.app.tar`; they are not notarized.

### 2.60.26 / desktop 2.2.27

- Provider definitions are installed in the plural `providers` key at startup, so they appear on a new computer.
- Per-computer DeepAI attribution; no keys in the installer.

### 2.60.25 / desktop 2.2.26

- Added **Stop** and a bounded network lock.
- Bundled provider definitions and the first Providers UI.

## Credits

- **Richard-NDC** ([@Richard-NDC](https://gitlab.com/Richard-NDC)) — release **2.60.31**: the startup watchdog fix that removed the false "Timed out waiting for local server initialization", the background Tor/WARP startup, and the cleanup of trailing barren auto-resume retries (`!2`).

## License

MIT. OpenCode is a separate project; see its own license and terms. DeepAI and OmniRoute are third-party services with their own terms.
