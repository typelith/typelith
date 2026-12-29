import { Scope, scope, defer } from '../signals/index.js';
import { RenderView, mount } from './runtime.js';
import type { Place } from './runtime.js';
import type { Child, Component } from '../types.js';
class ProviderView<T> extends RenderView {
  constructor(readonly context: Context<T>, readonly props: { value:T; children:Child }) { super(); }
  override mount<N>(place:Place<N>):void {
    const owner=scope();
    owner.run(()=>{
      this.context.providers.set(owner,()=>this.props.value);
      defer(()=>this.context.providers.delete(owner));
      mount(this.props.children,place);
    });
  }
}
export class Context<T> {
  /** Per-context storage; no process-global provider stack. */
  readonly providers=new Map<Scope,()=>T>();
  readonly Provider:Component<{value:T;children:Child}>;
  constructor(readonly defaultValue:T) { this.Provider=props=>new ProviderView(this,props); }
  get value():T {
    let owner=Scope.current();
    while(owner!==undefined) {
      const read=this.providers.get(owner);
      if(read!==undefined)return read();
      owner=owner.parent;
    }
    return this.defaultValue;
  }
  /** The nearest provider's read function (undefined under none): calling it later, from any scope, reads that provider's current value. */
  reader():(()=>T)|undefined {
    let owner=Scope.current();
    while(owner!==undefined) {
      const read=this.providers.get(owner);
      if(read!==undefined)return read;
      owner=owner.parent;
    }
    return undefined;
  }
}
export function createContext<T>(defaultValue:T):Context<T> { return new Context(defaultValue); }
