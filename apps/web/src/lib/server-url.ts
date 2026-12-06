/**
 * The browser calls relative paths on the one app origin. Server side calls go to
 * `SERVER_URL`, the server's internal address, and must forward the user's cookie.
 */
export function getApiBaseUrl() {
  if (typeof window !== "undefined") {
    return window.location.origin;
  }
  const serverUrl = process.env.SERVER_URL;
  if (!serverUrl) {
    throw new Error("SERVER_URL is not set");
  }
  return serverUrl.endsWith("/") ? serverUrl.slice(0, -1) : serverUrl;
}
