import { useCallback, useEffect, useRef, useState } from 'react'
import { SpeechChunker } from '../../../shared/speech'
import type { ChatMessage, VoiceSettings } from '../../../shared/types'
import { errorText, runAi } from '../lib/ai'
import { Speaker } from '../lib/speaker'
import { VoiceInput } from '../lib/voiceInput'
import { IconClose, IconMic, IconSend, IconStop, IconTrash } from './Icons'
import { Markdown } from './Markdown'

export interface ChatAction {
  kind: 'ask' | 'explain' | 'translate'
  text: string
  page: number
  /** Changes on every action so the same text can be sent twice. */
  nonce: number
}

interface Props {
  pdfPath: string
  title: string
  initialChat: ChatMessage[]
  ready: boolean
  /** The provider cannot read the PDF file itself and needs the extracted text. */
  sendPaperText: boolean
  /** Provider and model in use, shown under the input box. */
  modelLabel: string
  voice: VoiceSettings
  currentPage: number
  action: ChatAction | null
  getFullText(): Promise<string>
  onChatChange(chat: ChatMessage[]): void
  onSaveNote(text: string): void
  onOpenSettings(): void
}

interface Attached {
  text: string
  page: number
}

const QUICK_PROMPTS = [
  { label: '总结全文', prompt: '请用中文总结这篇论文：研究问题、核心方法、主要结果和结论，各用两三句话说明。' },
  { label: '核心贡献', prompt: '这篇论文的核心贡献和创新点是什么？和之前的工作相比，新在哪里？' },
  { label: '方法详解', prompt: '请一步一步讲解这篇论文的方法，假设我是刚接触这个方向的研究生。' },
  { label: '局限与疑问', prompt: '这篇论文有哪些局限、隐含假设或值得质疑的地方？后续可以怎么改进？' },
  { label: '讲解本页', prompt: '请讲解我正在阅读的这一页的主要内容，并解释其中的关键概念和公式。' }
]

const ACTION_PROMPTS: Record<'explain' | 'translate', string> = {
  explain: '请解释这段话的意思，并说明它在整篇论文中的作用。',
  translate: '请把这段话翻译成中文，并简要解释其中的关键术语。'
}

/** Added to what the model sees of a spoken question. */
const SPOKEN_HINT =
  '\n\n（这句话是语音转写的，可能有同音错字，请按最合理的意思理解。请像面对面交谈一样回答：简短、口语化，先说结论，不要用表格、代码块和公式符号。）'

/** What a stored message looks like to the model. */
function toApiContent(message: ChatMessage): string {
  if (message.role === 'assistant') return message.content
  const quote = message.quote
    ? message.quote
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n') + '\n\n'
    : ''
  const where = message.page ? `\n\n（我正在阅读第 ${message.page} 页）` : ''
  return quote + message.content + where + (message.spoken ? SPOKEN_HINT : '')
}

/** Where a voice conversation is: waiting for the user, hearing them, or answering. */
type VoicePhase = 'starting' | 'listening' | 'hearing' | 'transcribing' | 'answering' | 'speaking'

const PHASE_TEXT: Record<VoicePhase, string> = {
  starting: '正在打开麦克风…',
  listening: '在听，直接开口提问',
  hearing: '正在听你说…',
  transcribing: '正在识别…',
  answering: 'AI 正在回答…',
  speaking: '正在朗读回答…'
}

/**
 * Chat about the open paper. The parent gives this component a `key` per
 * paper, so the conversation here always belongs to one paper.
 */
