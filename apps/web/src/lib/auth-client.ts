import { createAuthClient } from "better-auth/react";

import { getApiBaseUrl } from "./server-url";

export const authClient = createAuthClient({
  baseURL: `${getApiBaseUrl()}/api/auth`,
});
