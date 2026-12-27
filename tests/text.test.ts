import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pageItemsToText, reflowText, splitParagraphs } from '../src/shared/text.ts'

test('joins the lines of a paragraph with spaces', () => {
  assert.equal(reflowText('The quick brown\nfox jumps over\nthe lazy dog.'), 'The quick brown fox jumps over the lazy dog.')
})

test('rejoins words hyphenated across a line end', () => {
  assert.equal(reflowText('a trans-\nformer model'), 'a transformer model')
})

test('keeps a hyphen that is followed by a capital or a digit', () => {
  assert.equal(reflowText('the BERT-\nLarge model'), 'the BERT- Large model')
  assert.equal(reflowText('ranges from 1-\n5 units'), 'ranges from 1- 5 units')
})

test('does not insert spaces between Chinese lines', () => {
  assert.equal(reflowText('这是第一行\n这是第二行'), '这是第一行这是第二行')
})

test('keeps paragraphs apart and normalises Windows line endings', () => {
  assert.deepEqual(splitParagraphs('First line\r\nsecond line\r\n\r\nNext paragraph'), [
    'First line second line',
    'Next paragraph'
  ])
})

test('collapses runs of spaces and drops empty paragraphs', () => {
  assert.deepEqual(splitParagraphs('a   b\n\n\n\n   \n\nc'), ['a b', 'c'])
})

test('starts a new paragraph at a large vertical gap between pdf.js text items', () => {
  const line = (str: string, y: number) => ({ str, hasEOL: true, transform: [1, 0, 0, 1, 50, y], height: 10 })
  const text = pageItemsToText([line('Title', 700), line('First line of body', 660), line('second line of body', 648)])
  assert.deepEqual(splitParagraphs(text), ['Title', 'First line of body second line of body'])
})

test('starts a new paragraph when the text jumps back up to the next column', () => {
  const line = (str: string, y: number) => ({ str, hasEOL: true, transform: [1, 0, 0, 1, 50, y], height: 10 })
  const text = pageItemsToText([line('end of left column', 112), line('bottom line', 100), line('top of right column', 700)])
  assert.deepEqual(splitParagraphs(text), ['end of left column bottom line', 'top of right column'])
})
