import { app } from "electron"
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

/**
 * Provider setup that does not depend on the bundled CLI. The desktop normally runs the official CLI (so the free tier
 * accepts it), and that CLI has no DeepAI/OmniRoute plugins. The definitions live in a profile shipped with the app;
 * the user only supplies the account keys here, and the profile is merged into the normal opencode.json.
 */

export type Setup = {
  readonly deepaiKey: string
  readonly omnirouteUrl: string
  readonly omnirouteKey: string
}

type Provider = Record<string, unknown>
type Config = { provider?: Record<string, Provider>; providers?: Record<string, Provider>; [key: string]: unknown }
type Profile = { provider: { deepai?: Provider; omniroute?: Provider } }

const profilePath = () => path.join(app.getAppPath(), "resources", "provider-profile.json")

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

const normalizeUrl = (value: string) => {
  const trimmed = value.trim().replace(/\/+$/, "")
  return /^https?:\/\/[^\s/]+/i.test(trimmed) ? trimmed : ""
}

export async function providerStatus() {
  const file = await configPath()
  const config = await readConfig(file)
  const providers = config.provider ?? config.providers ?? {}
  const omniroute = record(providers.omniroute)
  const settings = record(omniroute.settings)
  return {
    deepai: Boolean(providers.deepai),
    omniroute: Boolean(providers.omniroute),
    omnirouteUrl: typeof settings.baseURL === "string" ? settings.baseURL : "",
  }
}

/** Merges the shipped definitions and the two keys into opencode.json. Blank keys keep an existing one. */
export async function saveProviders(input: Setup) {
  const file = await configPath()
  const config = await readConfig(file)
  const profile = await readProfile()
  const providers = config.provider ?? config.providers ?? {}
  const deepaiKey = input.deepaiKey.trim()
  const omnirouteKey = input.omnirouteKey.trim()
  const omnirouteUrl = normalizeUrl(input.omnirouteUrl) || (await providerStatus()).omnirouteUrl

  const existingDeepAI = record(providers.deepai)
  const existingDeepAISettings = record(existingDeepAI.settings)
  if (deepaiKey || providers.deepai || existingDeepAISettings.apiKey) {
    const deepai = structuredClone(profile.provider.deepai ?? {})
    const settings = record(deepai.settings)
    if (deepaiKey) settings.apiKey = deepaiKey
    else if (typeof existingDeepAISettings.apiKey === "string") settings.apiKey = existingDeepAISettings.apiKey
    deepai.settings = settings
    if (deepaiKey) {
      const headers = record(deepai.headers)
      headers["api-key"] = deepaiKey
      deepai.headers = headers
    }
    providers.deepai = deepai
  }

  const existingOmni = record(providers.omniroute)
  const existingOmniSettings = record(existingOmni.settings)
  if (omnirouteKey || providers.omniroute || existingOmniSettings.apiKey) {
    const omniroute = structuredClone(profile.provider.omniroute ?? {})
    const settings = record(omniroute.settings)
    settings.baseURL = omnirouteUrl || settings.baseURL
    if (omnirouteKey) settings.apiKey = omnirouteKey
    else if (typeof existingOmniSettings.apiKey === "string") settings.apiKey = existingOmniSettings.apiKey
    omniroute.settings = settings
    providers.omniroute = omniroute
  }

  if (!providers.deepai && !providers.omniroute)
    return { ok: false, message: "Enter a DeepAI key or an OmniRoute address and key first." }

  config.provider = providers
  if ("providers" in config) delete config.providers
  await mkdir(path.dirname(file), { recursive: true })
  if (await readFile(file).then(() => true).catch(() => false))
    await copyFile(file, `${file}.bak-infinite-providers-${new Date().toISOString().replace(/[:.]/g, "-")}`)
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, "utf8")

  return {
    ok: true,
    message: `Providers saved in ${file}. DeepAI: ${providers.deepai ? "configured" : "not configured"}; OmniRoute: ${providers.omniroute ? "configured" : "not configured"}.`,
  }
}
