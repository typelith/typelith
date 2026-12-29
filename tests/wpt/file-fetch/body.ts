async function consume(): Promise<void> {
  const request = new Request("https://example.org/", { method: "POST", body: "hello" });
  console.log(request.bodyUsed, await request.text(), request.bodyUsed);
  try { console.log(await request.text()); } catch (e) { console.log(e instanceof TypeError); }
  const response = new Response("hello");
  const copy = response.clone();
  console.log(response.bodyUsed, await response.text(), response.bodyUsed);
  console.log(copy.bodyUsed, await copy.text(), copy.bodyUsed);
  try { console.log(await response.text()); } catch (e) { console.log(e instanceof TypeError); }
}
consume();
