// Runs the plain page's script once against a running server and prints the text it rendered, per element.
// usage: node dev/render.js http://127.0.0.1:8794/plain.html
const base = process.argv[2], els = {}, realFetch = fetch;
globalThis.document = {getElementById: id => els[id] ??= {innerHTML: ""}};
globalThis.fetch = (path, opts) => realFetch(new URL(path, base), opts);
globalThis.setInterval = () => {};
(async () => {
  const html = await (await realFetch(base)).text();
  new Function(html.match(/<script>([\s\S]*)<\/script>/)[1])();
  await new Promise(r => setTimeout(r, 2500));
  const text = v => v.innerHTML.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  console.log(JSON.stringify(Object.fromEntries(Object.entries(els).map(([k, v]) => [k, text(v)]))));
})();
