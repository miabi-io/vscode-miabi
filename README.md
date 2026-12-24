# Miabi for VS Code

Write and validate [Miabi](https://miabi.io) manifests and pipelines, see what is running in your
workspace, and plan, apply and deploy without leaving the editor.

Miabi parses manifests **strictly**: an unknown key is an error, not a silently ignored typo. Without an
editor that knows the schema, you only find out when you apply. This extension catches it as you type.

Full guide: [VS Code extension](https://docs.miabi.io/cicd/vscode) in the Miabi docs.

![Writing a manifest from a snippet, deploying a change from the editor, and opening a GitOps project's resource graph](media/screenshots/hero.gif)

## Quick start

1. Install the extension. The [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml)
   comes with it.
2. Create `guestbook.yaml`, type `Application` and pick **Miabi Application**:

```yaml
  apiVersion: miabi.io/v1
  kind: Application
  metadata:
    name: guestbook
  spec:
    image: miabi/guestbook
    tag: "3.4.0"
    ports:
      - name: http
        container: 8080
        externalAccess: true
    healthcheck:
      type: http
      path: /healthz
    env:
      APP_NAME: Miabi Guestbook
```

3. To deploy it, install the [`miabi` CLI](https://docs.miabi.io/cicd/cli), run `miabi login`, then
   use the **Deploy** lens above the resource.

Editing needs neither the CLI nor a sign-in: completion, validation and snippets work offline, in any
folder and in Restricted Mode.

## Features

### Completion and validation

Manifests, pipeline files (`kind: Pipeline`) and installer configs get completion, validation and hovers
with the same text as the [manifest reference](https://docs.miabi.io/cicd/manifest-reference). The
schemas are generated from Miabi's own parser types, so they always match what the server accepts.

### Names from your workspace

After `app:`, `volume:`, `config:`, `secretRef:`, `keySecretRef:`, `registry:`, `repository:`,
`tls.certificate:`, a Certificate's `acme.domain:` or `${{ secrets.`, completion offers the names
declared in this folder's manifests and the ones that exist in the current workspace. A reference to an
app, secret, volume, config, certificate or domain that exists in neither is underlined before you
apply. **Go to definition** jumps from a reference to the manifest that declares it.

![Completion offering live app names, and a warning on a secret that does not exist](media/screenshots/references.png)

### Live state and plans

A lens above each resource shows its live state, such as `live · running`, or `not in dev yet` when
applying would create it.

**Miabi: Preview plan** runs a dry-run apply. Each change is written to the Miabi output
(`size: 1Gi → 2Gi`), and a lens appears above every resource the plan touches, such as
`plan: resources.memory: 64Mi → 128Mi`. Hover it for every field. The lenses disappear when you edit or
apply the file, so they never describe an older version. Field changes need a CLI that reports them; an
older one shows only the action.

![Previewing a plan: the lens shows the memory change](media/screenshots/plan.gif)

### Deploy

The **Deploy** lens plans the file first. If the application is new or differs from the manifest, it runs
`miabi apply -f <file>`, and asks first when the file would change other resources too. If the
application already matches, it redeploys it as it is. Afterwards it offers the app's URL, logs and
status. **Miabi: Deploy app** does the same with the open manifest; from the Workspace view it always
redeploys.

![Deploying a change from the Deploy lens](media/screenshots/deploy.gif)

### Resource graph

**Miabi: Show resource graph** (the **Graph** lens, or the button in the editor title) draws the file's
resources and the references between them: an application's volumes, configs, databases and secrets,
routes and the apps they serve, jobs and the apps they run. Switch to **Folder** to see every manifest
in the file's folder. The graph follows your edits as you type.

When you are signed in, each resource shows its live status: synced, out of sync or not created, with
what an apply would change. A reference to something no file declares is drawn dashed, and marked
**not found** when the workspace does not have it either. Click a resource to jump to its document and
see what it uses and what uses it; the graph follows the cursor too. From there you can deploy an app,
compare it with live, open it in the browser or in Miabi.

GitOps projects get the same view from the **GitOps** group in the Workspace view, read from the
project's repository at its tracked ref.

![The graph of a GitOps project: a route in front of the web app, which calls an API backed by a database](media/screenshots/gitops.png)

Live status needs a CLI with `miabi topology` and a server that supports it. Without them the graph
still shows the manifests.

### Live manifests

**View live manifest** on an application exports it from the server and opens it read-only, with the
schema. **Save to workspace** writes it to a file, so an app created in the console can be versioned and
applied. **Compare with live** diffs a declared application against the export, so you see drift before
you apply. When the file holds other resources too, only the shared ones are compared.

Exporting needs a CLI with `miabi apps manifest` and is audited by Miabi, so it only runs when you ask.
Secret environment variables come back by name with an empty value. An app owned by a GitSource is
refused, because its manifest lives in that repository.

### The Miabi sidebar

- **Workspace**: applications (deployments, releases, environment variable names, routes), databases
  (the logical databases on each instance), volumes and their backups, routes, domains, certificates (status and
  expiry), jobs and their recent runs, cronjobs, configs, secrets, stacks, GitOps projects, pipelines and registry
  repositories. Each group loads
  when you expand it. Resources declared in a local manifest are marked `manifest` and offer
  **Go to manifest**. Apps, databases, volumes and stacks you pin with **Pin** lead their group and are
  gathered in a **Pinned** group at the top. Pins are yours, per workspace, and the same as in the web
  console and `miabi pin`.
- **Contexts**: every server the CLI knows. Click one to switch.
- **Manifests**: every manifest and pipeline file in the folder, with plan, apply and delete.

Resources also offer **Open in console**, **Copy name**, database logs, **Copy connection URI**, secret
**Reveal and copy** and route **Open in browser**. Config files open in a new, unsaved tab.

![The Miabi sidebar and status bar](media/screenshots/sidebar.png)

### Status bar

The status bar shows the Miabi mark with `workspace / default app`. Hover it for the server, user and
connection state, with links to switch workspace or context, set the default app and open the console. It turns
amber when you are signed out or the server is unreachable, and red for contexts matching
`miabi.highlightContexts` (for example `prod*`), so you always notice when you are about to change
production. It follows changes made with the CLI in a terminal.

### Snippets

One snippet per kind, listed by name: **Miabi Application**, **Miabi Route**, **Miabi Secret** and so
on, plus **Miabi Certificate import**, **Miabi Domain with a certificate**, **Miabi mount a config** and
**Miabi mount a volume**. Type part of the name, or a prefix such as `miabiapplication`.

## Safety

- The extension **stores no token and has no sign-in of its own**. The CLI owns authentication and
  contexts.
- Apply asks first (`miabi.confirmApply`) and delete always asks. Once started, neither can be cancelled,
  because the server keeps converging. Cancelling a deploy only stops waiting for it.
- When the server refuses an action because your token or API key lacks a scope, the error names the
  scope and offers to sign in again or open API keys in the console.
- Environment variables and secrets are listed by name only. Revealing a secret, database credentials or
  a sensitive config asks first, is audited by Miabi, and copies the value to the clipboard, which is
  cleared after a minute.
- Nothing polls in the background. Live data is fetched when you expand a group or a lens is drawn, kept
  for a minute, and refreshed when you switch context or workspace, after an apply, deploy or rollback,
  and from the refresh button.

## Requirements

- The [`miabi` CLI](https://docs.miabi.io/cicd/cli), for anything that talks to a server. Listing
  routes, domains, jobs and cronjobs needs a CLI with `routes ls`, `domains ls`, `jobs ls` and
  `cronjobs ls`, and certificates needs 0.28.1 or later. With an older one, those groups show an update hint. Pins need a CLI with `miabi pin`;
  without it the view has no Pinned group and no Pin action.
- The [YAML extension](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml), installed
  automatically. It does the schema work.

## VS Code for the Web

The extension also runs in a browser, on [vscode.dev](https://vscode.dev) and
[github.dev](https://github.dev). There is no CLI to run in a browser, so it offers only what works
from the files alone:

| | Desktop and remote | Browser only |
|---|---|---|
| Completion, validation and hovers | Yes | Yes |
| Snippets | Yes | Yes |
| Names from this folder's manifests, go to definition | Yes | Yes |
| **Manifests** view | Yes | Yes |
| Resource graph of a file or folder | Yes | Yes, without live status |
| Names and warnings from the live workspace | Yes | No |
| Live state, plans, apply, deploy, logs | Yes | No |
| Live manifests, GitOps project graph | Yes | No |
| **Workspace** and **Contexts** views, status bar | Yes | No |

A browser connected to a remote machine, such as a GitHub Codespace, runs the full extension on that
machine, so the CLI-based features work there when the CLI is installed.

## Which files it recognises

Any YAML file that declares `apiVersion: miabi.io/v1` near the top, wherever it lives: GitOps sources can
point at any directory, so there is no file name convention to rely on. A top-level `kind: Pipeline`
makes it a pipeline file, with its own schema and a **Run** lens. Installer configs
(`apiVersion: install.miabi.io/v1`) get their own schema too.

Files matching `miabi.manifestGlobs` get the manifest schema before they declare an `apiVersion`. A file
that declares another one, such as a Kubernetes manifest, is never treated as Miabi's.

## Commands

| Command | What it runs |
|---|---|
| Miabi: Preview plan (dry run) | `miabi apply -f <file> --dry-run --output json`, shown as a summary and as lenses |
| Miabi: Apply manifest | `miabi apply -f <file>` |
| Miabi: Delete what this manifest names | `miabi delete -f <file>` |
| Miabi: Show resource graph | draws the file or folder; live status from `miabi topology -f <files> --output json` |
| Miabi: Show GitOps project graph | `miabi gitops topology <project> --output json` |
| Miabi: Deploy app | `miabi apply -f <file>` when the open manifest changes the app, else `miabi apps deploy <app> --wait` |
| Miabi: Roll back app | `miabi apps rollback <app> --to-previous` |
| Miabi: Tail app logs | `miabi apps logs <app> --follow` in a terminal; closing it stops the tail |
| Miabi: Show app status | `miabi apps status <app>` |
| Miabi: Run pipeline | `miabi pipeline run <name>` |
| Miabi: View live manifest | `miabi apps manifest <app>`, opened read-only |
| Miabi: Save to workspace | writes an opened live manifest to a file |
| Miabi: Switch workspace | `miabi workspace switch <name>` |
| Miabi: Switch context | `miabi context use <name>` |
| Miabi: Set the default app | `miabi use <app>` (or `--clear`) |
| Pin / Unpin (Workspace view) | `miabi pin <kind> <name>` / `miabi unpin <kind> <name>` |
| Miabi: Sign in | `miabi login` in a terminal |
| Miabi: Open console | the web console, in the current workspace |
| Miabi: Show current context | `miabi whoami` |

## Settings

| Setting | Default | Notes |
|---|---|---|
| `miabi.cliPath` | `miabi` | Path to the CLI. User settings only: a repository cannot change it. |
| `miabi.confirmApply` | `true` | Ask before applying. |
| `miabi.highlightContexts` | `[]` | Globs (context, workspace or server host) shown red in the status bar, e.g. `prod*`. |
| `miabi.statusBar.showContext` | `false` | Also show the context, as `workspace (context)`. |
| `miabi.checkReferences` | `true` | Warn about references to resources that exist nowhere. |
| `miabi.liveLens` | `true` | Show live state above each resource. |
| `miabi.manifestGlobs` | `**/*.miabi.yaml`, `**/*.miabi.yml` | Paths that get the schema before they declare an `apiVersion`. |

## Development

The schemas are generated in the Miabi repository and copied here. A test there fails when a committed
schema is stale, so a new field cannot ship without its completion.

```sh
npm run sync-schema      # runs `make schema` in ../miabi
npm test
npm run package          # compiles first, via vscode:prepublish
```

`npm run compile` builds the desktop extension into `out/` and the web extension into `dist/web/`.
The web entry, `src/web.ts`, must not import Node modules: the bundle step fails if it does. To try
it in a browser, run `npx @vscode/test-web --extensionDevelopmentPath=. <folder>`.

## License

[Apache-2.0](LICENSE)
