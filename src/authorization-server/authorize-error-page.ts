/** Escapes text for HTML element content and attribute values. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * The page shown when an authorization request names an unknown client or redirect URI. RFC 6749
 * section 4.1.2.1 forbids redirecting then, so the User is told here instead. No script: the CSP
 * allows none inline, and the page needs none.
 */
export function authorizeErrorPage(description: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Can't log in · SENTINEL</title>
    <link rel="stylesheet" href="/styles.css" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  </head>
  <body>
    <div class="auth-shell">
      <main class="auth-main">
        <div class="auth-card">
          <a class="brand" href="/">SENTINEL</a>
          <h1>This login link doesn't work</h1>
          <p class="subtitle">The Application that sent you here made a request SENTINEL can't accept, so you weren't sent back to it.</p>
          <p class="message error" role="alert">${escapeHtml(description)}</p>
          <p class="links">Go back to the Application and try again, or contact its owner.</p>
        </div>
      </main>
    </div>
  </body>
</html>
`;
}
