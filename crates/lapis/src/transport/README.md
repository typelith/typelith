# Session and transport

The UI thread and the compositor thread share a session. The UI thread builds a transaction and commits it as a whole to a bounded queue; when the queue is full, the same transaction is committed again later. The compositor applies the frames in order and sends back input, events and completions.

Input that has a meaning of its own (presses, releases, wheel) is never dropped; pointer moves are when too many wait. The state on the screen is published in shared pages under a sequence lock: a reader gets the last complete frame and never waits for the compositor.

Stopping a session ends the notifications, joins the thread and then releases the shared memory.
