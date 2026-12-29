import { parse, stringify } from '../../.vendor/ecosystem/smol-toml/index.js';

const table = parse('title = "Snow 雪"\n[db]\nports = [80, 443]\nactive = true\n[[nodes]]\nid = 0x10\n[[nodes]]\nid = 42');
console.log(stringify(table));
console.log(JSON.stringify(parse(stringify(table))));
