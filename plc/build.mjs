// STruC++ 0.8.1 source at 8221b679f78dc1f625203ecbbbeaa54a02c32a47.
import {compile} from './vendor/strucpp/dist/index.js';
import {readFileSync, writeFileSync, mkdirSync, cpSync} from 'node:fs';
import {createHash} from 'node:crypto';
const source = readFileSync(new URL('./machines.st', import.meta.url), 'utf8').replace(/^\uFEFF/, '');
const result = compile(source, {debug: true, fileName: 'machines.st', headerFileName: 'generated.hpp'});
if (!result.success || !result.debugTableCpp) throw new Error(JSON.stringify(result.errors));
const dir = new URL('./generated/', import.meta.url);
mkdirSync(dir, {recursive: true});
for (const [name, text] of Object.entries({'generated.cpp': result.cppCode, 'generated.hpp': result.headerCode, 'generated_debug.cpp': result.debugTableCpp})) writeFileSync(new URL(name, dir), text);
cpSync(new URL('./vendor/strucpp/src/runtime/', import.meta.url), new URL('strucpp_runtime/', dir), {recursive: true});
mkdirSync(new URL('conf/', dir), {recursive: true});
cpSync(new URL('./modbus_slave.json', import.meta.url), new URL('conf/modbus_slave.json', dir));
writeFileSync(new URL('conf/test_inputs.json', dir), '{}');
writeFileSync(new URL('defines.h', dir), `#define PROGRAM_MD5 "${createHash('md5').update(source).digest('hex')}"\n`);
console.log('Generated PLC C++, debug table, runtime headers and plugin configuration.');
