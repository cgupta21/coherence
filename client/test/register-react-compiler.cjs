require('tsx/cjs');
const { readFileSync } = require('node:fs');
const { resolve, sep } = require('node:path');
const babel = require('@babel/core');
const esbuild = require('esbuild');
const sourceRoot = resolve(__dirname, '../src') + sep;
for (const ext of ['.ts', '.tsx']) {
  const original = require.extensions[ext];
  require.extensions[ext] = (module, filename) => {
    if (!filename.startsWith(sourceRoot)) return original(module, filename);
    const source = babel.transformSync(readFileSync(filename, 'utf8'), {
      filename, babelrc: false, configFile: false,
      parserOpts: { plugins: ['typescript', 'jsx'] },
      plugins: [['babel-plugin-react-compiler', { target: '19' }]],
    }).code;
    const { code } = esbuild.transformSync(source, { loader: ext === '.tsx' ? 'tsx' : 'ts', format: 'cjs', jsx: 'automatic', target: 'node20' });
    module._compile(code, filename);
  };
}
