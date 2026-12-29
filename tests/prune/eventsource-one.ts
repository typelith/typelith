// Reach the streaming decoder without opening a connection.
try {
  new EventSource("http://[bad");
} catch (e) {
  console.log((e as DOMException).name);
}
