// The window that scroll-window-e2e.mjs drives: a ScrollArea over all of it, that says where it stands.
import * as process from 'lith:process';
import { existsSync } from 'lith:fs';
import { For, View, Window } from '@lapisui/core';
import { motionValue } from '@lapisui/core/motion';
import * as U from '@lapisui/kit';

const out = process.env['LITH_E2E_OUT'] ?? '.', offset = motionValue(0);
offset.subscribe(value => { console.log('at ' + Math.round(value)); });
Window.open(() => <View class="w-full h-full bg-white">
  <U.ScrollArea scrollY={offset} style={{ width: 360, height: 240 }}>
    <View onPointerDown={() => { console.log('content pressed'); }}>
      <For each={Array.from({ length: 50 }, (_, i) => i)}>{() => <View style={{ height: 40 }} />}</For>
    </View>
  </U.ScrollArea>
</View>, { width: 360, height: 240 });
setInterval(() => { if (existsSync(out + '/stop')) process.exit(0); }, 100);
