import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
const local=path=>fileURLToPath(new URL(path,import.meta.url));
export default defineConfig({
  publicDir:false,
  plugins:[nodePolyfills({include:['buffer','crypto','events','util','zlib','url','path','process','assert','string_decoder'],globals:{Buffer:true,process:true,global:true},protocolImports:true})],
  resolve:{alias:[
    {find:/^ws$/,replacement:local('./browser/shims/socket.js')},
    {find:/^(node:)?async_hooks$/,replacement:local('./browser/shims/context.js')},
    {find:/^(node:)?stream$/,replacement:'stream-browserify'},
    {find:/^(node:)?(fs|fs\/promises|child_process|net|dns|http|https|os|stream\/promises)$/,replacement:local('./browser/shims/node.js')},
    {find:/^(sharp|jimp|audio-decode|link-preview-js|music-metadata)$/,replacement:local('./browser/shims/node.js')},
  ]},
  build:{target:'es2022',outDir:'public/wa',emptyOutDir:true,minify:'esbuild',
    lib:{entry:local('./browser/whatsapp.js'),formats:['es'],fileName:()=> 'client.js'}},
});
