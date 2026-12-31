# Generic PCB Placement and Routing Rules

These rules apply to every PCB handled through the EasyEDA bridge. They are
circuit-agnostic and use geometry and functional roles rather than reference or
net-name literals.

## Placement gates

1. Place connectors at the board edge with the mating direction facing out.
   Verify the direction from footprint geometry or 3D data for each board edge;
   do not derive every edge orientation from one rotation value.
   For a top-entry socket with a side exit for its cable, declare an
   `edgeProximity` entry with `ref`, `edge` and `maxGapMil`. Measure the
   rotated footprint edge against that side while retaining the pad checks.
   Express compact rectangular outlines with `boardLimits.maxAreaMm2` and
   `boardLimits.minAspect` (long side divided by short side).
2. Prefer a single assembly side. Use the second side only when routing or
   thermal constraints cannot be met after a measured top-side placement pass.
3. Snap component origins to the declared placement grid. Repeated channels use
   identical relative coordinates, rotations, and spacing.
4. Measure clearance from the actual placed component/courtyard bounding boxes:
   - general components, unrelated cells, ICs, power parts, and connectors:
     at least 1.0 mm;
   - hand-solder access around ICs, power parts, and connectors: target 1.5 mm;
   - aligned resistor/capacitor arrays in the same functional cell, with the
     same orientation and unobstructed pad access: at least 0.5 mm.
5. The 0.5 mm passive-array exception is invalid if it blocks iron access,
   violates copper or solder-mask clearance, mixes unrelated cells, or places a
   taller part in the reflow shadow of its neighbor.
6. Keep every copper pad inside the board-edge clearance required by native DRC.
   Connector shells may meet the mechanical edge only when the footprint is
   intended for edge mounting.
7. Board outlines use the smallest measured envelope that passes placement,
   routing, edge-clearance, and mechanical-access gates. Rounded rectangular
   outlines default to a 1.0 mm corner radius unless the enclosure says otherwise.
8. Re-anchor all visible designators after the final component move. Designators
   must be readable, consistently oriented, inside the board, and free of pad,
   body, and other text overlaps.
9. Every placement policy declares a minimum measured component-area utilization,
   or records the mechanical constraint that prevents a density target. The judge
   computes exact union area from live footprint bounding boxes, so large empty
   regions cannot pass merely because the outer margins happen to be small.

## Executable placement workflow

For a layout revision that must retain existing parts, populate
`preservedPositions` by designator from the original board with numeric
`x`, `y` (mil), `rotation` (degrees) and `layer`. Omit only the parts explicitly
being replaced, removed or relocated. `PCB-PRESERVED-PLACEMENT` reports missing
parts and changed fields alongside the ordinary placement checks.

1. Synchronize the associated schematic through `node wf.mjs pcb-sync --pcb <uuid>`.
   The transaction backs up the PCB source, imports schematic changes, and blocks unless every
   fitted schematic component exists on the PCB with a nonempty footprint whose pads cover every
   symbol pin. Every connected symbol pin must also carry the same live PCB pad net. A footprint
   name or external library file alone is not acceptance evidence. Catalog operations run as
   bounded sequential bridge requests so a timed-out mutation cannot race its rollback.
2. Capture a fresh baseline with `node wf.mjs check --pcb <uuid>` and read the
   emitted external `pcb-context.json`. A missing outline is a red baseline,
   not a reason to discard component, pad, source or native DRC evidence.
   The snapshot must contain every component, its measured bounding box, every
   visible designator, exactly one supported board outline, and fresh native DRC.
3. Store circuit-specific module, cell, repeated-channel, connector-direction,
   and passive-array declarations in a policy file outside this public repository.
4. Compile a private functional-cell plan with `node wf.mjs pcb-compile <plan.json>`.
   It attaches actual measured footprint boxes on the declared grid, rotates pads
   rigidly, re-anchors measured horizontal designators and derives the rounded
   board envelope. Existing copper requires a routing-aware operation and is
   rejected by this placement compiler. `node wf.mjs watch <plan.json> --pcb`
   refreshes red and green candidates and their object-level queue without live
   writes; generated JSON artifacts must never retrigger the watcher.
   Once the complete candidate is green, run `node wf.mjs check --pcb <uuid>
   --plan <plan.json>`, inspect the context, then `node wf.mjs commit <plan.json>
   --pcb`. The time-limited receipt binds the document, complete source, measured
   snapshot, plan, rules and executing implementation. A successful transaction
   means one save/reopen/readback cycle with exact source objects, pad nets, footprint
   geometry and native DRC verified; failure restores and reloads the exact
   source. A pre-write optimistic-guard rejection must preserve concurrent user
   edits and must not roll them back.
   EasyEDA may renumber source-header `ticket` counters during import. Persistence
   ignores only those counters, transient document header fields and record order;
   primitive IDs, record types and every object payload field remain exact. Import
   rejection records the actual source and full object-level diff before rollback.
   Source import and save execute once in one bounded request. A disconnected
   reply permits only identity-bound navigation and exact saved-source recovery;
   it never permits another import or save. Recover a recorded candidate with
   `node wf.mjs readback <candidate.txt> --pcb <uuid> --plan <plan.json>`.
   This operation closes/reopens the exact PCB, checks persisted source and full
   measured geometry against the plan, and republishes the verified placement
   policy without writing or saving the document. Unknown source changes stop
   rollback and produce an object-level diff rather than overwriting user edits.
   `npm run pcb:qc -- <snapshot.json> <policy.json> <report.json>` also permits
   offline inspection of captured evidence. Every
   deterministic gate must pass before a canvas image is used for residual visual
   review. A placement-stage policy may waive only native `Connection Error`
   findings; all clearance, board-edge, netlist, and other findings remain blocking.
