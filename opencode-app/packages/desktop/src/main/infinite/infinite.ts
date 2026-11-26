import { app } from "electron"
import * as WarpDirect from "./warp-direct"
import { execFile, spawn, type ChildProcess } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { copyFile, mkdir, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises"
import { connect as tcp, createServer, type Socket } from "node:net"
import os from "node:os"
import path from "node:path"
import { SidecarCredentials } from "../service/sidecar-credentials"
import { bringDownRoute64, bringUpRoute64, route64Status } from "./route64"
import { connectClient, disconnectClient, pickLocation, type Client } from "./vpn-clients"

// Port of the useful core of "OpenCode Infinite.bat": WARP / TOR / PROXY rotation and session renewal.
// shortcut: VPNGATE from the .bat is not ported (it needs an admin OpenVPN helper). route64 (WireGuard) lives in route64.ts.

export type Mode = "WARP" | "TOR" | "PROXY" | "SOCKS" | "ROUTE64" | "MULLVAD" | "WINDSCRIBE" | "NONE"
export type Result = { ok: boolean; message: string; ip?: string }

const WARP_PORT = 40000
const WARP_PROXY = `http://127.0.0.1:${WARP_PORT}`
// The built-in tunnel listens on its own port, so it never collides with a Cloudflare client that is already running.
const WARP_DIRECT_PORT = 40001
const WARP_DIRECT_PROXY = `http://127.0.0.1:${WARP_DIRECT_PORT}`
let warpTunnel = false
// The built-in registration can land on the same exit IP again and again, which leaves a spent allowance unreachable.
// Once that happens the Cloudflare client's rotation (a new IPv6 exit per registration) takes over for this run.
let preferWarpClient = false
const warpProxy = () => (warpTunnel ? WARP_DIRECT_PROXY : WARP_PROXY)
const TOR_SOCKS = 19050
const TOR_CONTROL = 19051
const TOR_HTTP = 18118
const SOCKS_HTTP = 18119
type SocksTarget = { host: string; port: number; user?: string; pass?: string }
const KEEP_BACKUPS = 5
// Exit IPs remembered as already used; a proxy list shorter than this simply starts over once it is exhausted.
const BURNED_MAX = 200
// The used-IP memory expires on its own, so a proxy list gets a fresh round every day.
const BURNED_FORGET_MS = 24 * 60 * 60 * 1000
const TRACE = "https://www.cloudflare.com/cdn-cgi/trace"
const LISTS = [
  "https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=http&proxy_format=protocolipport&format=text",
  "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt",
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
]

/** The first free list that answers with something usable; one dead source must not take the mode down. */
async function anyList() {
  for (const url of LISTS) {
    const text = await fetch(url, { signal: AbortSignal.timeout(10_000) })
      .then((res) => (res.ok ? res.text() : ""))
      .catch(() => "")
    if (/\d{1,3}(\.\d{1,3}){3}:\d{2,5}/.test(text)) return text
  }
  return ""
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const settings = () => path.join(app.getPath("userData"), "infinite.json")

/** Per-user state that is not Electron's userData: WARP, Tor, route64 and token backups. */
const stateDir = () =>
  path.join(
    process.env.LOCALAPPDATA ??
      process.env.XDG_STATE_HOME ??
      path.join(os.homedir(), process.platform === "win32" ? path.join("AppData", "Local") : path.join(".local", "state")),
    "opencode-infinite",
  )

/** Resolve a command through PATH without a shell, preserving the caller's file name on every platform. */
function onPath(name: string) {
  for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
    const directory = entry.replace(/^"|"$/g, "")
    if (!directory) continue
    const file = path.join(directory, name)
    if (existsSync(file)) return file
  }
  return name
}

// --- saved mode ---------------------------------------------------------------------------------------------------

type Saved = {
  mode: Mode
  proxy?: string
  socksCurrent?: string
  custom?: string
  auto: boolean
  country: string
  fast: boolean
  /** How many IPs one Auto-rotate tries before it gives up. */
  attempts: number
  rotateUrl: string
  vpnLocations: string
  socks: string
  /** Exit IPs already used; a rotation does not hand out one of these again. */
  burned: string[]
  /** When the used-IP window started; after a day the whole list is forgotten. */
  burnedAt: number
  /** Modes used as a fallback, in order, when the current one cannot produce a fresh IP. */
  chain: string
  /** Which WARP to drive: the installed Cloudflare app, the built-in tunnel, or whichever works. */
  warpEngine: "auto" | "client" | "builtin"
}
let saved: Saved | undefined
const HUNT_DEFAULT = 15
const HUNT_MIN = 15
/** IPs one Auto-rotate may try: a whole number from 15 to 50, the default when missing or invalid. */
const attemptsOf = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(50, Math.max(HUNT_MIN, Math.round(value)))
    : HUNT_DEFAULT
const MODES: Mode[] = ["WARP", "TOR", "PROXY", "SOCKS", "ROUTE64", "MULLVAD", "WINDSCRIBE"]

function load(): Saved {
  if (saved) return saved
  try {
    // Sync on purpose: the first background-service spawn needs the mode before any IPC call arrives.
    const raw = JSON.parse(readFileSync(settings(), "utf8"))
    saved = {
      mode: MODES.includes(raw.mode) ? raw.mode : "NONE",
      proxy: raw.proxy,
      socksCurrent: typeof raw.socksCurrent === "string" ? raw.socksCurrent : undefined,
      custom: typeof raw.custom === "string" ? raw.custom : undefined,
      // Auto-rotate is on unless the user turned it off.
      auto: raw.auto !== false,
      country: typeof raw.country === "string" && /^[A-Za-z]{2}$/.test(raw.country) ? raw.country.toUpperCase() : "",
      fast: raw.fast === true,
      attempts: attemptsOf(raw.attempts),
      rotateUrl: typeof raw.rotateUrl === "string" ? raw.rotateUrl : "",
      vpnLocations: typeof raw.vpnLocations === "string" ? raw.vpnLocations : "",
      socks: typeof raw.socks === "string" ? raw.socks : "",
      burned: Array.isArray(raw.burned) ? raw.burned.filter((ip: unknown) => typeof ip === "string").slice(-BURNED_MAX) : [],
      burnedAt: typeof raw.burnedAt === "number" ? raw.burnedAt : 0,
      chain: typeof raw.chain === "string" ? raw.chain : "",
      warpEngine:
        raw.warpEngine === "client" || raw.warpEngine === "builtin" || raw.warpEngine === "auto" ? raw.warpEngine : "auto",
    }
  } catch {
    saved = {
      mode: "NONE",
      auto: true,
      country: "",
      fast: false,
      attempts: HUNT_DEFAULT,
      rotateUrl: "",
      vpnLocations: "",
      socks: "",
      burned: [],
      burnedAt: 0,
      chain: "",
      warpEngine: "auto",
    }
  }
  // Old entries would keep a list blocked forever; a window older than a day starts empty again.
  if (burnedExpired(saved.burnedAt)) {
    saved.burned = []
    saved.burnedAt = 0
  }
  return saved
}

export type Options = {
  auto: boolean
  country: string
  custom: string
  fast: boolean
  /** How many IPs one Auto-rotate tries before it gives up (1 to 50). */
  attempts: number
  /** Optional URL that changes the IP when opened; called before each rotation in Proxy mode. */
  rotateUrl: string
  /** Mullvad country codes or Windscribe location names, separated by commas or spaces. Empty means the default. */
  vpnLocations: string
  /** SOCKS5 servers as host:port, socks5://host:port or socks5://user:password@host:port. Empty means none. */
  socks: string
  /** Modes to fall back to, in order, when the current one cannot get a fresh IP (for example "TOR,PROXY"). */
  chain: string
  /** Which WARP to use: the Cloudflare app, the tunnel built into OpenCode, or whichever is available. */
  warpEngine: "auto" | "client" | "builtin"
  /** Read only: how many exit IPs are currently remembered as used. */
  burned: number
}
export const getOptions = (): Options => ({
  auto: load().auto,
  country: load().country,
  custom: load().custom ?? "",
  fast: load().fast,
  attempts: load().attempts,
  rotateUrl: load().rotateUrl,
  vpnLocations: load().vpnLocations,
  socks: load().socks,
  chain: load().chain,
  warpEngine: load().warpEngine,
  burned: burnedList().length,
})

/** Modes the auto-rotate may switch to, in order; the current mode is never repeated. */
/** Keeps only real modes, in upper case, without duplicates or the mode already in use. */
const normalizeChain = (value: string) =>
  value
    .split(/[\s,;]+/)
    .map((entry) => entry.toUpperCase() as Mode)
    .filter((mode, index, all) => MODES.includes(mode) && mode !== getMode() && all.indexOf(mode) === index)
    .join(",")

const failover = () => normalizeChain(load().chain).split(",").filter((entry): entry is Mode => entry !== "")

const LABELS: Partial<Record<Mode, string>> = {
  WARP: "WARP",
  TOR: "Tor",
  PROXY: "Proxy",
  SOCKS: "SOCKS5",
  MULLVAD: "Mullvad",
  WINDSCRIBE: "Windscribe",
}

// --- used IPs -----------------------------------------------------------------------------------------------------

/** True once the used-IP window is a day old; an empty window never expires. */
export const burnedExpired = (burnedAt: number, now = Date.now()) => burnedAt > 0 && now - burnedAt > BURNED_FORGET_MS

const burnedList = () => load().burned ?? []
const isBurned = (ip: string | undefined) => !!ip && burnedList().includes(ip)
/**
 * What tells two proxies apart for the used-IP memory: the address when the host is an IP, else the whole entry.
 * A provider's gateway (p.webshare.io with user-1, user-2…) shares one host name across many different exits.
 */
const proxyKey = (proxy: string) => {
  const host = proxy.slice(proxy.indexOf("://") + 3).replace(/^.*@/, "").split(":")[0]!
  return /^[\d.]+$/.test(host) ? host : proxy
}

/** Remembers an IP as used, so the next rotation does not land on it again. */
function burn(ip: string | undefined) {
  if (!ip) return
  // The window starts with the first IP of the day and carries every later one.
  if (!load().burnedAt) load().burnedAt = Date.now()
  load().burned = [...burnedList().filter((entry) => entry !== ip), ip].slice(-BURNED_MAX)
}

/** A list this short uses every entry up: forget the burned IPs of that list instead of failing on them. */
function unburnList(list: string[]) {
  load().burned = burnedList().filter((ip) => !list.some((entry) => proxyKey(entry) === ip))
  if (!load().burned.length) load().burnedAt = 0
}

export const clearBurned = async (): Promise<Result> => {
  load().burned = []
  load().burnedAt = 0
  await save()
  return { ok: true, message: "Used IPs forgotten; they can be handed out again." }
}

const vpnLocations = () => load().vpnLocations.split(/[\s,;]+/).filter(Boolean)

const normalizeRotateUrl = (value: string) => {
  const text = value.trim()
  return /^https?:\/\//i.test(text) && URL.canParse(text) ? text : ""
}

/** Provider lists (Webshare and others) write host:port:user:password; this turns it into user:password@host:port. */
const fromColons = (text: string) => {
  const parts = /^([^:/@\s]+):(\d{1,5}):([^:\s]+):(\S+)$/.exec(text)
  return parts ? `${encodeURIComponent(parts[3]!)}:${encodeURIComponent(parts[4]!)}@${parts[1]}:${parts[2]}` : text
}

/** "host:port", "host:port:user:password" or a full http(s) URL (credentials allowed); anything else is dropped. */
const normalizeProxy = (value: string) => {
  const text = fromColons(value.trim())
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && !/^https?:\/\//i.test(text)) return undefined
  if (!/:\d{1,5}\/?$/.test(text)) return undefined // a proxy always names its port
  const url = /^https?:\/\//i.test(text) ? text : `http://${text}`
  return text && URL.canParse(url) && new URL(url).hostname ? url : undefined
}

/** Any pasted list or file content: separated by lines, spaces, commas or semicolons. Invalid entries are dropped. */
// shortcut: HTTP(S) proxies only (no socks://), at most 500 entries; fine for what OpenCode can use.
const normalizeProxies = (text: string) =>
  [...new Set(text.split(/[\s,;]+/).flatMap((token) => normalizeProxy(token) ?? []))].slice(0, 500)

/** "host:port", "host:port:user:password", "socks5://host:port" or "socks5://user:password@host:port"; else dropped. */
export function parseSocks(token: string): SocksTarget | undefined {
  const text = fromColons(token.trim())
  if (!text) return undefined
  const bare = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `socks5://${text}`
  if (!/^socks5h?:\/\//i.test(bare)) return undefined
  if (!URL.canParse(bare)) return undefined
  const url = new URL(bare)
  if (!url.hostname || !/^\d{1,5}$/.test(url.port)) return undefined
  const port = Number(url.port)
  if (port < 1 || port > 65_535) return undefined
  return {
    host: url.hostname,
    port,
    ...(url.username ? { user: decodeURIComponent(url.username) } : {}),
    ...(url.password ? { pass: decodeURIComponent(url.password) } : {}),
  }
}

/** Same list rules as the HTTP proxies; a SOCKS5 server always needs its port. */
const normalizeSocks = (text: string) =>
  [...new Set(text.split(/[\s,;]+/).flatMap((token) => (parseSocks(token) ? [parseSocks(token)!] : [])))]
    .slice(0, 500)
    .map(formatSocks)

const formatSocks = (target: SocksTarget) =>
  `socks5://${target.user ? `${encodeURIComponent(target.user)}${target.pass ? `:${encodeURIComponent(target.pass)}` : ""}@` : ""}${target.host}:${target.port}`

const socksList = () => (load().socks ?? "").split(/[,\s;]+/).flatMap((line) => parseSocks(line) ?? [])

/** Downloads a proxy list from a URL the user typed (the renderer cannot: CORS). Text only, 2 MB at most. */
export async function fetchList(url: string): Promise<{ ok: boolean; text: string }> {
  if (!/^https?:\/\//i.test(url.trim()) || !URL.canParse(url.trim())) return { ok: false, text: "" }
  const text = await fetch(url.trim(), { signal: AbortSignal.timeout(10_000) })
    .then((res) => (res.ok ? res.text() : ""))
    .catch(() => "")
  return text && text.length <= 2_000_000 ? { ok: true, text } : { ok: false, text: "" }
}

const customList = () => (load().custom ?? "").split("\n").filter(Boolean)

export async function setOptions(next: Options) {
  load().auto = next.auto
  load().fast = next.fast === true
  load().attempts = attemptsOf(next.attempts)
  load().custom = normalizeProxies(next.custom).join("\n") || undefined
  load().country = /^[A-Za-z]{2}$/.test(next.country) ? next.country.toUpperCase() : ""
  load().rotateUrl = normalizeRotateUrl(next.rotateUrl ?? "")
  load().vpnLocations = (next.vpnLocations ?? "").split(/[\s,;]+/).filter(Boolean).join(", ")
  load().socks = normalizeSocks(next.socks ?? "").join("\n")
  load().chain = normalizeChain(next.chain ?? "")
  load().warpEngine = next.warpEngine === "client" || next.warpEngine === "builtin" ? next.warpEngine : "auto"
  await save()
}

const save = () => writeFile(settings(), JSON.stringify(load()))

export const getMode = () => load().mode

export async function setMode(next: Mode) {
  load().mode = next
  await save()
}

function upstream() {
  const { mode, proxy } = load()
  if (mode === "WARP") return warpProxy()
  if (mode === "TOR") return `http://127.0.0.1:${TOR_HTTP}`
  if (mode === "PROXY") return proxy
  if (mode === "SOCKS") return `http://127.0.0.1:${SOCKS_HTTP}`
}

/** True when something accepts connections at the proxy's address. */
function reachable(url: string) {
  return new Promise<boolean>((resolve) => {
    const { hostname, port } = new URL(url)
    const socket = tcp(Number(port), hostname)
    const done = (ok: boolean) => {
      socket.destroy()
      resolve(ok)
    }
    socket.setTimeout(2_000, () => done(false))
    socket.once("connect", () => done(true))
    socket.once("error", () => done(false))
  })
}

const GATE_PORT = 18120
const GATE_WAIT_MS = 75_000
const gates = new Set<number>()
// Tunnels the door already handed to WARP. A WARP re-registration does not close them: they hang without an answer
// (seen in a live test), so the next request on a kept-alive connection stalls and ends in ECONNRESET.
const open = new Set<Socket>()

/** Closes the tunnels opened before a new WARP registration, so OpenCode reconnects on the new IP at once. */
function dropGateTunnels() {
  open.forEach((socket) => socket.destroy())
  open.clear()
}

/**
 * A local door in front of the HTTP proxy of the mode (WARP, or the picked proxy in Proxy mode). OpenCode always talks
 * to the door, so a new IP or a new proxy needs no service restart: `target` is read per connection. While WARP
 * re-registers its port refuses connections, which OpenCode shows as "ECONNREFUSED: Unable to connect"; the door holds
 * each request until the target answers again, so a rotation costs a short wait instead of an error.
 */
// shortcut: CONNECT (https) only, like the SOCKS bridge; waits at most GATE_WAIT_MS per request, then refuses.
export function proxyGate(listen: number, target: () => string | undefined) {
  if (gates.has(listen)) return
  gates.add(listen)
  createServer((client) => {
    client.on("error", () => client.destroy())
    client.once("data", (head) => {
      client.pause() // whatever follows the first bytes waits for the pipe below
      const until = Date.now() + GATE_WAIT_MS
      const later = () => (Date.now() < until ? void setTimeout(attempt, 400) : client.destroy())
      const attempt = () => {
        if (client.destroyed) return
        const url = URL.parse(target() ?? "")
        // No proxy picked yet (Proxy mode while it searches): wait for one like for a refused port.
        if (!url?.port) return later()
        const up = tcp(Number(url.port), url.hostname)
        let passed = false
        const retry = () => {
          if (passed) return
          passed = true
          up.destroy()
          later()
        }
        up.once("error", retry)
        up.once("close", retry)
        up.once("connect", () => {
          up.write(withProxyAuth(head, url))
          up.once("data", (reply) => {
            // A 5xx while WARP is still coming up is retried, not shown.
            if (/^HTTP\/1\.\d 5/.test(reply.toString("latin1", 0, 12))) return retry()
            passed = true
            up.removeListener("error", retry)
            up.removeListener("close", retry)
            up.on("error", () => client.destroy())
            open.add(client)
            client.once("close", () => open.delete(client))
            client.write(reply)
            client.pipe(up)
            up.pipe(client)
          })
        })
      }
      attempt()
    })
  })
    .on("error", () => undefined) // port already taken: another door is serving it
    .listen(listen, "127.0.0.1")
}

/** A proxy with a login gets it as a Proxy-Authorization header, which OpenCode would have sent from the proxy URL. */
function withProxyAuth(head: Buffer, url: URL) {
  if (!url.username) return head
  const text = head.toString("latin1")
  const end = text.indexOf("\r\n\r\n")
  if (end < 0) return head
  const login = Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString("base64")
  return Buffer.concat([
    Buffer.from(`${text.slice(0, end)}\r\nProxy-Authorization: Basic ${login}`, "latin1"),
    head.subarray(Buffer.byteLength(text.slice(0, end), "latin1")),
  ])
}

/** Environment handed to the background service so only OpenCode goes through the proxy. */
export function proxyEnv(): Record<string, string> {
  // WARP and Proxy go through the door, which follows the current target: a new IP or proxy needs no restart.
  const gated = getMode() === "WARP" || getMode() === "PROXY"
  if (gated) proxyGate(GATE_PORT, upstream)
  const url = gated ? `http://127.0.0.1:${GATE_PORT}` : upstream()
  // Even a dead WARP/Proxy keeps the door: requests wait there for the next IP instead of silently using the real one,
  // which would make rotation pointless and hide the failure.
  if (!url) return {}
  const skip = "127.0.0.1,localhost,::1"
  return { HTTP_PROXY: url, HTTPS_PROXY: url, http_proxy: url, https_proxy: url, NO_PROXY: skip, no_proxy: skip }
}

// Context windows measured against the free models (largest prompt that passed, 2026-11). Only the ones whose
// declared window was wrong are listed; the rest (glm-5.3, iceman, flint at 262144, mimo-v2.6 at 327680, the 1M
// models) already declare what they take.
// shortcut: a fixed table, a model that changes upstream keeps this value; measure again if a model starts failing.
const MODEL_LIMITS: Record<string, { context: number; input?: number }> = {
  "deepseek-v4.1-flash-free": { context: 262_144 },
  "nemotron-3.5-lightning-free": { context: 490_000 },
  "big-pickle": { context: 305_000, input: 305_000 },
}

/**
 * Everything the background service gets from Infinite: the proxy, the context limits as inline config, and the
 * shared database. The CLI is built for a custom channel, which would otherwise open its own empty
 * `opencode-<channel>.db` and hide the user's existing chats in `opencode.db`.
 */
export function serviceEnv(): Record<string, string> {
  const base = {
    ...proxyEnv(),
    OPENCODE_DISABLE_CHANNEL_DB: "1",
    // Auto-rotate owns the free-limit recovery (probe on a temporary chat, then a hidden resume). The core must fail
    // once instead of retrying blind on the same IP. Explicit 0 also wins over an inherited value.
    OPENCODE_INFINITE_FREE_RETRY: "0",
  }
  // A config the user passed in the environment themselves wins.
  if (process.env.OPENCODE_CONFIG_CONTENT) return base
  const models = Object.fromEntries(Object.entries(MODEL_LIMITS).map(([id, limit]) => [id, { limit }]))
  return { ...base, OPENCODE_CONFIG_CONTENT: JSON.stringify({ providers: { opencode: { models } } }) }
}

function run(file: string, args: string[], timeout = 20_000) {
  // Internal checks decide the route themselves (`-x` for a proxy, nothing for None). Ambient proxy variables would
  // silently override that, so a shell that exports HTTP_PROXY cannot make "None" or a WARP check use another proxy.
  const env = { ...process.env }
  for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"])
    delete env[key]
  return new Promise<{ ok: boolean; out: string }>((resolve) => {
    execFile(file, args, { env, timeout, windowsHide: true }, (error, stdout, stderr) =>
      resolve({ ok: !error, out: `${stdout}${stderr}` }),
    )
  })
}

// --- WARP ---------------------------------------------------------------------------------------------------------

const warpExe = () => {
  if (process.platform === "win32") return "C:\\Program Files\\Cloudflare\\Cloudflare WARP\\warp-cli.exe"
  if (process.platform === "darwin") {
    for (const candidate of [
      "/Applications/Cloudflare WARP.app/Contents/MacOS/warp-cli",
      "/Applications/Cloudflare WARP.app/Contents/Resources/warp-cli",
      "/usr/local/bin/warp-cli",
      "/opt/homebrew/bin/warp-cli",
    ])
      if (existsSync(candidate)) return candidate
  }
  return onPath("warp-cli")
}
/**
 * The Linux client usually needs root for registration/connect. Try the user's own permission first and then
 * passwordless sudo, which is the same `sudo -n` contract the shell launcher uses. This never opens a password
 * prompt in the middle of a rotation; a computer without passwordless sudo gets the original error.
 */
const warp = async (...args: string[]) => {
  const direct = await run(warpExe(), ["--accept-tos", ...args])
  if (direct.ok || process.platform !== "linux") return direct
  const elevated = await run("sudo", ["-n", warpExe(), "--accept-tos", ...args])
  return elevated.ok ? elevated : direct
}

/**
 * WARP works without the Cloudflare client: the tunnel ships with the app and talks to the same edge. `direct` in
 * OPENCODE_INFINITE_WARP forces it, and it is the only choice when warp-cli is not installed.
 */
const warpDirect = async () => {
  if (preferWarpClient) return false
  const engine = process.env.OPENCODE_INFINITE_WARP === "direct" ? "builtin" : load().warpEngine
  if (engine === "builtin") {
    // An already connected Cloudflare client is a working tunnel: starting a second WARP tunnel on top gives no new IP
    // and can fight for the TUN interface.
    const status = await warp("status")
    if (status.ok && /Status update: Connected/i.test(status.out) && (await reachable(WARP_PROXY))) return false
    return WarpDirect.available()
  }
  if (engine === "client") {
    // The choice names the app, but a missing or stopped app must not leave WARP dead: the bundled tunnel still ships
    // with the build, so use it instead of asking for an installation.
    if ((await warp("status")).ok) return false
    return WarpDirect.available()
  }
  // Auto: the installed app when it answers, the built-in tunnel otherwise.
  if ((await warp("status")).ok) return false
  return WarpDirect.available()
}

/** The exit IP seen through the WARP proxy, or undefined while WARP is not on. */
async function trace() {
  const res = await run("curl", ["-s", "-m", "2", "-x", warpProxy(), TRACE], 4000)
  if (!res.ok || !/^warp=on$/m.test(res.out)) return undefined
  return { ip: /^ip=(.+)$/m.exec(res.out)?.[1], loc: /^loc=(.+)$/m.exec(res.out)?.[1] }
}

/** Polls for up to 30 s wall-clock, so the answer lands as soon as WARP is up without exceeding the budget when traces stall. */
async function waitProxy() {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const found = await trace()
    if (found?.ip) return found
    await sleep(250)
  }
  return undefined
}

type Connected = Result & { loc?: string }

/**
 * Creates a WARP registration when there is none. Cloudflare refuses new ones for a while after many in a row (seen in
 * a live run), so it backs off and tries again; without a registration WARP has no proxy at all.
 */
async function ensureRegistration(): Promise<boolean> {
  if ((await warp("registration", "show")).ok) return true
  for (const wait of [0, 2_000, 4_000, 8_000, 12_000, 16_000]) {
    await sleep(wait)
    if ((await warp("registration", "new")).ok) return true
  }
  return false
}

async function connect(): Promise<Connected> {
  if (await warpDirect()) {
    try {
      await WarpDirect.start(WARP_DIRECT_PORT)
      warpTunnel = true
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    const found = await waitProxy()
    return found
      ? { ok: true, ip: found.ip, loc: found.loc, message: "WARP active (built in)" }
      : { ok: false, message: "The built-in WARP tunnel started but does not answer." }
  }
  if (!(await warp("status")).ok)
    return {
      ok: false,
      message: "WARP is not available: the Cloudflare app is not installed and the built-in tunnel is missing.",
    }
  // A rotation that lost its new registration (or a fresh install) leaves WARP unable to connect: make one first.
  if (!(await ensureRegistration()))
    return { ok: false, message: "Could not create a WARP registration (Cloudflare is refusing new ones for now)." }
  await warp("mode", "proxy")
  await warp("proxy", "port", String(WARP_PORT))
  if (!(await warp("connect")).ok) return { ok: false, message: "warp-cli connect failed." }
  const found = await waitProxy()
  return found
    ? { ok: true, ip: found.ip, loc: found.loc, message: "WARP active" }
    : { ok: false, message: "WARP does not answer on 127.0.0.1:40000." }
}

/** A new registration gives a new exit IP; with a target country it re-registers until the exit lands there. */
async function rotateWarp(): Promise<Result> {
  const want = load().country
  const tries = want ? 8 : 1
  let last: Connected = { ok: false, message: "" }
  for (let attempt = 1; attempt <= tries; attempt++) {
    last = await newWarpRegistration()
    if (!last.ok) return last
    if (!want || last.loc?.toUpperCase() === want) return want ? { ...last, message: `${last.message} (${want}, try ${attempt})` } : last
  }
  return { ...last, ok: false, message: `No ${want} exit after ${tries} tries (last: ${last.loc ?? "?"}, IP ${last.ip}).` }
}

/** Same steps and waits as :reg_drop / :reg_new in the .bat. */
async function newWarpRegistration(): Promise<Connected> {
  if (await warpDirect()) {
    // A new registration is a new exit IP; the door keeps pointing at the same local port.
    dropGateTunnels()
    try {
      await WarpDirect.rotate(WARP_DIRECT_PORT)
      warpTunnel = true
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) }
    }
    const found = await waitProxy()
    return found
      ? { ok: true, ip: found.ip, loc: found.loc, message: "WARP active (built in)" }
      : { ok: false, message: "The built-in WARP tunnel does not answer after rotating." }
  }
  // The built-in tunnel and the client both create a TUN interface; stop ours before the client connects.
  await WarpDirect.stop()
  warpTunnel = false
  await warp("disconnect")
  // Requests that arrive from here on wait at the door and leave on the new IP; the ones already through it are dead.
  dropGateTunnels()
  await warp("registration", "delete")
  // The delete returns before the daemon lets go; wait until `registration show` stops answering.
  for (let i = 0; i < 15 && (await warp("registration", "show")).ok; i++) await sleep(100)
  return connect() // creates the new registration, with the back-off, before connecting
}

// --- session ------------------------------------------------------------------------------------------------------

const dataDir = () => path.join(process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"), "opencode")
const backupDir = () => path.join(stateDir(), "backup", "auth")

/** Copy auth.json to the private backup folder, verify it, then remove it. Returns false when there was none. */
export async function archiveAuth() {
  const file = path.join(dataDir(), "auth.json")
  if (!(await stat(file).catch(() => undefined))) return false
  const dir = path.join(backupDir(), new Date().toISOString().replace(/[:.]/g, "-"))
  await mkdir(dir, { recursive: true })
  const copy = path.join(dir, "auth.json")
  await copyFile(file, copy)
  const [a, b] = await Promise.all([readFile(file), readFile(copy)])
  if (!a.equals(b)) throw new Error("The auth.json backup does not match; it was not removed.")
  await unlink(file)
  // The copies hold API keys in plain text: keep only the newest few.
  const old = (await readdir(backupDir())).sort().slice(0, -KEEP_BACKUPS)
  await Promise.all(old.map((name) => rm(path.join(backupDir(), name), { recursive: true, force: true })))
  return true
}

/** Put back the newest auth.json backup made by "Reset limit"; never overwrites a live session. */
export async function restoreSession(): Promise<Result> {
  const target = path.join(dataDir(), "auth.json")
  if (await stat(target).catch(() => undefined)) return { ok: false, message: "A session already exists; nothing restored." }
  const newest = (await readdir(backupDir()).catch(() => [] as string[])).sort().at(-1)
  if (!newest) return { ok: false, message: "No session backup found." }
  await mkdir(dataDir(), { recursive: true })
  await copyFile(path.join(backupDir(), newest, "auth.json"), target)
  return { ok: true, message: `Session restored from ${newest}.` }
}

// --- Tor ----------------------------------------------------------------------------------------------------------

const tor = { child: undefined as ChildProcess | undefined }
// The Tor bundled with the app wins (Windows), then the system package (Linux/macOS), then the copy the .bat
// installed under LOCALAPPDATA. A missing binary is reported by bootTor with an install hint, not a crash.
const torExe = () => {
  const roots = [process.resourcesPath ?? "", path.join(app.getAppPath(), "resources")]
  const bundled =
    process.platform === "win32"
      ? [path.join("tor", "Tor", "tor.exe"), path.join("tor", "tor.exe")]
      : [path.join("tor", "tor"), path.join("tor", "Tor", "tor"), path.join("tor", "tor.exe")]
  for (const root of roots) for (const name of bundled) if (existsSync(path.join(root, name))) return path.join(root, name)
  if (process.platform === "win32")
    return path.join(process.env.LOCALAPPDATA ?? "", "opencode-infinite", "tor", "Tor", "tor.exe")
  for (const candidate of [
    "/usr/bin/tor",
    "/usr/local/bin/tor",
    "/opt/homebrew/bin/tor",
    "/usr/local/opt/tor/bin/tor",
    "/Applications/Tor Browser.app/Contents/MacOS/Tor/tor",
  ])
    if (existsSync(candidate)) return candidate
  return onPath("tor")
}

/** The exit IP through Tor's SOCKS port, or undefined while no circuit works (forced exits can be slow to build). */
async function torIp() {
  const res = await run("curl", ["-s", "-m", "6", "--socks5-hostname", `127.0.0.1:${TOR_SOCKS}`, TRACE], 8000)
  return res.ok ? /^ip=(.+)$/m.exec(res.out)?.[1] : undefined
}

/** One short conversation with Tor's control port; resolves with everything Tor answered. */
function control(commands: string[]) {
  return new Promise<string>((resolve) => {
    let out = ""
    const socket = tcp(TOR_CONTROL, "127.0.0.1")
    socket.setTimeout(8000, () => socket.destroy())
    socket.on("data", (chunk) => (out += chunk))
    socket.on("error", () => undefined)
    socket.on("close", () => resolve(out))
    socket.write(["AUTHENTICATE", ...commands, "QUIT", ""].join("\r\n"))
  })
}

// --- CONNECT -> SOCKS5 bridge -------------------------------------------------------------------------------------
// OpenCode (Bun) only speaks HTTP proxies, so every SOCKS route is served to it as a local HTTP proxy. One bridge
// per route: Tor's own port, and the SOCKS5 port for the list the user supplied.

type Bridge = { tunnels: Set<Socket> }
const bridges = new Map<number, Bridge>()

/** Forgets open tunnels so the client reconnects: a new circuit or server is only used by a new connection. */
function dropTunnels(port: number) {
  bridges.get(port)?.tunnels.forEach((socket) => socket.destroy())
}

/** Minimal HTTP CONNECT -> SOCKS5 bridge. `target` is read per connection, so a rotation needs no restart. */
// shortcut: CONNECT (https) only, no plain-HTTP forwarding; fine for the API calls OpenCode makes.
function startBridge(localPort: number, target: () => SocksTarget | undefined, holdMs = 0) {
  if (bridges.has(localPort)) return
  const state: Bridge = { tunnels: new Set() }
  bridges.set(localPort, state)
  createServer((client) => {
    state.tunnels.add(client)
    client.once("close", () => state.tunnels.delete(client))
    client.once("data", (head) => {
      const match = /^CONNECT (\S+):(\d+) HTTP/.exec(head.toString("latin1"))
      if (!match) return client.destroy()
      const deadline = Date.now() + holdMs
      let current: Socket | undefined
      let done = false
      const stop = () => {
        if (done) return
        done = true
        current?.destroy()
        client.destroy()
      }
      client.once("close", () => {
        done = true
        current?.destroy()
      })
      client.on("error", stop)
      // Tor only answers its SOCKS port once the first circuit is up. While the route is coming up the request
      // waits here, the way the proxy door holds WARP traffic, instead of failing with a reset the app cannot retry.
      const attempt = () => {
        if (done || client.destroyed) return
        const socks = target()
        if (!socks) return stop()
        const upstream = tcp(socks.port, socks.host)
        current = upstream
        let tunneled = false
        const retry = () => {
          upstream.destroy()
          if (current === upstream) current = undefined
          if (tunneled || done) return stop()
          if (holdMs > 0 && Date.now() < deadline) return void setTimeout(attempt, 250)
          stop()
        }
        const fail = () => {
          upstream.destroy()
          stop()
        }
        upstream.on("error", retry)
        upstream.once("connect", () => {
          // Offer no-auth plus username/password only when the entry carries credentials.
          upstream.write(Buffer.from(socks.user ? [5, 2, 0, 2] : [5, 1, 0]))
        })
        upstream.once("data", (greeting) => {
          if (greeting[0] !== 5) return fail()
          if (greeting[1] === 2) {
            if (!socks.user) return fail()
            const user = Buffer.from(socks.user)
            const pass = Buffer.from(socks.pass ?? "")
            upstream.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]))
            upstream.once("data", (auth) => auth[1] === 0 ? connect() : fail())
            return
          }
          if (greeting[1] !== 0) return fail()
          connect()
        })
        const connect = () => {
          const host = Buffer.from(match[1]!)
          const port = Number(match[2])
          upstream.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([port >> 8, port & 255])]))
          upstream.once("data", (reply) => {
            if (reply[1] !== 0) return fail()
            tunneled = true
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n")
            client.pipe(upstream)
            upstream.pipe(client)
          })
        }
      }
      attempt()
    })
  })
    .on("error", () => undefined) // port already taken: another bridge is serving it
    .listen(localPort, "127.0.0.1")
}

