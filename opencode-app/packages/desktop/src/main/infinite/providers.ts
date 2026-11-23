import { app } from "electron"
import { execFile } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises"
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

async function writeConfig(file: string, config: Config) {
  await mkdir(path.dirname(file), { recursive: true })
  if (await readFile(file).then(() => true).catch(() => false))
    await copyFile(file, `${file}.bak-infinite-providers-${new Date().toISOString().replace(/[:.]/g, "-")}`)
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, "utf8")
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

/** Merges the shipped definitions and the two keys into opencode.json. Blank keys keep an existing one. */
export async function saveProviders(input: Setup) {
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
  omnirouteSettings.baseURL = omnirouteUrl || defaultUrl
  if (omnirouteKey) omnirouteSettings.apiKey = omnirouteKey
  else if (typeof existingOmniSettings.apiKey === "string") omnirouteSettings.apiKey = existingOmniSettings.apiKey
  omniroute.settings = omnirouteSettings
  providers.omniroute = omniroute

  config.providers = providers
  delete config.provider
  await writeConfig(file, config)

  return {
    ok: true,
    message: `Providers saved in ${file}. DeepAI: ${providers.deepai ? "listed" : "missing"}; OmniRoute: ${providers.omniroute ? "listed" : "missing"}.`,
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
