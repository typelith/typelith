/** The response of a registry; undefined for what it does not have. */
export async function get(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
  return response;
}
export const bytesOf = async response => Buffer.from(await response.arrayBuffer());
