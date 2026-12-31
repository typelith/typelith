// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { cssModule, webAtoms } from '../dist/lapis-compiler/src/css.js';
import { BIT, StyleRegistry, UiStyleError, UiClassConflictError, propertyBits } from '../dist/lapis-compiler/src/style.js';
import { tableRecords } from './support/style-table.mjs';

test('environment padding retains each edge and extra points in native records', () => {
  const reg = new StyleRegistry();
  for (const [name, edges] of [['pt-safe','T'],['pr-safe','R'],['pb-safe','B'],['pl-safe','L'],['px-safe','RL'],['py-safe','TB'],['pb-keyboard','B']]) {
    const props = reg.token(name, name)[0].props;
    assert.deepEqual(propertyBits(props), [...edges].map(side => 'pad'+side));
    for (const side of edges) {
      assert.equal(props['pad'+side+'Mode'], name === 'pb-keyboard' ? 11 : 10);
      assert.equal(props['pad'+side], 0);
    }
  }
  assert.equal(reg.token('pb-keyboard-[6px]', 'pb-keyboard-[6px]')[0].props.padB, 6);
  assert.equal(reg.token('pt-safe-[10px]', 'pt-safe-[10px]')[0].props.padT, 10);
  assert.throws(() => reg.checkLiteral('pt-keyboard'), UiStyleError);
  assert.throws(() => reg.checkLiteral('pb-safe pb-keyboard'), UiClassConflictError);
});

test('web padding resolves CSS environment variables without summing keyboard and safe bottom', () => {
  const { rules } = webAtoms({ reg: new StyleRegistry(), cands: new Set(['px-safe','pt-safe-[3px]','pb-keyboard']) });
  const css = rules.map(r => r.rule).join('\n');
  assert.match(css,/padding-left:env\(safe-area-inset-left, 0px\)/);
  assert.match(css,/padding-right:env\(safe-area-inset-right, 0px\)/);
  assert.match(css,/padding-top:calc\(env\(safe-area-inset-top, 0px\) \+ 3px\)/);
  assert.match(css,/padding-bottom:max\(env\(safe-area-inset-bottom, 0px\), env\(keyboard-inset-height, 0px\)\)/);
});

import { parseTheme } from '../dist/lapis-compiler/src/theme.js';
import { semanticColors } from '@lapisui/core/compiler-contracts';

test('semantic colors, presets and custom springs use the same scales as class literals', () => {
  assert.deepEqual(Object.keys(semanticColors),
    [
      'bg surface card popover overlay muted fg card-fg',
      'popover-fg muted-fg primary primary-fg secondary secondary-fg accent accent-fg',
      'destructive destructive-fg border input ring caret selection surface-2',
      'surface-3 sunken inverse inverse-fg fg-subtle fg-disabled success success-fg',
      'warning warning-fg info info-fg primary-subtle primary-subtle-fg destructive-subtle destructive-subtle-fg',
      'success-subtle success-subtle-fg warning-subtle warning-subtle-fg info-subtle info-subtle-fg primary-text destructive-text',
      'success-text warning-text info-text primary-hover primary-pressed secondary-hover secondary-pressed accent-pressed',
      'destructive-hover destructive-pressed primary-subtle-hover primary-subtle-pressed input-hover selected selected-fg selected-hover',
      'track track-hover thumb disabled disabled-fg disabled-border ring-knockout primary-inactive',
      'selected-inactive skeleton',
    ].join(' ').split(' '));
  const options = { root: '/app', readText(file) {
    if (file === '/app/package.json' || file === '/app/node_modules/@lapisui/kit/package.json' || file === '/app/node_modules/@lapisui/kit/theme') return undefined;
    assert.equal(file, '/app/node_modules/@lapisui/kit/theme.ts');
    return 'export default {radius:8,colors:{primary:"#f00"},springs:{soft:{stiffness:100,damping:16,mass:1}}}';
  }};
  const theme = parseTheme('export default {colors:{primary:"#123"},extends:["@lapisui/kit/theme"],springs:{quick:{visualDuration:180,bounce:0.2}}}', options);
  const reg = new StyleRegistry(theme);
  for (const [slot, key] of Object.keys(semanticColors).entries()) {
    const literal = 'bg-' + key;
    reg.checkLiteral(literal);
    const records = reg.resolve(literal);
    assert.equal(records.length, 1, literal);
    assert.deepEqual(records[0].refs, [slot * 256 + 255], literal);
  }
  for (const name of ['gentle','snappy','smooth','bouncy']) reg.checkLiteral('ease-spring-'+name);
  assert.equal(reg.resolve('bg-primary')[0].props.bg, 0x112233ff);
  assert.equal(reg.resolve('rounded-xs')[0].props.radius, 1);
  assert.equal(reg.resolve('shadow-xs')[0].props.shadow, 7);
  assert.equal(reg.resolve('ease-spring-quick')[0].props.ey1, 180);
  assert.ok(Math.abs(reg.resolve('ease-spring-soft')[0].props.ex1 - 0.2) < 1e-6);
  assert.throws(() => parseTheme('export default {extends:["../evil"]}', options), /preset/);
  assert.throws(() => parseTheme('export default {springs:{bad:{mass:0}}}'), /invalid spring/);
  assert.throws(() => parseTheme('export default {extends:["a/b"]}', {root:'/app',readText:file=> file === '/app/node_modules/a/b.ts' ? 'export default {extends:["a/b"]}' : undefined}), /cyclic/);
});

