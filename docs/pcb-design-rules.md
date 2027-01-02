# Generic PCB Placement and Routing Rules

These rules apply to every PCB handled through the EasyEDA bridge. They are
circuit-agnostic and use geometry and functional roles rather than reference or
net-name literals.

## Reference plane contacts

Check each target pad center against the same layer and region bounds used
on reload. Require physical overlap separately. A partial contact outside
those bounds must identify the pad, center and box before writing. When
extending a proven plane, compare the entire sorted set of through pads and
both native airwire trees. An airwire may change its endpoint on the same
verified plane. Preserve all native markers and require a strict decrease
in their count and exactly the requested reduction in open terminals.

## Local escape review

Use `reviewEscapeRings(snapshot, rules)` from `engine/pcb_escape_review.mjs`
on a complete placement capture. Supply positive values in mil for
`minWidth`, `padGap`, `viaGap`, `minViaDiameter` and `minDrill` from
the applicable layer, clearance matrix and drill rules. Check class overrides
before applying a common profile. Join result pad IDs to the native open pads.

The screen requires circular lands confirmed by both the shape and measured
extents. It compares the largest opening in a complete eight-neighbour ring
to the trace width plus both clearances. For a drill clear of the centre
SMD envelope it separately bounds the distance to the nearest foreign land.
Keep the measured margins, coordinates and neighbour identities for review.
An empty result gives no routing guarantee. A different stack alone leaves
surface openings unchanged. Keep experimental fabrication profiles separate
from acceptance and check any proposed process against the fabricator's limits.

Reject a collinear split inside a pad when the editor can discard one leg
on reload. Check the individual saved segments and endpoints even when the
native count decreases. Preserve the baseline, candidate and failed readback.

## Placement gates

1. Place connectors at the board edge with the mating direction facing out.
   Verify the direction from footprint geometry or 3D data for each board edge;
   do not derive every edge orientation from one rotation value.
   For a top-entry socket with a side exit for its cable, declare an
   `edgeProximity` entry with `ref`, `edge` and `maxGapMil`. Measure the
   rotated footprint edge against that side while retaining the pad checks.
   Express compact rectangular outlines with `boardLimits.maxAreaMm2` and
   `boardLimits.minAspect` (long side divided by short side).
   For a fixed enclosure, specify `boardLimits.widthMm` and `boardLimits.heightMm`
   in the board coordinate system. Each supplied dimension must match the
   measured outline to editor precision. A quarter turn swaps the axes.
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

For pair continuity, check both native formats. A single `No Connection`
terminal in `obj1` blocks the affected pair just as a `Connection Error`
in `objs` does. Deduplicate IDs across fields and retain unresolved opens
as unknown. A width or spacing finding that references a pad remains a
separate manufacturing issue. Keep it out of the open-terminal count.

For pair review, supply `reviewPairs` on the sandbox plan as a list of
`{name,p,n}` records. This evidence is independent of the editor's routing
options. In `copper-audit.json`, use `continuity` for per-leg open terminal
IDs, positions and counts. Only compare end-to-end lengths after ruling out
opens, stubs and overlapping tracks. The raw pair totals include all branches.
Reject a narrower trace entirely inside the round end cap of a wider
same-net trace on the same layer at a shared endpoint. Report both IDs
and the covered endpoints before the editor can silently omit the segment.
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
   detailed findings inspected. If the client reports a discrepancy, run
   `wf inspect --pcb-last-drc UUID` before starting a new check. Record the
   object IDs and position from the last result and verify the selected checks
   in the client. Report ordinary and custom results separately when the
   same-footprint clearance check is excluded. A cached result alone cannot
   establish fresh acceptance.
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

### Two-sided placement checks

Use the physical pad layer when checking opposite-side clearance. A multilayer
pad reserves its measured box and general assembly clearance on the opposite
side. Some single-layer lands carry an inactive drill default. Check silk
against bodies and labels on the printed side, plus any multilayer pads
protruding through from the other side. Keep unknown silk layers conservative.

