import { diff, lcs } from '../../.vendor/ecosystem/fast-myers-diff/index.js';

for (const next of ['sitting', 'kitten', '', 'kitkitten!']) {
  console.log(next);
  for (const edit of diff('kitten', next)) console.log('edit', edit.join(','));
  for (const match of lcs('kitten', next)) console.log('match', match.join(','));
}
