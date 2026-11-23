# OpenCode Infinite

OpenCode Infinite keeps an OpenCode chat working after the free-tier limit: it changes the exit IP, checks the new IP on a throwaway session, and resumes the same chat without showing a visible `continue`.

There are two ways to use it:

- **OpenCode Infinite Desktop** (Windows): the full OpenCode desktop app with the Infinite controls built in. Recommended for most people.
- **Launcher** (`OpenCode Infinite.bat` on Windows, `opencode-infinite.sh` on Linux): the terminal version, with the same rotation core and extra networking options.

**Download:** [latest release](https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest) · verify files with the **SHA-256** checksums in `SHA256SUMS`.

Published release: **desktop 2.2.28**, launcher **2.60.27**, Linux script **linux-0.4.9**. macOS builds are published as signed ad-hoc `.app.tar` files.

---

## Desktop (recommended)

`OpenCode-Infinite-Desktop.exe` installs the desktop app. It does not need a terminal, the Cloudflare WARP app, WireGuard or administrator rights.

1. Install and open it.
2. Use the bottom bar: **Auto**, **None**, **Advanced** (more routes), **Status**, **Reset limit**, **Auto-rotate**, **Settings**.
3. On the first limit, Infinite changes the IP and continues the chat by itself.

### What it includes

- **Auto** uses the installed Cloudflare WARP client when it answers, otherwise the WARP tunnel built into the app.
- **Built-in WARP, Tor, HTTP proxy, SOCKS5, Route64, Mullvad and Windscribe.** Only OpenCode uses the chosen route; the browser and other apps stay direct.
- **Reset limit:** new IP without deleting the conversation.
- **Auto-rotate:** after a free limit, new IPs are tried on a temporary chat. The default is **15 attempts** (configurable from 15 to 50); the first IP that answers is used, then the waiting chats resume.
- **Stop:** releases the network lock immediately if an attempt hangs.
- **No visible `continue`:** the resume is a hidden message; the temporary probe chat is deleted.
- **Red notice:** "free limit reached / changing IP" appears in the chat and in the bottom bar. The full IP and timings are shown only with **Settings › Basic › Full detail**.
- **Providers:** DeepAI and OmniRoute are normal OpenCode providers, in **Settings › Providers**. See below.
- **Appearance:** themes, background image, text color, voice dictation and automatic updates.

### DeepAI and OmniRoute

These are **not** a separate Infinite window. They live in the official provider screen, like any other provider.

- **DeepAI:** **Settings › Providers › DeepAI › Add account › Login with DeepAI**. It opens the browser, receives the sign-in on `127.0.0.1`, and stores the account key for this computer. An API key can still be entered by hand.
- **OmniRoute:** **Settings › Providers › OmniRoute › Add account**. Enter the server address (local or remote, for example `http://127.0.0.1:20128/v1`) and its API key. The model list is read from that server.
- Keys are **per user**, in the local `opencode.json`; they are never included in the installer or the repository.

DeepAI follows the same wire contract as DeepAI Code: the same `https://api.deepai.org/deepai_code` origin, the same lane headers, browser OAuth, check-in nonce, and the same model catalogue. The app talks to the origin directly; DeepAI Code normally uses its own local gateway.

### Versions and update

The desktop reports its version in **Settings › About**. The update button installs the next Infinite build from this repository, so the bar and providers stay installed.

If an update says **"Desktop IPC handler failed"** or shows `ECONNREFUSED 127.0.0.1:40000`, it is the old startup bug. Update to desktop **2.2.28 or newer** as soon as it is published. In 2.2.28:

- the desktop no longer sends its own update/CLI traffic through WARP's local proxy;
- a failed optional CLI download is a recoverable warning, not a fatal error;
- the bundled CLI starts the app when the vendor feed is unreachable.

`ECONNREFUSED ... :40000` was the Cloudflare WARP proxy port, not the OpenCode server. It is safe to close the error page after updating.

---

## Launcher (terminal)

`OpenCode Infinite.bat` runs the normal OpenCode with WARP, Tor, free proxies, SOCKS5, Route64, WireGuard/VPN Gate, IP search, automatic resume and a portable configuration. It is one file and needs no installation.

Windows quick start:

```powershell
$d=[Environment]::GetFolderPath('Desktop')
iwr https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest/downloads/OpenCode-Infinite.bat -UseBasicParsing -OutFile "$d\OpenCode Infinite.bat"
& "$d\OpenCode Infinite.bat"
```

Linux:

```bash
mkdir -p ~/.local/share/opencode-infinite
curl -fsSL https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest/downloads/opencode-infinite.sh \
  -o ~/.local/share/opencode-infinite/opencode-infinite.sh
bash ~/.local/share/opencode-infinite/opencode-infinite.sh
```

The launcher asks before installing anything. The desktop app does not need these extra dependencies.

### Launcher modes

| Mode | What it does |
|---|---|
| **WARP** | Cloudflare WARP in local proxy mode. A new registration gives a new exit IP. |
| **TOR** | Tor with a local HTTP bridge. On Windows, Tor is portable; a running Tor Browser is reused. |
| **PROXY** | Free HTTP proxies, or your own list (`host:port`). Dead entries are skipped. |
| **SOCKS5** | Your SOCKS5 servers, exposed to OpenCode through a local HTTP bridge. |
| **ROUTE64** | Your WireGuard/route64 configuration, with a fixed exit. |
| **MULLVAD / WINDSCRIBE** | Rotate locations through the installed client. |
| **NONE** | Direct connection. |
| **VPN GATE** | Windows only. Public OpenVPN servers; needs an administrator window. |

