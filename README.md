<a href="https://authzero.dev"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/authzerodotdev/authzerodotdev/main/logo-light.png"><img src="https://raw.githubusercontent.com/authzerodotdev/authzerodotdev/main/logo-dark.png" alt="AuthZero" width="228"></picture></a>

# AuthZero access token for GitHub Actions

This action signs a job in to [AuthZero](https://authzero.dev) with the token that GitHub gives to each job. The job gets an access token for your API that lasts at most 10 minutes. There is no secret to store, to rotate or to leak.

[![check](https://github.com/authzerodotdev/token-action/actions/workflows/check.yaml/badge.svg)](https://github.com/authzerodotdev/token-action/actions/workflows/check.yaml)

```yaml
permissions:
  id-token: write
  contents: read

jobs:
  report:
    runs-on: ubuntu-latest
    steps:
      - uses: authzerodotdev/token-action@v2
        id: authzero
        with:
          application: https://YOUR-APPLICATION.authzero.dev
          client-id: nightly-report
          resource: https://api.example.com
      - run: curl --fail --header "Authorization: Bearer $TOKEN" https://api.example.com/invoices
        env:
          TOKEN: ${{ steps.authzero.outputs.access-token }}
```

## Set it up

In the [console](https://console.authzero.dev), or [through the API](https://developers.authzero.dev/sandboxes/use):

1. Create a client with the authentication **Platform token**, and choose the API and the scopes it may have.
2. Open **Agents & MCP**, **Sandboxes**, **Add a client**. Choose GitHub Actions and enter the ID of your repository and the branch. This prints the ID: `gh api repos/OWNER/REPOSITORY --jq .id`.
3. Add the step above to your workflow. `id-token: write` lets the job ask GitHub for its token.

Only jobs that fulfil these conditions get a token. A pull request from a fork gets none.

## Inputs

| Input | |
|---|---|
| `application` | The address of your application. Required |
| `client-id` | The client that trusts this repository. Required |
| `resource` | The API or MCP server that the token is for |
| `scope` | Fewer scopes than the client has, separated by spaces |
| `proxy` | The address of the sandbox proxy, see below |
| `audience` | The audience of GitHub's token, if you changed it for the client. The default is `application` |

Name a `resource`, a `proxy` or both.

## Outputs

| Output | |
|---|---|
| `access-token` | The access token. GitHub hides it in the log |
| `expires-at` | When it ends, such as `2026-12-30T10:00:00.000Z` |
| `scope` | The scopes it has |

A longer job uses the action again when it needs a new token.

## Send a job through the sandbox proxy

With `proxy`, the steps that follow reach other servers through the [sandbox proxy](https://developers.authzero.dev/sandboxes). It allows only the hosts you listed and adds the keys of your services on the way, so that the job never sees one:

```yaml
      - uses: authzerodotdev/token-action@v2
        with:
          application: https://YOUR-APPLICATION.authzero.dev
          client-id: nightly-agent
          proxy: https://sandbox-proxy.authzero.dev
      - run: curl --fail https://api.example.com/reports
```

The action sets `HTTPS_PROXY`, `NO_PROXY` and the variables that curl, Git, Python, Node.js and Go read for certificates. [What works with the proxy](https://developers.authzero.dev/sandboxes/use) lists them. A program that ignores these variables still goes out directly: a job on GitHub's own runners cannot close that way. Close it with a [runner of your own](https://developers.authzero.dev/sandboxes) behind a firewall.

## Security

- The action has no dependencies. All of its code is in [main.mjs](main.mjs) and [token.mjs](token.mjs).
- It talks only to GitHub's token service and to your application, and it stores nothing.
- To pin it, use the full commit instead of `v1`.
- Its [check](.github/workflows/check.yaml) signs in to a real application after every change.

[Documentation](https://developers.authzero.dev/sandboxes) · [isroil@authzero.dev](mailto:isroil@authzero.dev) for questions and security reports. The license is [Apache 2.0](LICENSE).
