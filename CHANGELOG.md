# Changelog

## 0.1.7

Matches Miabi 1.10.38.

- `kind: Certificate`, and `tls.certificate` on a Domain: completion, validation, hovers and snippets
  for issued and imported certificates.
- Certificate and domain names are completed and checked, with go to definition, after
  `tls.certificate` on a Route or Domain, and `acme.domain` and `import.keySecretRef` on a Certificate.
- A Certificates group in the Workspace view, with status, expiry and the last error. Domains show the
  certificate they serve. Listing certificates needs the `miabi` CLI 0.28.1 or later.
- The resource graph links routes and domains to their certificate, and a certificate to its domain and
  key secret.
- **Preview plan** shows the plan's warnings, such as a certificate that does not cover a route's host.
- A Domain's `wildcard` now reads as reserving subdomains, which is what it does.
- **Copy name**, **Go to manifest** and **Compare with live** are back on apps, databases, volumes and
  stacks. They went missing in 0.1.6.

## 0.1.6

- Pin and unpin apps, databases, volumes and stacks from the Workspace view. Pinned resources lead
  their group and gather in a Pinned group at the top, shared with the web console and `miabi pin`.
- When the server refuses an action for a missing token or API key scope, the error names the scope
  and offers to sign in again or open API keys in the console.
- **Pin an app** is now **Set the default app**, so it no longer clashes with pins.
- Docs links point at the new docs URLs, without `/docs`.

## 0.1.5

- Runs in VS Code for the Web (vscode.dev, github.dev): completion, validation, snippets, go to
  definition, the Manifests view and the resource graph, without live status. Commands that need the
  CLI are hidden there.

## 0.1.4

- Resource graph: the resources of a file or folder and the references between them, with live status,
  what an apply would change, and deploy, compare and open actions. Also for GitOps projects, from the
  new GitOps group in the Workspace view.

## 0.1.3

- More search keywords (`paas`, `devops`).
- New README hero GIF.

## 0.1.2

- No longer marked as a preview.

## 0.1.1

- Snippets are listed by name (**Miabi Secret**) instead of by prefix; the prefixes still match.
- Snippet examples use the real `miabi/guestbook` image.
- Clearer README with a quick start.

## 0.1.0

First Marketplace release.

- Completion, validation and hovers for `miabi.io/v1` manifests, pipeline files (`kind: Pipeline`) and installer configs, from schemas generated from Miabi's own parsers.
- Name completion for apps, volumes, configs, secrets, registries and repositories, from this folder's manifests and the current workspace; warnings for references that exist in neither, and go to definition.
- Live state above each resource, and **Miabi: Preview plan** for a dry-run apply.
- The Miabi sidebar (workspace, contexts, manifests) and a status bar showing the context, workspace and pinned app.
- Snippets for every kind.
