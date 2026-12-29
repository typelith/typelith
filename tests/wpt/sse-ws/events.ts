const events = new EventSource("http://127.0.0.1:PORT/events");
events.onopen = () => console.log("open", events.readyState);
events.onmessage = event => console.log(event.lastEventId, JSON.stringify(event.data));
events.onerror = () => console.log("error", events.readyState);
// Node's reconnect timer is unreferenced. Keep the loop alive through the
// 204 response. The corpus timeout catches a client that keeps reconnecting.
function untilClosed(): void {
  if (events.readyState === 2) console.log("closed", events.readyState);
  else setTimeout(untilClosed, 50);
}
untilClosed();
