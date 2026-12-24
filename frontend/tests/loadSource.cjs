const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')

// Run the actual TS/TSX module with explicitly provided UI and API dependencies.
module.exports = function loadSource(file, imports = {}, globals = {}) {
  const filename = path.join(__dirname, '../src', file)
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
    },
  })
  const exports = {}
  vm.runInNewContext(compiled.outputText, {
    exports,
    ...globals,
    require(name) {
      if (!Object.hasOwn(imports, name)) throw new Error(`Unexpected dependency ${name} in ${file}`)
      return imports[name]
    },
  }, { filename })
  return exports
}
