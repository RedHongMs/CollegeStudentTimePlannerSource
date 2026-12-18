const fs = require('node:fs')
const path = require('node:path')

// The browser bundle uses typed arrays and avoids the Node stream and fs modules.
const xlsxDirectory = path.dirname(require.resolve('xlsx'))
const source = path.join(xlsxDirectory, 'dist', 'xlsx.mini.min.js')
const destination = path.resolve(__dirname, '..', 'utils', 'xlsx-runtime.js')
const content = fs.readFileSync(source)
if (!fs.existsSync(destination) || !fs.readFileSync(destination).equals(content)) {
  fs.writeFileSync(destination, content)
}