During a partial placement, `preserveFixedLabels` keeps measured anchors only
for unchanged poses in `policy.preservedPositions`. Verify the unchanged
outline and all locked parts after reopening. Check the final board dimensions
independently of the placement batch.

`policy.noModels` lists references that must have no resolved 3D model.
`suppressModels` applies only to BOM-excluded instances with a matching
footprint and inherited model. Verify all three blank overrides, all unrelated
source fields, and the resolved model after reload.

### Compact double-sided reflow placement

Use a smaller measured body gap only under an explicit project assembly allowance.
Keep outline, opposite-face plated pads, solder clearance and native DRC active.
Keep every hidden designator bound to its component and correct silk layer.
List assembly-only references explicitly and supply both assembly views with the
back mirrored, pin-one marks and connector polarity. Recheck the saved board.
A first additive batch of solid power regions must bridge real terminals, pass
copper spacing, and strictly reduce the original set of disconnected pads on
native check and after reopening. This remains placement-stage work. Final routed
acceptance requires full connectivity, reference copper and zero native findings.

### Drill clearance at solder mask openings

For a mask-aware review set `viaLandGap.minimumMil` for bare lands and
`viaLandGap.mask.minimumMil` for the drill edge to opening gap. Populate
`viaLandGap.mask.expansionByPadMil` from the current footprint and rule data
for each physical SMD pad ID on both faces, including duplicate pin numbers.
The envelope expands the land bounding box on both axes. Use the maximum
outward expansion for a nonuniform opening. Missing expansions fail the check.
Only declared thermal lands containing the entire drill can skip the gap check.
Verify actual mask apertures against the exported drills, including registration
tolerance and the agreed via covering process, before manufacturing release.

### CAM 叠层证据

原生 Gerber 和贴片导出应在回执中附上按物理次序排列的铜层、介质层、材料原文和厚度。材料中的铜重与厚度冲突时，逐层指出层号、材料和源文件厚度值。缺层、重复层或顺序不明时不报告总厚度。导出成功仅证明文件取回，叠层冲突必须交板厂确认并解决后才能放行。不得根据 Gerber 图形推断成品铜厚。

### Joint placement and routing review

Plan terminal order before laying out a signal corridor. Align repeated cells by
their connected pads, rotate passives to remove crossovers, and check the actual
bend counts and lengths after routing. A passive with its reference confined to
the assembly drawing may move in the same routing transaction only with its pad
nets accounted for, its original face preserved and its pose unlocked. Verify
solder access, return paths and copper clearances again after the move.

Inspect new track junctions inside surface pads. A tee that leaves an entire
end segment inside the pad can lose the connecting span on native reload.
Resolve `pad-interior-tee` by ending the branches on separate points of the
same pad. Check the exact saved spans and run native connectivity again.

### Two-terminal shunt sensing

Review the force path and pickup geometry independently. For a direct external
sense pair specify `sensePairs` with source, receiver, surface layer and two
lanes (from/to pad numbers, net, maxLengthMm). Trace each receiver input back
to the inner edge of the corresponding shunt land. Keep the leads out of
the power fills and away from vias and voltage-monitor branches. Preserve the
load-bearing cross section. Check reference copper from the manufactured
layers and check transfer error, thermal drift and offset on hardware.
The geometric gate does not model solder or current density inside a land.

### Placement by current path

Use the [layout review procedure](pcb-layout-method.md) before fixing rows or
routing channels. For short, track-only nets confined to one outer face, use
`localRoutes` in addition to per-layer bend limits. Each entry declares one
unique `net`, its surface `layer` (1 or 2 in the editor) and a positive
`maxLengthMm`. The budget covers the sum of all track and arc lengths across
layers, including every branch. `PCB-LOCAL-ROUTES` reports foreign-layer spans,
vias and solid fills on the selected net. Recapture when via net evidence is
missing. Use separate pour, connectivity and CAM checks for actual copper.

### Terminal markings on both faces

Bind each pad legend to its component, pad number and expected net. Identify
each external power contact by function and polarity. Mark switched returns
distinctly from ground. Label the individual contacts of programming headers
and the first pad of hand-soldered flex cables. Check the face-on view from
which the operator solders. Do not use the editor's pad net overlay as
evidence of printed markings.

