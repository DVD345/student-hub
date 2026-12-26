// Збирає studenthub-sync.zip — розширення, яке студенти ставлять замість
// Tampermonkey. Збирач і логіка синхронізації спільні з сайтом, тому їх
// копії кладуться в архів тут, а не лежать другим примірником у проєкті.
// Запуск: node tools/build-extension.mjs [тека, куди ще й розпакувати]
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const root = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p));
const files = {
  'manifest.json': read('extension/manifest.json'),
  'background.js': read('extension/background.js'),
  'offscreen.html': read('extension/offscreen.html'),
  'offscreen.js': read('extension/offscreen.js'),
  'no-socket.js': read('extension/no-socket.js'),
  'bridge.js': read('extension/bridge.js'),
  'collect.js': read('unihub-bridge.js'),
  'sync.js': read('unihub-sync.user.js'),
  'icon.png': read('icons/favicon-192.png')
};

const table = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = (b) => {
  let c = 0xffffffff;
  for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const DATE = ((2026 - 1980) << 9) | (1 << 5) | 1; // стала дата: той самий код — той самий архів
const locals = [], central = [];
let offset = 0;
for (const [name, data] of Object.entries(files)) {
  const fname = Buffer.from('StudentHub-Sync/' + name);
  const packed = zlib.deflateRawSync(data, { level: 9 });
  const head = Buffer.alloc(26);
  head.writeUInt16LE(20, 0); head.writeUInt16LE(0, 2); head.writeUInt16LE(8, 4);
  head.writeUInt16LE(0, 6); head.writeUInt16LE(DATE, 8);
  head.writeUInt32LE(crc32(data), 10); head.writeUInt32LE(packed.length, 14); head.writeUInt32LE(data.length, 18);
  head.writeUInt16LE(fname.length, 22); head.writeUInt16LE(0, 24);
  const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), head, fname, packed]);
  const tail = Buffer.alloc(14);
  tail.writeUInt32LE(offset, 10);
  central.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), head, tail, fname]));
  locals.push(local);
  offset += local.length;
}
const dir = Buffer.concat(central);
const end = Buffer.alloc(22);
end.write('PK\x05\x06', 0, 'latin1');
end.writeUInt16LE(central.length, 8); end.writeUInt16LE(central.length, 10);
end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
fs.writeFileSync(path.join(root, 'studenthub-sync.zip'), Buffer.concat([...locals, dir, end]));

const out = process.argv[2];
if (out) {
  fs.mkdirSync(out, { recursive: true });
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(out, name), data);
}
console.log('studenthub-sync.zip: ' + Object.keys(files).length + ' файлів');
