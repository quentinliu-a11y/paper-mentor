import Anthropic from '@anthropic-ai/sdk'
import { net } from 'electron'
import fs from 'node:fs/promises'
import type { AiEvent, AiRequest, ChatRequest, Effort, ModelListRequest, TranslateRequest } from '../shared/types'
import { getDeeplKey, getSettings, getSpeechService, resolveProvider, type ResolvedProvider } from './store'

type Emit = (event: AiEvent) => void
type ChatTurn = { role: 'user' | 'assistant'; content: string }

/** The part of the Anthropic SDK's stream objects (regular and beta) that we use. */
interface TextStream {
  on(event: 'text', listener: (delta: string) => void): unknown
  finalMessage(): Promise<{ stop_reason: string | null }>
  abort(): void
}

const running = new Map<string, { abort: () => void }>()

// Chromium's network stack honours the Windows system proxy; Node's does not.
const fetchViaChromium = net.fetch as unknown as typeof globalThis.fetch

// The Anthropic API accepts requests up to 32 MB; base64 inflates a file by 4/3.
const MAX_PDF_BYTES = 22 * 1024 * 1024

const CHAT_SYSTEM = `你是一位耐心、严谨的论文导师，正在陪用户精读一篇学术论文。论文全文附在对话开头。

回答要求：
- 默认用简体中文回答；专业术语第一次出现时在括号里保留英文原文。
- 以论文内容为依据。引用论文中的结论、数据或公式时，指出它出现的位置（章节、图表编号或页码）。
- 论文没有说明的内容要明确说"论文中没有提到"，再给出你自己的补充，并把二者区分开。
- 用户可能是这个领域的初学者：先给结论，再解释推理；遇到公式，说明每个符号的含义和直观意义。
- 数学公式用 LaTeX 书写，行内用 $...$，独立成行用 $$...$$。
- 用户的问题里如果带有"> "开头的引用，那是用户在 PDF 中选中的原文，问题针对的就是这段话。`

const TRANSLATE_SYSTEM = `你是学术论文翻译助手。用户会给你论文某一页抽取出的文字，请翻译成通顺、准确的简体中文。

要求：
- 只输出译文，不要添加解释、总结或"以下是翻译"之类的话。
- 输出 Markdown：章节标题用 ## 或 ###，段落之间空一行，列表保持为列表。
- 数学公式、变量名、引用编号（如 [12]）、代码、网址保持原样；公式用 $...$ 或 $$...$$ 包裹。
- 专业术语使用领域内通行的译法，第一次出现时在括号内保留英文。人名、模型名、数据集名不翻译。
- 原文来自 PDF 抽取，可能有断行、错位的页眉页脚、页码和残缺的表格：页眉、页脚、页码直接省略；表格尽量还原为 Markdown 表格，无法还原时按行列出内容。
- 参考文献列表不翻译，原样输出。`

function requireReady(provider: ResolvedProvider, model: string): void {
  if (!provider.apiKey) throw new Error(`还没有填写 ${provider.label} 的 API Key。请点击右上角的"设置"填写后再试。`)
  if (provider.protocol === 'openai' && !provider.baseURL) throw new Error('还没有填写 Base URL，请在设置中填写。')
  if (!model) throw new Error(`还没有选择 ${provider.label} 的模型。请在设置中点"获取模型列表"后选择。`)
}

function isConnectionFailure(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TypeError' || /net::ERR_|fetch failed/i.test(error.message))
}

const CONNECTION_HINT = '无法连接到服务。请检查网络、系统代理，或设置中的 Base URL。'

// ---- Anthropic ------------------------------------------------------------

function anthropicClient(provider: ResolvedProvider): Anthropic {
  return new Anthropic({ apiKey: provider.apiKey, baseURL: provider.baseURL || undefined, fetch: fetchViaChromium })
}

function describeAnthropicError(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return 'API Key 无效或已过期，请在设置中检查。'
  if (error instanceof Anthropic.PermissionDeniedError) return `没有权限使用该模型或功能：${error.message}`
  if (error instanceof Anthropic.NotFoundError) {
    return `找不到模型或接口地址，请检查设置中的模型名称和 Base URL。（${error.message}）`
  }
  if (error instanceof Anthropic.RateLimitError) return '请求过于频繁或额度不足，请稍后再试。'
  if (error instanceof Anthropic.BadRequestError) return `请求被拒绝：${error.message}`
  if (error instanceof Anthropic.APIConnectionError) return CONNECTION_HINT
  if (error instanceof Anthropic.APIError) return `AI 服务出错（${error.status ?? '未知状态'}）：${error.message}`
  return error instanceof Error ? error.message : String(error)
}

