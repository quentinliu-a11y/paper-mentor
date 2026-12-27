import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type {
  DocState,
  InkData,
  ProviderConfig,
  ProviderId,
  Settings,
  SettingsPatch,
  VoiceSettings
} from '../shared/types'
import { PROVIDERS, providerPreset, STT_PRESETS } from '../shared/types'

type StoredProvider = Omit<ProviderConfig, 'keySet'> & { keyEnc?: string }
type StoredVoice = Omit<VoiceSettings, 'sttReady'> & { sttKeyEnc?: string }

interface StoredSettings extends Omit<Settings, 'providers' | 'deeplKeySet' | 'voice'> {
  providers: Record<ProviderId, StoredProvider>
  voice: StoredVoice
  deeplKeyEnc?: string
}

/** Settings files written before other providers existed kept Claude's fields at the top level. */
interface LegacySettings {
  baseURL?: string
  model?: string
  translateModel?: string
  apiKeyEnc?: string
}

function defaults(): StoredSettings {
  const providers = {} as Record<ProviderId, StoredProvider>
  for (const preset of PROVIDERS) {
    providers[preset.id] = { baseURL: '', model: preset.defaultModel, translateModel: '' }
  }
  const stt = STT_PRESETS[0]
  return {
    provider: 'anthropic',
    providers,
    effort: 'medium',
    contextMode: 'pdf',
    translateEngine: 'ai',
    voice: { sttPreset: stt.id, sttBaseURL: stt.baseURL, sttModel: stt.model, speakAnswers: true, speechRate: 1.1, voiceName: '', bargeIn: false },
    cleanCopy: true,
    autoTranslate: false,
    showTranslation: true,
    lastFolder: null,
    recentFiles: []
  }
}

const EMPTY_DOC: DocState = { chat: [], notes: '', translations: {}, lastPage: 1 }

function dataDir(): string {
  return app.getPath('userData')
}

function settingsFile(): string {
  return path.join(dataDir(), 'settings.json')
}

function docFile(docId: string): string {
  // docId is a hex hash produced by the main process; refuse anything else so
  // a renderer bug can never turn it into a path.
  if (!/^[a-f0-9]{16,64}$/.test(docId)) throw new Error('invalid document id')
  return path.join(dataDir(), 'docs', `${docId}.json`)
}

/** Handwriting lives in its own file: it is large and changes on every stroke. */
function inkFile(docId: string): string {
  return docFile(docId).replace(/\.json$/, '.ink.json')
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

function writeJson(file: string, value: unknown, pretty = true): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(value, null, pretty ? 2 : undefined), 'utf8')
  fs.renameSync(tmp, file)
}

function encrypt(secret: string): string | undefined {
  const value = secret.trim()
  if (!value) return undefined
  if (safeStorage.isEncryptionAvailable()) {
    return 'enc:' + safeStorage.encryptString(value).toString('base64')
  }
  return 'plain:' + value
}

function decrypt(stored: string | undefined): string {
  if (!stored) return ''
  try {
    if (stored.startsWith('enc:')) {
      return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'))
    }
    if (stored.startsWith('plain:')) return stored.slice(6)
  } catch {
    // The key was encrypted by another Windows account or machine.
  }
  return ''
}

let cache: StoredSettings | null = null

function load(): StoredSettings {
  if (cache) return cache
  const base = defaults()
  const saved = readJson<Partial<StoredSettings> & LegacySettings>(settingsFile()) ?? {}
  const { baseURL, model, translateModel, apiKeyEnc, providers, voice, ...rest } = saved

  const merged: StoredSettings = { ...base, ...rest, voice: { ...base.voice, ...voice } }
  // Before other providers existed the AI translation engine was called "claude".
  if ((merged.translateEngine as string) === 'claude') merged.translateEngine = 'ai'
  for (const preset of PROVIDERS) {
    merged.providers[preset.id] = { ...base.providers[preset.id], ...providers?.[preset.id] }
  }
  if (!providers) {
    const claude = merged.providers.anthropic
    merged.providers.anthropic = {
      baseURL: baseURL ?? claude.baseURL,
      model: model || claude.model,
      translateModel: translateModel ?? claude.translateModel,
      keyEnc: apiKeyEnc
    }
  }
  cache = merged
  return merged
}

function hostOf(url: string): string {
  try {
    return new URL(url.trim()).host.toLowerCase()
  } catch {
    return ''
  }
}

