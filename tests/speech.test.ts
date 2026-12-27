import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CODE_NOTE, SpeechChunker, speakable, TABLE_NOTE } from '../src/shared/speech.ts'

test('speakable drops Markdown marks but keeps the words', () => {
  assert.equal(
    speakable('## 核心贡献\n\n这篇论文提出了 **Transformer**，完全基于*注意力*机制（见 [第 3 节](#s3)）。'),
    '核心贡献。 这篇论文提出了 Transformer，完全基于注意力机制（见 第 3 节）。'
  )
  assert.equal(speakable('- 第一点\n- 第二点。\n\n1. 先做这个\n2. 再做那个'), '第一点。 第二点。 1、先做这个。 2、再做那个。')
  assert.equal(speakable('> 引用的原文\n\n---\n\n详见 https://arxiv.org/abs/1706.03762 。'), '引用的原文。 详见 链接 。')
})

test('speakable reads short formulas and skips long ones, tables and code', () => {
  assert.equal(speakable('其中 $d_k$ 是键的维度，$n = 6$。'), '其中 dk 是键的维度，n = 6。')
  assert.equal(speakable('注意力定义为 $\\mathrm{softmax}(\\frac{QK^T}{\\sqrt{d_k}})V$。'), '注意力定义为 公式。')
  assert.equal(speakable('定义如下：\n\n$$\nE = mc^2\n$$\n\n很简单。'), '定义如下： 公式请看屏幕。 很简单。')
  assert.equal(speakable('结果：\n\n| 模型 | BLEU |\n|---|---|\n| big | 28.4 |\n\n可以看到提升明显。'), `结果： ${TABLE_NOTE} 可以看到提升明显。`)
  assert.equal(speakable('运行：\n\n```python\nprint("hi")\n```\n\n即可。'), `运行： ${CODE_NOTE} 即可。`)
})

/** Streams `answer` a few characters at a time, as an AI reply arrives, and returns what would be spoken. */
const squeeze = (text: string): string => text.replace(/\s+/g, '')

function stream(answer: string, step = 3): string[] {
  const chunker = new SpeechChunker()
  const spoken: string[] = []
  for (let end = step; end < answer.length; end += step) spoken.push(...chunker.push(answer.slice(0, end)))
  spoken.push(...chunker.push(answer), ...chunker.flush(answer))
  return spoken
}

test('the chunker speaks each sentence as soon as it is complete, and nothing twice', () => {
  const chunker = new SpeechChunker()
  assert.deepEqual(chunker.push('这篇论文提出了'), [])
  assert.deepEqual(chunker.push('这篇论文提出了 Transformer。它完全'), ['这篇论文提出了 Transformer。'])
  assert.deepEqual(chunker.push('这篇论文提出了 Transformer。它完全'), [])
  assert.deepEqual(chunker.push('这篇论文提出了 Transformer。它完全基于注意力！真的吗？是'), ['它完全基于注意力！真的吗？'])
  assert.deepEqual(chunker.flush('这篇论文提出了 Transformer。它完全基于注意力！真的吗？是的'), ['是的。'])
  assert.deepEqual(chunker.flush('这篇论文提出了 Transformer。它完全基于注意力！真的吗？是的'), [])
})

test('streaming in small pieces says the same thing as reading the whole answer', () => {
  const answer =
    '## 总结\n\n这篇论文提出了 **Transformer**，完全基于注意力机制（见第 3.1 节）。BLEU 达到 28.4。\n\n' +
    '1. 编码器有 6 层。\n2. 解码器也有 6 层。\n\nIt is simple. It works well.\n'
  for (const step of [1, 2, 3, 7, 50]) {
    assert.equal(squeeze(stream(answer, step).join(' ')), squeeze(speakable(answer)), `step ${step}`)
  }
  // A decimal point or a list number never ends a sentence.
  assert.ok(stream(answer, 1).every((s) => !/^\d+$|^\d+、$|3\.$/.test(s.trim())), JSON.stringify(stream(answer, 1)))
})

test('the chunker never cuts inside a formula or a code block, and announces a table once', () => {
  const answer =
    '注意力定义为 $\\mathrm{softmax}(QK^T。)V$，其中 $d_k$ 是维度。\n\n' +
    '$$\nE = mc^2。\n$$\n\n' +
    '| 模型 | BLEU |\n|---|---|\n| base。 | 27.3 |\n| big | 28.4 |\n\n' +
    '```python\nprint("好。")\n```\n\n结束。'
  for (const step of [1, 4, 9]) {
    const spoken = stream(answer, step).join(' ')
    assert.equal(squeeze(spoken), squeeze(speakable(answer)), `step ${step}`)
    assert.equal(spoken.split(TABLE_NOTE).length - 1, 1, 'the table is mentioned once')
    assert.equal(spoken.split(CODE_NOTE).length - 1, 1)
    assert.ok(!/softmax|mc|print|27\.3|base/.test(spoken), spoken)
  }
})
