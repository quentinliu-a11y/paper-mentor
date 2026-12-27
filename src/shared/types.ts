export type Effort = 'low' | 'medium' | 'high'
export type ContextMode = 'pdf' | 'text'
/** 'ai' translates with the selected AI provider. */
export type TranslateEngine = 'ai' | 'deepl'

// ---- AI providers ---------------------------------------------------------

export type ProviderId = 'anthropic' | 'openai' | 'deepseek' | 'custom'

export interface ProviderPreset {
  id: ProviderId
  label: string
  /** Which wire format the provider speaks. */
  protocol: 'anthropic' | 'openai'
  /** Used when the user leaves the Base URL empty. Empty here means "must be filled in". */
  defaultBaseURL: string
  defaultModel: string
  /** Shown under the key field. */
  keyHelp: string
  modelPlaceholder: string
}

export const PROVIDERS: ProviderPreset[] = [
  {
    id: 'anthropic',
    label: 'Claude（Anthropic）',
    protocol: 'anthropic',
    defaultBaseURL: '',
    defaultModel: 'claude-opus-5-6',
    keyHelp: '在 platform.claude.com 的控制台创建。',
    modelPlaceholder: 'claude-opus-5-6'
  },
  {
    id: 'openai',
    label: 'ChatGPT（OpenAI）',
    protocol: 'openai',
    defaultBaseURL: 'https://api.openai.com/v1',
    defaultModel: '',
    keyHelp: '在 platform.openai.com 的 API keys 页面创建。',
    modelPlaceholder: '点"获取模型列表"后选择'
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    protocol: 'openai',
    defaultBaseURL: 'https://api.deepseek.com',
    defaultModel: '',
    keyHelp: '在 platform.deepseek.com 的 API keys 页面创建。',
    modelPlaceholder: '点"获取模型列表"后选择'
  },
  {
    id: 'custom',
    label: '其他（OpenAI 兼容接口）',
    protocol: 'openai',
    defaultBaseURL: '',
    defaultModel: '',
    keyHelp: '通义千问、Kimi、智谱、硅基流动等大多数厂商都提供 OpenAI 兼容接口，填它的 Base URL 和 Key 即可。',
    modelPlaceholder: '模型 ID'
  }
]

export const providerPreset = (id: ProviderId): ProviderPreset => PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[0]

/** One provider's configuration as the renderer sees it. */
export interface ProviderConfig {
  baseURL: string
  model: string
  /** Empty string means "same as the chat model". */
  translateModel: string
  keySet: boolean
}

export const CLAUDE_MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2']

// ---- voice ----------------------------------------------------------------

export type SttPreset = 'openai' | 'siliconflow' | 'custom'

export const STT_PRESETS: { id: SttPreset; label: string; baseURL: string; model: string; help: string }[] = [
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'FunAudioLLM/SenseVoiceSmall',
    help: '国内可直连，中英文混说识别较好。在 siliconflow.cn 注册后创建 API 密钥。'
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    model: 'whisper-1',
    help: 'Key 留空时使用上面 ChatGPT（OpenAI）里保存的 Key。'
  },
  {
    id: 'custom',
    label: '其他（兼容 /audio/transcriptions 的接口）',
    baseURL: '',
    model: '',
    help: '任何提供 OpenAI 格式语音转写接口的服务。'
  }
]

export interface VoiceSettings {
  sttPreset: SttPreset
  sttBaseURL: string
  sttModel: string
  /** True when a key for speech recognition is available. */
  sttReady: boolean
  /** Read answers aloud during a voice conversation. */
  speakAnswers: boolean
  speechRate: number
  /** Name of the system voice to read with; empty picks a Chinese voice automatically. */
  voiceName: string
  /** Keep listening while the answer is read aloud, so speaking interrupts it. Needs headphones. */
  bargeIn: boolean
}

// ---- settings -------------------------------------------------------------

/** Settings as the renderer sees them: secrets are reduced to "is it set". */
export interface Settings {
  provider: ProviderId
  providers: Record<ProviderId, ProviderConfig>
  deeplKeySet: boolean
  effort: Effort
  contextMode: ContextMode
  translateEngine: TranslateEngine
  voice: VoiceSettings
  cleanCopy: boolean
  autoTranslate: boolean
  showTranslation: boolean
  lastFolder: string | null
  recentFiles: string[]
}

/** A settings update. Keys are only present when the user typed a new one. */
export interface SettingsPatch
  extends Partial<Omit<Settings, 'providers' | 'deeplKeySet' | 'voice'>> {
  providers?: Partial<Record<ProviderId, Partial<Omit<ProviderConfig, 'keySet'>> & { apiKey?: string }>>
  voice?: Partial<Omit<VoiceSettings, 'sttReady'>> & { sttKey?: string }
  deeplKey?: string
}

// ---- files and per-paper data --------------------------------------------

export interface TreeNode {
  name: string
  path: string
  type: 'dir' | 'pdf'
  children?: TreeNode[]
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  /** Text the user selected in the PDF and attached to this question. */
  quote?: string
  /** Page the user was on when asking. */
  page?: number
  /** The question was spoken, not typed. */
  spoken?: boolean
  error?: boolean
}

/** Everything remembered about one PDF, keyed by a hash of its content. */
export interface DocState {
  chat: ChatMessage[]
  notes: string
  /** Page number (1-based) -> translated markdown. */
  translations: Record<string, string>
  lastPage: number
}

/** One handwritten stroke on a page. */
export interface InkStroke {
  tool: 'pen' | 'highlighter'
  color: string
  /** Stroke width at medium pressure, in page units (PDF points). */
  size: number
  /** Flat list of x, y, pressure triples; x and y in page units. */
  pts: number[]
  /** True when the pressure values came from a pen, false when there was no pressure to record (mouse). */
  real: boolean
}

/** Page number (1-based) -> strokes on that page, oldest first. */
export type InkData = Record<string, InkStroke[]>

export interface OpenedPdf {
  data: Uint8Array
  docId: string
  name: string
  path: string
}

// ---- AI requests ----------------------------------------------------------

export interface ChatRequest {
  kind: 'chat'
  requestId: string
  pdfPath: string
  title: string
  /** Full extracted text. Needed unless Claude reads the PDF file itself. */
  paperText?: string
  messages: { role: 'user' | 'assistant'; content: string }[]
}

export interface TranslateRequest {
  kind: 'translate'
  requestId: string
  /** Page text already split into paragraphs. */
  paragraphs: string[]
}

export type AiRequest = ChatRequest | TranslateRequest

export type AiEvent =
  | { requestId: string; type: 'delta'; text: string }
  | { requestId: string; type: 'done'; stopReason: string | null; aborted?: boolean }
  | { requestId: string; type: 'error'; message: string }

/** Asks a provider which models a key can use, with values from the settings form. */
export interface ModelListRequest {
  provider: ProviderId
  baseURL: string
  /** Empty means "use the saved key". */
  apiKey: string
}

/** True when the selected provider has everything it needs to answer. */
export function providerReady(settings: Settings): boolean {
  const preset = providerPreset(settings.provider)
  const config = settings.providers[settings.provider]
  return config.keySet && !!config.model.trim() && !!(config.baseURL.trim() || preset.defaultBaseURL || preset.protocol === 'anthropic')
}

/** True when the paper has to be sent as extracted text (no PDF upload). */
export function needsPaperText(settings: Settings): boolean {
  return providerPreset(settings.provider).protocol !== 'anthropic' || settings.contextMode === 'text'
}
