import { useEffect, useState } from 'react'
import {
  CLAUDE_MODELS,
  PROVIDERS,
  providerPreset,
  STT_PRESETS,
  type ProviderId,
  type Settings,
  type SettingsPatch,
  type SttPreset
} from '../../../shared/types'
import { errorText } from '../lib/ai'
import { hasChineseVoice, listVoices, Speaker } from '../lib/speaker'
import { IconClose } from './Icons'

interface Props {
  settings: Settings
  onSave(patch: SettingsPatch): Promise<void>
  onClose(): void
}

interface ProviderForm {
  apiKey: string
  baseURL: string
  model: string
  translateModel: string
}

/** Model lists fetched from providers, remembered between sessions. */
type ModelLists = Partial<Record<ProviderId, string[]>>

function loadModelLists(): ModelLists {
  try {
    return JSON.parse(localStorage.getItem('models.v1') ?? '{}') as ModelLists
  } catch {
    return {}
  }
}

/** Host of a URL, to notice when an address now points at a different service. */
function hostOf(url: string): string {
  try {
    return new URL(url.trim()).host.toLowerCase()
  } catch {
    return url.trim().toLowerCase()
  }
}

const SPEECH_RATES = [
  { value: 0.9, label: '慢' },
  { value: 1, label: '正常' },
  { value: 1.1, label: '稍快' },
  { value: 1.3, label: '快' },
  { value: 1.6, label: '很快' }
]

/** A model chosen from a list when one is known, typed in otherwise. */
function ModelPicker(props: {
  value: string
  options: string[]
  emptyLabel: string
  placeholder: string
  ariaLabel: string
  onChange(value: string): void
}) {
  const [manual, setManual] = useState(false)
  if (manual || props.options.length === 0) {
    return (
      <input
        value={props.value}
        placeholder={props.placeholder}
        aria-label={props.ariaLabel}
        onChange={(e) => props.onChange(e.target.value)}
      />
    )
  }
  const options = props.value && !props.options.includes(props.value) ? [props.value, ...props.options] : props.options
  return (
    <select
      value={props.value}
      aria-label={props.ariaLabel}
      onChange={(e) => (e.target.value === '__manual__' ? setManual(true) : props.onChange(e.target.value))}
    >
      <option value="">{props.emptyLabel}</option>
      {options.map((id) => (
        <option key={id} value={id}>
          {id}
        </option>
      ))}
      <option value={'__manual__'}>手动输入模型 ID…</option>
    </select>
  )
}

