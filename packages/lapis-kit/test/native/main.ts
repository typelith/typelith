import { argv } from 'lith:process';
import { Theme, View, Text, cls, type Child, type Element,a11y} from '@lapisui/core';
import { renderNativeTest } from '@lapisui/core/testing';
import * as U from '@lapisui/kit';
import { Carousel } from '@lapisui/kit/carousel';
import { MaskedInput } from '@lapisui/kit/mask';

const name = argv[2]!;
const state: { target?: Element; clicked: boolean } = { clicked: false };
function ref(element: Element): void { state.target = element; }
function click(): void { state.clicked = true; }

function sample(): Child {
  switch (name) {
    case 'Button': return U.Button({ ref, size: 'md', onClick: click, children: 'Save changes' });
    case 'IconButton': return U.IconButton({ ref, onClick: click, label: 'Add', children: '+' });
    case 'ToggleGroup': return U.ToggleGroup({ defaultValue: ['grid'], children: [
      U.ToggleGroup.Item({ value: 'grid', children: 'Grid' }), U.ToggleGroup.Item({ ref, value: 'list', children: 'List' }),
    ] });
    case 'Input': return U.Input({ use:[a11y({label:'City'})],ref, defaultValue: 'Boston' });
    case 'TextArea': return U.TextArea({ use:[a11y({label:'Notes'})],ref, defaultValue: 'Two lines\nof notes' });
    case 'Checkbox': return U.Checkbox({ use:[a11y({label:'Remember'})],ref, defaultChecked: true });
    case 'Switch': return U.Switch({ use:[a11y({label:'Wi-Fi'})],ref, defaultChecked: true });
    case 'States': return [
      View({ class: line, children: [U.Checkbox({}), U.Checkbox({ checked: 'indeterminate' }), U.Checkbox({ defaultChecked: true }), U.Switch({}), U.Switch({ defaultChecked: true })] }),
      View({ class: line, children: ['Unread', 'All'].map((text, i) => U.Button({ variant: i ? 'ghost' : 'outline', size: 'sm', children: text })) }),
      U.Select({ children: [U.Select.Trigger({ children: U.Select.Value({ placeholder: 'Language' }) }), U.Select.Content({ children: U.Select.Item({ value: 'en', children: 'English' }) })] }),
      U.Input({ placeholder: 'City' }),
    ];
    case 'Disabled': return [
      View({ class: line, children: [U.Checkbox({ disabled: true }), U.Checkbox({ disabled: true, defaultChecked: true }), U.Switch({ disabled: true }), U.Switch({ disabled: true, defaultChecked: true })] }),
      U.Button({ disabled: true, children: 'Save changes' }), U.Input({ disabled: true, defaultValue: 'Boston' }),
      U.Select({ disabled: true, children: U.Select.Trigger({ children: U.Select.Value({ placeholder: 'Language' }) }) }),
    ];
    case 'MenuChoices': return U.Menu({ defaultOpen: true, children: [
      U.Menu.Trigger({ children: 'View' }), U.Menu.Content({ children: [
        U.Menu.CheckboxItem({ defaultChecked: true, children: ['Sidebar', U.Menu.ItemIndicator({})] }), U.Menu.CheckboxItem({ children: ['Ruler', U.Menu.ItemIndicator({})] }),
        U.Menu.Separator({}),
        U.Menu.Sub({ children: [U.Menu.SubTrigger({ children: 'Zoom' }), U.Menu.SubContent({ children: U.Menu.Item({ children: 'Fit' }) })] }),
      ] }),
    ] });
    case 'LongConfirm': return U.Button({ ref, children: 'Ask', onClick: () => { void U.confirm(Array.from({ length: 9 }, () => 'Everything in this folder goes too.').join(' '), { title: 'Remove?' }); } });
    case 'RadioGroup': return U.RadioGroup({ defaultValue: 'one', children: [
      U.RadioGroup.Item({ value: 'one', children: [U.RadioGroup.Indicator({}), 'One'] }),
      U.RadioGroup.Item({ ref, value: 'two', children: 'Two' }),
    ] });
    case 'Select': return U.Select({ defaultOpen: true, defaultValue: 'en', children: [
      U.Select.Trigger({ children: U.Select.Value({}) }),
      U.Select.Content({ children: [U.Select.Item({ value: 'en', children: 'English' }), U.Select.Item({ ref, value: 'fr', children: 'French' })] }),
    ] });
    case 'Combobox': return U.Combobox({ options: ['Elm', 'Oak'], defaultValue: 'Elm', children: [
      U.Combobox.Input({ use:[a11y({label:'Tree'})],ref}), U.Combobox.Popup({ children: [U.Combobox.Option({ index: 0 }), U.Combobox.Option({ index: 1 })] }),
    ] });
    case 'Slider': return U.Slider({ defaultValue: 40, children: [
      U.Slider.Track({ children: U.Slider.Range({}) }), U.Slider.Thumb({ use:[a11y({label:'Volume'})],ref}),
    ] });
    case 'Form': return U.Form({ use:[a11y({label:'Join'})],onSubmit: click, children: [
      U.Input({ ref, placeholder: 'Email' }), U.Button({ children: 'Join' }),
    ] });
    case 'Field': return U.Field({ invalid: true, children: [
      U.Field.Label({ children: 'Name' }), U.Field.Input({ ref }), U.Field.Description({ children: 'Public name' }), U.Field.Error({ children: 'Required' }),
    ] });
    case 'Dialog': return U.Dialog({ defaultOpen: true, children: U.Dialog.Portal({ children: [
      U.Dialog.Backdrop({}), U.Dialog.Popup({ children: [U.Dialog.Title({ children: 'Settings' }), U.Dialog.Close({ ref, children: 'Close' })] }),
    ] }) });
    case 'AlertDialog': return U.AlertDialog({ defaultOpen: true, children: U.AlertDialog.Portal({ children: [
      U.AlertDialog.Backdrop({}), U.AlertDialog.Popup({ children: [U.AlertDialog.Title({ children: 'Remove?' }), U.AlertDialog.Cancel({ ref, children: 'Cancel' })] }),
    ] }) });
    case 'Sheet': return U.Sheet({ defaultOpen: true, children: U.Sheet.Portal({ children: [
      U.Sheet.Backdrop({}), U.Sheet.Popup({ children: [U.Sheet.Title({ children: 'Share' }), U.Sheet.Close({ ref, children: 'Done' })] }),
    ] }) });
    case 'Popover': return U.Popover({ defaultOpen: true, children: [
      U.Popover.Trigger({ children: 'More' }), U.Popover.Content({ children: [U.Popover.Arrow({}), U.Popover.Close({ ref, children: 'Done' })] }),
    ] });
    case 'HoverCard': return U.HoverCard({ ref, children: 'Profile', content: 'Ada Lovelace' });
    case 'Menu': return U.Menu({ defaultOpen: true, children: [
      U.Menu.Trigger({ children: 'File' }), U.Menu.Content({ children: U.Menu.Item({ ref, onSelect: click, children: 'Save' }) }),
    ] });
    case 'ContextMenu': return U.ContextMenu({ defaultOpen: true, children: [
      U.ContextMenu.Trigger({ children: 'Document' }), U.ContextMenu.Content({ children: U.ContextMenu.Item({ ref, onSelect: click, children: 'Copy' }) }),
    ] });
    case 'Tooltip': return U.Tooltip({ ref, children: 'Help', content: 'Learn more' });
    case 'Toaster': {
      U.toast('Saved', { duration: Infinity, description: 'Changes synced' });
      return U.Toaster({});
    }
    case 'Progress': return U.Progress({ use:[a11y({label:'Uploading'})],value: 65});
    case 'Tabs': return U.Tabs({ defaultValue: 'a', children: [
      U.Tabs.List({ children: [U.Tabs.Trigger({ value: 'a', children: 'All' }), U.Tabs.Trigger({ ref, value: 'b', children: 'Unread' })] }),
      U.Tabs.Content({ value: 'a', children: 'All messages' }), U.Tabs.Content({ value: 'b', children: 'Unread messages' }),
    ] });
    case 'Accordion': return U.Accordion({ type: 'single', defaultValue: 'a', collapsible: true,
      children: U.Accordion.Item({ value: 'a', children: [U.Accordion.Trigger({ ref, children: 'Details' }), U.Accordion.Content({ children: 'Free returns' })] }) });
    case 'Collapsible': return U.Collapsible({ defaultOpen: true, children: [
      U.Collapsible.Trigger({ ref, children: 'Advanced' }), U.Collapsible.Content({ children: 'Sync settings' }),
    ] });
    case 'ScrollArea': return U.ScrollArea({ ref, style: { height: 60 }, children: View({ style: { height: 180 }, children: 'Reading list' }) });
    case 'Swipeable': return U.Swipeable({ onSwipe: click, children: 'Swipe to archive' });
    case 'Card': return U.Card({ children: [Text({ children: 'Workspace' }), U.Badge({ children: 'Team' })] });
    case 'Badge': return U.Badge({ children: 'Verified' });
    case 'Avatar': return U.Avatar({ alt: 'Ada' });
    case 'Skeleton': return U.Skeleton({});
    case 'ListRow': return U.ListRow({ children: [U.Avatar({ alt: 'Jo' }), Text({ children: 'Jo Smith' })] });
    case 'Helpers': return U.Empty({ children: [U.Spinner({}), U.Separator({}), U.Kbd({ children: 'Esc' })] });
    case 'Carousel': return Carousel({ use:[a11y({label:'Gallery'})],children: [
      Carousel.Slide({ children: 'First slide' }), Carousel.Slide({ children: 'Next slide' }),
    ]});
    case 'MaskedInput': return MaskedInput({ use:[a11y({label:'PIN'})],ref, defaultValue: '42', mask: [/\d/, /\d/] });
    case 'confirm': case 'alert': return U.Button({ ref, children: 'Ask', onClick: () => {
      if (name === 'confirm') void U.confirm('Continue?', { title: 'Publish' });
      else void U.alert('Published');
    } });
    default: throw Error('Unknown sample ' + name);
  }
}

