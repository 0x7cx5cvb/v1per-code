import { loadRustAddon } from "./rust-addon"

export type Route64Status = { imported: boolean; endpoint?: string; up: boolean }

const native = loadRustAddon<{
  importRoute64(text: string): Promise<{ ok: boolean; message: string; endpoint?: string }>
  route64Status(): Promise<Route64Status>
  bringUpRoute64(): Promise<{ ok: boolean; message: string }>
  bringDownRoute64(): Promise<{ ok: boolean; message: string }>
  removeRoute64(): Promise<{ ok: boolean; message: string }>
}>("route64-rs")

export const importRoute64 = (text: string) => native.importRoute64(text)
export const route64Status = () => native.route64Status()
export const bringUpRoute64 = () => native.bringUpRoute64()
export const bringDownRoute64 = () => native.bringDownRoute64()
export const removeRoute64 = () => native.removeRoute64()
