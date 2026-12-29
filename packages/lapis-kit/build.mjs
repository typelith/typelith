// The same static literals feed Lith, the Web transform and the cross-package manifest.
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { manifestRecipes, recipeManifest, transform } from '@lapisui/compiler';
import { StyleRegistry } from '@lapisui/compiler/style';
import { parseTheme } from '@lapisui/compiler/theme';
import * as ts from '../../tools/lib/typescript.mjs';

const theme = parseTheme(readFileSync('theme.ts', 'utf8'));
const file = 'src/recipes.ts';
const text = readFileSync(file, 'utf8');
const source = ts.parse(file, text);
const literals = [];
function scan(node) {
  if (ts.isCallExpression(node) && node.expression.getText(source) === 'variants') {
    literals.push(JSON.parse(node.arguments[0].getText(source)));
  }
  node.forEachChild(scan);
}
scan(source);
const manifest = recipeManifest(literals, new StyleRegistry(theme)) + '\n';
if (process.argv.includes('--generate')) writeFileSync('recipes.json', manifest);
else if (readFileSync('recipes.json', 'utf8') !== manifest) throw Error('stale recipes.json, run node build.mjs --generate');
// The recipes' extends resolve against the manifest just checked: the package is its own installed manifest.
const {code} = transform({file, text, options:{theme, recipes: () => manifestRecipes(manifest)}});
writeFileSync('dist/src/recipes.js', code);
// The components are JSX: tsc checks them and writes the declarations (jsx: preserve), the Web transform writes the modules.
for (const entry of readdirSync('src')) {
  if (!entry.endsWith('.tsx')) continue;
  const name = 'src/' + entry, out = 'dist/' + name.replace(/\.tsx$/, '');
  writeFileSync(out + '.js', transform({file: name, text: readFileSync(name, 'utf8'), options: {theme}}).code);
  rmSync(out + '.jsx', {force: true});
}