const line = cls('flex flex-row items-center gap-3');
Theme.setColorScheme('light');
const app = renderNativeTest(() => View({ class: cls('w-full h-full flex flex-col gap-2 bg-bg text-fg justify-center p-6'), children: sample() }),
  { width: 360, height: 240 });
app.enableAccessibility();
app.frame();
function action(kind: 'click' | 'focus' | 'increment' | 'setValue' | 'scrollDown'): void {
  if (!state.target || !app.perform(state.target, kind, { value: name === 'MaskedInput' ? '1b7' : '17' })) throw Error('Rejected ' + name + ' ' + kind);
  app.frame();
}
if (name === 'HoverCard' || name === 'Tooltip') action('focus');
if (name === 'confirm' || name === 'alert' || name === 'LongConfirm') action('click');
if (name === 'Combobox') action('focus');
if (name === 'Combobox' || name === 'Menu' || name === 'ContextMenu') app.press('ArrowDown');
await app.frameAsync();
app.advance(600);
app.capture(name + '-light.png');
app.frame();
console.log(app.platformTree());
Theme.setColorScheme('dark');
await app.frameAsync();
app.advance(600);
app.capture(name + '-dark.png');
app.frame();
if (name === 'Slider') action('increment');
else if (name === 'ScrollArea') action('scrollDown');
else if (name === 'Input' || name === 'TextArea' || name === 'Field' || name === 'MaskedInput') action('setValue');
else if (name === 'Form') { action('focus'); app.press('Enter'); }
else if (state.target && !['HoverCard','Tooltip','confirm','alert','LongConfirm','Combobox'].includes(name)) action('click');
if (['Button','IconButton','Form','Menu','ContextMenu'].includes(name) && !state.clicked) throw Error('No handler for ' + name);
app.frame();
console.log('AFTER');
console.log(app.platformTree());
app.dispose();
