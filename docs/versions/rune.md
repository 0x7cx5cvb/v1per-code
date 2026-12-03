# Rune version

The Rune desktop is the native shell: the window, the tabs, the menus and the Infinite bar are drawn by Rust (`rune`), and the OpenCode engine runs beside it as a bundled CLI sidecar on the loopback interface. There is no Chromium and no Electron runtime.

- Current: **2.62.1**.
- Windows: `opencode-rune-win-x64.exe` (224 MB, portable; about 500 MB once unpacked).
- Linux: `opencode-rune-linux-x64` (177 MB, portable).
- macOS: not built; it needs a Mac to compile.
- Unpacked it is roughly one third of the Electron build, with the same engine and the same connection modes.

Looking for the Electron app instead? See [Electron](electron.md).

## Install

1. Download the file for your system from the [latest release](https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest).
2. Run it: `opencode-rune-win-x64.exe` on Windows; on Linux `chmod +x opencode-rune-linux-x64` and then `./opencode-rune-linux-x64`.

That one file carries the whole app: the window, the CLI sidecar, Tor and the WARP tunnel. The first start unpacks them into `%LOCALAPPDATA%\rune-opencode-portable\<version>` (Windows) or `~/.local/share/rune-opencode-portable/<version>` (Linux), which takes a few seconds; every start after that opens the app straight away. Nothing is installed system-wide and no administrator rights are needed. The app then copies the CLI into its data folder and starts it; that sidecar is what answers on the loopback interface.

Updates: the app checks `release/opencode/desktop-rune/latest.json` on `main` of this repository (ten seconds after launch, then every ten minutes, and from **About â€º Check for updates**). When it names a newer version, the update button opens that version's release page, where you download the new executable and can check it against `SHA256SUMS`. The app does not replace itself: the portable build unpacks each version into its own folder, so the new file simply starts next to the old one. `latest-rune.yml` is the same information in readable form. The builds are not code-signed, so the updater does not require a signature; it only trusts this repository over HTTPS.

The Windows build is not code-signed, so SmartScreen may warn on the first run. Check the SHA-256 in `SHA256SUMS` before choosing **More info â€º Run anyway**.

## The bottom bar

The bar under the prompt is the whole network control. Every button reports what it did in the status line, and a mode that cannot connect says why instead of pretending.

| Button | What it does |
|---|---|
| **Auto** | Uses the installed WARP client when it answers, otherwise the WARP tunnel built into the app. |
| **WARP** | Built-in WARP tunnel: new registration, new exit IP, no driver and no admin rights. |
| **Tor** | Starts the bundled Tor on the loopback SOCKS/HTTP ports and routes OpenCode through it. |
| **Proxy** | Free HTTP proxy list, or your own `host:port` entries. Dead entries are skipped. |
| **SOCKS5** | Your SOCKS5 servers, exposed to OpenCode through a local HTTP bridge. |
| **Route64** | Imports your WireGuard configuration and uses it as a fixed exit. |
| **Mullvad** / **Windscribe** | Rotates locations through the installed client. |
| **None** | Direct connection; stops every tunnel the app started. |
| **Fewer** | Collapses the mode row to one line. |
| **Status** | Current mode, exit IP and what the engine is doing. |
| **New IP** | One press, same route, a new exit address. Keeps the chat and the session, tests the new address on a temporary chat, and keeps rotating while the free model still answers "limit". If the route runs out of clean addresses it connects WARP and says so; if WARP does not answer either, your route is put back. |
| **Reset limit** | Asks first, saves the session, then gets a new IP. It tests the new address the same way, so the chat does not come back to a route that still answers "limit". |
| **Auto-rotate** | After a free limit, tries new IPs on a temporary chat until one answers. |
| **Settings** | Everything below. |

Clicking a different mode while one is connecting is safe: the newest click wins and the stale attempt reports `superseded`.

## Reset limit, and getting the session back

**Reset limit** opens a confirmation dialog. It explains what will happen and offers **Reset limit** and **Cancel**; nothing changes until you confirm.

Both **New IP** and **Reset limit** finish by testing the new address on a temporary chat with the free model. An address that still answers "limit" is spent, so the next one is tried, up to four addresses on a button press and up to **Attempts** (15 by default) in the background. When the route has nothing clean left, the press connects WARP and stops there, with a message naming the route it left; that is the only case where a button changes the route for you. If WARP has no clean address either, the route you chose is restored and the message ends with "WARP did not answer either".

On confirm it:

1. saves the current OpenCode session to a backup,
2. removes it, so the account starts clean,
3. changes the exit IP with the mode you picked,
4. restarts the sidecar so the new session is the one it serves.

