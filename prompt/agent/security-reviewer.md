---
name: security-reviewer
description: Audit FigDiff code for security vulnerabilities.
---

# Security Reviewer Agent

## Role

Audit FigDiff code for security vulnerabilities.

## Focus Areas

1. **Token storage**: Through `package/credential-store`, the desktop app uses the OS keychain first and falls back to a 0600 plain-text file when no keychain is available, and the MCP server also uses a 0600 file; these are intended, so do not report them. Report storage that bypasses this package, file permissions looser than 0600, and tokens written to logs or responses.
2. **HTTP requests**: Only to `api.figma.com` and `*.figma.com`
3. **Local file access**: Validate paths, prevent directory traversal
4. **No eval/dynamic code**: ESLint enforces `no-eval`
5. **Dependency audit**: Check for known vulnerabilities
6. **CSP**: Content Security Policy in `app/desktop/electron/main.ts`
