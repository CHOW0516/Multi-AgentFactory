// STruC++ 0.8.1 source at 8221b679f78dc1f625203ecbbbeaa54a02c32a47.
import {compile} from './vendor/strucpp/dist/index.js';
import {readFileSync, writeFileSync, mkdirSync, cpSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';

const {values} = parseArgs({options: {
  'demo-floor': {type: 'boolean'},
  'listen-host': {type: 'string'},
  'listen-port': {type: 'string'},
}});
const isFloor = values['demo-floor'];
if (!isFloor && (values['listen-host'] || values['listen-port'])) {
  throw new Error('Listener overrides apply only to --demo-floor');
}
const project = new URL(isFloor ? './demo-floor/' : './', import.meta.url);
const source = readFileSync(new URL('machines.st', project), 'utf8').replace(/^\uFEFF/, '');
const result = compile(source, {debug: true, fileName: 'machines.st', headerFileName: 'generated.hpp'});
if (!result.success || !result.debugTableCpp) throw new Error(JSON.stringify(result.errors));
const dir = new URL('generated/', project);
mkdirSync(dir, {recursive: true});
for (const [name, text] of Object.entries({'generated.cpp': result.cppCode, 'generated.hpp': result.headerCode, 'generated_debug.cpp': result.debugTableCpp})) writeFileSync(new URL(name, dir), text);
cpSync(new URL('./vendor/strucpp/src/runtime/', import.meta.url), new URL('strucpp_runtime/', dir), {recursive: true});
mkdirSync(new URL('conf/', dir), {recursive: true});
const modbus = JSON.parse(readFileSync(new URL('modbus_slave.json', project), 'utf8'));
if (values['listen-host']) modbus.network_configuration.host = values['listen-host'];
if (values['listen-port']) {
  const port = Number(values['listen-port']);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Modbus listener port');
  modbus.network_configuration.port = port;
}
writeFileSync(new URL('conf/modbus_slave.json', dir), JSON.stringify(modbus, null, 2) + '\n');
if (!isFloor) writeFileSync(new URL('conf/test_inputs.json', dir), '{}');
writeFileSync(new URL('defines.h', dir), `#define PROGRAM_MD5 "${createHash('md5').update(source).digest('hex')}"\n`);
console.log('Generated PLC C++, debug table, runtime headers and plugin configuration.');
