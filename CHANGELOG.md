# Changelog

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