let starting: Promise<Result> | undefined
// Service start, mode change and IP check all call this; they share one start-up instead of racing to spawn two Tors.
const startTor = () => (starting ??= bootTor().finally(() => (starting = undefined)))

async function bootTor(): Promise<Result> {
  startBridge(TOR_HTTP, () => ({ host: "127.0.0.1", port: TOR_SOCKS }), 60_000)
  if (!tor.child) {
    const exe = torExe()
    if (!(await stat(exe).catch(() => undefined)))
      return {
        ok: false,
        message:
          process.platform === "win32"
            ? `tor.exe not found at ${exe}`
            : "Tor is not installed. Install the 'tor' package (Debian/Ubuntu: sudo apt install tor) and try again.",
      }
    const dir = path.join(app.getPath("userData"), "tor")
    await mkdir(dir, { recursive: true })
    const rc = path.join(dir, "torrc")
    const data = path.join(dir, "data").replace(/\\/g, "/")
    // GeoIP files let Tor resolve ExitNodes={cc}; they ship next to the portable bundle.
    const geo = path.join(path.dirname(path.dirname(exe)), "data").replace(/\\/g, "/")
    const hasGeo = await stat(`${geo}/geoip`).then(() => true, () => false)
    const country = load().country
    await writeFile(
      rc,
      [
        `SocksPort 127.0.0.1:${TOR_SOCKS}`,
        `ControlPort 127.0.0.1:${TOR_CONTROL}`,
        "CookieAuthentication 0",
        `DataDirectory ${data}`,
        ...(hasGeo ? [`GeoIPFile ${geo}/geoip`, `GeoIPv6File ${geo}/geoip6`] : []),
        ...(hasGeo && country ? [`ExitNodes {${country.toLowerCase()}}`, "StrictNodes 1"] : []),
        "",
      ].join("\n"),
    )
    tor.child = spawn(exe, ["-f", rc], { windowsHide: true, stdio: "ignore" })
    tor.child.once("exit", () => (tor.child = undefined))
    app.once("will-quit", () => tor.child?.kill())
  }
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const ip = await torIp()
    if (ip) return { ok: true, ip, message: "Tor active" }
    await sleep(500)
  }
  return { ok: false, message: "Tor did not finish connecting in 90 s." }
}

