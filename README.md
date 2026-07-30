# FlowForge

An AI-assisted environment for building workflow flowcharts. It is a real node
editor — drag, connect, arrange, export — with Claude wired in as a collaborator
that can draft a workflow from a description, edit the one on the canvas, and
review it for the branches you forgot.

No build step. No frontend framework. `npm install && npm start`.

![the editor](docs/screenshot.png)

## Quick start

```bash
npm install
cp .env.example .env      # add your ANTHROPIC_API_KEY (optional — see below)
npm start                 # → http://localhost:4173
```

The editor works without an API key: the assistant falls back to a local
heuristic planner that turns a list of steps into a wired-up graph. It is not
smart, but it means nothing in the app is dead when you are offline or unkeyed.
The dot next to **Run** tells you which one is active — green for Claude, amber
for the local planner.

## The assistant

Three modes, all going through `POST /api/assist` on the local server so your
API key never reaches the browser.

| Mode | What it does |
| --- | --- |
| **Draft** | Describe a process in prose; get a first-pass flowchart. |
| **Edit** | Change the workflow on the canvas — add a retry loop, split a step, handle a failure path. Steps that survive keep their ids, so your layout is preserved. |
| **Review** | Critique the current workflow. Returns findings you can click to jump to the steps they are about. |

Draft and Edit return a complete graph and apply it immediately — `Ctrl+Z`
undoes the whole thing if you don't like it.

Responses use [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
(`output_config.format`), so the model returns JSON that maps 1:1 onto the
editor's graph format rather than prose someone has to parse. Requests stream
and are collapsed with `finalMessage()` — adaptive thinking makes turns long
enough that a non-streaming call can hit an HTTP timeout.

### Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | — | Without it, the offline planner handles every request. |
| `ANTHROPIC_MODEL` | `claude-opus-5` | |
| `ANTHROPIC_EFFORT` | `medium` | `low`…`max`. Raise it for gnarlier processes; lower it for speed. |
| `PORT` | `4173` | |

Read from the process environment first, then `.env`.

If Claude's safety classifiers decline a request (a real possibility for
security- or bio-adjacent workflows) the server surfaces the refusal in the
panel rather than silently substituting a worse answer. Server-side fallbacks
are deliberately not enabled — for a diagramming tool, being told "that was
declined, edit it by hand" is more useful than a quietly different result.

## Editing

| Gesture | Action |
| --- | --- |
| Drag a node | Move it (moves the whole selection) |
| Drag a port | Draw a connection |
| Drag empty canvas | Marquee select |
| Space + drag, or middle-drag | Pan |
| Wheel / shift+wheel | Zoom at the cursor / pan horizontally |
| Double-click empty canvas | New task step |
| Double-click a node | Rename |

| Key | Action |
| --- | --- |
| `Ctrl/Cmd+Z` / `+Shift+Z` | Undo / redo |
| `Ctrl/Cmd+D` | Duplicate selection (keeps internal edges) |
| `Ctrl/Cmd+A` | Select all |
| `Delete` | Delete selection |
| `Arrows` (+`Shift`) | Nudge by one grid step (or four) |
| `L` / `F` | Auto-arrange / fit to screen |
| `Ctrl/Cmd+Enter` | Run the assistant (from the prompt box) |

Clicking a palette step while exactly one step is selected chains the new one
after it, which is the fast way to build a straight run.

### Step types

`start` · `task` · `decision` · `io` · `ai` · `subprocess` · `wait` · `end` —
each with its own shape, so the diagram reads correctly when exported to a doc.

### Checks

Every edit runs a set of structural checks locally: unreachable steps, dead
ends, decisions with fewer than two branches, unlabelled branches, missing
start or end. Findings appear in the **Checks** tab and as a dot on the
offending node. This is deterministic and instant; the assistant's **Review**
is the slower, opinion-based pass on top.

### Import / export

JSON (round-trips exactly), Mermaid `flowchart` (in and out), SVG, and PNG. The
SVG export inlines computed colours and drops the editor chrome, so it is
standalone.

Work autosaves to `localStorage` — reloading the tab keeps your diagram.

## How it is put together

```
index.html            app shell
public/styles.css     theming (dark/light), canvas + panel styling
src/
  graph.js            the data model, and normalize() — the trust boundary for
                      anything loaded from a file, localStorage or the model
  layout.js           layered auto-layout: break cycles → rank → order → place
  render.js           SVG renderer, reconciled by id
  interact.js         pointer + keyboard gestures
  store.js            state, selection, viewport, snapshot undo, autosave
  lint.js             structural checks
  mermaid.js          Mermaid import/export
  ai.js               assistant client
  sample.js           the example workflow
  main.js             wiring: toolbar, palette, inspector, panels, exports
server/
  server.js           static files + /api/assist + /api/status (node: builtins)
  claude.js           Anthropic SDK: schemas, system prompt, streaming, refusals
  heuristic.js        the offline planner and reviewer
test/                 node:test — model, layout, lint, mermaid, server, Claude
```

A few decisions worth knowing about:

- **The graph is plain JSON end to end.** The same object is what you edit, what
  autosaves, what exports, and (minus geometry) what the model sees and returns.
  There is no serialization layer to keep in sync.
- **Undo is snapshot based.** These graphs are tens of nodes; cloning per edit
  costs nothing measurable and removes a whole class of "the inverse operation
  was wrong" bugs.
- **`normalize()` is the only way graphs enter the app.** Unknown node types
  become tasks, dangling edges are dropped, duplicate ids collapse. A malformed
  file or a surprising model response degrades instead of crashing the canvas.
- **No dependencies in the browser.** The whole frontend is ES modules served
  as-is; the single runtime dependency is the Anthropic SDK on the server.

## Tests

```bash
npm test
```

26 tests covering the model, layout (including cyclic graphs), the linter,
Mermaid round-tripping, the offline planner, the server's routes and static-file
scoping, and the Claude integration — that last one runs against a stub speaking
the Messages API wire format, so the request shape and the refusal and
truncation branches are checked without spending tokens.
