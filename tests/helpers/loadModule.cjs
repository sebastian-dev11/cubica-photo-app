const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

// Aísla los mocks por módulo sin modificar require.cache ni las variables reales.
module.exports = function loadModule(relativePath, mocks = {}, globals = {}) {
  const filename = path.resolve(__dirname, '../..', relativePath);
  const nativeRequire = createRequire(filename);
  const requireMock = (id) => Object.hasOwn(mocks, id) ? mocks[id] : nativeRequire(id);
  const module = { exports: {} };
  const names = ['require', 'module', 'exports', '__filename', '__dirname', ...Object.keys(globals)];
  const compiled = vm.compileFunction(fs.readFileSync(filename, 'utf8'), names, { filename });
  compiled(requireMock, module, module.exports, filename, path.dirname(filename), ...Object.values(globals));
  return module.exports;
};
