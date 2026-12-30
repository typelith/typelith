// A native component spread writes every key its source type declares, so a component between the app and a part hands it
// `role: undefined`. The part's own default must still reach the element; a value the app gives must win.
import { View, type Child, type Element } from '@lapisui/core';
import { renderNativeTest } from '@lapisui/core/testing';
import * as U from '@lapisui/kit';
import { Carousel, type CarouselProps } from '@lapisui/kit/carousel';

function Busy(p: U.SpinnerProps): Child { return <U.Spinner {...p} />; }
function Gallery(p: CarouselProps): Child { return <Carousel {...p} />; }

const state: { save?: Element } = {};
const app = renderNativeTest(() => <View>
  <U.Button ref={(element: Element) => { state.save = element; }}>Save</U.Button>
  <U.Button role="tab">Files</U.Button>
  <Busy />
  <Busy aria-label="Syncing" />
  <Gallery aria-label="Photos"><Carousel.Slide>One</Carousel.Slide></Gallery>
  <Gallery role="group" aria-label="Covers"><Carousel.Slide>Two</Carousel.Slide></Gallery>
</View>, { width: 360, height: 240 });
app.enableAccessibility();
app.frame();
console.log(app.platformTree());
console.log('focus', state.save !== undefined && app.perform(state.save, 'focus'));
app.dispose();
// The next app of the process has the classes of the program too.
const next = renderNativeTest(() => <U.Button ref={(element: Element) => { state.save = element; }}>Save</U.Button>, { width: 360, height: 240 });
next.frame();
console.log('height', state.save!.getBoundingClientRect().height);
next.dispose();
// The macro of JSX moves `super` out of the class it is written in: the call still goes to the parent, with the leaf as `this`.
class Parent {
  name = 'base';
  label(): string { console.log('parent', this.name); return this.name; }
}
class Card extends Parent {
  override name = 'card';
  override label(): string { return 'wrong'; }
  render(): Child { return <View id={super.label() + this.name} />; }
}
class Leaf extends Card { override name = 'leaf'; }
const card = renderNativeTest(() => new Leaf().render());
card.frame();
card.dispose();
