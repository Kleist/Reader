// Same name as DEPLOYING_HEADER in src/server/deploying.ts (src/web cannot import Node code).
const DEPLOYING_HEADER = "x-preview-deploying";

type FetchFn = typeof fetch;

/**
 * Wraps fetch so that once the preview server answers that a new preview is
 * being deployed, the page reloads and shows the server's deploying page,
 * instead of showing errors from an API that is switched off.
 */
export function reloadWhenDeploying(fetchFn: FetchFn, reload: () => void): FetchFn {
  // Several requests can get the answer at once; reload only once.
  let reloading = false;
  return async (input, init) => {
    const res = await fetchFn(input, init);
    if (!reloading && res.status === 503 && res.headers.get(DEPLOYING_HEADER) === "1") {
      reloading = true;
      reload();
    }
    return res;
  };
}
