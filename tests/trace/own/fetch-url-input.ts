// a URL object where a request takes an address
const url = new URL("http://127.0.0.1:1/a b?q=1#frag");
const request = new Request(url, { method: "POST", body: "x" });
console.log(request.url, request.method, new Request(request).url);
url.pathname = "/changed";
console.log(request.url, new Request(url).url);
const input: Request | URL | string = url;
try {
  await fetch(input);
} catch (e) {
  console.log(e instanceof TypeError);
}
try {
  await fetch(new URL("http://user:pw@localhost/"));
} catch (e) {
  console.log(e instanceof TypeError);
}

// data: URLs: percent and base64 bodies, the MIME type and its default, the fragment left out.
async function dataUrls(): Promise<void> {
  for (const url of ["data:text/plain,hi%20there", "data:;base64,aGk=", "data:Text/HTML;charset=utf-8;base64,PGI+", "data:,é#frag"]) {
    const response = await fetch(url);
    console.log(response.status, response.headers.get("content-type"), await response.text());
  }
  try { await fetch("data:no-comma"); }
  catch (e) { console.log((e as Error).name); }
}
await dataUrls();
