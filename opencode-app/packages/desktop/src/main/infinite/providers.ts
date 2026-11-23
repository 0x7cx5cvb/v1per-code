import { app } from "electron"
import { execFile } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { createServer } from "node:http"
import { chmod, copyFile, mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * Provider setup that does not depend on the bundled CLI. The desktop normally runs the official CLI (so the free
 * tier accepts it), and that CLI has no DeepAI/OmniRoute plugins. The definitions live in a profile shipped with the
 * app and are merged into the normal opencode.json on startup, so both providers are listed on every computer. The
 * account keys stay per user; the wizard fills them in.
 *
 * `providers` is the real key in opencode.json. Older 2.2.26 builds wrote the singular `provider`, which the official
 * CLI ignores; `migrate()` moves those entries back.
 */

export type Setup = {
  readonly deepaiKey: string
  readonly omnirouteUrl: string
  readonly omnirouteKey: string
}

type Provider = Record<string, unknown>
type Config = { providers?: Record<string, Provider>; provider?: Record<string, Provider>; [key: string]: unknown }
type Profile = { provider: { deepai?: Provider; omniroute?: Provider } }

const PROFILE_FILE = "provider-profile.json"
const DEEPAI_MODEL_BASE = "https://api.deepai.org/deepai_code"
const LOGIN_TIMEOUT_MS = 5 * 60_000
const profilePath = () => path.join(app.getAppPath(), "resources", PROFILE_FILE)

const configDirectory = () => path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config"), "opencode")

async function configPath() {
  const directory = configDirectory()
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    const file = path.join(directory, name)
    if (await readFile(file).then(() => true).catch(() => false)) return file
  }
  return path.join(directory, "opencode.json")
}

async function readConfig(file: string): Promise<Config> {
  const text = await readFile(file, "utf8").catch(() => "")
  if (!text.trim()) return {}
  try {
    const parsed = JSON.parse(text) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Config) : {}
  } catch {
    throw new Error(`opencode.json is not valid JSON: ${file}`)
  }
}

async function readProfile(): Promise<Profile> {
  const profile = JSON.parse(await readFile(profilePath(), "utf8")) as Profile
  if (!profile?.provider) throw new Error("The provider profile shipped with the app is missing.")
  return profile
}

const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

const providerMap = (value: unknown) => {
  const result: Record<string, Provider> = {}
  for (const [id, entry] of Object.entries(record(value))) result[id] = record(entry)
  return result
}

const normalizeUrl = (value: string) => {
  const trimmed = value.trim().replace(/\/+$/, "")
  return /^https?:\/\/[^\s/]+/i.test(trimmed) ? trimmed : ""
}

/** The official schema uses `providers`; older builds wrote `provider`. Keep both sources and move to the real key. */
function migrate(config: Config) {
  const current = providerMap(config.providers)
  const legacy = providerMap(config.provider)
  const providers = Object.keys(legacy).length ? { ...legacy, ...current } : current
  if (Object.keys(legacy).length) {
    config.providers = providers
    delete config.provider
  }
  return providers
}

function mergeProvider(base: unknown, existing: unknown): Provider {
  const defaults = structuredClone(record(base))
  const current = record(existing)
  const merged: Provider = { ...defaults, ...current }
  merged.settings = { ...record(defaults.settings), ...record(current.settings) }
  merged.headers = { ...record(defaults.headers), ...record(current.headers) }
  if (Object.keys(record(current.models)).length) merged.models = current.models
  return merged
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

function run(file: string, args: string[]) {
  return new Promise<string>((resolve) => {
    execFile(file, args, { timeout: 5_000, windowsHide: true }, (error, stdout) => resolve(error ? "" : stdout))
  })
}

/**
 * The machine value DeepAI hashes. It must be the computer running the app; copying the header from the machine that
 * created the profile would make every install look like the same computer.
 */
async function machineValue() {
  const override = process.env.OPENCODE_DEEPAI_MACHINE?.trim()
  if (override) return override
  if (process.platform === "win32") {
    const product = await run("powershell", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "(Get-CimInstance Win32_ComputerSystemProduct).UUID",
    ])
    const fromProduct = UUID.exec(product)?.[0]?.toLowerCase()
    if (fromProduct && !/^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(fromProduct)) return fromProduct
    const guid = await run("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"])
    return /MachineGuid\s+REG_SZ\s+(\S+)/.exec(guid)?.[1]?.toLowerCase()
  }
  if (process.platform === "darwin") {
    const ioreg = await run("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"])
    return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(ioreg)?.[1]?.toLowerCase()
  }
  for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
    const value = (await readFile(file, "utf8").catch(() => "")).trim().toLowerCase()
    if (/^[0-9a-f]{32}$/.test(value) && !/^0+$/.test(value)) return value
  }
  return undefined
}

