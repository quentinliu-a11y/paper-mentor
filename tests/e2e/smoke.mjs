// End-to-end smoke test: drives the built app with Playwright against a local
// stand-in for the Anthropic API, an OpenAI-compatible API and a speech
// recognition API, so it needs no API key and costs nothing. The microphone is
// replaced by a generated sound file and the speech synthesiser by a recorder,
// so the test neither listens to the room nor makes a sound.
//
//   npm run build && node tests/e2e/smoke.mjs <folder-with-a-pdf> [screenshot-dir]
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const papers = resolve(process.argv[2] ?? '')
const shots = resolve(process.argv[3] ?? join(root, '.tmp', 'shots'))
const pdfName = readdirSync(papers).find((f) => f.toLowerCase().endsWith('.pdf'))
assert.ok(pdfName, `no PDF found in ${papers}`)
mkdirSync(shots, { recursive: true })

// ---- fake AI services ----------------------------------------------------

const requests = []
const CHAT_ANSWER =
  '## 总结\n\n这篇论文提出了 **Transformer**，完全基于注意力机制（见第 3 节）。\n\n' +
  '缩放点积注意力定义为 $\\mathrm{Attention}(Q,K,V)=\\mathrm{softmax}(\\frac{QK^T}{\\sqrt{d_k}})V$。\n\n' +
  '| 模型 | BLEU |\n|---|---|\n| Transformer (big) | 28.4 |\n'
const TRANSLATION = '## 摘要\n\n主流的序列转换模型基于复杂的循环或卷积神经网络。我们提出了一种新的简单网络架构 Transformer。'

const OPENAI_ANSWER = '这是 **DeepSeek** 的回答：论文用自注意力取代了循环结构。'
const VOICE_ANSWER = '核心贡献是 **Transformer**。它只用注意力机制，不需要循环网络。\n\n训练也更快！'
const HEARD = '这篇论文的核心贡献是什么？'

/** The OpenAI-compatible part: model list, streaming chat and speech recognition, under /oai/v1. */
async function openAiStandIn(req, res, json) {
  const reply = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  const expected = req.url.includes('/audio/') ? 'Bearer stt-key' : 'Bearer ds-key'
  if (req.headers.authorization !== expected) return reply(401, { error: { message: 'Incorrect API key provided' } })
  if (req.url === '/oai/v1/models') {
    return reply(200, { object: 'list', data: [{ id: 'text-embedding-test' }, { id: 'deepseek-test-reasoner' }, { id: 'deepseek-test-chat' }] })
  }
  // Recognisers such as SenseVoice put tags in front of the text.
  if (req.url === '/oai/v1/audio/transcriptions') return reply(200, { text: `<|zh|><|NEUTRAL|><|Speech|>${HEARD}` })
  if (req.url !== '/oai/v1/chat/completions') return reply(404, { error: { message: 'not found' } })

  const system = json.messages[0].content
  const question = json.messages.at(-1).content
  const answer = system.includes('翻译助手') ? TRANSLATION : question.includes('语音转写') ? VOICE_ANSWER : OPENAI_ANSWER
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (choice) => res.write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] })}\n\n`)
  send({ delta: { role: 'assistant', content: '' } })
  send({ delta: { reasoning_content: '（思考过程，不应显示）' } })
  for (let i = 0; i < answer.length; i += 5) {
    send({ delta: { content: answer.slice(i, i + 5) } })
    await new Promise((r) => setTimeout(r, 15))
  }
  send({ delta: {}, finish_reason: 'stop' })
  res.write('data: [DONE]\n\n')
  res.end()
}

const server = createServer((req, res) => {
  const chunks = []
  req.on('data', (chunk) => chunks.push(chunk))
  req.on('end', async () => {
    const raw = Buffer.concat(chunks)
    const isJson = (req.headers['content-type'] ?? '').includes('application/json')
    const json = isJson && raw.length ? JSON.parse(raw.toString('utf8')) : {}
    requests.push({ url: req.url, headers: req.headers, body: json, raw })
    if (req.url.startsWith('/oai/')) return openAiStandIn(req, res, json)
    const system = typeof json.system === 'string' ? json.system : JSON.stringify(json.system)
    const answer = system.includes('翻译助手') ? TRANSLATION : CHAT_ANSWER
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (event) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    send({
      type: 'message_start',
      message: {
        id: 'msg_test',
        type: 'message',
        role: 'assistant',
        model: json.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 }
      }
    })
    send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    for (let i = 0; i < answer.length; i += 12) {
      send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer.slice(i, i + 12) } })
      await new Promise((r) => setTimeout(r, 15))
    }
    send({ type: 'content_block_stop', index: 0 })
    send({ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } })
    send({ type: 'message_stop' })
    res.end()
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const baseURL = `http://127.0.0.1:${server.address().port}`

