---
status: todo
priority: high
owner:
created: 2026-08-06
updated: 2026-08-06
---

# Graph view: 3D mode

## Description

Task 0043 chose `r3f-forcegraph` on React Three Fiber and said "2D first, 3D as
a follow-up". Task 0044 built the 2D view. This is that follow-up.

`GraphScene.tsx`'s own header comment states the optimistic version:

> 2D is a *setting*, not a rewrite: `numDimensions={2}` plus the orthographic
> camera here. A 3D mode is those two lines and orbit controls.

That is true of the **layout**, and it is the reason this is worth doing. It is
not true of everything built on top of it, and the gap is where the work is —
read the list below before estimating.

### What genuinely is two lines

- `numDimensions={2}` → `3` (`GraphScene.tsx:445`).
- The `<Canvas orthographic camera={{...}}>` → a perspective camera
  (`GraphScene.tsx:483-489`).

### What is not

Everything hand-written against the orthographic camera, which was a deliberate
choice (we own the camera, per 0043) and now has to work in both modes:

- **Pan/zoom/drag.** `camera.zoom` is orthographic-specific and appears
  throughout — wheel zoom (`:315`), pan (`:374`), and node drag, which converts
  pointer delta to world units by dividing by `camera.zoom` (`:371-372`). A
  perspective camera has no `zoom` in that sense; distance replaces it, and the
  pixel→world ratio becomes depth-dependent.
- **Drag pinning.** Pins are `fx`/`fy` (`:192-199`, `:359-360`). 3D needs `fz`,
  and dragging a node in a 2D projection of a 3D scene is genuinely ambiguous —
  decide what plane a drag moves in and say why.
- **`fitToGraph`** (`:259-272`) computes zoom from a 2D bounding box against
  viewport width/height. In 3D it becomes a camera *distance* from a bounding
  sphere.
- **Raycasting/hit-testing.** Own raycast on pointerdown with `DRAG_SLOP`
  (`:15`); occlusion behaves differently once nodes sit behind each other.
- **Labels.** `LABEL_LIMIT = 250` assumes labels sit flat. In 3D they need to
  face the camera, and depth-sorting/legibility gets worse the denser it is.
- **Settling.** `frameloop={settled ? "demand" : "always"}` and the
  `reducedMotion` warmup/cooldown path (`:460-462`) must keep working — a 3D
  view that never stops rendering burns GPU exactly as 0044 refused to.

## Acceptance Criteria

- [ ] 3D is a **mode of the existing view**, not a second component. If
      `GraphScene.tsx` ends up forked into 2D and 3D copies, that is the wrong
      answer — the shared interaction logic is what would rot.
- [ ] The user can switch between 2D and 3D, and the choice persists across a
      reload. Switching must not lose the current selection.
- [ ] **2D remains the default.** It is the better view for reading a process,
      and 0044 built it as the thing a human checks facts against. 3D is for
      seeing cross-process structure — shared `Role`/`System`/`DataObject`
      nodes pulling separate processes together, which is the reach CLAUDE.md
      says the graph exists to expose.
- [ ] Every behaviour 0044 established still holds in **both** modes: neighbour
      highlighting, click-to-evidence, pan/zoom surviving UI toggles, drag as a
      layout constraint rather than a position override, `prefers-reduced-motion`
      honoured, per-`NodeType` styling, no off-host requests, and the layout
      settling so animation stops. 0044's table is the specification; do not
      re-derive it.
- [ ] Drag-in-3D has a stated, tested rule for which plane a node moves in.
      Whatever is chosen, the pin must remain a layout *constraint* — the defect
      the old 2D test caught is easier to reintroduce here, not harder.
- [ ] `r3f-forcegraph` stays the only thing generating meshes. Reaching for
      `react-force-graph` because it ships 3D controls undoes task 0043's whole
      decision — orbit controls are ours to write or to take from
      `@react-three/drei`, which is already in the R3F stack.
- [ ] Playwright coverage in `frontend/tests/graph.spec.ts` for the mode toggle
      and for at least the settling and selection behaviours in 3D. Assert
      settling and stability, never pixel-identical coordinates — 0044 dropped
      deterministic-layout assertions as meaningless on a GPU renderer and that
      reasoning applies double here.
- [ ] `bun run lint`, `bun run build`, and `bun run test` pass with the stack up.

## Notes

Judge this on whether it makes the graph *more readable*, not on whether it
looks impressive. 0044 set that bar deliberately ("a human can check a fact
against its evidence quickly") and a 3D view is the easiest place in this
project to lose it. If the honest outcome is that 3D is worse for reading a
single process and better only for cross-process structure, that is a fine
result — record it and scope 3D to that use.

The current live graph is 48 nodes / 108 edges, which is small enough that 3D
buys little. Test against something denser before concluding it works;
`LABEL_LIMIT = 250` hints at the size where the 2D view already gives up.

Related: task 0031 (UI process filter + landscape view) is the other half of
seeing cross-process structure, and the two will interact — a process filter is
arguably the *cheaper* way to get the same insight. Worth a look at 0031 before
assuming 3D is the answer to that question.