/** Per-computer attribution DeepAI expects on every call. */
async function deepaiHeaders(existing: unknown) {
  const headers = record(existing)
  headers["X-DeepAI-Code-Theos"] = typeof headers["X-DeepAI-Code-Theos"] === "string" ? headers["X-DeepAI-Code-Theos"] : "7"
  headers["X-DeepAI-Code-Instance"] =
    typeof headers["X-DeepAI-Code-Instance"] === "string" && /^[0-9a-f]{32}$/i.test(headers["X-DeepAI-Code-Instance"])
      ? headers["X-DeepAI-Code-Instance"]
      : randomBytes(16).toString("hex")
  const machine = await machineValue()
  if (machine) headers["X-DeepAI-Code-Machine"] = createHash("sha256").update(machine).digest("hex")
  else delete headers["X-DeepAI-Code-Machine"]
  return headers
}

const BACKUP_SUFFIX = ".bak-infinite-providers-"
const BACKUP_KEEP = 3

/** The file holds API keys, so only the current user may read it (same icacls pattern as route64.conf). */
async function restrict(file: string) {
  if (process.platform === "win32") {
    await run("icacls", [file, "/inheritance:r", "/grant:r", `${os.userInfo().username}:F`])
    return
  }
  await chmod(file, 0o600)
}

/** Backups hold the same keys, so keep only the newest few instead of growing forever. Names sort by timestamp. */
async function pruneBackups(directory: string, name: string) {
  const prefix = `${name}${BACKUP_SUFFIX}`
  const backups = (await readdir(directory).catch(() => [] as string[])).filter((entry) => entry.startsWith(prefix)).sort()
  for (const stale of backups.slice(0, Math.max(0, backups.length - BACKUP_KEEP)))
    await unlink(path.join(directory, stale)).catch(() => {})
}

async function writeConfig(file: string, config: Config) {
  await mkdir(path.dirname(file), { recursive: true })
  if (await readFile(file).then(() => true).catch(() => false)) {
    const backup = `${file}${BACKUP_SUFFIX}${new Date().toISOString().replace(/[:.]/g, "-")}`
    await copyFile(file, backup)
    await restrict(backup)
    await pruneBackups(path.dirname(file), path.basename(file))
  }
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
  await restrict(file)
}

/**
 * Adds the shipped definitions to opencode.json when they are missing. Existing providers, keys, custom URLs and
 * model lists are never overwritten. Runs before the background service starts, so the official CLI lists DeepAI and
 * OmniRoute even on a fresh computer with no config of its own.
 */
export async function ensureProviders() {
  const file = await configPath()
  const config = await readConfig(file)
  const profile = await readProfile()
  const providers = migrate(config)
  const added: string[] = []

  for (const id of ["deepai", "omniroute"] as const) {
    if (providers[id]) continue
    const definition = structuredClone(profile.provider[id] ?? {})
    if (id === "deepai") {
      // The profile was exported from one computer. A copied instance id or machine digest would make every
      // install look like that computer; generate the instance here and hash this machine instead.
      const headers = record(definition.headers)
      delete headers["X-DeepAI-Code-Instance"]
      delete headers["X-DeepAI-Code-Machine"]
      definition.headers = await deepaiHeaders(headers)
    }
    providers[id] = definition
    added.push(id)
  }

  if (added.length || "provider" in config) {
    config.providers = providers
    delete config.provider
    await writeConfig(file, config)
  }

  return { file, added }
}

const modelLimit = (value: unknown) => {
  const number = typeof value === "number" ? value : Number(value)
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 128_000
}

