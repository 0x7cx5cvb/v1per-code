import { expect, mock, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

const root = mkdtempSync(path.join(os.tmpdir(), "oc-providers-"))
mkdirSync(path.join(root, "resources"), { recursive: true })
mkdirSync(path.join(root, "config", "opencode"), { recursive: true })
writeFileSync(
  path.join(root, "resources", "provider-profile.json"),
  JSON.stringify({
    provider: {
      deepai: {
        name: "DeepAI",
        settings: { baseURL: "https://api.deepai.org/deepai_code" },
        headers: { "X-DeepAI-Code-Theos": "7" },
        models: { one: { name: "One" } },
      },
      omniroute: { name: "OmniRoute", settings: { baseURL: "https://old.example/v1" }, models: { two: { name: "Two" } } },
    },
  }),
)
process.env.XDG_CONFIG_HOME = path.join(root, "config")
process.env.OPENCODE_DEEPAI_MACHINE = "test-machine"
const electron = { app: { getAppPath: () => root, getPath: () => root, once: () => undefined } }
mock.module("electron", () => ({ ...electron, default: electron }))
const { ensureProviders, providerStatus, saveProviders } = await import("./providers")

const file = path.join(root, "config", "opencode", "opencode.json")
const read = () => JSON.parse(readFileSync(file, "utf8"))

test("startup installs both provider definitions without keys or a singular provider key", async () => {
  const result = await ensureProviders()
  expect(result.added).toEqual(["deepai", "omniroute"])
  const config = read()
  expect(config.provider).toBeUndefined()
  expect(config.providers.deepai.settings.apiKey).toBeUndefined()
  expect(config.providers.deepai.headers["api-key"]).toBeUndefined()
  expect(config.providers.deepai.headers["X-DeepAI-Code-Machine"]).toMatch(/^[0-9a-f]{64}$/)
  expect(config.providers.omniroute.name).toBe("OmniRoute")
  expect(await providerStatus()).toEqual({
    deepai: true,
    deepaiKey: false,
    omniroute: true,
    omnirouteKey: false,
    omnirouteUrl: "https://old.example/v1",
  })
})

test("a second startup leaves the user's provider settings alone", async () => {
  const before = read()
  const result = await ensureProviders()
  expect(result.added).toEqual([])
  expect(read()).toEqual(before)
})

test("saving adds the keys to the plural providers map and keeps the shipped model lists", async () => {
  const saved = await saveProviders({
    deepaiKey: "deepai-key",
    omnirouteUrl: "https://gateway.example/v1/",
    omnirouteKey: "omni-key",
  })
  expect(saved.ok).toBe(true)
  const config = read()
  expect(config.provider).toBeUndefined()
  expect(config.providers.deepai.settings.apiKey).toBe("deepai-key")
  expect(config.providers.deepai.headers["api-key"]).toBe("deepai-key")
  expect(config.providers.deepai.models.one.name).toBe("One")
  expect(config.providers.omniroute.settings.baseURL).toBe("https://gateway.example/v1")
  expect(config.providers.omniroute.settings.apiKey).toBe("omni-key")
  expect(config.providers.omniroute.models.two.name).toBe("Two")
  expect(await providerStatus()).toEqual({
    deepai: true,
    deepaiKey: true,
    omniroute: true,
    omnirouteKey: true,
    omnirouteUrl: "https://gateway.example/v1",
  })
})

test("a config written by 2.2.26 with singular provider is migrated without losing its key", async () => {
  writeFileSync(
    file,
    JSON.stringify({ provider: { deepai: { name: "DeepAI", settings: { apiKey: "old-key" } } } }, null, 2),
    "utf8",
  )
  const result = await ensureProviders()
  expect(result.added).toEqual(["omniroute"])
  const config = read()
  expect(config.provider).toBeUndefined()
  expect(config.providers.deepai.settings.apiKey).toBe("old-key")
  expect(config.providers.omniroute.name).toBe("OmniRoute")
  expect(await providerStatus()).toEqual({
    deepai: true,
    deepaiKey: true,
    omniroute: true,
    omnirouteKey: false,
    omnirouteUrl: "https://old.example/v1",
  })
})