test('token references stay separate from concrete colors and ordered overrides', () => {
  const reg = new StyleRegistry();
  const records = reg.resolve('bg-primary/80');
  assert.equal(records[0].props.bg, 0x18181bcc);
  assert.deepEqual(records[0].refs, [10*256+204]);
  const merged = reg.resolve('bg-primary/80 bg-[#123456] rounded-tl-md rounded-lg shadow-xs');
  assert.equal(merged.length, 1);
  assert.equal(merged[0].props.bg, 0x123456ff);
  assert.deepEqual(records[0].refs, [10*256+204]);
  assert.deepEqual(merged[0].refs, [11*65536+2*256,10*65536+3*256,15*65536+7*256]);
  assert.deepEqual(tableRecords(reg, reg.styleOf('bg-primary/80'))[0].refs, [10*256+204]);
});

test('semantic alpha uses the same 8-bit multiplier on Web and native', () => {
  const reg = new StyleRegistry();
  const [record] = reg.resolve('bg-success/50');
  assert.deepEqual(record.refs, [30 * 256 + 128]);
  assert.equal(record.props.bg, 0x15803d80);
  const css = cssModule({reg, cands:new Set(['bg-success/50','ring-offset-ring-knockout'])});
  for (const key of Object.keys(semanticColors)) assert.ok(css.includes('--color-' + key + ':'), key);
  assert.ok(css.includes('color-mix(in oklab, var(--color-success, #15803dff) ' + 128 * 100 / 255 + '%, transparent)'));
  assert.ok(css.includes('--color-success:#4ade80ff'));
  assert.ok(css.includes('var(--color-ring-knockout, #000000ff)'));
});

for (const [index, platform] of ['macos','windows','linux','ios','android','web'].entries()) {
  test('theme resolves scales, shades and semantic pairs for ' + platform, () => {
    const theme = parseTheme(`export default {
      spacing:{ "control-md":{macos:28, windows:32, linux:33, ios:44, android:48, web:36}, hair:"1dpx", 4:"16px" },
      radius:{ field:{ios:"1dpx",default:"0.5rem"} },
      fontSize:{ body:{android:["1.125rem","1.75rem"],default:["1rem","1.5rem"]}, fixed:14 },
      colors:{ success:{web:"#00f",default:{light:"#123",dark:"#456"}},
        brand:{500:{light:{ios:"#fff",default:"#aaa"},dark:"#000"}} }
    }`, {platform});
    const reg = new StyleRegistry(theme);
    const props = name => reg.resolve(name)[0].props;
    assert.equal(props('h-control-md').h, [28,32,33,44,48,36][index]);
    assert.equal(props('h-control-md').remM, 0);
    assert.equal(props('p-4').remM, 0);
    assert.equal(props('h-hair').dpxM, 1 << BIT.h);
    assert.equal(props('rounded-tl-field').cornerScale, platform === 'ios' ? 16 : 1);
    assert.equal(props('text-body').fontSize, platform === 'android' ? 18 : 16);
    assert.equal(props('text-body').remM, 1 << BIT.font);
    assert.equal(props('text-fixed').remM, 0);
    assert.equal(props('bg-success').bg, platform === 'web' ? 0x0000ffff : 0x112233ff);
    assert.equal(props('bg-brand-500').bg, platform === 'ios' ? 0xffffffff : 0xaaaaaaff);
    if (platform === 'web') {
      const css = cssModule({reg, cands:new Set(['h-control-md','text-body','h-hair','rounded-field'])});
      for (const value of ['--spacing-control-md, 36px','--fontSize-body, 1rem','line-height:1.5rem',
        '--spacing-hair, calc(1px / var(--lapis-dpr, 1))','--radius-field, 0.5rem']) assert.ok(css.includes(value), value);
    }
  });
}