The padLegends transaction uses native single-stroke silkscreen polylines,
mirrored in board coordinates on the bottom. An explicit bareTerminals list
can identify unpopulated wire lands. Their pad openings still participate in
clearance checks. Set unit in mil per grid step and width in mil. Verify the
printed stroke width against the fabricator's process. On export compare the
added geometry against both silk files, actual mask openings, drills and the
baseline legend. Confirm that no silk is lost to automatic clipping.

### 已有板框和局部铜区的核验

机械尺寸固定时，放置计划使用 `board.preserveOutline: true` 和实测 `board.bbox`。仅当板框来源完整、路径逐项相同且边界一致时保留原图元和圆角。仍需检查安装件的坐标变化。

检查 `partialPowerIslands` 中列出的网络、铜区和未覆盖端点。局部实铜的间距合格时，原生检查仍可能把未接入完整网络的铜区列为未连接对象。先核对整网端点，保留原生检查、回滚与复读要求。

在独立副本试用原生极速布线时，指定 `optimization: 2`。层配置放在 `engineConfig.layers`，限定网络时把所有非目标焊盘网络列入 `engineConfig.skipNets`。外层 `RoutingNets` 用于比对范围。复核实际线宽、间距、对内差长和未接端点，禁止发布未通过检查的试布结果。

### 参考面局部接地与飞线核验

若保留了独立试布的候选走线，后续改线前用 `reviewRouteReservations` 将外层直线与候选线按层核对。线间距取相应规则矩阵的线对线项，焊盘间距另行核对。报告包含两条线的标识、网络、最小边缘间距和最近中心线点对的中点。相交时中点即交点。候选线不计入正式布线，不替代过孔、焊盘、原生 DRC 或导出层复核。

两端落在焊盘内的新直线若穿过中间同网表贴焊盘中心，编辑器可能自动拆段且重开后丢失整组线段。`pad-chain-interior-split` 逐个给出中间焊盘和坐标。将相邻线段分别终止在焊盘有效铜内，复核连通和制造层。若已发生丢线，先核对失败记录和新读回源。`restoreAppend` 仅能清除已核实的本批残留，`PCB-APPEND-RESIDUE` 逐项核对线段和过孔的编号、网络及位置。恢复后核对原始源、重铺缓存、未接端点和导出铜层。

布局阶段向已有完整内层参考面增加圆角实铜和过孔时，通过 `planePadIds` 明确列出新接入的表贴焊盘。逐岛检查实际接触的焊盘、铜区覆盖的过孔、孔到焊盘的间隔和铜间距。每个独立铜岛至少连接两个目标焊盘并具有自己的过孔。合并参考面前执行这些检查，避免远端过孔掩盖浮铜。

原生未连接清单可能同时包含飞线两端。局部接通后，地铜和过孔也可能成为飞线端点。用 `wf folder-readback SESSION UUID --pcb --ratlines-only` 在独立副本里按页核对原生飞线。合并已验证的平面端点之后，余下每个焊盘必须与平面共同形成一棵连通无环的树，逐项匹配未连接清单。若出现环、缺边、重复对象、异网端点或原生数量不符，停止交付。必须同时满足未接对象总数下降、指定焊盘全部接入以及无其他端点变化。后续追加信号时保持参考面和所有未排期端点不变。原生报告保留全部标记。最终布线验收仍要求未连接和其他原生检查项全部清零。

重铺后，编辑器可能把同一飞线锚点归给另一块相交的同网实铜。仅当同一工程和板的两次源数据分别通过平面树核验、原有焊盘和铜区一致、相关铜区同层且圆角半径和原点相同，并且涉及该锚点的飞线逐条匹配另一端、坐标和长度时，才在比较用副本中还原端点标识。保留两次原始报告。任一条件缺失时按新增未接端点处理。