async function rotateTor(): Promise<Result> {
  const up = await startTor()
  if (!up.ok) return up
  const country = load().country
  const exits = country ? `SETCONF ExitNodes={${country.toLowerCase()}} StrictNodes=1` : "SETCONF ExitNodes StrictNodes"
  const reply = await control([exits, "SIGNAL NEWNYM"])
  if ((reply.match(/^250 OK/gm) ?? []).length < 3) return { ok: false, message: "Tor refused the new circuit request." }
  // Open tunnels keep their old circuit alive; closing them makes the client reconnect through the new one.
  dropTunnels(TOR_HTTP)
  // The new circuit needs a moment to build; probe quickly instead of waiting a fixed time.
  let latest: string | undefined
  for (let i = 0; i < 40; i++) {
    latest = (await torIp()) ?? latest
    if (latest && latest !== known.TOR) break
    await sleep(400)
  }
  // The same exit can legitimately come back; that still counts as a working circuit.
  return latest
    ? { ok: true, ip: latest, message: "Tor new circuit" }
    : { ok: false, message: "Tor did not answer after the new circuit." }
}

// --- free proxies -------------------------------------------------------------------------------------------------

// Free proxies that need more than 2 s are useless; paid residential ones are often that slow and still fine.
const proxyWorks = (p: string, seconds = load().custom ? 8 : 2) =>
  run("curl", ["-s", "-m", String(seconds), "-o", os.devNull, "-w", "%{http_code}", "-x", p, "https://opencode.ai"], seconds * 1000 + 1000).then(
    (c) => c.ok && /^[23]\d\d$/.test(c.out.trim()),
  )