export function SettingsDialog({ settings, onSave, onClose }: Props) {
  const [provider, setProvider] = useState(settings.provider)
  const [forms, setForms] = useState(() => {
    const initial = {} as Record<ProviderId, ProviderForm>
    for (const preset of PROVIDERS) {
      const saved = settings.providers[preset.id]
      initial[preset.id] = { apiKey: '', baseURL: saved.baseURL, model: saved.model, translateModel: saved.translateModel }
    }
    return initial
  })
  const [modelLists, setModelLists] = useState(loadModelLists)
  const [fetching, setFetching] = useState(false)
  const [fetchNote, setFetchNote] = useState<{ ok: boolean; text: string } | null>(null)

  const [effort, setEffort] = useState(settings.effort)
  const [contextMode, setContextMode] = useState(settings.contextMode)
  const [translateEngine, setTranslateEngine] = useState(settings.translateEngine)
  const [deeplKey, setDeeplKey] = useState('')
  const [cleanCopy, setCleanCopy] = useState(settings.cleanCopy)

  const [sttPreset, setSttPreset] = useState(settings.voice.sttPreset)
  const [sttBaseURL, setSttBaseURL] = useState(settings.voice.sttBaseURL)
  const [sttModel, setSttModel] = useState(settings.voice.sttModel)
  const [sttKey, setSttKey] = useState('')
  const [speakAnswers, setSpeakAnswers] = useState(settings.voice.speakAnswers)
  const [speechRate, setSpeechRate] = useState(settings.voice.speechRate)
  const [voiceName, setVoiceName] = useState(settings.voice.voiceName)
  const [bargeIn, setBargeIn] = useState(settings.voice.bargeIn)
  const [voices, setVoices] = useState<SpeechSynthesisVoice[] | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let alive = true
    void listVoices().then((list) => alive && setVoices(list))
    return () => {
      alive = false
      speechSynthesis.cancel() // a voice sample may still be playing
    }
  }, [])

  const preset = providerPreset(provider)
  const form = forms[provider]
  const saved = settings.providers[provider]
  const isClaude = preset.protocol === 'anthropic'
  const patchForm = (change: Partial<ProviderForm>): void =>
    setForms((all) => ({ ...all, [provider]: { ...all[provider], ...change } }))

  /**
   * A saved key belongs to the service it was entered for. Once the address
   * points somewhere else, the key must be entered again and is never sent there.
   */
  const keyMoved = (id: ProviderId): boolean => {
    const defaults = providerPreset(id).defaultBaseURL
    return hostOf(forms[id].baseURL || defaults) !== hostOf(settings.providers[id].baseURL || defaults)
  }
  const keyUsable = form.apiKey.trim() ? true : saved.keySet && !keyMoved(provider)
  const sttMoved = hostOf(sttBaseURL) !== hostOf(settings.voice.sttBaseURL)

  const models = modelLists[provider] ?? (isClaude ? CLAUDE_MODELS : [])

  const fetchModels = async (): Promise<void> => {
    if (!keyUsable) return setFetchNote({ ok: false, text: '请先填写 API Key。' })
    setFetching(true)
    setFetchNote(null)
    try {
      const list = await window.api.listModels({ provider, baseURL: form.baseURL, apiKey: form.apiKey })
      if (!list.length) throw new Error('服务没有返回任何模型。')
      const next = { ...modelLists, [provider]: list }
      setModelLists(next)
      localStorage.setItem('models.v1', JSON.stringify(next))
      setFetchNote({ ok: true, text: `找到 ${list.length} 个模型，请在上面选择。` })
    } catch (error) {
      setFetchNote({ ok: false, text: errorText(error) })
    } finally {
      setFetching(false)
    }
  }

  const changeSttPreset = (id: SttPreset): void => {
    const next = STT_PRESETS.find((p) => p.id === id)!
    setSttPreset(id)
    setSttBaseURL(next.baseURL)
    setSttModel(next.model)
    setSttKey('')
  }

  const save = async (): Promise<void> => {
    setSaving(true)
    const providers: NonNullable<SettingsPatch['providers']> = {}
    for (const p of PROVIDERS) {
      const f = forms[p.id]
      providers[p.id] = {
        baseURL: f.baseURL.trim(),
        model: f.model.trim() || p.defaultModel,
        translateModel: f.translateModel.trim(),
        // An empty key field means "keep the saved key", unless the address changed.
        ...(f.apiKey.trim() ? { apiKey: f.apiKey } : keyMoved(p.id) ? { apiKey: '' } : {})
      }
    }
    const patch: SettingsPatch = {
      provider,
      providers,
      effort,
      contextMode,
      translateEngine,
      cleanCopy,
      voice: {
        sttPreset,
        sttBaseURL: sttBaseURL.trim(),
        sttModel: sttModel.trim(),
        speakAnswers,
        speechRate,
        voiceName,
        bargeIn,
        ...(sttKey.trim() ? { sttKey } : sttMoved ? { sttKey: '' } : {})
      }
    }
    if (deeplKey.trim()) patch.deeplKey = deeplKey
    await onSave(patch)
    onClose()
  }

  const playSample = (): void => {
    const sample = new Speaker()
    sample.rate = speechRate
    sample.voiceName = voiceName
    speechSynthesis.cancel()
    sample.speak('你好，我是你的论文导师。读论文时有问题，直接开口问我就行。')
  }

  const sttHelp = STT_PRESETS.find((p) => p.id === sttPreset)!.help
  const sttKeyPlaceholder =
    settings.voice.sttReady && !sttMoved
      ? '已保存（留空则不修改）'
      : sttPreset === 'openai'
        ? '留空则使用 ChatGPT（OpenAI）的 Key'
        : 'API Key'

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="设置">
        <header className="modal-head">
          <h2>设置</h2>
          <button className="icon-btn" onClick={onClose} title="关闭">
            <IconClose />
          </button>
        </header>

        <div className="modal-body">
          <h3>AI 模型</h3>
          <label className="field">
            <span>厂商</span>
            <select
              value={provider}
              aria-label="厂商"
              onChange={(e) => {
                setProvider(e.target.value as ProviderId)
                setFetchNote(null)
              }}
            >
              {PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {settings.providers[p.id].keySet ? '  ✓' : ''}
                </option>
              ))}
            </select>
            <small>每个厂商的 Key 和模型分别保存，之后可以随时切换。</small>
          </label>

          <label className="field">
            <span>API Key</span>
            <input
              key={provider}
              type="password"
              value={form.apiKey}
              aria-label="API Key"
              placeholder={
                saved.keySet ? (keyMoved(provider) ? '地址已更改，请重新填写 Key' : '已保存（留空则不修改）') : 'sk-…'
              }
              onChange={(e) => patchForm({ apiKey: e.target.value })}
              autoFocus={!saved.keySet}
            />
            <small>{preset.keyHelp} 只保存在本机，并用 Windows 账户加密。</small>
          </label>

          {!isClaude && (
            <label className="field">
              <span>Base URL{preset.defaultBaseURL ? '（可选）' : ''}</span>
              <input
                value={form.baseURL}
                aria-label="Base URL"
                placeholder={preset.defaultBaseURL ? `留空使用 ${preset.defaultBaseURL}` : '例如 https://api.example.com/v1'}
                onChange={(e) => patchForm({ baseURL: e.target.value })}
              />
            </label>
          )}

          <div className="field">
            <span>模型</span>
            <div className="input-row">
              <ModelPicker
                key={provider}
                value={form.model}
                options={models}
                emptyLabel="请选择模型"
                placeholder={preset.modelPlaceholder}
                ariaLabel="模型"
                onChange={(model) => patchForm({ model })}
              />
              <button className="btn" disabled={fetching} onClick={() => void fetchModels()}>
                {fetching ? '正在获取…' : '获取模型列表'}
              </button>
            </div>
            {fetchNote ? (
              <small className={fetchNote.ok ? 'ok-text' : 'error-text'}>{fetchNote.text}</small>
            ) : (
              <small>
                {isClaude
                  ? '默认的 claude-opus-5-6 最适合读论文；点右边的按钮可以看到这个 Key 能用的全部模型。'
                  : '填好 Key 后点右边的按钮，会列出这个 Key 能用的模型，新模型上线后也能直接选到。'}
              </small>
            )}
          </div>

          {isClaude ? (
            <>
              <div className="field-row">
                <label className="field">
                  <span>思考深度</span>
                  <select value={effort} onChange={(e) => setEffort(e.target.value as Settings['effort'])}>
                    <option value="low">快速</option>
                    <option value="medium">均衡（推荐）</option>
                    <option value="high">深入（更慢、更贵）</option>
                  </select>
                </label>
                <label className="field">
                  <span>AI 读取论文的方式</span>
                  <select value={contextMode} onChange={(e) => setContextMode(e.target.value as Settings['contextMode'])}>
                    <option value="pdf">完整 PDF（能看图表和公式）</option>
                    <option value="text">仅文字（更省钱）</option>
                  </select>
                </label>
              </div>
              <label className="field">
                <span>Base URL（可选）</span>
                <input
                  value={form.baseURL}
                  aria-label="Base URL"
                  placeholder="留空使用官方地址 https://api.anthropic.com"
                  onChange={(e) => patchForm({ baseURL: e.target.value })}
                />
                <small>通过中转或网关访问 Claude 时填写。请求会自动使用系统代理。</small>
              </label>
            </>
          ) : (
            <p className="field-note">
              这个厂商的模型读的是从 PDF 提取出的文字：图片和扫描版论文它看不到，公式可能不完整。需要看图表时请换用 Claude。
            </p>
          )}

          <h3>翻译</h3>
          <div className="field-row">
            <label className="field">
              <span>翻译引擎</span>
              <select
                value={translateEngine}
                onChange={(e) => setTranslateEngine(e.target.value as Settings['translateEngine'])}
              >
                <option value="ai">上面选的 AI（保留公式和排版）</option>
                <option value="deepl">DeepL API</option>
              </select>
            </label>
            {translateEngine === 'ai' ? (
              <div className="field">
                <span>翻译用的模型</span>
                <ModelPicker
                  key={provider}
                  value={form.translateModel}
                  options={models}
                  emptyLabel="与提问相同"
                  placeholder="留空则与提问相同"
                  ariaLabel="翻译用的模型"
                  onChange={(translateModel) => patchForm({ translateModel })}
                />
              </div>
            ) : (
              <label className="field">
                <span>DeepL API Key</span>
                <input
                  type="password"
                  value={deeplKey}
                  placeholder={settings.deeplKeySet ? '已保存（留空则不修改）' : 'DeepL 账户里的 API 密钥'}
                  onChange={(e) => setDeeplKey(e.target.value)}
                />
              </label>
            )}
          </div>

          <h3>语音对话</h3>
          <p className="field-note">
            点提问框旁的话筒后，直接开口提问，AI 会把回答读出来。听写需要一个语音识别服务；朗读用的是 Windows 自带的语音，不需要
            Key。
          </p>
          <div className="field-row">
            <label className="field">
              <span>语音识别服务</span>
              <select value={sttPreset} aria-label="语音识别服务" onChange={(e) => changeSttPreset(e.target.value as SttPreset)}>
                {STT_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>语音识别 Key</span>
              <input
                type="password"
                value={sttKey}
                aria-label="语音识别 Key"
                placeholder={sttKeyPlaceholder}
                onChange={(e) => setSttKey(e.target.value)}
              />
            </label>
          </div>
          <div className="field-row">
            <label className="field">
              <span>识别接口地址</span>
              <input
                value={sttBaseURL}
                aria-label="识别接口地址"
                placeholder="例如 https://api.example.com/v1"
                onChange={(e) => setSttBaseURL(e.target.value)}
              />
            </label>
            <label className="field">
              <span>识别模型</span>
              <input value={sttModel} aria-label="识别模型" placeholder="模型 ID" onChange={(e) => setSttModel(e.target.value)} />
            </label>
          </div>
          <p className="field-note">{sttHelp}</p>

          <label className="check block">
            <input type="checkbox" checked={speakAnswers} onChange={(e) => setSpeakAnswers(e.target.checked)} />
            <span>语音对话时把回答读出来</span>
          </label>
          <div className="field-row">
            <div className="field">
              <span>朗读声音</span>
              <div className="input-row">
                <select value={voiceName} aria-label="朗读声音" onChange={(e) => setVoiceName(e.target.value)}>
                  <option value="">自动（中文语音）</option>
                  {(voices ?? []).map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.name}
                    </option>
                  ))}
                </select>
                <button className="btn" onClick={playSample}>
                  试听
                </button>
              </div>
            </div>
            <label className="field narrow">
              <span>语速</span>
              <select value={speechRate} aria-label="语速" onChange={(e) => setSpeechRate(Number(e.target.value))}>
                {SPEECH_RATES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {voices && !hasChineseVoice(voices) && (
            <p className="field-note error-text">
              这台电脑上没有找到中文语音，回答可能读不出来。请在 Windows 设置 → 时间和语言 → 语音 → 管理语音 中添加"中文（简体）"。
            </p>
          )}
          <label className="check block">
            <input type="checkbox" checked={bargeIn} onChange={(e) => setBargeIn(e.target.checked)} />
            <span>
              朗读时继续听，开口就能打断
              <small>只在戴耳机时打开。用音箱外放时，麦克风会把朗读声当成你在说话。</small>
            </span>
          </label>

          <h3>阅读</h3>
          <label className="check block">
            <input type="checkbox" checked={cleanCopy} onChange={(e) => setCleanCopy(e.target.checked)} />
            <span>
              复制 PDF 文字时自动合并断行
              <small>粘贴到 DeepL 等翻译软件时，句子不会被行尾换行打断。</small>
            </span>
          </label>
        </div>

        <footer className="modal-foot">
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" disabled={saving} onClick={() => void save()}>
            保存
          </button>
        </footer>
      </div>
    </div>
  )
}
