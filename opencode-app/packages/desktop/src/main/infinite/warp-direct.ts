// WARP without the Cloudflare client. The desktop app only speaks to a local HTTP proxy, so all that is needed is a
// WireGuard tunnel to Cloudflare's edge that exposes one. Registration goes to the same endpoint the official client
// uses, and the tunnel is wireproxy — a static Go binary shipped with the app — so nothing has to be installed.
import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { connect as tcp } from "node:net"
import { generateKeyPairSync } from "node:crypto"
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { app } from "electron"

export interface Profile {
  readonly privateKey: string
  readonly address: string
  // The registration also hands out an IPv6 address. Without it the tunnel exits on a shared IPv4 that Cloudflare
  // keeps handing back to new registrations; with it each registration gets its own IPv6 exit.
  readonly address6?: string
  readonly peerKey: string
  readonly endpoint: string
}

interface Stored {
  readonly profile: Profile
  readonly registeredAt: string
}

const dir = () =>
  path.join(
    process.env.LOCALAPPDATA ??
      process.env.XDG_STATE_HOME ??
      path.join(os.homedir(), process.platform === "win32" ? path.join("AppData", "Local") : path.join(".local", "state")),
    "opencode-infinite",
  )
const stateFile = () => path.join(dir(), "warp-direct.json")
const confFile = () => path.join(dir(), "warp-direct.conf")
const logFile = () => path.join(dir(), "warp-direct.log")

/** The bundled tunnel binary: next to the asar in a packaged build, in `resources/` while developing. */
export function tunnelPath() {
  // Each platform gets its own static binary. The architecture is in the name so an x64 install never runs
  // an arm64 tunnel (or the other way around), and a system `wireproxy` is the last-resort development fallback.
  const names =
    process.platform === "win32"
      ? ["wireproxy.exe"]
      : process.platform === "linux"
        ? [`wireproxy-linux-${process.arch}`, "wireproxy"]
        : [`wireproxy-darwin-${process.arch}`, "wireproxy"]
  for (const name of names) {
    const packaged = path.join(process.resourcesPath ?? "", "bin", name)
    if (existsSync(packaged)) return packaged
    const development = path.join(app.getAppPath(), "resources", "bin", name)
    if (existsSync(development)) return development
  }
  return path.join(app.getAppPath(), "resources", "bin", names[0]!)
}

export const available = () => existsSync(tunnelPath())

export const portOf = (value: number) => value

let running: ChildProcess | undefined
let current: Profile | undefined

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Cloudflare's own registration endpoint. `tos` has to be an ISO timestamp; a number is refused as invalid. */
export async function register(): Promise<Profile> {
  const { publicKey, privateKey } = generateKeyPairSync("x25519")
  const key = (publicKey.export({ type: "spki", format: "der" }) as Buffer).subarray(-32).toString("base64")
  const own = (privateKey.export({ type: "pkcs8", format: "der" }) as Buffer).subarray(-32).toString("base64")

  const response = await fetch("https://api.cloudflareclient.com/v0a2158/reg", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "CF-Client-Version": "a-6.10-2158",
      "User-Agent": "okhttp/3.12.1",
      Accept: "application/json",
    },
    body: JSON.stringify({
      key,
      install_id: "",
      fcm_token: "",
      tos: new Date().toISOString(),
      model: "PC",
      serial_number: "",
      locale: "en_US",
      // Cloudflare's client sends the platform it runs on. Claiming Windows from Linux still works today, but the
      // account metadata then lies and future edge checks may reject it.
      type: process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : "Linux",
      warp_enabled: true,
    }),
    signal: AbortSignal.timeout(30_000),
  })

  const body = (await response.json().catch(() => undefined)) as
    | {
        config?: { interface?: { addresses?: { v4?: string; v6?: string } }; peers?: { public_key?: string; endpoint?: { host?: string } }[] }
      }
    | undefined

  const addresses = body?.config?.interface?.addresses
  const address = addresses?.v4
  const address6 = addresses?.v6
  const peer = body?.config?.peers?.[0]
  const peerKey = peer?.public_key
  const endpoint = peer?.endpoint?.host

  if (!response.ok || !address || !peerKey || !endpoint)
    throw new Error(`Cloudflare refused the WARP registration (HTTP ${response.status}).`)

  return { privateKey: own, address, address6, peerKey, endpoint }
}

/**
 * wireproxy reads a WireGuard profile and opens the proxy the app talks to. The [HTTP] section is what makes it usable
 * without a driver: an HTTP proxy on loopback, the same shape the official client exposes in proxy mode.
 */
export function config(profile: Profile, port: number) {
  const address = profile.address6 ? `${profile.address}/32, ${profile.address6}/128` : `${profile.address}/32`
  return `# Generated by OpenCode Infinite. Delete this file to force a new registration.
[Interface]
Address = ${address}
PrivateKey = ${profile.privateKey}
DNS = 1.1.1.1

[Peer]
PublicKey = ${profile.peerKey}
Endpoint = ${profile.endpoint}
AllowedIPs = 0.0.0.0/0, ::/0

[HTTP]
BindAddress = 127.0.0.1:${port}
`
}

function readProfile(): Profile | undefined {
  try {
    const stored = JSON.parse(readFileSync(stateFile(), "utf8")) as Stored
    const profile = stored.profile
    return profile?.privateKey && profile.address && profile.peerKey && profile.endpoint ? profile : undefined
  } catch {
    return undefined
  }
}

