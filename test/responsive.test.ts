import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8')

function rule(selector: string) {
  const match = css.match(new RegExp(`${selector}\\s*\\{([^}]+)\\}`))
  assert.ok(match, `Regra CSS ausente: ${selector}`)
  return match[1]
}

test('tablet widths switch to one editor column before the two-column layout clips', () => {
  const mainGutter = Number(rule('main').match(/calc\(100% - (\d+)px\)/)?.[1])
  const board = css.match(/\.upload-card,\s*\.editor-board,\s*\.results\s*\{([^}]+)\}/)
  assert.ok(board, 'A borda externa do editor precisa estar definida.')
  const boardBorder = Number(board[1].match(/border:\s*(\d+)px/)?.[1])
  const layout = rule('\\.editor-layout')
  const padding = Number(layout.match(/padding:\s*\d+px\s+(\d+)px/)?.[1])
  const gap = Number(layout.match(/gap:\s*(\d+)px/)?.[1])
  const columns = [...(layout.match(/grid-template-columns:\s*([^;]+)/)?.[1] ?? '').matchAll(/minmax\((\d+)px,/g)]
    .map(match => Number(match[1]))
  assert.equal(columns.length, 2, 'O layout desktop deve ter duas colunas com mínimo definido.')

  const minimumDesktopViewport = mainGutter + 2 * boardBorder + 2 * padding + gap + columns.reduce((sum, width) => sum + width, 0)
  const mobileRule = [...css.matchAll(/@media\s*\(max-width:\s*(\d+)px\)\s*\{([\s\S]*?)\n\}/g)]
    .find(match => /\.editor-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/.test(match[2]))
  assert.ok(mobileRule, 'Deve existir um layout de uma coluna para telas estreitas.')

  const breakpoint = Number(mobileRule[1])
  assert.ok(breakpoint >= minimumDesktopViewport - 1,
    `O layout muda em ${breakpoint}px, mas duas colunas só cabem a partir de ${minimumDesktopViewport}px.`)
})