/** The exit IP the internet sees through one proxy; a rotating gateway gives a new one per connection. */
const exitIp = (p: string) =>
  run("curl", ["-s", "-m", "10", "-x", p, TRACE], 12_000).then((res) => (res.ok ? /^ip=(.+)$/m.exec(res.out)?.[1] : undefined))

/** Resolves with the first proxy of the list that works, without waiting for the slow ones. */
const firstWorking = (list: string[]) =>
  new Promise<string | undefined>((resolve) => {
    let pending = list.length
    if (!pending) resolve(undefined)
    for (const p of list)
      void proxyWorks(p).then((ok) => {
        if (ok) resolve(p)
        else if (--pending === 0) resolve(undefined)
      })
  })

// Proxies that answered recently, so a rotation is instant instead of a fresh scan every time.
const POOL_TARGET = 30
const POOL_TTL = 10 * 60_000
// Free lists are mostly dead, so a refill tests a bounded slice against a deadline instead of the whole file.
const REFILL_MAX = 60
const REFILL_DEADLINE = 25_000
const pool = new Map<string, number>()
const poolLive = () => [...pool].filter(([, at]) => Date.now() - at < POOL_TTL).map(([proxy]) => proxy)
let filling: Promise<void> | undefined

const freeProxies = async () =>
  (await anyList())
    .split(/\s+/)
    .map((line) => line.replace(/^http:\/\//, ""))
    .filter((line) => /^[\d.]+:\d+$/.test(line))
    .map((line) => `http://${line}`)

/** Whatever the pool is filled from: your own list when there is one, the built-in free lists otherwise. */
const sources = async () => (load().custom ? customList() : await freeProxies())

/** Keeps a warm set of answering proxies; safe to call anywhere, it never runs twice at once. */
const refillPool = () =>
  (filling ??= (async () => {
    const deadline = Date.now() + REFILL_DEADLINE
    const list = (await sources())
      .filter((proxy) => !pool.has(proxy) && !isBurned(proxyKey(proxy)))
      .sort(() => Math.random() - 0.5)
      .slice(0, REFILL_MAX)
    for (let i = 0; i < list.length && poolLive().length < POOL_TARGET && Date.now() < deadline; i += 40)
      await Promise.all(
        list.slice(i, i + 40).map(async (proxy) => {
          const ip = proxyKey(proxy)
          if (await proxyWorks(proxy)) if (![...pool.keys()].some((entry) => proxyKey(entry) === ip)) pool.set(proxy, Date.now())
        }),
      )
  })().finally(() => (filling = undefined)))

const refillPoolIfProxy = () => {
  if (getMode() === "PROXY") void refillPool()
}

/** Hands out a proxy that was not used yet, preferring the validated pool over a fresh scan. */
async function pickProxy(): Promise<Result> {
  const own = customList()
  // A short list cannot avoid its own burned addresses forever; start its round again instead of giving up.
  if (own.length && own.every((proxy) => isBurned(proxyKey(proxy)))) unburnList(own)
  // A candidate that answered a CONNECT but cannot show its exit IP is not usable: OpenCode would fail through it.
  const tried = new Set<string>()
  // A list of one is a rotating gateway: the same entry gives a new exit on every new connection.
  const usable = (proxy: string) =>
    !tried.has(proxy) &&
    (proxy !== load().proxy || own.length === 1) &&
    proxyKey(proxy) !== known[getMode()] &&
    !isBurned(proxyKey(proxy))
  const hot = () =>
    poolLive()
      .sort(() => Math.random() - 0.5)
      .find(usable)

  for (let pick = 0; pick < 3; pick++) {
    let hit = hot()
    if (!hit) {
      // Take the first proxy that answers instead of waiting for the whole pool to fill.
      let finished = false
      const running = refillPool().finally(() => (finished = true))
      while (!hit && !finished) {
        await sleep(250)
        hit = hot()
      }
      await running
      hit = hit ?? hot()
    }
    // A free list is luck: give a failed round a second, different draw before reporting nothing.
    for (let round = 0; !hit && round < 2; round++)
      hit = await firstWorking(
        (await sources())
          .filter(usable)
          .sort(() => Math.random() - 0.5)
          .slice(0, 60),
      )
    if (!hit) break

    // The real exit, not the entry: a gateway's host name is not an IP, and an entry can carry a password.
    const ip = await exitIp(hit)
    if (!ip) {
      tried.add(hit)
      pool.delete(hit)
      continue
    }
    load().proxy = hit
    await save()
    // Restock in the background so the next rotation finds something without waiting.
    refillPoolIfProxy()
    return { ok: true, ip, message: own.length ? `Your proxy (${own.length} in the list)` : `Proxy ${hit}` }
  }

  return {
    ok: false,
    message: own.length
      ? `None of your ${own.length} proxies answers with an exit IP (check host, port and login).`
      : "No working free proxy found; try again.",
  }
}

// --- public -------------------------------------------------------------------------------------------------------

/** Kicks the current mode into shape before the background service starts behind it without blocking service boot. */
export async function prepareMode() {
  // Tor starts its local HTTP bridge synchronously before spawning tor.exe; run bootstrap in background so the local
  // server is never delayed up to 90 s waiting for external Tor circuits.
  if (getMode() === "TOR") {
    autoStatus("starting Tor…")
    void startTor()
      .then(remember)
      .then((result) => autoStatus(result.ok ? "Tor active" : result.message, true))
      .catch(() => undefined)
    return
  }
  // Warming the pool in the background makes the first rotation instant instead of a full scan.
  if (getMode() === "PROXY") void refillPool()
  // The SOCKS bridge serves a stored entry, so it has to be listening before the service starts.
  if (getMode() === "SOCKS") startBridge(SOCKS_HTTP, () => parseSocks(load().socksCurrent ?? ""))
  const url = upstream()
  if (!url || (await reachable(url))) return
  // WARP goes through proxyGate (`127.0.0.1:18120`), which holds outgoing traffic until the tunnel connects.
  // Reconnecting WARP in the background avoids blocking local server startup for 30-70+ s.
  if (getMode() === "WARP") {
    // The lock is what keeps a reconnect from racing the IP check or a rotation that starts in the same moment.
    const release = lock("startup WARP connect")
    if (!release) {
      autoStatus("another action is changing the network; WARP will follow it")
      return
    }
    autoStatus("connecting WARP…")
    void connect()
      .then(remember)
      .then((result) => autoStatus(result.message, true))
      .catch(() => undefined)
      .finally(release)
    return
  }
  // Proxy never falls back to the real IP: the door holds requests while another proxy is picked from the list.
  if (getMode() === "PROXY") {
    load().proxy = undefined
    autoStatus("the saved proxy is not answering, picking another one…")
    void pickProxy()
      .then(remember)
      .then((result) => autoStatus(result.ok ? `switched to another proxy` : result.message, true))
    return
  }
  autoStatus(`${getMode()} is not answering; requests wait at the door until it comes back`)
}

/** Proxy mode with a change-IP URL: open it first so the provider gives a new IP before the next proxy is picked. */
async function changeIpUrl(): Promise<Result | undefined> {
  const { rotateUrl } = load()
  if (!rotateUrl) return undefined
  const opened = await fetch(rotateUrl, { signal: AbortSignal.timeout(15_000) }).then(
    (res) => res.ok,
    () => false,
  )
  if (!opened) return { ok: false, message: "The change-IP URL did not answer." }
  await sleep(2_000) // give the provider a moment to apply the new IP before the probe
  return undefined
}

const socksTrace = (port: number) =>
  run("curl", ["-s", "-m", "8", "-x", `http://127.0.0.1:${port}`, TRACE], 10_000).then((res) =>
    res.ok ? /^ip=(.+)$/m.exec(res.out)?.[1] : undefined,
  )

/** SOCKS5: move to another server of the user's list and prove the bridge reaches the internet through it. */
async function rotateSocks(): Promise<Result> {
  const pool = socksList()
  if (!pool.length) return { ok: false, message: "Add SOCKS5 servers in Settings → Advanced first." }
  const current = load().socksCurrent
  const rest = pool.filter((entry) => formatSocks(entry) !== current)
  const order = (rest.length ? rest : pool).sort(() => Math.random() - 0.5)
  startBridge(SOCKS_HTTP, () => parseSocks(load().socksCurrent ?? ""))
  for (const entry of order.slice(0, 20)) {
    load().socksCurrent = formatSocks(entry)
    const ip = await socksTrace(SOCKS_HTTP)
    // A server that hands out an IP this run already used is no better than the one it replaces.
    if (!ip || isBurned(ip)) continue
    dropTunnels(SOCKS_HTTP)
    await save()
    return { ok: true, ip, message: `SOCKS5 ${entry.host}:${entry.port}` }
  }
  return { ok: false, message: `None of the last ${Math.min(order.length, 20)} SOCKS5 servers answered.` }
}

async function rotateProxy(): Promise<Result> {
  const failed = await changeIpUrl()
  return failed ?? pickProxy()
}

const lastVpn: Partial<Record<Client, string>> = {}

/** Mullvad or Windscribe: switch to another location of the user's list and reconnect. */
async function rotateVpn(client: Client): Promise<Result> {
  const location = pickLocation(client, vpnLocations(), lastVpn[client])
  const up = await connectClient(client, location)
  if (!up.ok) return { ok: false, message: up.message }
  lastVpn[client] = location
  const net = await checkIp()
  return { ok: true, ip: net.ip, message: up.message }
}

export const rotate = (m: Mode): Promise<Result> => {
  if (m === "WARP") return rotateWarp()
  if (m === "TOR") return rotateTor()
  if (m === "PROXY") return rotateProxy()
  if (m === "SOCKS") return rotateSocks()
  if (m === "MULLVAD" || m === "WINDSCRIBE") return rotateVpn(m)
  // route64 gives one fixed IP; failing here stops the hunt instead of looping on the same address.
  if (m === "ROUTE64") return Promise.resolve({ ok: false, message: "route64 has a fixed IP: pick another mode to get a new one." })
  return Promise.resolve({ ok: true, message: "No proxy (NONE)." })
}

/** Apply a mode change before the service is restarted behind it. */
export async function applyMode(next: Mode): Promise<Result> {
  await setMode(next)
  if (next === "WARP") return remember(await connect())
  if (next === "TOR") return remember(await startTor())
  if (next === "SOCKS") {
    if (!socksList().length) return { ok: false, message: "Add SOCKS5 servers in Settings → Advanced first." }
    return remember(await rotateSocks())
  }
  if (next === "PROXY") {
    const kept = load().custom ? undefined : load().proxy
    const fresh = kept && !isBurned(proxyKey(kept)) && (await proxyWorks(kept))
    return remember(fresh ? { ok: true, ip: proxyKey(kept), message: `Proxy ${kept}` } : await pickProxy())
  }
  // The route64 tunnel carries all traffic itself, so the service needs no proxy; it only has to be up.
  if (next === "ROUTE64") {
    const status = await route64Status()
    if (!status.imported) return { ok: false, message: "Import a route64 .conf in Settings first." }
    if (!status.up) {
      const up = await bringUpRoute64()
      if (!up.ok) return up
    }
    return remember(await checkIp())
  }
  if (next === "MULLVAD" || next === "WINDSCRIBE") return remember(await rotateVpn(next))
  return { ok: true, message: "No proxy (NONE)." }
}

/** Undoes what the previous mode left running: the route64 tunnel and the VPN client connection. */
export async function leaveMode(previous: Mode, next: Mode) {
  if (previous === next) return
  if (previous === "WARP") {
    warpTunnel = false
    await WarpDirect.stop().catch(() => undefined)
  }
  if (previous === "ROUTE64") await bringDownRoute64()
  if (previous === "MULLVAD" || previous === "WINDSCRIBE") await disconnectClient(previous)
}

// The last IP each mode was seen with, shown when a check cannot reach the internet right now.
const known: Partial<Record<Mode, string>> = {}
/** Keeps the IP a mode is on and remembers the one it replaced as used. */
async function remember(result: Result) {
  const mode = getMode()
  // The IP being replaced must not come back from the next rotation, so it is remembered as used.
  if (result.ok && result.ip && result.ip !== known[mode]) {
    burn(known[mode])
    await save()
    // Connections still open through the door use the old IP or proxy; closing them moves OpenCode to the new one.
    dropGateTunnels()
  }
  if (result.ok && result.ip) known[mode] = result.ip
  return result
}

/** The exit IP as the internet sees it through the current mode (direct for NONE). */
export async function checkIp(): Promise<Result> {
  const mode = getMode()
  // Right after launch Tor may still be bootstrapping; wait for it instead of reporting a failure.
  if (mode === "TOR") await startTor()
  // The SOCKS bridge is what the service talks to, so it must exist even before a rotation picked an entry.
  if (mode === "SOCKS") startBridge(SOCKS_HTTP, () => parseSocks(load().socksCurrent ?? ""))
  const url = upstream()
  // A proxy mode without a proxy would answer with the real IP; that is not what OpenCode uses.
  if (mode === "PROXY" && !url) return { ok: false, message: "connecting…" }
  const res = await run("curl", ["-s", "-m", "10", ...(url ? ["-x", url] : []), TRACE])
  const ip = /^ip=(.+)$/m.exec(res.out)?.[1]
  // Saved mode WARP but the daemon is not connected yet (fresh launch): bring it up instead of waiting for a click.
  // The reconnect takes the lock too, so it can never race a rotation that starts in the same moment.
  if (!ip && mode === "WARP") {
    const release = lock()
    const up = release ? await connect().finally(release) : undefined
    if (up?.ok && up.ip) {
      const done = await remember(up)
      return { ok: true, ip: done.ip, message: "" }
    }
  }
  // The IP is shown on its own by the bar, so the message only says what else is going on.
  if (res.ok && ip) {
    known[mode] = ip
    return { ok: true, ip, message: autoNote ?? "" }
  }
  // Not reachable right now (still connecting, or rotating): show the IP OpenCode was last using, not an error.
  const last = known[mode]
  // While a rotation holds the lock the network is down on purpose. Reporting a failure here makes the window's
  // watchdog "heal" the connection and restart the service in the middle of the rotation, which is what broke it.
  if (locked)
    return { ok: true, ...(last ? { ip: last } : {}), message: autoNote || "changing the IP…" }
  return last ? { ok: false, ip: last, message: "not answering right now" } : { ok: false, message: "connecting…" }
}

// --- auto-rotate --------------------------------------------------------------------------------------------------

let locked = false
let lockedSince = 0
let lockedBy = ""
let lockEpoch = 0
let autoNote = ""

// A held lock has to expire: if the window that started the action is closed, or the app quits while a probe hangs,
// the release never runs and every later click answers "another action is still running". It must stay above the
// action timeout below (4 minutes): taking a live lock over would run two rotations at the same time, which is exactly
// the connection breakage the lock exists to prevent. Stop still frees it at once through forceUnlock().
const LOCK_TTL_MS = 5 * 60_000

/** One action at a time: a manual click and the watcher must never rotate the network at the same moment. */
export function lock(by = "an action") {
  if (locked) {
    if (Date.now() - lockedSince < LOCK_TTL_MS) return undefined
    // The holder never finished; take it over instead of blocking the app until a restart.
    console.warn(`infinite: releasing a stale lock held by ${lockedBy} for ${Math.round((Date.now() - lockedSince) / 1000)}s`)
  }
  lockEpoch += 1
  const epoch = lockEpoch
  locked = true
  lockedSince = Date.now()
  lockedBy = by
  let released = false
  return () => {
    if (released || epoch !== lockEpoch) return
    released = true
    locked = false
    lockedSince = 0
    lockedBy = ""
  }
}

/** Stops owning the lock even when the action that took it cannot finish. The next click is free at once. */
export function forceUnlock() {
  if (!locked) return ""
  const holder = lockHolder()
  lockEpoch += 1
  locked = false
  lockedSince = 0
  lockedBy = ""
  return holder
}

/** What is holding the lock, for the message and the log. Empty when nothing is. */
export function lockHolder() {
  if (!locked) return ""
  return `${lockedBy} (${Math.round((Date.now() - lockedSince) / 1000)}s)`
}

/** Rotate the network only; unlike "Reset limit" the session (auth.json) stays untouched. */
export const rotateOnly = () => rotate(getMode()).then(remember)

const PROBE_MODEL = "opencode/deepseek-v4.1-flash-free"
// Only what a new IP can lift. A budget or credit message is not one: it ends the hunt as a failed probe instead.
const PROBE_LIMIT = /free usage limit|rate limit|too many requests/i

/** Sessions created only to prove an IP; the limit watcher must not treat them as a chat to resume. */
const probing = new Set<string>()

/**
 * One cheap message on a throwaway chat. It goes through the running service, exactly like the user's chat: the same
 * account, model and proxy, so an IP that answers here is one the chat can use. (A standalone CLI process was tested
 * first, but it kept meeting the limit on IPs where the service answered, because it runs its own server.)
 */
export async function probeIp(command: readonly string[], model = PROBE_MODEL): Promise<"ok" | "limit" | "failed" | "retry"> {
  const sidecar = SidecarCredentials.get()
  if (!sidecar) return probeCli(command, model)
  const base = sidecar.url
  const headersFor = (url: string) => {
    const auth = SidecarCredentials.authorization(sidecar, url)
    return { "content-type": "application/json", ...(auth ? { Authorization: auth } : {}) }
  }
  const call = async (path: string, body?: unknown, method = body === undefined ? "GET" : "POST") => {
    const url = `${base}${path}`
    const res = await fetch(url, {
      method,
      headers: headersFor(url),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => undefined)
    return { ok: Boolean(res?.ok), status: res?.status, body: res?.ok ? await res.json().catch(() => undefined) : undefined }
  }
  const [providerID, ...rest] = model.split("/")
  const created = await call("/api/session", {
    title: "IP probe",
    model: providerID && rest.length ? { providerID, id: rest.join("/"), variant: "default" } : undefined,
  })
  const id = (created.body as { data?: { id?: string } } | undefined)?.data?.id
  if (!created.ok || !id) return "failed"
  probing.add(id)
  // A probe is disposable: delete it instead of leaving an archived session behind. If the server refuses the delete,
  // fall back to archiving so a failure never leaves the probe visible in the chat list.
  const discard = async () => {
    const removed = await call(`/api/session/${encodeURIComponent(id)}`, undefined, "DELETE")
    if (!removed.ok) await call(`/api/session/${encodeURIComponent(id)}`, { archived: true }, "PATCH").catch(() => undefined)
  }
  try {
    const sent = await call(`/api/session/${encodeURIComponent(id)}/prompt`, { text: "Reply with exactly the word: pong" })
    if (!sent.ok) return "failed"
    for (let i = 0; i < 80; i++) {
      await sleep(500)
      const messages = await call(`/api/session/${encodeURIComponent(id)}/message`)
      const list = (messages.body as { data?: unknown[] } | undefined)?.data
      if (!Array.isArray(list)) continue
      const errors = list.flatMap((item) => {
        const error = (item as { error?: { type?: string; message?: string } })?.error
        return error ? [error] : []
      })
      if (errors.some((error) => /free-limit/.test(error.type ?? "") || PROBE_LIMIT.test(error.message ?? ""))) return "limit"
      // The tunnel just changed under the probe; the same IP is usually fine on the next request.
      if (errors.some((error) => /transport/.test(error.type ?? "") || /ECONNRESET|ECONNREFUSED|network error/i.test(error.message ?? "")))
        return "retry"
      if (errors.length) return "failed"
      const text = list
        .flatMap((item) => ((item as { content?: { type?: string; text?: string }[] })?.content ?? []))
        .filter((part) => part.type === "text" && part.text?.trim())
        .map((part) => part.text)
        .join(" ")
      if (/pong/i.test(text)) return "ok"
    }
    return "failed"
  } finally {
    await discard()
    probing.delete(id)
  }
}

let probesCleaned = false

/**
 * Removes probe sessions left by earlier versions (archived but still stored). Only the exact throwaway title is
 * touched, so real chats are never deleted. Runs once per service connection, off the chat path.
 */
export async function cleanupProbeSessions(): Promise<number> {
  if (probesCleaned) return 0
  const sidecar = SidecarCredentials.get()
  if (!sidecar) return 0
  const base = sidecar.url
  const auth = SidecarCredentials.authorization(sidecar, `${base}/api/session`)
  const headers = { "content-type": "application/json", ...(auth ? { Authorization: auth } : {}) }
  // The list endpoint's `archived` filter is not uniform across server versions: ask for archived and for the normal
  // list, then de-duplicate. A probe created by a crashed run can be in either one.
  const lists = await Promise.all(
    ["?archived=true&limit=1000", "?limit=1000"].map((query) =>
      fetch(`${base}/api/session${query}`, { headers, signal: AbortSignal.timeout(15_000) })
        .then(async (response) =>
          response.ok
            ? ((await response.json().catch(() => undefined)) as { data?: { id?: string; title?: string }[] } | undefined)
            : undefined,
        )
        .catch(() => undefined),
    ),
  )
  const found = lists.flatMap((body) => body?.data ?? [])
  const stale = [...new Map(found.map((item) => [item.id, item])).values()].filter(
    (item) => item.title === "IP probe" && item.id && !probing.has(item.id),
  )
  probesCleaned = true
  let removed = 0
  for (const item of stale) {
    const url = `${base}/api/session/${encodeURIComponent(item.id!)}`
    const response = await fetch(url, { method: "DELETE", headers, signal: AbortSignal.timeout(15_000) }).catch(() => undefined)
    if (response?.ok) removed++
  }
  if (removed) console.info(`[probe] removed ${removed} temporary IP-check session(s)`)
  return removed
}

/** Fallback when no service is running yet: the standalone CLI, with its own server, through the same proxy. */
function probeCli(command: readonly string[], model: string) {
  return new Promise<"ok" | "limit" | "failed">((resolve) => {
    // --archived keeps the probe sessions out of the session list.
    const args = ["run", "--standalone", "--archived", "-m", model, "Reply with exactly the word: pong"]
    const proc = spawn(command[0]!, [...command.slice(1), ...args], {
      env: { ...process.env, ...proxyEnv(), OPENCODE_DISABLE_CHANNEL_DB: "1" },
      windowsHide: true,
      // stdin must be closed: `run` reads it when it is a pipe and would wait there until the timeout.
      stdio: ["ignore", "pipe", "pipe"],
    })
    let out = ""
    let err = ""
    proc.stdout.on("data", (chunk) => (out += chunk))
    proc.stderr.on("data", (chunk) => (err += chunk))
    const timer = setTimeout(() => proc.kill(), 60_000)
    proc.once("error", () => resolve("failed"))
    proc.once("close", (code) => {
      clearTimeout(timer)
      // Only the answer that was asked for proves the IP works; only a limit text proves it is burned.
      if (code === 0 && /pong/i.test(out)) return resolve("ok")
      resolve(PROBE_LIMIT.test(err) || PROBE_LIMIT.test(out) ? "limit" : "failed")
    })
  })
}

/** Rotates until a probe on a throwaway session gets an answer, so the chat only ever meets a working IP. */
export async function huntIp(command: readonly string[], forceProbe = false, model?: string): Promise<Result> {
  const result = await hunt(command, forceProbe, model)
  // A failure ends here; after a success the caller still resumes the waiting chats and reports that itself.
  if (!result.ok) autoStatus(`auto-rotate failed: ${result.message}`, true)
  return result
}

/** What the bar shows about Auto-rotate: only what has really happened, with the time once it is over. */
export function autoStatus(text: string, done = false) {
  autoNote = done ? `${text} (${new Date().toLocaleTimeString()})` : text
}

async function hunt(command: readonly string[], forceProbe = false, model?: string): Promise<Result> {
  const chain = [getMode(), ...failover()]
  // None has no IP to change: probing it again would only spend free messages.
  if (chain.length === 1 && getMode() === "NONE")
    return { ok: false, message: "pick WARP, Tor or Proxy first (None cannot change the IP)" }
  // A dead free proxy fails the probe without being a limit, so Proxy keeps trying; elsewhere two in a row mean the probe is broken.
  const max = load().attempts
  const brokenMax = () => (getMode() === "PROXY" ? max : 2)
  let broken = 0
  let rotateFails = 0
  let stage = 0
  for (let attempt = 1; attempt <= max; attempt++) {
    const mode = chain[stage]!
    // The fallback chain only moves on when the current mode gives nothing; a switch is one attempt less.
    if (mode !== getMode()) {
      autoStatus(`switching to ${LABELS[mode]} (${stage + 1}/${chain.length})…`)
      const applied = await applyMode(mode)
      if (!applied.ok) {
        if (++stage >= chain.length) return applied
        continue
      }
      refillPoolIfProxy()
    }
    autoStatus(`changing the IP - attempt ${attempt}/${max}…`)
    // A registration can land on the shared exit the chat is already using: ask for another one before probing it.
    const before = known[getMode()]
    let net = await rotateOnly()
    // One failed rotation can be a slow WARP registration; two in a row mean the network itself is down.
    if (!net.ok) {
      if (++rotateFails < 2) continue
      if (++stage >= chain.length) return net
      rotateFails = 0
      continue
    }
    rotateFails = 0
    if (net.ok && mode === "WARP" && net.ip && net.ip === before && (await warp("status")).ok) {
      // Built-in WARP handed back the same exit; its next registrations tend to do the same. The client rotates through
      // new IPv6 exits, so switch the tunnel over for this rotation without restarting the service.
      console.info(`[auto-rotate] built-in WARP kept ${net.ip}; switching to the Cloudflare client for rotation`)
      preferWarpClient = true
      const client = await newWarpRegistration()
      if (client.ok) net = client
      else preferWarpClient = false
    }
    if (net.ip && (net.ip === before || isBurned(net.ip))) {
      console.info(`[auto-rotate] try ${attempt} got an IP already used (${net.ip})`)
      continue
    }
    // Fast mode: the new IP is used at once. A limit always proves it on the temporary chat instead.
    if (load().fast && !forceProbe) {
      console.info(`[auto-rotate] fast mode: ${net.ip} used without a probe`)
      return { ...net, message: `${net.message} - not checked (fast mode)` }
    }
    autoStatus(`testing ${net.ip ?? "the new IP"} on a temporary session - attempt ${attempt}/${max}…`)
    const probeStart = Date.now()
    // Two answers in a row, not one: shared WARP IPs often have a single free message left, which one probe spends,
    // and the chat's "continue" then meets the limit (seen 3 times out of 3 in a live run).
    let state = await probeIp(command, model)
    // A connection reset is the tunnel changing, not a spent IP: retry it once before spending an attempt.
    if (state === "retry") {
      await sleep(700)
      state = await probeIp(command, model)
      if (state === "retry") state = "failed"
    }
    console.info(`[auto-rotate] try ${attempt} ${net.ip}: ${state} (probe ${((Date.now() - probeStart) / 1000).toFixed(1)}s)`)
    if (state === "ok") return { ...net, message: `${net.message} - works after ${attempt} ${attempt === 1 ? "try" : "tries"}` }
    if (state === "limit" && mode === "WARP" && warpTunnel && (await warp("status")).ok) {
      // The built-in registrations all landed on spent IPv6 exits. The Cloudflare client rotates through a different
      // pool, so hand the tunnel over instead of spending the remaining attempts on the same blocks.
      console.info("[auto-rotate] built-in WARP exits are spent; switching to the Cloudflare client")
      preferWarpClient = true
      await WarpDirect.stop()
      warpTunnel = false
      dropGateTunnels()
    }
    broken = state === "failed" ? broken + 1 : 0
    if (broken >= brokenMax()) {
      if (++stage >= chain.length) return { ok: false, message: "the IP probe failed for a reason that is not a limit" }
      broken = 0
    }
  }
  return { ok: false, message: `no free IP after ${max} tries` }
}

// What the server calls a limit: see toSessionError in packages/core/src/session/to-session-error.ts. Only the free
// allowance counts. A rate limit (429) passes by itself and may come from the user's own provider, and account
// budgets (Go, ChatGPT, quota) do not change with the IP: rotating for those would be a false alarm.
const LIMIT_ERROR = "provider.free-limit"
// An event older than this was replayed by a reconnect, not raised now.
const LIMIT_FRESH_MS = 60_000
/** When each chat last got "continue" from Auto-rotate. */
const resumedAt = new Map<string, number>()
// The renderer reports every limit it sees, including a replay or the twin of an event the stream already handled.
// Right after a "continue" only the stream (it carries the event time) may start another rotation for that chat.
const RENDERER_QUIET_MS = 5_000

/** The session a server-sent event block reports as stopped by a limit, `""` when it names none, else undefined. */
/**
 * True for a fresh "retry scheduled" event caused by the free limit: the chat is waiting to resend on its own, so only
 * the IP has to change, with no probe and no "continue".
 */
export function limitRetry(block: string) {
  const event = sseEvent(block)
  if (event?.type !== "session.retry.scheduled" || event.data?.error?.type !== LIMIT_ERROR) return false
  return typeof event.created !== "number" || Date.now() - event.created <= LIMIT_FRESH_MS
}

function sseEvent(block: string) {
  const data = block
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("")
  try {
    return JSON.parse(data)
  } catch {
    return undefined
  }
}

export function limitSession(block: string) {
  const event = sseEvent(block)
  if (event?.type !== "session.step.failed" && event?.type !== "session.error") return undefined
  // v2 events carry the error in `data`, the older ones in `properties`.
  const body = event.data ?? event.properties
  if (body?.error?.type !== LIMIT_ERROR) {
    // Nothing rotates for another error. This line records what the running CLI did send, so a limit that stops
    // rotating can be identified from the log alone.
    console.info("[auto-rotate] error seen", {
      type: body?.error?.type,
      message: String(body?.error?.message ?? "").slice(0, 200),
    })
    return undefined
  }
  if (typeof event.created === "number" && Date.now() - event.created > LIMIT_FRESH_MS) return undefined
  const id = typeof body.sessionID === "string" ? body.sessionID : ""
  // A limit raised before the last "continue" belongs to the failure that "continue" already answered (a replay
  // after a reconnect or restart): it must not send the chat another one.
  if (typeof event.created === "number" && event.created < (resumedAt.get(id) ?? 0)) return undefined
  return id
}

/** Chats that reached the limit and are waiting for the next working IP. */
export const pending = new Set<string>()

/** The provider/model the chat itself uses, so the probe tests the same allowance and not another provider's. */
export async function sessionModel(sessionID: string) {
  if (!sessionID) return undefined
  const sidecar = SidecarCredentials.get()
  if (!sidecar) return undefined
  const url = `${sidecar.url}/api/session/${encodeURIComponent(sessionID)}`
  const auth = SidecarCredentials.authorization(sidecar, url)
  const res = await fetch(url, { headers: auth ? { Authorization: auth } : {} }).catch(() => undefined)
  if (!res?.ok) return undefined
  const body = (await res.json().catch(() => undefined)) as { data?: { model?: { providerID?: string; id?: string } } } | undefined
  const model = body?.data?.model
  return model?.providerID && model.id ? `${model.providerID}/${model.id}` : undefined
}

const AUTO_RESUME_TEXT =
  "The free usage limit was hit. The IP has been changed and the limit is gone. Continue the previous request from where it stopped, without repeating completed work."

function assistantHasOutput(raw: any, m: any): boolean {
  const parts: any[] = Array.isArray(m?.content) ? m.content : Array.isArray(raw?.parts) ? raw.parts : []
  const tokOut = Number(m?.tokens?.output ?? 0) + Number(m?.tokens?.reasoning ?? 0)
  const hasContent = parts.some(
    (p) =>
      p &&
      (p.type === "tool" ||
        ((p.type === "text" || p.type === "reasoning") && String(p.text ?? "").trim().length > 0)),
  )
  const hasDirectText = String(m?.text ?? "").trim().length > 0
  return tokOut > 0 || hasContent || hasDirectText
}

/**
 * Finds the earliest trailing barren auto-resume message ID that produced zero output tokens/content. Only a
 * synthetic auto-resume opens the reverted range: a user prompt is never the boundary, because the revert deletes
 * every message from it onwards.
 */
export function findTrailingBarrenResumeId(msgs: unknown[]): string | undefined {
  let earliestBarrenId: string | undefined = undefined

  for (let i = msgs.length - 1; i >= 0; i--) {
    const raw = msgs[i] as any
    const m = raw?.info ?? raw
    const mType = m?.type ?? m?.role
    const rawText = String(m?.text ?? "").trim()
    const mText = rawText.toLowerCase()

    if (mType === "user") {
      // Never a boundary: reverting from a user prompt deletes what the user typed. A plain "continue" sent by an
      // older build is still walked over, because the auto-resume that opened the run is synthetic.
      const hasExtras = Boolean(m?.files?.length || m?.agents?.length || m?.skills?.length)
      if (mText === "continue" && !hasExtras) continue
      break
    }

    if (mType === "synthetic") {
      const isAutoResume = Boolean(m?.metadata?.autoResume) || rawText === AUTO_RESUME_TEXT
      if (isAutoResume && m?.id) {
        earliestBarrenId = String(m.id)
        continue
      }
      break
    }

    if (mType === "assistant") {
      if (assistantHasOutput(raw, m)) break
      // A turn with no finish and no error is still streaming; it must not be reverted under the model's feet.
      const isEmptyFailedOrRetrying = Boolean(m?.error) || Boolean(m?.retry) || m?.finish === "error"
      if (isEmptyFailedOrRetrying) continue
      break
    }

    if (mType === "idle") {
      if (m?.outcome === "failed" || Boolean(m?.error)) continue
      break
    }

    break
  }

  return earliestBarrenId
}

/** Reverts trailing barren resume attempts (that produced zero output tokens) before sending another resume. */
export async function cleanTrailingRetries(sessionID: string): Promise<boolean> {
  const sidecar = SidecarCredentials.get()
  if (!sidecar || !sessionID) return false
  try {
    const baseUrl = `${sidecar.url}/api/session/${encodeURIComponent(sessionID)}`
    const auth = SidecarCredentials.authorization(sidecar, baseUrl)
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(auth ? { Authorization: auth } : {}),
    }
    const res = await fetch(`${baseUrl}/message?limit=100&order=desc`, {
      headers,
      signal: AbortSignal.timeout(15_000),
    }).catch(() => undefined)
    if (!res?.ok) return false
    const json = (await res.json().catch(() => undefined)) as { data?: unknown[] } | unknown[] | undefined
    const rawMsgs = Array.isArray(json) ? json : (json?.data ?? [])
    if (!Array.isArray(rawMsgs) || !rawMsgs.length) return false

    // order=desc is newest-first; reverse to chronological (oldest-first)
    const targetId = findTrailingBarrenResumeId([...rawMsgs].reverse())
    if (!targetId) return false

    const stage = await fetch(`${baseUrl}/revert/stage`, {
      method: "POST",
      headers,
      body: JSON.stringify({ messageID: targetId, files: false }),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => undefined)
    if (!stage?.ok) {
      console.info(`[infinite] could not stage the clearing of the failed resume ${targetId} (${stage?.status ?? "no answer"})`)
      return false
    }
    const commit = await fetch(`${baseUrl}/revert/commit`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15_000),
    }).catch(() => undefined)
    // A staged revert that never commits leaves the session marked, so say so instead of reporting a clean-up.
    if (!commit?.ok) {
      console.warn(`[infinite] the failed resume ${targetId} was staged but not cleared (${commit?.status ?? "no answer"})`)
      return false
    }
    console.info(`[infinite] cleared the failed resume ${targetId} from ${sessionID}`)
    return true
  } catch (error) {
    console.warn(`[infinite] clearing the failed resume failed: ${error instanceof Error ? error.message : String(error)}`)
    return false
  }
}

/** Resumes a session after the IP changed. Synthetic input is hidden in the timeline, so no user "continue" appears. */
export async function resumeSession(sessionID: string) {
  if (!sessionID) return false
  resumedAt.set(sessionID, Date.now())
  await cleanTrailingRetries(sessionID).catch(() => undefined)
  // After a service restart the new one needs a moment before it accepts requests.
  for (let attempt = 0; attempt < 20; attempt++) {
    const sidecar = SidecarCredentials.get()
    const url = sidecar && `${sidecar.url}/api/session/${encodeURIComponent(sessionID)}/synthetic`
    const auth = url && SidecarCredentials.authorization(sidecar, url)
    const res = url
      ? await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...(auth ? { Authorization: auth } : {}) },
          body: JSON.stringify({ text: AUTO_RESUME_TEXT, metadata: { autoResume: true } }),
        }).catch(() => undefined)
      : undefined
    if (res?.ok) return true
    if (res && res.status < 500) break
    await sleep(500)
  }
  return false
}