/** Ask the configured OmniRoute (local or remote) for its real model list. */
async function fetchOmniRouteModels(baseURL: string, key: string) {
  const candidates = /\/v1\/?$/i.test(baseURL) ? [baseURL] : [baseURL, `${baseURL}/v1`]
  let lastError = ""
  for (const candidate of candidates) {
    try {
      const response = await fetch(`${candidate}/models`, {
        headers: { accept: "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        signal: AbortSignal.timeout(20_000),
      })
      if (!response.ok) {
        lastError = `HTTP ${response.status}`
        continue
      }
      const body = (await response.json()) as { data?: unknown }
      const list = Array.isArray(body.data) ? body.data : []
      const models: Record<string, Provider> = {}
      for (const item of list) {
        const entry = record(item)
        const id = typeof entry.id === "string" ? entry.id.trim() : ""
        if (!id || /\s/.test(id)) continue
        const context = modelLimit(entry.context_length ?? entry.context_window ?? record(entry.limit).context)
        models[id] = {
          name: id,
          limit: { context, output: 16_384 },
          capabilities: { tools: true, input: ["text"], output: ["text"], temperature: true },
          variants: [],
        }
      }
      if (Object.keys(models).length) return { baseURL: candidate, models }
      lastError = "empty model list"
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(lastError || "model list unavailable")
}

const loginPage = (title: string, message: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body style="font-family:system-ui,sans-serif;max-width:520px;margin:12vh auto;padding:0 24px;color:#171717"><h1 style="font-size:22px">${title}</h1><p style="font-size:15px;line-height:1.5">${message}</p></body></html>`

/**
 * DeepAI's sign-in is the same loopback exchange its own desktop app uses: open the browser, receive the one-time
 * code on 127.0.0.1, exchange it for a long-lived API key, and store that key in opencode.json. Keeping OAuth in the
 * desktop app makes it work with the official CLI, which has no DeepAI plugin.
 */
export async function deepaiLogin(
  openExternal?: (url: string) => Promise<void>,
): Promise<{ ok: boolean; message: string }> {
  const open =
    openExternal ??
    (async (url: string) => {
      const { shell } = await import("electron")
      await shell.openExternal(url)
    })
  const state = randomBytes(32).toString("hex")
  const code = await new Promise<string>((resolve, reject) => {
    let settled = false
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1")
      if (request.method !== "GET" || url.pathname !== "/auth-callback") {
        response.writeHead(404).end()
        return
      }
      const value = url.searchParams.get("code")
      const failure =
        url.searchParams.get("state") !== state
          ? "Invalid sign-in state. Start the DeepAI login again."
          : !value
            ? "DeepAI did not return a code. Start the login again."
            : undefined
      response.writeHead(failure ? 400 : 200, { "Content-Type": "text/html; charset=utf-8" })
      response.end(
        failure
          ? loginPage("DeepAI sign-in failed", failure)
          : loginPage("DeepAI connected", "You can close this window and return to OpenCode."),
      )
      finish(failure ? new Error(failure) : undefined, value ?? undefined)
    })
    const timer = setTimeout(() => finish(new Error("DeepAI sign-in timed out. Start it again.")), LOGIN_TIMEOUT_MS)
    function finish(error?: Error, value?: string) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      server.close()
      if (error) reject(error)
      else resolve(value ?? "")
    }
    server.once("error", (error) => finish(error))
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      if (!address || typeof address === "string") return finish(new Error("Could not open the DeepAI sign-in port."))
      const url = `${DEEPAI_MODEL_BASE}/desktop_auth/?${new URLSearchParams({ state, port: String(address.port) })}`
      void open(url).catch((error) => finish(error instanceof Error ? error : new Error(String(error))))
    })
  })

  let response: Response
  try {
    response = await fetch(`${DEEPAI_MODEL_BASE}/desktop_auth/exchange/`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    return { ok: false, message: `DeepAI sign-in exchange failed: ${error instanceof Error ? error.message : String(error)}` }
  }

  if (response.status === 400 || response.status === 401)
    return { ok: false, message: "That DeepAI sign-in link expired or was already used. Start the login again." }
  if (!response.ok) return { ok: false, message: `DeepAI sign-in failed (${response.status}).` }

  let body: { api_key?: unknown; username?: unknown }
  try {
    body = (await response.json()) as typeof body
  } catch {
    return { ok: false, message: "DeepAI returned an invalid sign-in response." }
  }
  if (typeof body.api_key !== "string" || !body.api_key.trim())
    return { ok: false, message: "DeepAI did not return an account key." }

  const saved = await saveProviders({ deepaiKey: body.api_key, omnirouteUrl: "", omnirouteKey: "" }, { refreshOmni: false })
  const username = typeof body.username === "string" && body.username ? ` (${body.username})` : ""
  return { ok: saved.ok, message: saved.ok ? `DeepAI connected${username}.` : saved.message }
}

/** Merges the shipped definitions and the two keys into opencode.json. Blank keys keep an existing one. */
export async function saveProviders(input: Setup, options: { refreshOmni?: boolean } = {}) {
  const file = await configPath()
  const config = await readConfig(file)
  const profile = await readProfile()
  const providers = migrate(config)
  const deepaiKey = input.deepaiKey.trim()
  const omnirouteKey = input.omnirouteKey.trim()
  const omnirouteUrl = normalizeUrl(input.omnirouteUrl) || (await providerStatus()).omnirouteUrl

  const existingDeepAI = record(providers.deepai)
  const existingDeepAISettings = record(existingDeepAI.settings)
  const deepai = mergeProvider(profile.provider.deepai, existingDeepAI)
  const deepaiSettings = record(deepai.settings)
  if (deepaiKey) deepaiSettings.apiKey = deepaiKey
  else if (typeof existingDeepAISettings.apiKey === "string") deepaiSettings.apiKey = existingDeepAISettings.apiKey
  const headers = await deepaiHeaders(deepai.headers)
  if (typeof deepaiSettings.apiKey === "string" && deepaiSettings.apiKey) headers["api-key"] = deepaiSettings.apiKey
  else delete headers["api-key"]
  deepai.settings = deepaiSettings
  deepai.headers = headers
  providers.deepai = deepai

  const existingOmni = record(providers.omniroute)
  const existingOmniSettings = record(existingOmni.settings)
  const omniroute = mergeProvider(profile.provider.omniroute, existingOmni)
  const omnirouteSettings = record(omniroute.settings)
  const defaultUrl = typeof omnirouteSettings.baseURL === "string" ? omnirouteSettings.baseURL : ""
  const targetUrl = omnirouteUrl || defaultUrl
  const targetKey =
    omnirouteKey || (typeof existingOmniSettings.apiKey === "string" ? existingOmniSettings.apiKey : "")
  let modelNote = ""
  if (targetUrl && options.refreshOmni !== false) {
    try {
      const live = await fetchOmniRouteModels(targetUrl, targetKey)
      omnirouteSettings.baseURL = live.baseURL
      omniroute.models = live.models
      modelNote = ` ${Object.keys(live.models).length} models read from ${live.baseURL}.`
    } catch (error) {
      omnirouteSettings.baseURL = targetUrl
      modelNote = ` The model list could not be read (${error instanceof Error ? error.message : String(error)}); keeping the shipped list.`
    }
  } else omnirouteSettings.baseURL = targetUrl
  if (targetUrl && options.refreshOmni === false) omnirouteSettings.baseURL = targetUrl
  if (targetKey) omnirouteSettings.apiKey = targetKey
  omniroute.settings = omnirouteSettings
  providers.omniroute = omniroute

  config.providers = providers
  delete config.provider
  await writeConfig(file, config)

  return {
    ok: true,
    message: `Providers saved in ${file}. DeepAI: ${providers.deepai ? "listed" : "missing"}; OmniRoute: ${providers.omniroute ? "listed" : "missing"}.${modelNote}`,
  }
}

export async function providerStatus() {
  const file = await configPath()
  const config = await readConfig(file)
  const providers = record(config.providers ?? config.provider)
  const deepai = record(providers.deepai)
  const deepaiSettings = record(deepai.settings)
  const omniroute = record(providers.omniroute)
  const settings = record(omniroute.settings)
  return {
    deepai: Boolean(providers.deepai),
    deepaiKey: typeof deepaiSettings.apiKey === "string" && deepaiSettings.apiKey.length > 0,
    omniroute: Boolean(providers.omniroute),
    omnirouteKey: typeof settings.apiKey === "string" && settings.apiKey.length > 0,
    omnirouteUrl: typeof settings.baseURL === "string" ? settings.baseURL : "",
  }
}
