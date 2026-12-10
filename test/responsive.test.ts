import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8')

test('editor keeps two columns on desktop and stacks them on narrow screens', () => {
  const pageWidth = css.match(/main,footer,\.topbar\s*\{([^}]+)\}/)
  assert.ok(pageWidth, 'A página deve manter largura limitada e margens laterais.')
  assert.match(pageWidth[1], /width:min\(1140px,calc\(100% - 64px\)\)/)

  const desktopLayout = css.match(/\.editor-layout\s*\{([^}]+)\}/)
  assert.ok(desktopLayout, 'O layout do editor precisa estar definido.')
  assert.match(desktopLayout[1], /grid-template-columns:1fr 1\.1fr/)

  const tabletLayout = css.match(/@media\s*\(max-width:\s*900px\)\s*\{[\s\S]*?\.editor-layout\{[^}]+\}/)
  assert.ok(tabletLayout, 'Tablets devem receber espaçamento próprio.')
  assert.match(tabletLayout[0], /\.editor-layout\{gap:20px;padding:22px\}/)

  const mobileLayout = css.match(/@media\s*\(max-width:\s*680px\)\s*\{[\s\S]*?\.editor-layout\{[^}]+\}/)
  assert.ok(mobileLayout, 'Telas estreitas devem receber um layout de uma coluna.')
  assert.match(mobileLayout[0], /\.editor-layout\{grid-template-columns:minmax\(0,1fr\)/)
})