/**
 * Whether a limit or connection event may rotate now. Pure, so the rules are tested without Electron.
 * A busy lock or the 3 s window retries only while chats are waiting; 10 rotations in a row pause for 3 minutes.
 */
export function decide(state: {
  now: number
  last: number
  streak: number
  locked: boolean
  pending: boolean
}): { run: boolean; pause?: boolean; retryMs?: number } {
  const { now, last, streak, locked, pending } = state
  if (locked) return { run: false, retryMs: pending ? 2_000 : undefined }
  // A fresh IP can be burned too (WARP needed 4 tries in a test): repeat quickly, but not forever.
  if (now - last < 3_000) return { run: false, retryMs: pending ? 3_000 - (now - last) : undefined }
  if (streak >= 10) return { run: false, pause: true, retryMs: pending ? 180_000 : undefined }
  return { run: true }
}

/** Watches the service's event stream and the connection; `rotateNow` runs the rotation and resumes the session. */
export function startWatch(rotateNow: (sessionID: string) => void, swapNow: () => void) {
  let last = 0
  let streak = 0
  let fails = 0
  let swapped = 0
  // The chat is retrying a spent free allowance by itself: change the IP under it. Each failed retry asks again; one
  // already running (or just finished, within 3 s) answers them all.
  const swap = () => {
    if (!load().auto || locked || Date.now() - swapped < 3_000) return
    swapped = Date.now()
    autoStatus("free limit reached, changing the IP while the chat waits…")
    swapNow()
  }
  const trigger = (why: string, sessionID = "", fromStream = false) => {
    // The throwaway chats that prove an IP also meet the limit; they are not chats to resume.
    if (sessionID && probing.has(sessionID)) return
    if (sessionID && !fromStream && Date.now() - (resumedAt.get(sessionID) ?? 0) < RENDERER_QUIET_MS) return
    const now = Date.now()
    if (!load().auto) return
    // Every chat that hit the limit is kept, even while a rotation is running; the finished rotation resumes them all.
    if (sessionID) pending.add(sessionID)
    if (now - last > 180_000) streak = 0
    const decision = decide({ now, last, streak, locked, pending: pending.size > 0 })
    // A chat waiting behind a rotation is retried when the window opens, so it is never dropped.
    if (decision.retryMs !== undefined) return void setTimeout(() => trigger(why), decision.retryMs)
    if (!decision.run) {
      if (decision.pause) autoNote = "auto-rotate paused: 10 rotations in a row, it tries again in 3 minutes"
      return
    }
    last = now
    streak++
    autoStatus(`${why}, changing the IP…`)
    rotateNow(sessionID)
  }

  // A dead free proxy or a dropped tunnel looks like two failed checks in a row, about 30 s.
  // Without Auto-rotate a dead proxy of the user's own list is still replaced: that costs no free messages.
  const ownList = () => (load().mode === "PROXY" && !!load().custom) || load().mode === "SOCKS"
  setInterval(async () => {
    if (load().mode === "NONE" || locked || (!load().auto && !ownList())) return
    fails = (await checkIp()).ok ? 0 : fails + 1
    if (fails < 2) return
    fails = 0
    if (load().auto) return trigger("connection lost")
    const release = lock()
    if (!release) return
    autoStatus("the proxy stopped answering, moving to the next one…")
    const result = await rotateOnly().finally(release)
    autoStatus(result.ok ? "moved to the next proxy" : result.message, true)
  }, 15_000)

  const listen = async () => {
    const sidecar = SidecarCredentials.get()
    const url = sidecar && `${sidecar.url}/api/event`
    const auth = url && SidecarCredentials.authorization(sidecar, url)
    if (!url) return sleep(1000)
    const res = await fetch(url, { headers: auth ? { Authorization: auth } : {} })
    if (!res.body) return
    const decoder = new TextDecoder()
    let buffer = ""
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      const blocks = buffer.split("\n\n")
      buffer = blocks.pop() ?? ""
      for (const block of blocks) {
        if (limitRetry(block)) swap()
        const session = limitSession(block)
        if (session !== undefined) trigger("limit reached", session, true)
      }
    }
  }
  void (async () => {
    for (;;) {
      await listen().catch(() => undefined)
      await sleep(1000)
    }
  })()
  // The renderer reports limits too (it sees the same event); both paths share the dedupe above.
  return trigger
}