let pdfCache: { key: string; base64: string } | null = null

async function loadPdfBase64(file: string): Promise<string> {
  const stat = await fs.stat(file)
  if (stat.size > MAX_PDF_BYTES) {
    throw new Error(
      `这个 PDF 有 ${(stat.size / 1024 / 1024).toFixed(1)} MB，超过了整份发送的上限。` +
        '请在设置中把"AI 读取论文的方式"改为"仅文字"后重试。'
    )
  }
  const key = `${file}|${stat.size}|${stat.mtimeMs}`
  if (pdfCache?.key !== key) {
    pdfCache = { key, base64: (await fs.readFile(file)).toString('base64') }
  }
  return pdfCache.base64
}

function requirePaperText(req: ChatRequest): string {
  if (!req.paperText?.trim()) {
    throw new Error('没有从这个 PDF 中提取到文字（可能是扫描版）。只有 Claude 的"完整 PDF"方式能读扫描版。')
  }
  return req.paperText
}

async function anthropicChatMessages(req: ChatRequest): Promise<Anthropic.MessageParam[]> {
  const source: Anthropic.DocumentBlockParam['source'] =
    getSettings().contextMode === 'text'
      ? { type: 'text', media_type: 'text/plain', data: requirePaperText(req) }
      : { type: 'base64', media_type: 'application/pdf', data: await loadPdfBase64(req.pdfPath) }

  // The paper is the large, unchanging prefix of every request in this
  // conversation, so it carries the cache breakpoint.
  const paper: Anthropic.DocumentBlockParam = {
    type: 'document',
    source,
    title: req.title,
    cache_control: { type: 'ephemeral' }
  }
  const [first, ...rest] = req.messages
  return [{ role: 'user', content: [paper, { type: 'text', text: first.content }] }, ...rest]
}

async function runAnthropic(
  requestId: string,
  provider: ResolvedProvider,
  input: { system: string; messages: Anthropic.MessageParam[]; model: string; effort: Effort },
  emit: Emit
): Promise<void> {
  const client = anthropicClient(provider)
  const params = {
    model: input.model,
    max_tokens: 64000,
    system: input.system,
    messages: input.messages,
    output_config: { effort: input.effort }
  }
  // On Anthropic's own API, let the server retry on a fallback model if the
  // requested model declines a request (it can happen with e.g. biology or
  // security papers). Gateways behind a custom Base URL may not know this.
  const stream: TextStream = provider.baseURL
    ? client.messages.stream(params)
    : client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' })

  let aborted = false
  running.set(requestId, {
    abort: () => {
      aborted = true
      stream.abort()
    }
  })
  try {
    stream.on('text', (text) => emit({ requestId, type: 'delta', text }))
    const message = await stream.finalMessage()
    if (message.stop_reason === 'refusal') {
      throw new Error('模型出于安全策略拒绝了这次请求，可以换一种问法或在设置中换一个模型。')
    }
    emit({ requestId, type: 'done', stopReason: message.stop_reason })
  } catch (error) {
    if (aborted || error instanceof Anthropic.APIUserAbortError) {
      emit({ requestId, type: 'done', stopReason: null, aborted: true })
    } else {
      throw new Error(describeAnthropicError(error))
    }
  } finally {
    running.delete(requestId)
  }
}

// ---- OpenAI-compatible providers (ChatGPT, DeepSeek, …) -------------------

/** Turns an error response from an OpenAI-style API into a sentence for the user. */
async function describeHttpError(response: Response, what: string): Promise<string> {
  let detail = ''
  try {
    const text = await response.text()
    try {
      const body = JSON.parse(text) as { error?: { message?: string } | string; message?: string }
      detail = (typeof body.error === 'string' ? body.error : body.error?.message) ?? body.message ?? text
    } catch {
      detail = text
    }
  } catch {
    // No readable body.
  }
  detail = detail.trim().slice(0, 300)
  const reason: Record<number, string> = {
    401: 'API Key 无效或已过期，请在设置中检查。',
    402: '账户余额不足。',
    403: '没有权限使用该模型或接口。',
    404: '找不到模型或接口地址，请检查设置中的模型名称和 Base URL。',
    429: '请求过于频繁或额度不足，请稍后再试。'
  }
  const summary = reason[response.status] ?? `${what}出错（${response.status}）。`
  return detail ? `${summary}（${detail}）` : summary
}

