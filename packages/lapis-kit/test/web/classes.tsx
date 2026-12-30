// Classes that meet on one element or on a parent and its child (overlays.mjs reads what the browser computes).
import { View } from '@lapisui/core';
import { QrCode } from '@lapisui/kit/qr';

export function Classes(p: { mark: (name: string) => (element: unknown) => void }) {
  return <View>
    <View class="w-[100px] h-[20px] translate-x-[16px] scale-x-[2] shadow-lg">
      <View ref={p.mark('child')} class="w-[10px] h-[10px] translate-y-[8px] scale-y-[3] ring-2" />
    </View>
    <View ref={p.mark('both')} class="w-[10px] h-[10px] translate-x-[16px] translate-y-[8px]" />
    <View class="group" data-state="open">
      <View ref={p.mark('group')} class="h-[20px] group-data-[state=open]:bg-red-500 md:bg-blue-500" />
      <View ref={p.mark('state')} data-state="on" class="h-[20px] data-[state=on]:bg-red-500 md:bg-blue-500" />
      <View ref={p.mark('hover')} class="h-[20px] hover:bg-red-500 md:bg-blue-500" />
      <View ref={p.mark('ordered')} class="h-[20px] md:bg-blue-500 hover:bg-red-500" />
      <View ref={p.mark('late')} data-state="on" class="h-[20px] bg-blue-500 data-[state=on]:bg-red-500" />
    </View>
    <QrCode text="Hello Lapis" errorCorrection="H" aria-label="Ticket" class="w-[193px] h-[183px]" />
  </View>;
}
