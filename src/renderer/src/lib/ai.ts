import type { AiEvent, ChatRequest, TranslateRequest } from '../../../shared/types'

type NewRequest = Omit<ChatRequest, 'requestId'> | Omit<TranslateRequest, 'requestId'>

export interface AiRun {
  /** Resolves with the full text; `aborted` is true if the user stopped it. */
  done: Promise<{ text: string; aborted: boolean }>
  cancel(): void
}

/** The message of an error, without the wrapper Electron adds when it comes from the main process. */
export function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}

const handlers = new Map<string, (event: AiEvent) => void>()
let subscribed = false

/**
 * Starts a chat or translation request in the main process and reports the
 * text as it grows. `onText` receives the whole text so far, not the delta.
 */
export function runAi(request: NewRequest, onText: (text: string) => void): AiRun {
  if (!subscribed) {
    window.api.onAiEvent((event) => handlers.get(event.requestId)?.(event))
    subscribed = true
  }
  const requestId = crypto.randomUUID()
  let text = ''

  const done = new Promise<{ text: string; aborted: boolean }>((resolve, reject) => {
    handlers.set(requestId, (event) => {
      if (event.type === 'delta') {
        text += event.text
        onText(text)
        return
      }
      handlers.delete(requestId)
      if (event.type === 'done') resolve({ text, aborted: !!event.aborted })
      else reject(new Error(event.message))
    })
    window.api.startAi({ ...request, requestId } as ChatRequest | TranslateRequest).catch((error) => {
      handlers.delete(requestId)
      reject(error instanceof Error ? error : new Error(String(error)))
    })
  })

  return { done, cancel: () => void window.api.cancelAi(requestId) }
}
