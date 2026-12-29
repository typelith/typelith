import { EventFeed } from "@lapisui/core-types/feed";

/** The effective-accelerator feed of a registration: values are pushed while it is live, `end()` (unregister) finishes it. */
export class Changes extends EventFeed<string> {
  constructor() {
    super(() => {});
  }
}
