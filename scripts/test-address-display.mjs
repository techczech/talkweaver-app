import assert from 'node:assert/strict'
import { displayQrAddress, displayWebAddress } from '../compiler/scripts/lib/address-display.mjs'

const cases = [
  ['https://handouts.fyi/x/', 'handouts.fyi/x'],
  ['https://www.example.test/', 'www.example.test'],
  ['HTTPS://Example.test/Case/', 'Example.test/Case'],
  ['https://example.test:8443/a/long/path', 'example.test:8443/a/long/path'],
  ['https://example.test/notes/?search=one%20two&safe=1#three', 'example.test/notes/?search=one%20two&safe=1#three'],
  ['https://example.test/notes#three/', 'example.test/notes#three/'],
  ['https://příklad.test/poznámky/🧭/', 'příklad.test/poznámky/🧭'],
  ['http://example.test:8080/a/', 'http://example.test:8080/a'],
  ['http://[::1]:8080/a?q=1', 'http://[::1]:8080/a?q=1'],
  [' //example.test/notes/ ', 'example.test/notes'],
  ['www.example.test/notes/', 'www.example.test/notes'],
  ['mailto:speaker@example.test', 'speaker@example.test'],
  ['../notes/', '../notes/'],
  ['', ''],
]
for (const [raw, expected] of cases) assert.equal(displayWebAddress(raw), expected, raw)
const long = 'https://example.org:8443/' + '🧭'.repeat(100) + '/download/?v=2'
const shortened = displayWebAddress(long, 64)
assert.equal([...shortened].length, 64)
assert.match(shortened, /^example\.org:8443\/.*….*\/download\/\?v=2$/u)
assert.ok(!displayWebAddress(long).includes('…'))
assert.equal(displayQrAddress('http://handouts.fyi:8080/k8wf?lang=en#map', true), 'handouts.fyi:8080/k8wf?lang=en#map')
assert.equal(displayQrAddress(long), shortened)
assert.equal(displayQrAddress(long, true), 'example.org:8443')
console.log(`PASS address display: ${cases.length} table cases`)