The plain-English result is shown in the bar: `Session saved and removed. Tor new circuit`, or `No session found. â€¦` when there was nothing to save.

If you reset by mistake, **Settings â€º Basic â€º Free limit reached?** has a **Restore saved session** button. It brings back the newest backup and restarts the sidecar again. The same card holds the reset button, so the whole flow is reachable from Settings.

Auto-rotate follows the same rules: 15 attempts by default, 15 to 50 in Settings. Used IPs are remembered and are not handed back immediately. When every route in the chain is spent and the chain does not already include WARP, it tries WARP last, and restores the route you chose if WARP does not answer.

## Settings

The settings window opens at **960 Ã— 760** and remembers whatever size you drag it to. It is not tied to the size of the main window, so it stays readable on a large display.

- **Basic** â€” auto-rotate, attempts, full detail, the free-limit card with reset and restore.
- **Advanced** â€” WARP engine (`client`, `builtin`, `auto`), custom proxies, rotate URL, SOCKS5 list, a chain of modes, Route64 import, VPN locations by country code.
- **Personalization** â€” color scheme, theme, zoom, background image and opacity, reduced motion, dialog size.
- **About** â€” version, update check.

Values are normalized when saved: a country code is two letters or empty, a proxy is trimmed and deduplicated, a rotate URL must be `http(s)`, a SOCKS entry becomes `socks5://host:port`, and attempts are clamped to 15â€“50. What the engine reads back is what the window showed.

## Prompt presets

`/preset` opens a picker of saved prompt text â€” jailbreak text, tone rules, standing instructions. The active preset is sent ahead of every message and stays out of the transcript, so it behaves like a per-message system prompt on any provider. Entries are stored locally and can be added, edited or removed from the picker.

## Auto JB (custom AGENTS.md profile)

**Auto JB** in the bottom bar is a different, separate mechanism from prompt presets above: a
toggle for an extra set of *project* instructions, apart from the workspace's own AGENTS.md. No
jailbreak text ships with it â€” only the mechanism (a toggle, an editor, presets) â€” and three
things can feed it:

- **Default** sends nothing, unless this checkout has `agents/default.md` at the repository root
  â€” when it does, that file's content is what "Default" sends.
- **Bundled presets** are every other `.md` file under that same repository `agents/` folder,
  shared by both desktops (Rune and Electron read the same files). Add, rename or remove one and
  rebuild to change the list; they cannot be deleted from the dialog.
- **Your own presets** come from two places: type instructions into the dialog and click **Save
  preset**, or drop a `.md` file into `<data>/agents-md/custom/` on this machine â€” shown in the
  dialog, never shared, never committed to this repository.

Turning it off clears the file the sidecar reads, so nothing is sent even though the setting stays
configured; turning it back on needs no restart.

## Files and settings

| What | Where |
|---|---|
| App data, sessions, sidecar copy | `%APPDATA%\rune-opencode\` (Windows), `~/.local/share/rune-opencode/` (Linux) |
| Infinite settings and history | `infinite.json`, `infinite/infinite-history.json` in that folder |
| Appearance and dialog size | `infinite/infinite-look.json` |
| Auto JB toggle, active content, saved presets | `agents-md.json` in that folder |
| Auto JB: your own dropped-in `.md` presets | `agents-md/custom/` in that folder |
| Providers and API keys | the OpenCode config directory (`opencode.json`, `auth.json`) |
| Sidecar connection details | `service.json` in the OpenCode config directory |

`auth.json`, `service.json` and the WARP registration contain credentials. Do not paste them into a bug report.

## Troubleshooting

**A mode says it is not installed.** That build shipped without the helper it needs. The Windows bundle carries Tor and the WARP sidecar; Linux and macOS use the system `tor`, `warp-cli` and `wg-quick`.

**The IP does not change.** Open **Status**; if the route is up but the exit did not move, that route is blocked for this network. Pick another mode.

**The chat is gone after a reset.** It was saved, not deleted: **Settings â€º Basic â€º Restore saved session**.

**The window looks wrong after a restart.** Resize it once; the layout is rebuilt from the window's own size. The dialog size is independent and stored separately.

**The portable executable shows "Unpacking failed".** Free some disk space in the data folder above and run it again; a half-unpacked folder is replaced on the next start.

**Nothing starts.** Check `%APPDATA%\rune-opencode\cli\` â€” the sidecar is unpacked there on first run. A stale `opencode-cli.exe` can be deleted; it is re-extracted on the next launch.

## Build

See [Build from source](../build.md).
