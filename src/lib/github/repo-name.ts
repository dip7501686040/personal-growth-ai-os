/** `owner/repo` — rejects `.`/`..` segments so a value can never walk the API path. */
export const GITHUB_REPO_RE = /^[\w-][\w.-]*\/(?!\.{1,2}$)[\w.-]+$/;