5. After deterministic convergence, run `node wf.mjs audit --pcb <uuid>
   --policy <policy.json>` for independent full-board and functional-cell canvas
   captures, including each cell's measured designators. Inspect every image and
   submit a source-bound review through `node wf.mjs review <review.json>
   --pcb <uuid> --policy <policy.json>`. A declarative `visualReview.status=pass`
   cannot accept a PCB. Placement acceptance remains separate from completed-board
   acceptance: the latter requires routed-stage gates and zero native findings.
   Changed source, policy, rules, implementation or image bytes invalidates review.
6. `node wf.mjs pcb-export --pcb <uuid>` exports native DSN without changing the
   document. It binds the source, captured geometry, document and project, checks
   source stability across export, and verifies the outline envelope, measured
   pad centers and exact pad-net membership. Flattened native images must cover
   every real pad; image count is not component coverage. Affected SDK pad origins
   are quantized to 0.1 mil; measured bbox centers may replace them only within
   that half-quantum, while DSN comparison retains its 0.02 mil precision limit.
   This verification proves interchange connectivity, not routing readiness,
   current-carrying capacity, complete mechanical outline fidelity or manufacture.
   Routing-rule and current evidence must be checked separately before native
   routing; DSN export alone never accepts a finished board.

The policy is declarative. The judge derives positions, rotations, layers,
bounding boxes, designator geometry, board margins, and DRC findings from the
live PCB. No circuit-specific reference or net name belongs in the engine.
Connector classification is explicit, including an empty list when none are
fitted. Each connector's outward mating vector must be accompanied by a checked
footprint identity, placed rotation and a mechanical basis from its footprint or
3D geometry. Changing the footprint or rotation invalidates that direction evidence.

The SDK's published API catalog is not proof that the installed editor supports
it. `node wf.mjs inspect` reports the actual editor version and routing/export
capabilities without navigating or changing reference windows. A missing native
routing method is a capability blocker, never an empty successful routing result.

## Routing gates

When testing the editor's own routing engine, isolate a disposable copy in
a private `RouteSandbox-*` folder. Open that copy with `wf open-folder` in
headless mode and capture its schematic and PCB with `wf folder-readback`.
Use a separate artifact directory per session and per class. Keep the full
placement policy, the absolute sandbox manifest path and native options in
the private plan. Run `wf check --pcb UUID --route-sandbox SESSION --plan PLAN`
and inspect the PCB context before `wf api PLAN --pcb UUID --route-sandbox SESSION`.
The job consumes its receipt, records a source backup and captures the resulting
source, geometry, native DRC and copper audit without saving. Use
`wf inspect --route-sandbox` to check the recorded job. A completed worker or
a reported routing percentage cannot establish a clean PCB. Discard failures
by closing the disposable session without saving. Keep source-bound evidence
separate from deliverable acceptance.

For an interrupted job, inspect the original session before closing it. If
`canReadResult` is true, capture the PCB with `wf folder-readback` and audit
its source and fresh DRC. Keep `observed-status.json` separate from the last
poll. Inspect `pair-failures.json` for endpoints logged as bare pin numbers.
When the editor reports “same part” with missing references, compare both
ends against the PCB pad IDs, positions and owning components before using
the result. A successful worker exit can coexist with failed pair routing.

For pair review, supply `reviewPairs` on the sandbox plan as a list of
`{name,p,n}` records. This evidence is independent of the editor's routing
options. In `copper-audit.json`, use `continuity` for per-leg open terminal
IDs, positions and counts. Only compare end-to-end lengths after ruling out
opens, stubs and overlapping tracks. The raw pair totals include all branches.
Missing DRC or incomplete pad evidence cannot establish continuity.

1. Placement serves routing: short current loops, short local support nets,
   direct connector escapes, and reserved routing corridors come before density.
2. Use 45-degree routing. Right-angle tracks, arbitrary zigzags, and avoidable
   neck-downs are blocked.
3. Route power paths for their actual current and thermal rise. Keep switching
   loops compact and keep sensitive signals away from switching nodes.
4. Use continuous ground pours on both copper layers where possible, with local
   stitching vias. Do not replace a ground plane with long point-to-point ground
   tracks.