function sttKey(settings: StoredSettings): string {
  const own = decrypt(settings.voice.sttKeyEnc)
  if (own || settings.voice.sttPreset !== 'openai') return own
  // Speech recognition at OpenAI can share the key saved for ChatGPT, as long
  // as both really go to the same service.
  const chat = settings.providers.openai
  const sameService = hostOf(settings.voice.sttBaseURL) === hostOf(chat.baseURL || providerPreset('openai').defaultBaseURL)
  return sameService ? decrypt(chat.keyEnc) : ''
}

export function getSettings(): Settings {
  const { providers, voice, deeplKeyEnc, ...rest } = load()
  const publicProviders = {} as Record<ProviderId, ProviderConfig>
  for (const preset of PROVIDERS) {
    const { keyEnc, ...config } = providers[preset.id]
    publicProviders[preset.id] = { ...config, keySet: !!decrypt(keyEnc) }
  }
  const { sttKeyEnc: _secret, ...publicVoice } = voice
  return {
    ...rest,
    providers: publicProviders,
    voice: { ...publicVoice, sttReady: !!sttKey(load()) && !!voice.sttBaseURL && !!voice.sttModel },
    deeplKeySet: !!decrypt(deeplKeyEnc)
  }
}

export function saveSettings(patch: SettingsPatch): Settings {
  const current = load()
  const { providers, voice, deeplKey, ...rest } = patch
  const next: StoredSettings = { ...current, ...rest, providers: { ...current.providers }, voice: { ...current.voice } }

  for (const [id, change] of Object.entries(providers ?? {}) as [ProviderId, NonNullable<SettingsPatch['providers']>[ProviderId]][]) {
    if (!change || !next.providers[id]) continue
    const { apiKey, ...fields } = change
    next.providers[id] = { ...next.providers[id], ...fields }
    if (apiKey !== undefined) next.providers[id].keyEnc = encrypt(apiKey)
  }
  if (voice) {
    const { sttKey: newKey, ...fields } = voice
    next.voice = { ...next.voice, ...fields }
    if (newKey !== undefined) next.voice.sttKeyEnc = encrypt(newKey)
  }
  if (deeplKey !== undefined) next.deeplKeyEnc = encrypt(deeplKey)

  cache = next
  writeJson(settingsFile(), next)
  return getSettings()
}

export interface ResolvedProvider {
  id: ProviderId
  label: string
  protocol: 'anthropic' | 'openai'
  /** Without a trailing slash; empty for Anthropic's own address. */
  baseURL: string
  apiKey: string
  model: string
  translateModel: string
}

/** The provider to call, with its key. `overrides` come from an unsaved settings form. */
export function resolveProvider(id?: ProviderId, overrides?: { baseURL?: string; apiKey?: string }): ResolvedProvider {
  const settings = load()
  const providerId = id ?? settings.provider
  const preset = providerPreset(providerId)
  const stored = settings.providers[providerId]
  const baseURL = (overrides?.baseURL ?? stored.baseURL).trim() || preset.defaultBaseURL
  return {
    id: providerId,
    label: preset.label,
    protocol: preset.protocol,
    baseURL: baseURL.replace(/\/+$/, ''),
    apiKey: overrides?.apiKey?.trim() || decrypt(stored.keyEnc),
    model: stored.model.trim(),
    translateModel: stored.translateModel.trim() || stored.model.trim()
  }
}

export function getDeeplKey(): string {
  return decrypt(load().deeplKeyEnc)
}

export function getSpeechService(): { baseURL: string; model: string; apiKey: string } {
  const settings = load()
  return {
    baseURL: settings.voice.sttBaseURL.trim().replace(/\/+$/, ''),
    model: settings.voice.sttModel.trim(),
    apiKey: sttKey(settings)
  }
}

export function addRecentFile(file: string): void {
  const recent = [file, ...load().recentFiles.filter((f) => f !== file)].slice(0, 20)
  saveSettings({ recentFiles: recent })
}

export function getDocState(docId: string): DocState {
  return { ...EMPTY_DOC, ...(readJson<DocState>(docFile(docId)) ?? {}) }
}

export function saveDocState(docId: string, patch: Partial<DocState>): void {
  writeJson(docFile(docId), { ...getDocState(docId), ...patch })
}

export function getInk(docId: string): InkData {
  return readJson<InkData>(inkFile(docId)) ?? {}
}

export function saveInk(docId: string, ink: InkData): void {
  writeJson(inkFile(docId), ink, false)
}