export function ChatPanel(props: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>(props.initialChat)
  const [input, setInput] = useState('')
  const [quote, setQuote] = useState<Attached | null>(null)
  const [streaming, setStreaming] = useState(false)
  const cancelRef = useRef<(() => void) | null>(null)
  const busyRef = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const stickToBottom = useRef(true)
  const latest = useRef({ props, messages, quote })
  latest.current = { props, messages, quote }

  // Voice conversation. `voice.current` is set exactly while it is switched on.
  const [voiceOn, setVoiceOn] = useState(false)
  const [phase, setPhase] = useState<VoicePhase>('starting')
  const [voiceNote, setVoiceNote] = useState<{ text: string; settings?: boolean } | null>(null)
  const voice = useRef<{ input: VoiceInput } | null>(null)
  const phaseRef = useRef<VoicePhase>('starting')
  const speakerRef = useRef<Speaker | null>(null)
  /** Raised to silence the answer in progress: its remaining sentences are not read out. */
  const speechGate = useRef(0)
  const sending = useRef<Promise<void>>(Promise.resolve())
  const meter = useRef<HTMLSpanElement>(null)

  const enter = useCallback((next: VoicePhase) => {
    phaseRef.current = next
    setPhase(next)
  }, [])

  /** Back to waiting for the user to say something. */
  const listen = useCallback(() => {
    const session = voice.current
    if (!session) return
    enter('listening')
    // A short wait keeps the tail of the spoken answer out of the microphone.
    window.setTimeout(() => {
      if (voice.current === session && phaseRef.current === 'listening') session.input.setPaused(false)
    }, 250)
  }, [enter])

  const speaker = useCallback((): Speaker => {
    if (!speakerRef.current) {
      speakerRef.current = new Speaker()
      speakerRef.current.onIdle = () => {
        if (phaseRef.current === 'speaking') listen()
      }
    }
    return speakerRef.current
  }, [listen])

  useEffect(
    () => () => {
      cancelRef.current?.()
      voice.current?.input.stop()
      voice.current = null
      speakerRef.current?.stop()
    },
    []
  )

  useEffect(() => {
    const list = listRef.current
    if (list && stickToBottom.current) list.scrollTop = list.scrollHeight
  }, [messages])

  const ask = useCallback(
    async (question: string, attached: Attached | null, spoken: boolean) => {
      busyRef.current = true
      const { props: p, messages: history } = latest.current

      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        role: 'user',
        content: question,
        quote: attached?.text,
        page: attached?.page ?? p.currentPage,
        ...(spoken ? { spoken: true } : {})
      }
      const answerId = crypto.randomUUID()
      const base = [...history, userMessage]
      const withAnswer = (content: string, error = false): ChatMessage[] => [
        ...base,
        { id: answerId, role: 'assistant', content, error }
      ]
      setMessages(withAnswer(''))
      setInput('')
      setQuote(null)
      setStreaming(true)
      stickToBottom.current = true

      // In a voice conversation the answer is read aloud sentence by sentence while it arrives.
      const session = voice.current
      const gate = ++speechGate.current
      const chunker = session && p.voice.speakAnswers ? new SpeechChunker() : null
      const say = (sentences: string[]): void => {
        if (gate !== speechGate.current || voice.current !== session) return
        const settings = latest.current.props.voice
        const out = speaker()
        out.rate = settings.speechRate
        out.voiceName = settings.voiceName
        for (const sentence of sentences) out.speak(sentence)
      }
      if (session) {
        speakerRef.current?.stop()
        enter('answering')
        session.input.setPaused(!p.voice.bargeIn)
      }

      let partial = ''
      let finished = false
      let frame = 0
      try {
        const paperText = p.sendPaperText ? await p.getFullText() : undefined
        const run = runAi(
          {
            kind: 'chat',
            pdfPath: p.pdfPath,
            title: p.title,
            paperText,
            // Failed or empty answers are not part of the conversation.
            messages: base
              .filter((m) => !m.error && m.content.trim())
              .map((m) => ({ role: m.role, content: toApiContent(m) }))
          },
          (full) => {
            partial = full
            if (chunker) say(chunker.push(full))
            cancelAnimationFrame(frame)
            frame = requestAnimationFrame(() => {
              if (!finished) setMessages(withAnswer(full))
            })
          }
        )
        cancelRef.current = run.cancel
        const { text: answer, aborted } = await run.done
        finished = true
        if (chunker && !aborted) say(chunker.flush(answer))
        const final = answer.trim() ? withAnswer(answer) : aborted ? base : withAnswer('（没有收到回答，请重试。）', true)
        setMessages(final)
        latest.current.props.onChatChange(final)
      } catch (error) {
        finished = true
        const reason = errorText(error)
        const final = withAnswer(partial ? `${partial}\n\n---\n${reason}` : reason, true)
        setMessages(final)
        latest.current.props.onChatChange(final)
      } finally {
        busyRef.current = false
        cancelRef.current = null
        setStreaming(false)
        if (voice.current && phaseRef.current === 'answering') {
          if (speakerRef.current?.busy) enter('speaking')
          else listen()
        }
      }
    },
    [enter, listen, speaker]
  )

  const send = useCallback(
    (text: string, attached: Attached | null, spoken = false): Promise<void> => {
      const question = text.trim()
      if (!question || busyRef.current) return Promise.resolve()
      sending.current = ask(question, attached, spoken)
      return sending.current
    },
    [ask]
  )

  // Requests coming from the selection toolbar in the PDF.
  const lastNonce = useRef(0)
  useEffect(() => {
    const action = props.action
    if (!action || action.nonce === lastNonce.current) return
    lastNonce.current = action.nonce
    const attached = { text: action.text, page: action.page }
    if (action.kind === 'ask') {
      setQuote(attached)
      inputRef.current?.focus()
    } else {
      void send(ACTION_PROMPTS[action.kind], attached)
    }
  }, [props.action, send])

  /** Stops the answer: both the text still arriving and the reading aloud. */
  const interrupt = useCallback(() => {
    speechGate.current++
    speakerRef.current?.stop()
    cancelRef.current?.()
    if (phaseRef.current === 'speaking') listen()
  }, [listen])

  const stopVoice = useCallback(() => {
    const session = voice.current
    if (!session) return
    voice.current = null
    session.input.stop()
    speechGate.current++
    speakerRef.current?.stop()
    setVoiceOn(false)
  }, [])

  const startVoice = useCallback(async () => {
    if (voice.current) return
    if (!latest.current.props.voice.sttReady) {
      setVoiceNote({ text: '语音对话需要先配置语音识别服务，用来把你说的话转成文字。', settings: true })
      return
    }

    /** A finished sentence from the microphone: recognise it, then ask it. */
    const heard = async (wav: Uint8Array): Promise<void> => {
      if (voice.current !== session) return
      enter('transcribing')
      session.input.setPaused(true)
      let text: string
      try {
        text = await window.api.transcribe(wav)
      } catch (error) {
        if (voice.current !== session) return
        setVoiceNote({ text: errorText(error) })
        return listen()
      }
      if (voice.current !== session) return
      // Noise sometimes comes back as nothing, or as a stray character.
      if (text.replace(/[\s\p{P}]/gu, '').length < 2) return listen()
      // An answer that was just interrupted may still be winding down.
      while (busyRef.current) await sending.current
      if (voice.current !== session) return
      void send(text, latest.current.quote, true)
    }

    const session = {
      input: new VoiceInput({
        onSpeechStart: () => {
          if (voice.current !== session) return
          // Only reached while answering when "speak to interrupt" is on.
          if (phaseRef.current === 'answering' || phaseRef.current === 'speaking') {
            speechGate.current++
            speakerRef.current?.stop()
            cancelRef.current?.()
          }
          setVoiceNote(null)
          enter('hearing')
        },
        onSpeechCancel: () => {
          if (voice.current === session && phaseRef.current === 'hearing') enter('listening')
        },
        onUtterance: (wav) => void heard(wav),
        onLevel: (level) => {
          if (meter.current) meter.current.style.transform = `scaleX(${level.toFixed(3)})`
        }
      })
    }
    voice.current = session
    setVoiceNote(null)
    setVoiceOn(true)
    enter('starting')
    try {
      await session.input.start()
    } catch (error) {
      if (voice.current !== session) return
      voice.current = null
      setVoiceOn(false)
      setVoiceNote({ text: errorText(error) })
      return
    }
    if (voice.current !== session) return
    if (busyRef.current) {
      enter('answering')
      session.input.setPaused(!latest.current.props.voice.bargeIn)
    } else {
      enter('listening')
    }
  }, [enter, listen, send])

  const clear = (): void => {
    interrupt()
    setMessages([])
    props.onChatChange([])
  }

  if (!props.ready) {
    return (
      <div className="chat">
        <div className="empty grow">
          <p>
            向 AI 提问需要先在设置里选择模型、填写 API Key。
            <br />
            可以用 Claude、ChatGPT、DeepSeek 等；Key 只保存在这台电脑上（经 Windows 加密）。
          </p>
          <button className="btn primary" onClick={props.onOpenSettings}>
            打开设置
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="chat">
      <div
        className="chat-list"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
        }}
      >
        {messages.length === 0 ? (
          <div className="chat-welcome">
            <p className="chat-welcome-title">关于这篇论文，想了解什么？</p>
            <p className="muted">
              AI 已经可以读到整篇论文。可以在 PDF 里选中一段文字再点"提问"，也可以点输入框旁的话筒，边读边开口问。
            </p>
            <div className="chips">
              {QUICK_PROMPTS.map((q) => (
                <button key={q.label} className="chip" onClick={() => void send(q.prompt, null)}>
                  {q.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m, index) => {
            const pending = streaming && index === messages.length - 1 && m.role === 'assistant'
            return (
              <div key={m.id} className={`msg ${m.role}${m.error ? ' error' : ''}`}>
                {m.quote && <blockquote className="msg-quote">{m.quote}</blockquote>}
                {m.role === 'user' ? (
                  <div className="msg-text">
                    {m.spoken && (
                      <span className="msg-spoken" title="语音提问">
                        <IconMic size={13} />
                      </span>
                    )}
                    {m.content}
                  </div>
                ) : m.content ? (
                  <Markdown text={m.content} />
                ) : (
                  <div className="thinking">
                    <span />
                    <span />
                    <span />
                    正在阅读和思考…
                  </div>
                )}
                {m.role === 'assistant' && m.content && !pending && !m.error && (
                  <div className="msg-actions">
                    <button className="link" onClick={() => void navigator.clipboard.writeText(m.content)}>
                      复制
                    </button>
                    <button className="link" onClick={() => props.onSaveNote(m.content)}>
                      存入笔记
                    </button>
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {messages.length > 0 && !streaming && (
        <div className="chips compact">
          {QUICK_PROMPTS.map((q) => (
            <button key={q.label} className="chip" onClick={() => void send(q.prompt, null)}>
              {q.label}
            </button>
          ))}
          <button className="icon-btn" onClick={clear} title="清空这篇论文的对话">
            <IconTrash />
          </button>
        </div>
      )}

      {(voiceOn || voiceNote) && (
        <div className={`voice-strip${voiceOn ? ` ${phase}` : ''}${voiceNote ? ' note' : ''}`}>
          {voiceOn && (
            <span className="voice-meter">
              <span ref={meter} />
            </span>
          )}
          <span className="voice-status">{voiceNote?.text ?? PHASE_TEXT[phase]}</span>
          {voiceNote?.settings && (
            <button className="link" onClick={props.onOpenSettings}>
              打开设置
            </button>
          )}
          {voiceOn && phase === 'hearing' && (
            <button className="link" onClick={() => voice.current?.input.finishNow()}>
              说完了
            </button>
          )}
          {voiceOn && (phase === 'answering' || phase === 'speaking') && (
            <button className="link" onClick={interrupt}>
              打断
            </button>
          )}
          {!voiceOn && (
            <button className="icon-btn" onClick={() => setVoiceNote(null)} title="关闭提示">
              <IconClose />
            </button>
          )}
        </div>
      )}

      <div className="composer">
        {quote && (
          <div className="composer-quote">
            <span className="composer-quote-text">{quote.text}</span>
            <button className="icon-btn" onClick={() => setQuote(null)} title="移除引用">
              <IconClose />
            </button>
          </div>
        )}
        <div className="composer-row">
          <textarea
            ref={inputRef}
            value={input}
            rows={2}
            placeholder={
              voiceOn
                ? '直接开口说，也可以在这里打字'
                : quote
                  ? '针对选中的这段文字提问…'
                  : '向 AI 提问，Enter 发送，Shift+Enter 换行'
            }
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send(input, quote)
              }
            }}
          />
          <button
            className={`mic${voiceOn ? ' on' : ''}`}
            onClick={() => (voiceOn ? stopVoice() : void startVoice())}
            title={voiceOn ? '结束语音对话' : '语音对话：开口提问，AI 读出回答'}
          >
            <IconMic />
          </button>
          {streaming ? (
            <button className="send stop" onClick={interrupt} title="停止生成">
              <IconStop />
            </button>
          ) : (
            <button className="send" disabled={!input.trim()} onClick={() => void send(input, quote)} title="发送">
              <IconSend />
            </button>
          )}
        </div>
      </div>
      <button className="model-label" onClick={props.onOpenSettings} title="更换模型">
        {props.modelLabel}
      </button>
    </div>
  )
}
