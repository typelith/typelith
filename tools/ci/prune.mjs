// Deletes old builds of main from the package: versions whose tags are all main-<commit> and that are older than 30 days, never
// one of the newest five. A version with any other tag, a release, stays.
//
//   GITHUB_TOKEN=… node tools/ci/prune.mjs <organisation> <package>
const DAYS = 30, KEPT = 5;

/** Of the versions of a package as the GitHub API lists them, those to delete. */
export function stale(versions, now) {
  return versions
    .filter(({ metadata: { container: { tags } } }) => tags.length > 0 && tags.every(tag => /^main-[0-9a-f]{40}$/.test(tag)))
    .toSorted((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(KEPT)
    .filter(version => now - Date.parse(version.created_at) > DAYS * 86_400_000);
}

if (import.meta.main) {
  const [organisation, name] = process.argv.slice(2), token = process.env.GITHUB_TOKEN;
  if (!organisation || !name || !token) throw Error("usage: GITHUB_TOKEN=… node tools/ci/prune.mjs <organisation> <package>");
  const api = `https://api.github.com/orgs/${encodeURIComponent(organisation)}/packages/container/${encodeURIComponent(name)}/versions`;
  const ask = async (method, url, expected) => {
    const response = await fetch(url, { method, redirect: "error", headers: { authorization: "Bearer " + token, accept: "application/vnd.github+json" } });
    if (response.status !== expected) throw Error(`${method} ${url}: HTTP ${response.status} ${await response.text()}`);
    return response;
  };
  const versions = [];
  for (let page = 1; ; page++) {
    const some = await (await ask("GET", `${api}?per_page=100&page=${page}`, 200)).json();
    versions.push(...some);
    if (some.length < 100) break;
  }
  for (const version of stale(versions, Date.now())) {
    await ask("DELETE", `${api}/${version.id}`, 204);
    console.log("deleted", version.metadata.container.tags.join(" "));
  }
}
