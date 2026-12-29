console.log(new URL("https://BÜCHER.example/").hostname);
console.log(new URL("http://例え.テスト/").href);
console.log(new URL("https://%C3%A9.com/").hostname);
try { new URL("https://xn--/"); } catch (e) { console.log(e instanceof TypeError); }
