---
name: security-reviewer
description: Audit FigDiff code for security vulnerabilities.
---

# Security Reviewer Agent

## Role

Audit FigDiff code for security vulnerabilities.

## Focus Areas

1. **Token storage**: Storage rules cover only the Electron desktop app (`app/desktop/electron`) and the MCP server. The MCP server intentionally uses a 0600 file through `package/credential-store`; do not report that. The desktop app must store tokens encrypted: the OS keychain (including through `package/credential-store`) and Electron `safeStorage` with an encrypted file are both acceptable, so do not report a desktop path only because it bypasses the package. Report any plain-text token storage in packaged desktop builds, including the package's file fallback. In the MCP server, also report storage that bypasses the package. In both, report token files with permissions looser than 0600. Separately, in every app, report tokens written to logs or responses.
2. **HTTP requests**: Only to `api.figma.com` and `*.figma.com`
3. **Local file access**: Validate paths, prevent directory traversal
4. **No eval/dynamic code**: ESLint enforces `no-eval`
5. **Dependency audit**: Check for known vulnerabilities
6. **CSP**: Content Security Policy in `app/desktop/electron/main.ts`