// ---- app under test ------------------------------------------------------

const userData = mkdtempSync(join(tmpdir(), 'paper-mentor-e2e-'))
writeFileSync(
  join(userData, 'settings.json'),
  JSON.stringify({ baseURL, lastFolder: papers, apiKeyEnc: 'plain:test-key' })
)

// What the fake microphone "hears": a second of quiet, 1.6 s of a voice-like
// sound (a few harmonics with a syllable rhythm), then quiet again.
function writeFakeSpeech(file) {
  const rate = 48000
  const samples = new Int16Array(rate * 5)
  let phase = 0
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate
    const talking = t > 1.2 && t < 2.8
    phase += (2 * Math.PI * (130 + 40 * Math.sin(2 * Math.PI * 1.3 * t))) / rate
    const syllable = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t)
    const voice = (Math.sin(phase) + 0.6 * Math.sin(2 * phase) + 0.4 * Math.sin(3 * phase) + 0.25 * Math.sin(5 * phase)) / 2.25
    const value = talking ? 0.5 * syllable * voice : 0.0006 * (Math.random() * 2 - 1)
    samples[i] = Math.round(value * 32767)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + samples.length * 2, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(samples.length * 2, 40)
  writeFileSync(file, Buffer.concat([header, Buffer.from(samples.buffer)]))
}
const fakeSpeech = join(userData, 'fake-speech.wav')
writeFakeSpeech(fakeSpeech)
const mediaFlags = ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${fakeSpeech}%noloop`]

const problems = []
async function launch() {
  // Set PAPER_MENTOR_EXE to test the packaged app instead of the build in out/.
  const exe = process.env.PAPER_MENTOR_EXE
  const app = await electron.launch({
    ...(exe ? { executablePath: exe, args: mediaFlags } : { args: ['.', ...mediaFlags], cwd: root }),
    env: { ...process.env, PAPER_MENTOR_USER_DATA: userData }
  })
  const win = await app.firstWindow()
  win.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`))
  win.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`))
  await win.waitForSelector('.side-pane')
  return { app, win }
}
const shot = (win, name) => win.screenshot({ path: join(shots, `${name}.png`) })
const step = (name) => console.log(`ok  ${name}`)

let { app, win } = await launch()
try {
  await shot(win, '01-start')
  await win.getByRole('button', { name: pdfName.replace(/\.pdf$/i, '') }).first().click()
  await win.waitForSelector('.pdfViewer .page .textLayer span', { timeout: 30000 })
  const pageTotal = await win.locator('.toolbar .group .muted').first().innerText()
  assert.match(pageTotal, /\/ \d+/)
  step(`opens the PDF from the folder tree (${pageTotal.trim()} pages)`)
  await win.waitForTimeout(800)
  await shot(win, '02-opened')

  // Select two lines of body text by dragging, then copy.
  const spans = win.locator('.pdfViewer .page[data-page-number="1"] .textLayer span')
  const boxes = []
  for (let i = 0; i < (await spans.count()) && boxes.length < 400; i++) {
    const box = await spans.nth(i).boundingBox()
    const text = await spans.nth(i).innerText()
    if (box && text.trim().length > 40) boxes.push({ box, text })
  }
  assert.ok(boxes.length >= 2, 'expected long text lines on page 1')
  const [first, second] = boxes
  await win.mouse.move(first.box.x + 2, first.box.y + first.box.height / 2)
  await win.mouse.down()
  await win.mouse.move(second.box.x + second.box.width - 2, second.box.y + second.box.height / 2, { steps: 8 })
  await win.mouse.up()
  await win.waitForSelector('.selection-bar')
  await app.evaluate(({ clipboard }) => clipboard.clear())
  await win.keyboard.press('Control+C')
  await win.waitForTimeout(200)
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText())
  assert.ok(copied.length > 60, `copied text too short: ${JSON.stringify(copied)}`)
  assert.ok(!copied.includes('\n'), `copied text still has line breaks: ${JSON.stringify(copied)}`)
  step(`copies selected text as one line (${copied.length} chars): "${copied.slice(0, 60)}…"`)
  await shot(win, '03-selection')

  // Selection toolbar -> "解释" sends the quote to the chat.
  await win.locator('.selection-bar button', { hasText: '解释' }).click()
  await win.waitForSelector('.msg.user .msg-quote')
  await win.waitForSelector('.msg.assistant .md table', { timeout: 15000 })
  await win.waitForSelector('.msg.assistant .md .katex')
  step('selection toolbar asks the AI; answer streams in with table and formula rendered')

  const chat = requests.find((r) => !JSON.stringify(r.body.system).includes('翻译助手'))
  const firstContent = chat.body.messages[0].content
  assert.equal(firstContent[0].type, 'document')
  assert.equal(firstContent[0].source.media_type, 'application/pdf')
  assert.ok(firstContent[0].source.data.length > 100000, 'PDF should be attached in full')
  assert.deepEqual(firstContent[0].cache_control, { type: 'ephemeral' })
  assert.match(firstContent[1].text, /^> /)
  assert.equal(chat.body.model, 'claude-opus-5-6')
  assert.equal(chat.headers.authorization, 'Bearer test-key')
  step('chat request carries the whole PDF (cached), the quote and the default model')
  await shot(win, '04-chat')

  // Translation of the current page.
  await win.getByRole('button', { name: '翻译这一页' }).click()
  await win.waitForSelector('.translation-body .md h2')
  await win.getByRole('button', { name: '重新翻译这一页' }).waitFor()
  const translate = requests.find((r) => JSON.stringify(r.body.system).includes('翻译助手'))
  assert.ok(translate.body.messages[0].content.length > 200, 'page text should be sent for translation')
  assert.ok(!translate.body.messages[0].content.includes('-\n'))
  step('translates the current page and shows it beside the PDF')
  await shot(win, '05-translation')

  // Find in paper.
  await win.keyboard.press('Control+F')
  await win.locator('.find input').fill('attention')
  await win.waitForFunction(() => /\d+\/[1-9]\d*/.test(document.querySelector('.find-count')?.textContent ?? ''))
  const count = await win.locator('.find-count').innerText()
  assert.ok((await win.locator('.textLayer .highlight').count()) > 0, 'matches should be highlighted')
  await shot(win, '05b-find')
  step(`find in paper reports matches (${count})`)
  await win.keyboard.press('Escape')

  // Handwriting. Pen events are synthesised so pressure can be controlled.
  await win.locator('.page-input').fill('1')
  await win.locator('.page-input').press('Enter')
  await win.locator('.toolbar .icon-btn[title^="手写"]').click()
  await win.waitForSelector('.ink-bar')
  const page1 = '.page[data-page-number="1"]'
  const penStroke = (pressure, y) =>
    win.evaluate(
      ([selector, pressure, y]) => {
        const svg = document.querySelector(selector)
        const rect = svg.getBoundingClientRect()
        const fire = (type, x, p) =>
          svg.dispatchEvent(
            new PointerEvent(type, {
              pointerId: 77,
              pointerType: 'pen',
              isPrimary: true,
              button: type === 'pointermove' ? -1 : 0,
              buttons: type === 'pointerup' ? 0 : 1,
              clientX: rect.left + x,
              clientY: rect.top + y,
              pressure: p,
              bubbles: true,
              cancelable: true
            })
          )
        fire('pointerdown', 80, pressure)
        for (let x = 84; x <= 260; x += 4) fire('pointermove', x, pressure)
        fire('pointerup', 260, 0)
      },
      [`${page1} .ink-pen`, pressure, y]
    )
  await penStroke(0.08, 40)
  await penStroke(0.95, 70)
  const heights = await win.locator(`${page1} .ink-pen path`).evaluateAll((paths) =>
    paths.map((p) => p.getBoundingClientRect().height)
  )
  assert.equal(heights.length, 2)
  assert.ok(heights[1] > heights[0] * 2, `heavy stroke should be much thicker: ${heights}`)
  step(`pen pressure changes stroke width (light ${heights[0].toFixed(1)}px, heavy ${heights[1].toFixed(1)}px)`)

  // A real mouse drag with the highlighter, over the abstract.
  await win.locator('.ink-bar .icon-btn[title="荧光笔"]').click()
  const pageBox = await win.locator(page1).boundingBox()
  const viewBox = await win.locator('.pdf-container').boundingBox()
  const dragY = viewBox.y + viewBox.height / 2
  await win.mouse.move(pageBox.x + pageBox.width * 0.3, dragY)
  await win.mouse.down()
  await win.mouse.move(pageBox.x + pageBox.width * 0.7, dragY, { steps: 12 })
  await win.mouse.up()
  assert.equal(await win.locator(`${page1} .ink-marker path`).count(), 1)
  assert.equal(await win.locator('.selection-bar').count(), 0, 'drawing must not select text')
  step('highlighter draws with the mouse on its own blended layer; no text gets selected')
  await shot(win, '05c-ink')

  // Zooming re-renders the page; the ink must still be there and scale with it.
  const before = await win.locator(`${page1} .ink-pen path`).first().boundingBox()
  await win.locator('.toolbar .icon-btn[title^="放大"]').click()
  await win.waitForTimeout(1200)
  const after = await win.locator(`${page1} .ink-pen path`).first().boundingBox()
  assert.equal(await win.locator(`${page1} .ink-pen path`).count(), 2)
  assert.ok(after.width > before.width * 1.05, 'ink should scale with the page')
  step('ink survives zoom and scales with the page')

  // Zoomed in, the page is wider than the pane: right-button drag moves it,
  // in handwriting mode too, and must not leave a stroke behind.
  await win.locator('.toolbar .icon-btn[title^="放大"]').click()
  await win.locator('.toolbar .icon-btn[title^="放大"]').click()
  await win.waitForTimeout(1200)
  const scrollOf = () => win.locator('.pdf-container').evaluate((el) => [el.scrollLeft, el.scrollTop, el.scrollWidth - el.clientWidth])
  const [left0, top0, maxLeft] = await scrollOf()
  assert.ok(maxLeft > 100, 'zoomed page should overflow horizontally')
  const strokesBefore = await win.locator('.ink-pen path, .ink-marker path').count()
  const cx = viewBox.x + viewBox.width / 2
  const cy = viewBox.y + viewBox.height / 2
  await win.mouse.move(cx, cy)
  await win.mouse.down({ button: 'right' })
  await win.mouse.move(cx - 120, cy - 90, { steps: 6 })
  assert.equal(await win.locator('.pdf-container.panning').count(), 1)
  await win.mouse.up({ button: 'right' })
  const [left1, top1] = await scrollOf()
  assert.equal(Math.round(left1 - left0), 120)
  assert.equal(Math.round(top1 - top0), 90)
  assert.equal(await win.locator('.pdf-container.panning').count(), 0)
  assert.equal(await win.locator('.ink-pen path, .ink-marker path').count(), strokesBefore)
  step('right-button drag pans the zoomed page (and draws nothing in handwriting mode)')
  await win.locator('.toolbar .icon-btn[title="适合宽度"]').click()
  await win.waitForTimeout(800)

  // Eraser removes a whole stroke; undo brings it back; redo removes it again.
  await win.locator('.ink-bar .icon-btn[title^="橡皮"]').click()
  await win.evaluate((selector) => {
    const svg = document.querySelector(selector)
    const rect = svg.getBoundingClientRect()
    const fire = (type, buttons) =>
      svg.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 78, pointerType: 'pen', isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons,
          clientX: rect.left + 150, clientY: rect.top + 70, pressure: 0.5, bubbles: true, cancelable: true
        })
      )
    fire('pointerdown', 1)
    fire('pointerup', 0)
  }, `${page1} .ink-pen`)
  assert.equal(await win.locator(`${page1} .ink-pen path`).count(), 1)
  await win.locator('.ink-bar .icon-btn[title^="撤销"]').click()
  assert.equal(await win.locator(`${page1} .ink-pen path`).count(), 2)
  await win.keyboard.press('Control+Y')
  assert.equal(await win.locator(`${page1} .ink-pen path`).count(), 1)
  await win.keyboard.press('Control+Z')
  assert.equal(await win.locator(`${page1} .ink-pen path`).count(), 2)
  step('eraser removes a whole stroke; undo and redo work (buttons and Ctrl+Z / Ctrl+Y)')

  // Leaving handwriting mode gives text selection back.
  await win.keyboard.press('Escape')
  assert.equal(await win.locator('.ink-bar').count(), 0)
  await win.locator('.pdf-container').evaluate((el) => (el.scrollTop = 0))
  await win.waitForTimeout(300)
  const line = await win.locator(`${page1} .textLayer span`).filter({ hasText: /\S{4,}.*\s.*\S{4,}/ }).first().boundingBox()
  await win.mouse.move(line.x + 2, line.y + line.height / 2)
  await win.mouse.down()
  await win.mouse.move(line.x + line.width - 2, line.y + line.height / 2, { steps: 6 })
  await win.mouse.up()
  await win.waitForSelector('.selection-bar')
  await win.keyboard.press('Escape')
  step('after leaving handwriting mode, text can be selected again')

  // ---- another vendor: an OpenAI-compatible provider ----------------------
  await win.locator('.toolbar .icon-btn[title="设置"]').click()
  const dialog = win.getByRole('dialog', { name: '设置' })
  // The settings file was written by the first version of the app; its Claude key and model must have carried over.
  assert.equal(await dialog.locator('select[aria-label="厂商"]').inputValue(), 'anthropic')
  assert.equal(await dialog.locator('select[aria-label="模型"]').inputValue(), 'claude-opus-5-6')
  await dialog.locator('select[aria-label="厂商"]').selectOption('deepseek')
  await dialog.locator('input[aria-label="Base URL"]').fill(`${baseURL}/oai/v1/`)
  await dialog.locator('input[aria-label="API Key"]').fill('wrong-key')
  await dialog.getByRole('button', { name: '获取模型列表' }).click()
  await dialog.locator('small.error-text', { hasText: 'API Key 无效' }).waitFor()
  await dialog.locator('input[aria-label="API Key"]').fill('ds-key')
  await dialog.getByRole('button', { name: '获取模型列表' }).click()
  await dialog.locator('small.ok-text', { hasText: '找到 2 个模型' }).waitFor()
  await dialog.locator('select[aria-label="模型"]').selectOption('deepseek-test-chat')
  step('settings: a wrong key is reported; with the right one the provider lists its chat models')

  await dialog.locator('select[aria-label="语音识别服务"]').selectOption('custom')
  await dialog.locator('input[aria-label="识别接口地址"]').fill(`${baseURL}/oai/v1`)
  await dialog.locator('input[aria-label="识别模型"]').fill('test-stt')
  await dialog.locator('input[aria-label="语音识别 Key"]').fill('stt-key')
  await dialog.locator('.modal-body').evaluate((el) => (el.scrollTop = el.scrollHeight))
  await shot(win, '05d-settings')
  await dialog.getByRole('button', { name: '保存' }).click()
  await win.locator('.model-label', { hasText: 'DeepSeek · deepseek-test-chat' }).waitFor()
  const onDisk = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))
  assert.equal(onDisk.provider, 'deepseek')
  assert.equal(onDisk.apiKeyEnc, undefined, 'the old top-level key field should be gone')
  assert.equal(onDisk.providers.anthropic.keyEnc, 'plain:test-key')
  assert.match(onDisk.providers.deepseek.keyEnc, /^(enc|plain):/)
  assert.match(onDisk.voice.sttKeyEnc, /^(enc|plain):/)
  const diskText = JSON.stringify(onDisk)
  if (onDisk.providers.deepseek.keyEnc.startsWith('enc:')) assert.ok(!diskText.includes('ds-key') && !diskText.includes('stt-key'), 'new keys must be encrypted on disk')
  step('settings are saved per provider; the old Claude key carried over; new keys are stored encrypted')

  await win.locator('.composer textarea').fill('自注意力取代了什么？')
  await win.locator('.composer textarea').press('Enter')
  await win.locator('.msg.assistant', { hasText: '论文用自注意力取代了循环结构' }).waitFor()
  assert.equal(await win.locator('.msg.assistant', { hasText: '思考过程' }).count(), 0, 'reasoning must not be shown as the answer')
  const oai = requests.filter((r) => r.url === '/oai/v1/chat/completions').at(-1)
  assert.equal(oai.headers.authorization, 'Bearer ds-key')
  assert.equal(oai.body.model, 'deepseek-test-chat')
  assert.equal(oai.body.stream, true)
  assert.equal(oai.body.messages[0].role, 'system')
  assert.ok(oai.body.messages[1].content.includes('<paper>') && oai.body.messages[1].content.length > 30000, 'paper text should be sent')
  assert.ok(oai.body.messages[1].content.includes('Attention'), 'paper text should be the paper')
  assert.ok(oai.body.messages.length >= 4, 'the earlier conversation should be included')
  assert.ok(oai.body.messages.at(-1).content.startsWith('自注意力取代了什么？'))
  step('a question goes to the OpenAI-compatible provider with the paper text and the history; the answer streams in')

  // ---- voice conversation ---------------------------------------------------
  await win.evaluate(() => {
    // Record what would be said instead of saying it.
    window.__spoken = []
    speechSynthesis.speak = (utterance) => {
      window.__spoken.push(utterance.text)
      setTimeout(() => utterance.onend?.(new Event('end')), 40)
    }
    speechSynthesis.cancel = () => {}
  })
  await win.locator('.composer .mic').click()
  await win.waitForSelector('.voice-strip')
  await win.waitForSelector('.voice-strip.hearing', { timeout: 15000 })
  await shot(win, '05e-voice')
  await win.locator('.msg.user', { hasText: HEARD }).locator('.msg-spoken').waitFor({ timeout: 15000 })
  await win.locator('.msg.assistant', { hasText: '训练也更快' }).waitFor()
  const stt = requests.find((r) => r.url === '/oai/v1/audio/transcriptions')
  assert.equal(stt.headers.authorization, 'Bearer stt-key')
  assert.match(stt.headers['content-type'], /^multipart\/form-data; boundary=/)
  const form = stt.raw.toString('latin1')
  assert.match(form, /name="model"\r\n\r\ntest-stt\r\n/)
  assert.match(form, /name="file"; filename="speech\.wav"/)
  const wavAt = stt.raw.indexOf('RIFF')
  assert.equal(stt.raw.toString('latin1', wavAt + 8, wavAt + 12), 'WAVE')
  assert.equal(stt.raw.readUInt32LE(wavAt + 24), 16000, 'audio should be sent at 16 kHz')
  const heardSeconds = stt.raw.readUInt32LE(wavAt + 40) / 2 / 16000
  assert.ok(heardSeconds > 1.5 && heardSeconds < 5, `recorded ${heardSeconds.toFixed(1)} s`)
  const voiceChat = requests.filter((r) => r.url === '/oai/v1/chat/completions').at(-1)
  assert.ok(voiceChat.body.messages.at(-1).content.startsWith(HEARD), 'recogniser tags should be stripped')
  assert.ok(voiceChat.body.messages.at(-1).content.includes('语音转写'))
  await win.waitForSelector('.voice-strip.listening')
  const spoken = (await win.evaluate(() => window.__spoken)).join('').replace(/\s+/g, '')
  assert.equal(spoken, '核心贡献是Transformer。它只用注意力机制，不需要循环网络。训练也更快！')
  assert.equal(requests.filter((r) => r.url === '/oai/v1/audio/transcriptions').length, 1, 'only one utterance was spoken')
  await win.locator('.composer .mic').click()
  assert.equal(await win.locator('.voice-strip').count(), 0)
  step(`voice: ${heardSeconds.toFixed(1)} s of speech is recognised, asked, answered and read aloud without Markdown; then it listens again`)

  // Page navigation, then excerpt to notes.
  await win.locator('.page-input').fill('3')
  await win.locator('.page-input').press('Enter')
  await win.waitForFunction(() => document.querySelector('.pane-title')?.textContent?.includes('第 3 页'))
  step('page navigation moves the PDF and the translation pane together')
  await win.locator('.tabs .tab', { hasText: '笔记' }).click()
  await win.locator('.notes').fill('我的笔记：注意力机制')
  await win.locator('.tabs .tab', { hasText: '大纲' }).click()
  await win.waitForTimeout(300)
  await shot(win, '06-outline-notes')
  const outlineRows = await win.locator('.tree-row.outline').count()
  step(`outline tab lists ${outlineRows} entries`)
  await win.waitForTimeout(1200) // let debounced saves land

  // Everything should survive a restart.
  await app.close()
  ;({ app, win } = await launch())
  await win.locator('.section-label', { hasText: '最近打开' }).waitFor()
  await win.locator('.tree-row.file').first().click()
  await win.waitForSelector('.pdfViewer .page .textLayer span', { timeout: 30000 })
  await win.waitForSelector('.msg.assistant .md table')
  await win.waitForFunction(() => document.querySelector('.page-input')?.value === '3')
  await win.locator('.tabs .tab', { hasText: '笔记' }).click()
  assert.equal(await win.locator('.notes').inputValue(), '我的笔记：注意力机制')
  await win.locator('.page-input').fill('1')
  await win.locator('.page-input').press('Enter')
  await win.waitForSelector('.translation-body .md h2')
  await win.waitForFunction(
    () =>
      document.querySelectorAll('.page[data-page-number="1"] .ink-pen path').length === 2 &&
      document.querySelectorAll('.page[data-page-number="1"] .ink-marker path').length === 1
  )
  step('chat, notes, translation, handwriting and reading position are restored after restart')
  await shot(win, '07-restored')

  // The chat tab is hidden behind the notes at this point.
  await win.locator('.model-label', { hasText: 'DeepSeek · deepseek-test-chat' }).waitFor({ state: 'attached' })
  const saved = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8'))
  assert.ok(saved.recentFiles?.length === 1)
  assert.deepEqual(problems, [], 'renderer reported errors')
  console.log('\nALL PASSED — screenshots in', shots)
} catch (error) {
  await shot(win, 'failure').catch(() => {})
  console.error('\nFAILED:', error)
  if (problems.length) console.error('renderer problems:\n' + problems.join('\n'))
  process.exitCode = 1
} finally {
  await app.close().catch(() => {})
  server.close()
}
