/** Message keys (in `auth.json`) for Better Auth's error codes; anything else gets the generic text. */
const AUTH_ERROR_KEYS = {
  INVALID_EMAIL_OR_PASSWORD: "errors.invalidCredentials",
  USER_ALREADY_EXISTS: "errors.userExists",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "errors.userExists",
  INVALID_EMAIL: "errors.emailInvalid",
  PASSWORD_TOO_SHORT: "errors.passwordTooShort",
} as const;

type AuthErrorKey =
  (typeof AUTH_ERROR_KEYS)[keyof typeof AUTH_ERROR_KEYS] | "errors.tooManyAttempts" | "errors.generic";

export function authErrorKey(error: { code?: string; status?: number }): AuthErrorKey {
  if (error.status === 429) {
    return "errors.tooManyAttempts";
  }
  if (error.code && Object.hasOwn(AUTH_ERROR_KEYS, error.code)) {
    return AUTH_ERROR_KEYS[error.code as keyof typeof AUTH_ERROR_KEYS];
  }
  return "errors.generic";
}
