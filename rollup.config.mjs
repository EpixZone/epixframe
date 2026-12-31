import { readFileSync } from 'node:fs';

const license = readFileSync(new URL('./extras/DeFlix-LICENSE.txt', import.meta.url), 'utf8');
const banner = '/*! Playback adapted from DeFlix EpixPlayer.\n' + license.trim() + '\n*/';

export default [
  {
    input: 'src/files/player.js',
    output: { file: 'dist/epix-playback.js', banner, format: 'umd', name: 'EpixPlayback', exports: 'named' }
  },
  {
    input: 'src/files/save.js',
    output: { file: 'dist/epix-save.js', format: 'umd', name: 'EpixSave', exports: 'named' }
  },
  {
    input: 'src/files/index.js',
    output: [
      { file: 'dist/epix-files.js', banner, format: 'umd', name: 'EpixFiles', exports: 'named' },
      { file: 'dist/epix-files.esm.js', banner, format: 'es' }
    ]
  },
  {
    input: 'src/epixframe.js',
    output: {
      file: 'dist/epixframe.js',
      format: 'umd',
      name: 'EpixFrameModule',
      exports: 'named',
      footer: `
if (typeof window !== 'undefined') {
  window.EpixFrame = EpixFrameModule.EpixFrame;
  // The module's lazy shared instance (the one the ESM export proxies), so
  // window.epixFrame and EpixFrameModule.epixFrame are the same frame.
  Object.defineProperty(window, 'epixFrame', {
    get: function() {
      return EpixFrameModule.epixFrame();
    },
    configurable: true
  });
}`
    }
  },
  {
    input: 'src/epixframe.js',
    output: {
      file: 'dist/epixframe.esm.js',
      format: 'es'
    }
  }
];