The launcher's automatic resume removes the client-side `free-limit` lock and resumes the affected chats. It never deletes chat history, and it never replaces the real `opencode` command.

---

## How a limit is recovered

1. OpenCode reports `provider.free-limit`.
2. Infinite takes the network lock and changes the exit.
3. It sends one short message on a temporary chat, through the running service, to prove the new IP can answer.
4. If the probe answers, the temporary chat is deleted and the waiting chats receive a hidden resume message.
5. If the IP is still limited, the next IP is tried, up to the configured attempts.
6. If the attempt fails or takes too long, **Stop** frees the lock without waiting for the timeout.

A limit that follows the account (not the IP) cannot be fixed by another IP. In that case the app reports the failure instead of looping forever.

---

## Files and settings

| What | Where |
|---|---|
| Desktop settings and network history | Electron `userData` folder (`infinite.json`) |
| Providers and API keys | `~/.config/opencode/opencode.json` |
| OpenCode sessions | `~/.local/share/opencode/` |
| Launcher settings | `%LOCALAPPDATA%\opencode-infinite\` (Windows) or `~/.config/opencode-infinite/` (Linux) |
| Infinite WARP registration | `%LOCALAPPDATA%\opencode-infinite\warp-direct.json` |
| Probe sessions | Created with the title `IP probe` and deleted after the check |

Never share `opencode.json`, `auth.json` or the WARP registration file: they contain keys.

---

## Troubleshooting

**The limit notice stays red and the IP does not change.**
Open **Status › Fix connection**. It tests the available routes in order. If every route fails, the red notice says which one failed; it is not hidden behind a fake success.

**Auto-rotate runs but the chat hits the limit again.**
That IP was already spent. Infinite remembers used IPs and will not hand the same one back immediately. If the account itself is limited, another IP cannot help.

**WARP does not answer.**
The desktop uses its bundled tunnel if the Cloudflare app is missing or stopped. The app never downloads or installs WARP by itself. Open **Status** to see whether the selected engine is available.

**A provider does not appear.**
Use **Settings › Providers**. DeepAI needs a browser sign-in or an API key; OmniRoute needs its server address and key. The old **Status › Providers** tab no longer exists.

**The app shows a startup error from an older version.**
Update to 2.2.28 or newer and restart. The 40000 error was fixed at the source; deleting `service.json`, the database or your chats is not necessary.

**The app starts but the browser opened a DeepAI page.**
That is the normal DeepAI OAuth flow: finish the sign-in and return to OpenCode. If you prefer a key, close the browser and use **Add account › API key**.

---

## Build from source

Requirements: [Bun](https://bun.sh), Node.js and, for the Windows installer, the Windows SDK/signing tools.

```bash
git clone https://gitlab.com/jekooo/opencode-infinite.git
cd opencode-infinite/opencode-app
bun install
cd packages/app && bun run build
cd ../desktop && OPENCODE_CHANNEL=prod bun run build
OPENCODE_CHANNEL=prod bun run pack
```

The unpacked app is in `packages/desktop/dist/win-unpacked`. Release checksums are published as **SHA-256** in `SHA256SUMS`.

Tests:

```bash
cd packages/desktop
bun test src/main
bun run typecheck
```

---

## Recent changes

### 2.60.27 / desktop 2.2.28

- Fixed startup `Desktop IPC handler failed` / `ECONNREFUSED 127.0.0.1:40000`: the optional CLI download no longer dies on a refused proxy, and the desktop no longer inherits the WARP/gate proxy for its own traffic.
- DeepAI and OmniRoute now live in the official **Settings › Providers** screen. DeepAI supports browser OAuth and API keys; OmniRoute supports a custom server URL and key.
- Removed the separate **Providers** button from the Status window.
- The bundled CLI is the default, so the DeepAI/OmniRoute integrations work on a fresh install. `OPENCODE_DESKTOP_CLI_AUTO=1` still opts into the vendor CLI.
- Provider settings errors are reported in the dialog instead of crashing the window.
- The startup splash has a 60-second watchdog and one IPC retry, so a lost connection answer cannot leave the logo on screen forever.
- The updater no longer auto-downgrades a newer local build to an older published release.
- **Rotation fixes:** the action lock now outlives the 4-minute action timeout; internal probes ignore ambient `HTTP_PROXY`/`HTTPS_PROXY`; a proxy must prove its exit IP before it is accepted; and a fresh WARP registration gets up to 25 seconds to answer DNS.
- **Platform fixes:** Linux uses the system `warp-cli`, `tor` and `wg-quick`; macOS gets the correct per-architecture `wireproxy`, node-pty and bundled CLI; Windows keeps the portable Tor and tunnel binaries.
- macOS builds are available as ad-hoc signed `OpenCode-mac-arm64.app.tar` and `OpenCode-mac-x64.app.tar`; the macOS workflow also produces a `.zip` when run on a Mac. They are not notarized.

### 2.60.26 / desktop 2.2.27

- Provider definitions are installed in the plural `providers` key at startup, so they appear on a new computer.
- Per-computer DeepAI attribution; no keys in the installer.

### 2.60.25 / desktop 2.2.26

- Added **Stop** and a bounded network lock.
- Bundled provider definitions and the first Providers UI.

---

## License

MIT. OpenCode is a separate project; see its own license and terms. DeepAI and OmniRoute are third-party services with their own terms.