test('web-coarse: another length or font size on a touch screen; touch-target is the hit-min of the theme',()=>{
  const source=`export default { spacing:{ "control-md":{web:36,"web-coarse":44,default:32}, "hit-min":{ios:44,"web-coarse":"2.75rem",default:24} },
    fontSize:{ control:{"web-coarse":["1rem","1.5rem"],default:["0.875rem","1.25rem"]} } }`;
  const web=new StyleRegistry(parseTheme(source,{platform:'web'})), cands=new Set(['h-control-md','text-control','touch-target']);
  assert.equal(web.resolve('h-control-md')[0].props.h,36);
  const css=cssModule({reg:web,cands});
  assert.ok(css.includes('@media (pointer:coarse){:root{--spacing-control-md:44px;--spacing-hit-min:2.75rem;--fontSize-control:1rem;--lineHeight-control:1.5rem}}'),css);
  assert.ok(css.includes('line-height:var(--lineHeight-control, 1.25rem)'),css);
  assert.ok(css.includes('--lapis-touch-min:var(--spacing-hit-min, 24px)'),css);
  assert.ok(css.includes("@property --lapis-touch-min{syntax:'<length>';inherits:false;initial-value:0px}"),css);
  // Native has one value for its platform, and no other key.
  for(const [platform,height,min] of [['linux',32,24],['ios',32,44]]) {
    const reg=new StyleRegistry(parseTheme(source,{platform}));
    assert.equal(reg.resolve('h-control-md')[0].props.h,height);
    assert.equal(reg.resolve('touch-target')[0].props.touchMin,min);
    assert.equal(reg.scales.coarseSpacing.size,0);
  }
  assert.throws(()=>new StyleRegistry().resolve('touch-target'),/no spacing 'hit-min'/);
  assert.throws(()=>parseTheme('export default { radius:{ md:{"web-coarse":8,default:6} } }',{platform:'web'}),/web-coarse is for spacing and fontSize/);
  // A radius has nothing to do with the spacing of its name.
  const both=parseTheme('export default { spacing:{ card:{"web-coarse":44,default:32} }, radius:{ card:6 } }',{platform:'web'});
  assert.equal(both.coarseSpacing.size,1);
});

test('hsl(): a hue is an angle, any number of turns either way',()=>{
  const color=hue=>new StyleRegistry(parseTheme(`export default { colors:{ x:'hsl(${hue} 100% 50%)' } }`,{platform:'web'})).resolve('bg-x')[0].props.bg;
  for(const [hue,same] of [[-120,240],[480,120],[-360,0],[360,0],[-750,330]])assert.equal(color(hue),color(same),String(hue));
});

test('keyframes: a zero has no unit, wherever it stands',()=>{
  const frames=text=>parseTheme(`export default { keyframes:{ x:${text} } }`,{platform:'web'});
  const forward=frames("{ from:{translateX:0}, to:{translateX:'100%'} }"),back=frames("{ to:{translateX:'100%'}, from:{translateX:0} }");
  assert.deepEqual(forward.keyframes,back.keyframes);
  frames('{ from:{translateX:0}, to:{translateX:0} }');
  assert.throws(()=>frames("{ from:{translateX:4}, to:{translateX:'100%'} }"),/percentages and lengths/);
});

test('spring timing belongs to the winning atom, conditional easings stay in CSS',()=>{
  const reg=new StyleRegistry();
  const context={reg,cands:new Set(['ease-spring-smooth','ease-linear','hover:ease-in','transition-transform'])};
  const {table,easing}=webAtoms(context);
  assert.equal(easing[table['ease-spring-smooth'][1]],0);
  assert.equal(easing[table['ease-linear'][1]],'css');
  assert.equal(easing[table['hover:ease-in'][1]],'css');
  assert.equal(easing[table['transition-transform'][1]],undefined);
  // No part that composes one element's own transition, transform or shadow is inherited.
  const own=cssModule(context).match(/:where\(\*\)\{([^}]*)\}/)[1].split(';').map(part=>part.replace(/^--lapis-(.*):initial$/,'$1'));
  assert.deepEqual(own,['duration','spring-duration','ease','tx','ty','sx','sy','shadow','ring-width','ring-offset','ring-color','ring-offset-color']);
  // The boxes Lapis makes are sized and bordered as on native. The layer puts the rule below every rule of the page.
  assert.match(cssModule(context),/^@layer lapis-base\{:where\(\[data-lapis\]\)\{box-sizing:border-box;border:0 solid #e5e7eb\}\}$/m);
});