function writeProfile(profile: Profile) {
  mkdirSync(dir(), { recursive: true })
  writeFileSync(stateFile(), JSON.stringify({ profile, registeredAt: new Date().toISOString() } satisfies Stored, null, 2))
}

export function forget() {
  rmSync(stateFile(), { force: true })
  current = undefined
}

export const profile = () => current ?? readProfile()

/** The last lines wireproxy wrote, so a failure says why instead of only that it failed. */
function tail(lines = 4) {
  try {
    return readFileSync(logFile(), "utf8").trim().split(String.fromCharCode(10)).slice(-lines).join(" / ")
  } catch {
    return ""
  }
}

export async function stop() {
  const child = running
  running = undefined
  if (!child || child.exitCode !== null) return
  child.kill()
  for (let i = 0; i < 20 && child.exitCode === null; i++) await sleep(50)
  if (child.exitCode === null) child.kill("SIGKILL")
}

/** A tunnel left by a previous app process still owns the port; stop() only knows this process's child. */
async function killLingering(port: number) {
  try {
    if (process.platform === "win32") {
      const output = execFileSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8", windowsHide: true })
      for (const line of output.split(/\r?\n/)) {
        if (!line.includes(`127.0.0.1:${port}`) || !/\bLISTENING\b/.test(line)) continue
        const pid = line.trim().split(/\s+/).at(-1)
        if (pid && pid !== "0") execFileSync("taskkill", ["/PID", pid, "/F", "/T"], { stdio: "ignore", windowsHide: true })
      }
    } else {
      // `lsof -t` is available on macOS and on most Linux desktops; `ss` is the busybox-friendly fallback.
      // Only a process whose command line names wireproxy is killed, never whatever else owns the port.
      let pids: string[] = []
      try {
        pids = execFileSync("lsof", ["-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { encoding: "utf8" })
          .split(/\s+/)
          .filter(Boolean)
      } catch {
        try {
          const output = execFileSync("ss", ["-ltnp", `sport = :${port}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
          pids = [...output.matchAll(/pid=(\d+)/g)].map((match) => match[1]!)
        } catch {
          pids = []
        }
      }
      for (const pid of pids) {
        if (!/^\d+$/.test(pid) || Number(pid) === process.pid) continue
        const command = execFileSync("ps", ["-p", pid, "-o", "command="], { encoding: "utf8" })
        if (!/wireproxy/i.test(command)) continue
        execFileSync("kill", ["-9", pid], { stdio: "ignore" })
      }
    }
  } catch {
    // The next bind reports a port still in use more clearly than a failed cleanup would.
  }
  await sleep(100)
}

/** Starts the tunnel on `port`, reusing the registration already on disk. */
export async function start(port: number): Promise<Profile> {
  if (!available()) throw new Error("The WARP tunnel (wireproxy) is missing from this build.")

  await stop()
  await killLingering(port)

  const stored = readProfile()
  // Older profiles only carry the IPv4 address; upgrade them once so a rotation can reach a new exit.
  const profile = stored?.address6 ? stored : await register().catch((error) => {
    if (stored) return stored
    throw error
  })
  if (!current || current !== profile) writeProfile(profile)
  current = profile

  mkdirSync(dir(), { recursive: true })
  writeFileSync(confFile(), config(profile, port))

  // Git checkouts lose the executable bit on some filesystems (Windows shares, ZIP downloads). The packaged
  // AppImage/deb keeps it, but a dev run should not fail with EACCES after a successful download.
  if (process.platform !== "win32") chmodSync(tunnelPath(), 0o755)

  running = spawn(tunnelPath(), ["-c", confFile()], {
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env },
  })

  writeFileSync(logFile(), "")
  running.stderr?.on("data", (chunk) => appendFileSync(logFile(), chunk))
  running.stdout?.on("data", (chunk) => appendFileSync(logFile(), chunk))

  // wireproxy listening is not enough: the CONNECT has to complete through the tunnel, and that is the first
  // moment a request can use the new IP. Waiting for the fixed 6 s this used to take was the slow part of a rotation.
  if (!(await waitReady(port, () => running?.exitCode === null)))
    throw new Error(`The WARP tunnel did not answer in time: ${tail()}`)

  return profile
}

/** True when the proxy completes a CONNECT through the tunnel, not merely when the port is open. */
function ready(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tcp({ host: "127.0.0.1", port })
    let settled = false
    const done = (ok: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(timeoutMs, () => done(false))
    socket.once("connect", () =>
      socket.write("CONNECT www.cloudflare.com:443 HTTP/1.1\r\nHost: www.cloudflare.com:443\r\n\r\n"),
    )
    socket.once("data", (chunk) => done(/^HTTP\/1\.[01] 200/.test(String(chunk))))
    socket.once("error", () => done(false))
    socket.once("close", () => done(false))
  })
}

/** Polls until the tunnel carries a request, the process dies, or `timeoutMs` runs out. */
export async function waitReady(port: number, alive: () => boolean, timeoutMs = 25_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!alive()) throw new Error(`The WARP tunnel stopped as soon as it started: ${tail()}`)
    // A fresh registration can spend a few seconds on DNS through the new edge. Give each CONNECT up to 2 s
    // instead of cancelling it after 500 ms, while still honouring a caller that asked for a shorter deadline.
    const left = deadline - Date.now()
    if (await ready(port, Math.min(2_000, Math.max(250, left)))) return true
    await sleep(100)
  }
  return false
}

/** A new registration means new keys, which is a new exit IP; there is no session to keep. */
export async function rotate(port: number) {
  forget()
  return start(port)
}