独立副本若携带旧覆铜缓存，重建前可能报告新过孔与旧铜的间距错误。仅允许对已冻结的副本执行重建诊断，核对缓存填充 ID、层号、过孔 ID 和位置。重建后间距错误必须消失，编辑源必须保持不变。该诊断不保存工程。

对原生试布，`engineConfig.grid.pitch` 是请求的初始步长。核对 `wf inspect --route-sandbox SESSION` 记录的实际步长、节点规模和封闭球位。步长不符时，先按板框面积和节点预算复核网格。对原生日志中缺少位号的球位，只有球号和网络在冻结副本中共同指向唯一焊盘时才给出位号和位置。预检没有封闭球位也不能证明布通。必须再核验逐网连接、差分约束和制造检查。

增补已有参考面的独立地铜时，`planePadIds` 只列本批新接入的焊盘。必须先用原始铜区、过孔、焊盘、原生飞线及 DRC 重新证明既有平面连接，逐项匹配 `policy.planeTerminals`。不允许把原有焊盘重复计入增量。重新铺铜和保存重开后分别验证原有和新增焊盘的并集、飞线减少数、其他未接端点不变以及原生未连接总数下降。只在已证明的平面树中排除铜侧端点。

### Solder paste verification

Compare fitted surface lands to the exported paste and mask layers on each side.
Check custom openings before diagnosing negative paste overrides. For a project
library repair, bind the missing openings and verified trial rectangles to every
fitted reference, pad and net. The project land transaction accepts paste recovery
only for two suppressed rectangular surface lands without custom paste geometry.
Preserve pad IDs and silk. Reopen the board and verify the new native CAM export.

### Project footprint silk at through vias

Use a fresh project PCB capture and an independent folder trial. Compare
the real circular drill against the swept silk line, arc or filled region.
A bounding box alone can overstate contact. Include every instance of the
project footprint and check both faces. Report drill ID, net, center, owner,
stroke ID and signed distances before and after the proposed cut.

Before placing new through holes, use `reviewDrillSilk(vias, films)` from
`engine/pcb_drill_silk_review.mjs` to screen both faces of an unchanged
native silk export. Supply `top` and `bottom` with the original object
`count` and a complete `items` array. Each item has a source `id`, `points`,
`width`, maximum chord `error` and `kind` of `stroke` (round aperture)
or `region` (closed simple filled contour, zero width). Use board mil
coordinates, flatten arcs with a known error bound and reject unsupported
polarities and holes in regions before calling. The reported gap is a
conservative lower bound. Check every nonpositive gap. The offline screen
does not replace a new native export after changing copper or artwork.

For a proven intersection, `trimSilkSource` accepts a single interior cut
per straight top silk stroke with two retained ends. It keeps the original
ID and uses a second primitive only for a split open path. Preserve pin-one
marks and all lands. In a project land transaction bind the native trial
with `snapshotFile`, `trialFile`, `drillProof` and `trimSilk` on one item.
The trial must preserve every placed pad, designator, copper item, airwire
and native marker. The project library writer uses a fresh schematic
receipt and verifies all users from the complete netlist.

Editors can serialize a square corner as radius zero, a single contour as
a nested path, and five-place paste coordinates at four decimal places.
Verify the projection before writing and compare actual CAM after reopening.
Require the exact intended silk split, unchanged mask, paste, copper and
drills, unchanged pad mapping and no new intersection. A small positive
silk gap still needs a printing tolerance review.

### 参考面实铜回滚复核

重铺后，原生未连接数可能因新增铜区或过孔端点而上升。即使飞线减少也要拒绝该批，并列出新增标记的编号、类型和位置。检查回滚后的完整源码差异，保留原始板图快照和失败批次。仅对全量匹配的新增实铜和过孔，使用 `restoreSolids` 计划经离线编译、重新预检和 `wf commit --pcb` 恢复原状。必须重放原候选，校验原始快照、计划、对象编号、位置、尺寸和完整差异，禁止删除锁定项或接受其他改动。

保存后原生记录可先列过孔再列铜区。应按网络和坐标唯一匹配过孔并复核孔径。重铺会生成新的 POURED 子路径编号。复核时保留父记录编号、子路径次序、形状、填充模式和原有坐标精度要求，禁止对用户绘制的铜区或过孔应用此例外。重新打开后复核原生检查和飞线。

