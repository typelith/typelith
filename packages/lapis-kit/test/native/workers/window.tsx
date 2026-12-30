// `lith test` runs each of several test files in a Worker: a window opened there has the classes, icons and fonts of the program.
import { Icon, Text, View, type Element } from '@lapisui/core';
import { renderNativeTest } from '@lapisui/core/testing';
import { motionValue } from '@lapisui/core/motion';
import { strictEqual } from 'lith:test';
import { iconArt, iconOf } from '../../../../lapis/src/host/testing/probe.js';

export function check(): void {
  const els = new Map<string, Element>();
  const mark = (name: string) => (element: Element | undefined): void => { if (element) els.set(name, element); };
  const x = motionValue(0);
  const app = renderNativeTest(() => <View ref={mark('root')} class="flex size-full flex-col items-start">
    <Icon ref={mark('icon')} name="check" class="size-6" style={{ translateX: x }} />
    <Text ref={mark('narrow')} class="font-mono">iiii</Text>
    <Text ref={mark('wide')} class="font-mono">WWWW</Text>
    <Text ref={mark('plain')}>iiii</Text>
  </View>, { width: 400, height: 200 });
  app.frame(16);
  const box = (name: string) => els.get(name)!.getBoundingClientRect();
  strictEqual(box('root').height, 200, 'size-full is as high as the window');
  strictEqual(box('icon').width, 24, 'size-6');
  const left = box('icon').left;
  x.set(12);
  app.frame(16);
  strictEqual(box('icon').left, left + 12, 'the native window still uses its compositor');
  strictEqual(/[^\s.]/.test(iconArt(iconOf('check'), 16)), true, 'the icon has its outline');
  strictEqual(box('narrow').width, box('wide').width, 'font-mono');
  strictEqual(box('narrow').width > box('plain').width, true, 'font-mono is not the default font');
  app.stop();
}
