// Boxes with padding and a border, laid out by the native engine (native/skins.tsx) and by a browser (web/page.js): the size a style
// gives is that of the whole box on both.
import { Image, Input, Link, Scroll, Text, TextArea, View, cls, type Child, type Element } from '@lapisui/core';

type Mark = (name: string) => (element: Element | undefined) => void;
export function boxes(mark: Mark): Child {
  return View({ style: { width: 400, height: 900 }, children: [
    View({ ref: mark('View'), class: cls('border-2'), style: { width: 100, height: 50, padding: 10 } }),
    Text({ ref: mark('Text'), class: cls('border-2'), style: { width: 100, height: 50, padding: 10 }, children: 'a' }),
    Link({ ref: mark('Link'), class: cls('border-2'), style: { width: 100, height: 50, padding: 10 }, children: 'a' }),
    Scroll({ ref: mark('Scroll'), class: cls('border-2'), style: { width: 100, height: 50, padding: 10 } }),
    Input({ ref: mark('Input'), class: cls('border-2'), style: { width: 100, height: 50, padding: 10 } }),
    TextArea({ ref: mark('TextArea'), class: cls('border-2'), style: { width: 100, height: 50, padding: 10 } }),
    Image({ ref: mark('Image'), class: cls('border-2'), style: { width: 100, height: 50, padding: 10 } }),
    View({ ref: mark('auto width'), style: { height: 50, padding: 10 } }),
    View({ ref: mark('half'), style: { width: '50%', height: 50, padding: 10 } }),
    View({ ref: mark('minimum'), style: { minHeight: 60, padding: 10 } }),
    View({ ref: mark('maximum'), style: { maxWidth: 120, height: 50, padding: 10 } }),
    View({ ref: mark('smaller than its padding'), style: { width: 100, height: 10, padding: 10 } }),
    View({ style: { display: 'flex', flexDirection: 'row' }, children: View({ ref: mark('flex basis'), style: { flexBasis: 100, height: 50, padding: 10 } }) }),
  ] });
}
export const sizes: string[] = [
  'View 100 50', 'Text 100 50', 'Link 100 50', 'Scroll 100 50', 'Input 100 50', 'TextArea 100 50', 'Image 100 50',
  'auto width 400 50', 'half 200 50', 'minimum 400 60', 'maximum 120 50', 'smaller than its padding 100 20', 'flex basis 100 50',
];
