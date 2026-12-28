import { copyFileSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function drawingPageFiles() {
  const folder = mkdtempSync(join(
    tmpdir(),
    'drawing-assets-',
  ))
  const root = join(
    folder,
    'page',
  )
  mkdirSync(root)
  const file = ({
    name,
    text,
  }: {
    name: string
    text: string | Buffer
  }) => writeFileSync(
    join(
      root,
      name,
    ),
    text,
  )
  const pixel = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  )
  file({
    name: 'pixel.png',
    text: pixel,
  })
  file({
    name: 'pixel-2x.png',
    text: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEElEQVR4nGNg+M9QD8YwBgA0zgX5nvvb8wAAAABJRU5ErkJggg==',
      'base64',
    ),
  })
  copyFileSync(
    join(
      import.meta.dirname,
      '../../apps/web/public/fonts/gfs-neohellenic/GFSNeohellenic.ttf',
    ),
    join(
      root,
      'page.ttf',
    ),
  )
  file({
    name: 'screen style.css',
    text: '@import "theme.css" screen; #paint { background-image: url("pixel.png?rev=1"); }',
  })
  file({
    name: 'theme.css',
    text: '@import "screen%20style.css"; @font-face {font-family: PageFace;src:url(page.ttf)} #paint { color: rgb(12, 34, 56); font-family: PageFace; }',
  })
  file({
    name: 'classic.js',
    text: 'document.querySelector("#classic").textContent="classic ran"',
  })
  file({
    name: 'entry.mjs',
    text: 'import { total } from "./counter.mjs"; const lazy = await import("./lazy.mjs"); document.querySelector("#module").textContent="module " + (total()+lazy.more)',
  })
  file({
    name: 'counter.mjs',
    text: 'import { fromCycle } from "./cycle.mjs"; export const seed=40; export function total(){return fromCycle()+1}',
  })
  file({
    name: 'cycle.mjs',
    text: 'import { seed } from "./counter.mjs"; export function fromCycle(){return seed}',
  })
  file({
    name: 'lazy.mjs',
    text: 'export const more=1',
  })
  file({
    name: 'sound.wav',
    text: Buffer.from(
      '524946462400000057415645666d74201000000001000100401f0000803e0000020010006461746100000000',
      'hex',
    ),
  })
  mkdirSync(join(
    root,
    'sub',
  ))
  file({
    name: 'sub/unresolved.mjs',
    text: 'import "./absent.mjs"; import "https://example.test/remote.mjs"',
  })
  file({
    name: 'diagnostics.mjs',
    text: 'import "./sub/unresolved.mjs"',
  })
  file({
    name: 'root-only.png',
    text: pixel,
  })
  file({
    name: 'sub/origin.css',
    text: '#origin { background-image: url(root-only.png) }',
  })
  file({
    name: 'origins.css',
    text: '@import "sub/origin.css";',
  })
  file({
    name: 'instance.mjs',
    text: 'window.moduleInstances=(window.moduleInstances??0)+1; export const value=window.moduleInstances',
  })
  file({
    name: 'instances.mjs',
    text: 'import {value as a} from "./instance.mjs?a"; import {value as b} from "./instance.mjs?b"; document.querySelector("#instances").textContent=String(a+b)',
  })
  const outside = join(
    folder,
    'private.css',
  )
  writeFileSync(
    outside,
    'body{--private:PRIVATE_FILE_MUST_NOT_BE_READ}',
  )
  symlinkSync(
    outside,
    join(
      root,
      'outside.css',
    ),
  )
  symlinkSync(
    join(
      root,
      'pixel.png',
    ),
    join(
      root,
      'inside.png',
    ),
  )
  const page = join(
    root,
    'index.html',
  )
  file({
    name: 'index.html',
    text: `<!doctype html><title>Packed assets</title><script type="importmap">{ malformed }</script>
<link rel="stylesheet" href="screen%20style.css" media="screen">
<link rel="stylesheet" href="outside.css"><link rel="stylesheet" href="../private.css">
<link rel="stylesheet" href="https://example.test/style.css?a=1&amp;b=2">
<script defer src="classic.js"></script><script type="module" src="entry.mjs"></script>
<script type="module" src="diagnostics.mjs"></script><script type="module" src="instances.mjs"></script><link rel="stylesheet" href="origins.css"><p id="instances">instances pending</p><p id="origin">Origin</p><p id="classic">classic pending</p><p id="module">module pending</p><p id="paint">Painted</p>
<p id="inline" style="background-image:url(pixel.png)">Inline</p>
<img alt="Packed image" src="inside.png" srcset="pixel.png 1x, pixel-2x.png 2x"><img alt="Responsive only" srcset="pixel.png 1x, pixel-2x.png 2x"><img alt="Identical candidates" srcset="pixel.png 1x, inside.png 2x"><img alt="Missing image" src="missing.png">
<audio controls src="sound.wav"></audio><video poster="pixel.png"><source src="sound.wav"></video>`,
  })

  return {
    page,
    root,
  }
}