function openAiChatMessages(req: ChatRequest): ChatTurn[] {
  const [first, ...rest] = req.messages
  // The paper comes first and never changes, so providers that cache prompt
  // prefixes automatically can reuse it for every follow-up question.
  const paper = `下面是论文《${req.title}》的全文（从 PDF 按页提取的文字，图表本身不包含在内）：\n\n<paper>\n${requirePaperText(req)}\n</paper>\n\n`
  return [{ role: 'user', content: paper + first.content }, ...rest]
}

async function runOpenAi(
  requestId: string,
  provider: ResolvedProvider,
  input: { system: string; messages: ChatTurn[]; model: string },
  emit: Emit
): Promise<void> {
  const controller = new AbortController()
  let aborted = false
  running.set(requestId, {
    abort: () => {
      aborted = true
      controller.abort()
    }
  })
  try {
    const response = await fetchViaChromium(`${provider.baseURL}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream'
      },
      body: JSON.stringify({
        model: input.model,
        stream: true,
        messages: [{ role: 'system', content: input.system }, ...input.messages]
      }),
      signal: controller.signal
    })
    if (!response.ok || !response.body) throw new Error(await describeHttpError(response, `${provider.label} `))

    // Server-sent events: lines of "data: {json}", ended by "data: [DONE]".
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    let stopReason: string | null = null
    let received = false
    const handle = (line: string): void => {
      const data = line.startsWith('data:') ? line.slice(5).trim() : ''
      if (!data || data === '[DONE]') return
      let chunk: {
        choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[]
        error?: { message?: string }
      }
      try {
        chunk = JSON.parse(data)
      } catch {
        return // keep-alive comments or partial junk from a gateway
      }
      if (chunk.error) throw new Error(`${provider.label} 返回错误：${chunk.error.message ?? '未知错误'}`)
      const choice = chunk.choices?.[0]
      if (choice?.delta?.content) {
        received = true
        emit({ requestId, type: 'delta', text: choice.delta.content })
      }
      if (choice?.finish_reason) stopReason = choice.finish_reason
    }
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) handle(line)
    }
    if (buffer) handle(buffer)

    if (stopReason === 'content_filter' && !received) {
      throw new Error('这次请求被服务方的内容审核拦截了，可以换一种问法。')
    }
    emit({ requestId, type: 'done', stopReason })
  } catch (error) {
    if (aborted) emit({ requestId, type: 'done', stopReason: null, aborted: true })
    else if (isConnectionFailure(error)) throw new Error(CONNECTION_HINT)
    else throw error
  } finally {
    running.delete(requestId)
  }
}

// ---- DeepL ----------------------------------------------------------------

async function translateWithDeepl(req: TranslateRequest, emit: Emit): Promise<void> {
  const key = getDeeplKey()
  if (!key) throw new Error('还没有填写 DeepL API Key。请在设置中填写，或把翻译引擎改为 AI 模型。')
  const host = key.endsWith(':fx') ? 'api-free.deepl.com' : 'api.deepl.com'
  const controller = new AbortController()
  let aborted = false
  running.set(req.requestId, {
    abort: () => {
      aborted = true
      controller.abort()
    }
  })
  try {
    const response = await fetchViaChromium(`https://${host}/v2/translate`, {
      method: 'POST',
      headers: { Authorization: `DeepL-Auth-Key ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: req.paragraphs, target_lang: 'ZH-HANS' }),
      signal: controller.signal
    })
    if (!response.ok) {
      const hint =
        response.status === 403 ? 'API Key 无效' : response.status === 456 ? '本月额度已用完' : await response.text()
      throw new Error(`DeepL 翻译失败（${response.status}）：${hint}`)
    }
    const body = (await response.json()) as { translations: { text: string }[] }
    emit({ requestId: req.requestId, type: 'delta', text: body.translations.map((t) => t.text).join('\n\n') })
    emit({ requestId: req.requestId, type: 'done', stopReason: 'end_turn' })
  } catch (error) {
    if (aborted) emit({ requestId: req.requestId, type: 'done', stopReason: null, aborted: true })
    else if (isConnectionFailure(error)) throw new Error(CONNECTION_HINT)
    else throw error
  } finally {
    running.delete(req.requestId)
  }
}

// ---- entry points ---------------------------------------------------------

export async function startAi(req: AiRequest, emit: Emit): Promise<void> {
  try {
    const settings = getSettings()
    if (req.kind === 'translate' && settings.translateEngine === 'deepl') {
      await translateWithDeepl(req, emit)
      return
    }

    const provider = resolveProvider()
    const chat = req.kind === 'chat'
    const model = chat ? provider.model : provider.translateModel
    requireReady(provider, model)
    if (chat && req.messages[0]?.role !== 'user') throw new Error('对话必须以用户的问题开始。')
    const system = chat ? CHAT_SYSTEM : TRANSLATE_SYSTEM
    const pageText: ChatTurn[] = chat ? [] : [{ role: 'user', content: req.paragraphs.join('\n\n') }]

    if (provider.protocol === 'anthropic') {
      const messages = chat ? await anthropicChatMessages(req) : pageText
      await runAnthropic(req.requestId, provider, { system, messages, model, effort: chat ? settings.effort : 'low' }, emit)
    } else {
      await runOpenAi(req.requestId, provider, { system, messages: chat ? openAiChatMessages(req) : pageText, model }, emit)
    }
  } catch (error) {
    emit({ requestId: req.requestId, type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}

export function cancelAi(requestId: string): void {
  running.get(requestId)?.abort()
}

/** Asks the provider which models this key can use. */
export async function listModels(req: ModelListRequest): Promise<string[]> {
  const provider = resolveProvider(req.provider, { baseURL: req.baseURL, apiKey: req.apiKey })
  if (!provider.apiKey) throw new Error('请先填写 API Key。')
  if (provider.protocol === 'anthropic') {
    try {
      const ids: string[] = []
      for await (const model of anthropicClient(provider).models.list()) ids.push(model.id)
      return ids
    } catch (error) {
      throw new Error(describeAnthropicError(error))
    }
  }
  if (!provider.baseURL) throw new Error('请先填写 Base URL。')
  try {
    const response = await fetchViaChromium(`${provider.baseURL}/models`, {
      headers: { Authorization: `Bearer ${provider.apiKey}` }
    })
    if (!response.ok) throw new Error(await describeHttpError(response, '获取模型列表'))
    const body = (await response.json()) as { data?: { id: string }[] }
    const ids = (body.data ?? []).map((m) => m.id).sort()
    // Some providers list everything they host; leave out what is clearly not a chat model.
    const chat = ids.filter((id) => !/embed|rerank|whisper|tts|speech|audio|voice|transcri|dall-e|image|video|sora|moderation|realtime/i.test(id))
    return chat.length ? chat : ids
  } catch (error) {
    throw isConnectionFailure(error) ? new Error(CONNECTION_HINT) : error
  }
}

/** Speech to text through an OpenAI-style /audio/transcriptions endpoint. `wav` is a WAV file. */
export async function transcribe(wav: Uint8Array): Promise<string> {
  const service = getSpeechService()
  if (!service.apiKey || !service.baseURL || !service.model) {
    throw new Error('还没有配置语音识别服务。请在设置的"语音"一栏填写。')
  }
  // multipart/form-data, assembled by hand so the bytes on the wire are exactly known.
  const boundary = `----PaperMentor${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`
  const field = (name: string, value: string): string =>
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
  const body = Buffer.concat([
    Buffer.from(field('model', service.model)),
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="speech.wav"\r\nContent-Type: audio/wav\r\n\r\n`
    ),
    Buffer.from(wav),
    Buffer.from(`\r\n--${boundary}--\r\n`)
  ])
  try {
    const response = await fetchViaChromium(`${service.baseURL}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${service.apiKey}`, 'Content-Type': `multipart/form-data; boundary=${boundary}` },
      body
    })
    if (!response.ok) throw new Error(await describeHttpError(response, '语音识别'))
    const result = (await response.json()) as { text?: string }
    // Some recognisers prefix the text with tags such as <|zh|><|NEUTRAL|>.
    return (result.text ?? '').replace(/<\|[^|]*\|>/g, '').trim()
  } catch (error) {
    throw isConnectionFailure(error) ? new Error(CONNECTION_HINT) : error
  }
}
