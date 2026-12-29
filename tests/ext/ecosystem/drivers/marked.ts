import { marked } from '../../.vendor/ecosystem/marked/marked.js';

for (const md of [
  '# Hello *world*\n\n> **bold** & `a < b`\n',
  '- [x] done\n- [ ] [link](https://example.org/)\n',
  '| a | b |\n|---|---|\n| 1 | 2 |\n',
]) {
  console.log(marked.lexer(md).map(token => token.type).join(','));
  console.log(marked.parse(md, { async: false }));
}