5. Run native PCB DRC after placement, after each routing class, and after pours.
   Clearing the DRC result is never evidence; the check must be run and its
   detailed findings inspected.
6. Final DRC evidence must come from the intended deliverable PCB UUID while it
   remains associated with its source schematic/netlist. A scratch PCB or cloned
   routing sandbox may be used for experiments, but its DRC result cannot satisfy
   an acceptance gate; rerun the full check after applying the result to the
   deliverable PCB.
7. Audit both segment direction and junction turn angle. A path made only from
   horizontal and vertical segments still fails when those segments form a
   90-degree corner; chamfer every such corner before acceptance.

### Visual alignment
Declare shared rows and columns for the passive banks, support components,
and ICs before placement. Use repeated groups for identical channels. In an
alignment group, axis y fixes a row and axis x fixes a column. To check pitch,
list members in increasing order along the other axis and set pitchMil to the
required center spacing. Review the actual offsets and endpoint references.
Keep pin proximity and mechanical clearance when choosing these axes.

For compact passive banks, place like footprints side by side with terminals
accessible from the outside. Declare the bank axis, members and an upper bound
in maxGapMil. Check adjacent bounding boxes in spatial order after reload.
The same-cell 0.5 mm minimum still applies. Keep designators outside the bank.

PCB-SIGNAL-KEEPOUT checks each configured signal segment against the specified component body on selected layers, including half the trace width. Missing bodies, signal geometry or trace widths block delivery.

For signals with an assigned return layer, set `referenceCrossings` to a list
of rules with `layer`, `nets`, `referenceLayer` and `referenceNet`. Each named
signal must have tracks on the indicated routing layer. PCB-REFERENCE-CROSSINGS
checks projected trace widths against non-reference tracks, recording both IDs,
nets, layers and the closest point or crossing in mil. Check actual plane fill,
antipads, reference transitions and impedance separately before release.

PCB-WIDTH-CLASSES compares each scheduled net with its explicit widthsMm list in widthClasses. Nominal conversion tolerance defaults to 0.00001 mm. Assign widths after checking current, heat, fabrication and pin escape. Each unlisted width reports its segment and endpoints.

### Length across series components

For a point-to-point pair split by series components, declare one nonempty list of net names per lane in a length group's `paths` field. Use either `paths` or the existing `nets` field. Each net can appear only once within a group. PCB-LENGTH-GROUPS sums copper centerlines per lane, compares the spread with `maxSpreadMil`, and reports the contributing sections and track IDs. Missing sections block comparison. Retain section-specific direction and bend limits. Verify terminal continuity and branch topology separately. This sum excludes package and via delays.

### Clearance between differential pairs
Declare each main routing corridor in `pairClearances` with a layer, minY,
maxY, pairs of net names and minGapMil. PCB-PAIR-CLEARANCE checks the copper
edge separation of different pairs using bounded arc chords and reports the
nearest nets, primitive IDs, location and gap. Check pad escapes, vias and
reference discontinuities separately. Establish the spacing budget from the
stackup and crosstalk requirements. Passing a geometric rule alone cannot
demonstrate signal integrity.

### Fastener clearance
Declare mountingSeats in mil with a name, centre x/y, drill diameter and
reserve diameter for both faces. Check the full seating envelope against
board edges, other fasteners, measured markings, components, pads, outer via
diameters and all line and arc copper. The mountingHoles transaction creates
unplated round drills with no annular land and a circular pour exclusion on
each outer layer. Check the resulting native primitives, repour, run DRC and
reopen for exact verification. A screw head or washer larger than the reserved
diameter requires a new clearance check.

### Local copper on supply and return nets
Use continuous, net-bound rounded solids for short high-current connections
and pad-to-via banks where geometry permits. Verify both sides of protection
devices independently. Preserve small-signal escapes, controlled impedance
and the specified switching-node geometry. PCB-SOLID-COPPER checks every
requested patch and flags redundant line segments inside it. Verify rounded
edges, drill and mounting exclusions, direct connections and isolation from
other nets before editing. Rebuild pours and require detailed DRC and exact
reload evidence. Direct solid connections change heat flow during assembly.

### Physical stack confirmation

Layer count and differential pair changes use the editor API. Confirming a
reviewed native stack dialog additionally requires a trusted local Python 3
window helper. Set `EASYEDA_STACK_WINDOW_HELPER` to its absolute path outside the
repository. A plan cannot choose the executable. The helper must accept
`XID crop x y width height` and print the absolute path of a new PNG in the
supplied temporary directory. It must accept `XID click x y` for the reviewed
button. The transaction checks the online editor and the reviewed region hash
before the click and verifies the resulting physical stack. Without this helper
the dialog operation is unavailable. Offline stack verification remains available.

For a catalog rebuild during PCB synchronization, supply the verified
`libraryUuid` and `deviceUuid` for each part in the private footprint map.
A missing library binding blocks removal of stale components.
