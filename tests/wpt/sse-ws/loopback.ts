// @deviation: R16 — send("after") after close adds 5 to bufferedAmount per WHATWG. Node 26.12.1 leaves it at 0.
const socket = new WebSocket("ws://127.0.0.1:PORT/");
try { socket.send("early"); } catch (e) { console.log((e as DOMException).name); }
socket.onopen = () => {
  console.log(socket.readyState, socket.bufferedAmount);
  try { socket.close(2999); } catch (e) { console.log((e as DOMException).name); }
  try { socket.close(1000, "a".repeat(124)); } catch (e) { console.log((e as DOMException).name); }
  socket.send("x".repeat(65536));
  console.log(socket.bufferedAmount);
};
socket.onmessage = (event) => {
  console.log(event.data, socket.bufferedAmount);
  socket.close(3000, "done");
};
socket.onclose = (event) => {
  console.log(event.code, event.reason, event.wasClean, socket.readyState);
  socket.send("after");
  console.log(socket.bufferedAmount);
};