新增同层同宽直线连接两个表贴焊盘时，避免在两焊盘之间拆成共线的两段再从分界点引出第三支路。原生重开时两段可能同时消失，即使分界点在焊盘外。离线检查 `split-pad-bridge` 报告两端焊盘、分支坐标及三段走线。保留连续直线并把支路接到焊盘另一处，再检查实际铜间距和重开后的完整源。

### 顶层局部工艺约束

仅在制造工艺已确认时使用局部规则。识别非导电约束区时，必须从 PCB 源核对板内互不接触的顶层矩形、唯一的区域选择器、线宽与安全间距规则及其默认值。当前支持的组合将顶层最小线宽从 5 mil 调为 4 mil，线到圆形贴片焊盘的间距从 5.9843 mil 调为原线间距 4.0158 mil。线段连同圆头及对应焊盘必须完全位于同一区域。其他层、跨边界对象、过孔和实铜仍按原规则检查。额外网络选择器、矩阵其他项变化或区域交叠均阻止采用该配置。

完整网络追加可以保留经核验的既有约束区，新增走线仍须满足该事务的独立线宽门槛。复核保存后的源、原生检查与实际制造层。逐段检查细线铜距和相邻参考平面覆盖，特别检查异网过孔的避空区。仅靠网络接通和线间距无法证明回流连续或满足阻抗。

### 向已核准的参考面铜区延伸

使用 `extendPlane: true` 和空的 `stitches` 前，先由当前原生飞线、未连接对象、板内参考面和全部原有铜区证明接地端点。可保留已逐项核验的非导电约束区。每块新增圆角实铜必须在相同网络、相同层上直接或间接连到经过验证的旧铜区。每处连接的重合部分应能容纳直径 6 mil 的圆。检查时将两个圆角矩形各内缩 3 mil，再检查是否相交。角点包围框相交不足以证明连通。

将旧铜、原过孔和新增铜一起复核，要求每个独立铜区有实际过孔连接，焊盘中心落在真实圆角轮廓内。复读后逐项验证原有端点和本次新增端点，仍要求原生未连接对象减少、飞线数量精确减少。重叠区域的制造层复核应合并实际铜面并与阻焊开窗相交，核对有无局部露铜差异和供电出线冲突。

### 已布线板上的独立电源实铜

`solidCopper` 的 `completeRail` 仅接收单条此前全部端点开路、无既有导体的网。先绑定原参考面、真实飞线、已接端点和全部原实铜。规划区域必须覆盖每个目标焊盘中心，同层连接至少共享直径 6 mil 的圆盘，每个换层孔至少在两个不同层上获得完整环形铜。不得借器件焊盘搭桥。需要局部避让时，`reliefs` 的每一项都须绑定一个未锁定的外层参考铜块和对应替换块的唯一索引，替换块应互连且完全落在原圆角轮廓内。

离线分别检查整网和所有参考铜岛。原生重铺后及保存重开后均须证明原参考面各端点和飞线数不变，恰好消除所列目标端点，且无新错误。另查实际制造层的隔离、钻孔、阻焊和钢网。电流能力、压降和回流仍需单独评审。

增量接地需要增加通孔时，`extendPlane` 允许新孔在两侧新铜都完整包住外环的情况下作为接地点。无孔区域仍须与已验证的地铜或上述接地点保持足够的重合宽度。按全部旧孔、新孔和铜岛重新检查焊盘中心、孔边、间距与实际接地端点。

跨层实铜接通前先创建通孔，铺铜后触发飞线重算，并读取原生检查和完整飞线。若重铺独占一个撤销记录，第一次撤销后必须逐项比对重铺前的全部源数据。只有当前内容与同一事务已记录的重铺前状态完全一致且不同于原始状态，才可撤销对应的电源实铜操作。再次读回必须与原始状态一致。单独恢复已失败的事务还须将现场与保存的失败源逐项核对。
