# Eightfold Atlas — Canonical Product Concept V2 (Antigravity Edition)

Active product requirements. Supersedes earlier Product Concept and product instructions.

Eightfold Atlas is a progressively generated fantasy world editor and active tabletop campaign surface.

> **Prepare what matters. Generate what you did not prepare. Change anything. Then play in the same world.**

---

## 1. Vision and Product Laws

Eightfold lets a Game Master begin with continents, countries, and settlement markers, then descend into streets and towns, and finally into buildings, rooms, people, and ordinary possessions as play requires. If the party enters an unprepared house, follows an unnamed person, or leaves the intended road, the world can continue beyond what the GM prepared.

The GM supplies the important ideas. Eightfold generates useful structure around them, preserves what becomes established, and leaves everything else unresolved. Preparation and play use the same persistent world.

The product follows these laws:
- **Generate only what matters.** Unresolved content stores possibility and constraints rather than hidden, fully generated answers.
- **Established facts remain consistent.** Deeper realization adds detail without replacing identities or contradicting what the campaign already knows.
- **User intent outranks generation.** Authored facts and deliberate edits receive protection from regeneration.
- **Persistence is legible.** The GM can distinguish a disposable preview from content saved into the world.
- **The hierarchy supplies context, not mandatory ownership.** Geography, politics, routes, actors, and relationships can cross spatial levels.
- **The world may become deeper without the interface becoming proportionally more complicated.** Controls remain contextual, compact, and consistent.
- **Prefer lightweight continuity to simulation.** Preserve what must remain true when something comes onscreen; do not simulate an unseen world for its own sake.

A world containing sixty settlement markers, one realized town, six saved interiors, and twelve persistent NPCs is complete enough to play. The other places and people need no equivalent detail.

---

## 2. Applications, Portability, and Player Presentation

Eightfold has two separate experiences or applications built around one canonical world model:

| Application | Purpose |
| :--- | :--- |
| **Editor / GM workspace** | Create, generate, refine, and author the world with clean modern editing controls. |
| **Campaign View** | The GM's session surface: navigate, move map tacks, consult information, roll dice, and resolve unexpected content during play. |

Campaign View includes a **Presentation Mode** for GM-controlled local display or screen sharing. It hides GM-only information, respects revealed knowledge and hidden spaces, and simplifies the interface for players. Campaign View itself is not a player client.

In 1.0, player secrecy is presentation privacy, not a security boundary around the world file. The canonical world contains secrets. Normal use must require no installation, server, network connection, or AI service. Self-contained browser-accessible releases are preferred where practical, supported by shared domain and rendering systems so the two experiences never diverge into separate world models.

---

## 3. Realization, Persistence, and Regeneration

Persistent entities use a small conceptual realization model: **stub → realized → detailed**. A stub establishes an anchor, identity, or limited facts; realization makes it usable at its relevant scale; further detail appears when needed. These levels describe completeness, not authorship, player knowledge, or protection.

Content has a separate persistence and provenance distinction:

| State | Meaning |
| :--- | :--- |
| **Candidate** | A disposable preview. Trying another result or canceling does not change established world state. |
| **Established** | Confirmed content that belongs to the saved world, including accepted generated content. |
| **Protected / authored** | Deliberate facts or edits that regeneration must preserve unless the GM explicitly chooses to replace them. |

The shared generation interaction is **Generate → Preview → Try Another / Refine → Save & Keep**. Save & Keep clearly establishes the affected result. Established entities retain stable identities through save/load, restart, deeper realization, editing, and movement between Editor and Campaign views.

Both experiences import and export **one canonical bidirectional world format**. Editor → Campaign → Editor and the reverse must preserve identities, authored content, realization, spatial relationships, world truth versus player knowledge, the selected daypart, and persistent overrides.

---

## 4. Spatial Context and Navigation Between Scales

The progressive spatial hierarchy is:

**World → Landmass / Region → Settlement → Site / Place → Interior / Room**

Countries and territories overlay geography rather than forming a compulsory parent between a landmass and a settlement. Several countries can occupy one landmass, and one country can span separated land. Routes connect places across the hierarchy. A wilderness site can exist without a settlement.

Major scales use separate local coordinates linked by explicit parent-child transforms: **separate coordinates, shared transforms**. World, settlement, and building/interior spaces retain meaningful position, rotation, scale, and bounds.

---

## 5. Interaction, Editing, and Validation

The map occupies nearly the whole workspace. The **left sidebar** contains a collapsible world directory, search, world settings, and broad controls. The **right sidebar** is a fixed contextual inspector for the selected object. A compact **floating toolbar near the bottom** exposes the relevant editing tools; individual tools may open a small menu when clarification is needed.

World generation opens through a **single clear pop-up generation menu** triggered from the workspace, avoiding wizard chains and repeated trips between menus. Smart defaults produce a usable first result, and a primary **Reroll World / New Seed** control sits directly in the top-level generation controls so the GM can rapidly cycle worlds without opening advanced settings; advanced generation settings and raw seed text overrides start collapsed, and less common adjustments remain discoverable through an overflow menu.

### Plain-Language Interface and Progressive Disclosure
User-facing interface text, status markers, creation parameters, and panel details must use clear terminology suited to a Game Master rather than a developer or cartographer.

Core world terrain brushes cover:
- **Land / Sea**: Raise new land or carve waterways and islands.
- **Elevation**: Sculpt colossal custom world-mountains or carve valleys on top of generated terrain.
- **Biome**: Paint specific terrain biomes directly onto the map.
- **Blend**: Soften elevation and biome transitions between edited and generated regions.

Validation distinguishes three outcomes:
- **VALID**: Structurally usable and consistent with ordinary generation rules.
- **IMPLAUSIBLE-BUT-ALLOWED**: Explain the issue with a small non-blocking warning. The GM may intentionally keep it. Offer repair when a safe known repair exists, and undo/revert where available.
- **STRUCTURALLY INVALID**: Explain the broken references, malformed geometry, or unusable state. Require repair before applying the affected result to canonical state.

---

## 6. World Geography and Political Context

World creation accepts broad choices in the generation menu—such as continent count, silhouette style, land-to-ocean balance, coastline indentation, bay depth, mountain range prominence, climate, temperature, moisture/rainfall, river abundance, inland lakes, and disallowed biomes—producing a convincing starting point without requiring cartographic expertise.

### World Generation Layout, Climate & Live Preview Rules
World creation separates landmass arrangement into three clear modes alongside a continent/major-landmass count from **1 to 12** (locked/hidden at `1` when **Single Landmass** is selected):
- **Single Landmass:** One primary continent/supercontinent surrounded by open ocean (plus minor coastal islands).
- **Separate Landmasses:** Distinct, ocean-separated continents/islands matching the requested count (1–12); when political territories are enabled, each territory generates on its own distinct landmass rather than splitting one continent.
- **Mixed Landmasses:** Varied landmass sizes matching the requested count (1–12), combining larger multi-kingdom continents with smaller single-realm or unclaimed islands.

Climate generation supports both **Mixed** (organic regional climate variation) and **Latitude** (cooler toward the north and south poles, warmer toward the equatorial middle), alongside specific regional climate presets. Latitude climate modulates base temperature gradually with organic noise and elevation falloff so biomes form natural, irregular transitions rather than rigid horizontal stripes.

The world creation pop-up includes a **live real-time preview** of the generated map that updates immediately as layout, landmass count, climate, Land vs. Ocean sliders, or primary **Reroll World / New Seed** controls change, allowing the GM to dial in proportions before clicking Save & Keep.

Landmasses must sit cleanly within soft, organically warped open ocean margins rather than hard rectangular bounding boxes so continents taper naturally into open ocean, archipelagos, and peninsulas—never clipping awkwardly off the edges of the frame or forming boxy squared-off corners. Multi-landmass modes separate continents with genuine, varied open ocean expanses and irregular seas rather than thin uniform slits.

Land/water and elevation/topography editing are core 1.0 capabilities. Geography is authoritative world data, not a painted image. Coastlines, rivers, lakes, borders, roads, and editable regions retain explicit geometry and relationships where appropriate. Elevation and water provide physical authority; climate and biomes normally derive from structured climate inputs and terrain. Explicit biome or climate overrides (including disallowed-biome remappings) are stored distinctly from derived results and remain protected.

The world supports believable gulfs, inland seas, bays, peninsulas, straits, islands, wetlands, continuous folded mountain systems, valleys, rivers, and lakes. Generator mountains form realistic interior chains and divides rather than covering lowlands or encroaching on sandy beaches, leaving colossal standalone world-mountains to the Elevation brush. Rivers have meaningful paths, sources, outlets, and connections, influence settlement placement, and support crossings.

### Opt-In Political Generation, Settlement Anchors & Border Editing
- **Opt-In Kingdoms & Territories:** Political territory generation is **opt-in** in the world creation menu (allowing pure geographic worlds by default, or enabling political kingdoms via a clear toggle; pure geographic worlds can also generate territories later via world/region tools).
- **Guaranteed Capital & Settlements per Territory:** Every generated territory must include at least one **capital/seat settlement marker** plus plausible secondary settlements inside its borders on valid habitable land—never generating an empty realm.
- **Manual Territory Tools:** The Editor includes dedicated **Territory Tools** to **draw** new territories, **reshape/paint** boundaries, and **erase** territory coverage without destroying underlying terrain or settlements (plus deleting a territory from the inspector). Manually drawn or reshaped territories are marked **Protected / authored**.
- Political territories supply affiliation and generation context without government simulation. Their model accommodates shared landmasses, separated holdings, neutral or disputed areas, and water territory where useful.
- Borders can follow rivers, coasts, mountain features, or open terrain. Geographic attachments are explicit. If an attached feature changes, show the dependent consequence or flag it for review. Do not silently detach a boundary or drag an authored border unless the GM intentionally configured it to follow.

---

## 7. Settlements, Roads, and Travel

Lightweight settlement markers exist before detailed town maps. They establish location and relevant context; regional roads can connect them before either settlement is realized.

Settlement realization creates an urban framework: streets, districts, public spaces, parcels or building footprints, and lightweight building-use hints. Road classes (`Regional highway`, `Arterial`, `Collector`, `Local`) describe function in generation and persistent data. Bridges, ferries, and passes are meaningful route elements. Campaign travel is a navigation convenience along connected routes without advancing any elapsed time or calendar.

---

## 8. Buildings, Interiors, and Dungeons

Buildings, castles, ruins, caves, and underground complexes share spatial foundations. In-place interior reveal is required in 1.0 alongside a focused interior view using a 5-foot square grid, basic multi-level floor tabs with aligned stair/ladder/shaft connections, and fog/hidden rooms in Campaign and Presentation Mode.

---

## 9. Containers, Contents, and Ordinary Loot

Searchable containers store potential rather than hidden pre-rolled inventories; opening resolves actual contents via compact **Save & Keep** confirmation and persists on later visits.

---

## 10. People, Households, and Continuity

Population progresses from **approximate population → ambient occupants → persistent NPC stubs → resolved NPC details**. Established relationships are facts; latent relationships are possibilities. World truth and player knowledge remain separate.

---

## 11. Campaign State, Occupancy, and Session Tools

Campaign View supports navigation, PC/NPC map tacks, nearby places, notes, basic character information, on-demand generation, progressive realization, daypart-only occupancy (`Morning → Day → Evening → Night → Morning`), persistent overrides, editable ordinary/custom stat blocks, and dice actions.

---

## 12. Lore, Structured Context, and Optional AI

Lightweight lore organizes notes, facts, secrets, entity links, supported tags, and structured attributes. Only explicitly supported structured data influences generation. Optional external AI patches use the same preview, validation, and protection rules.

---

## 13. Map Style and Progressive Visual Detail

Eightfold presents semi-realistic fantasy geography with a readable cartographic aesthetic and subtle gridded/pixel character that supports multi-scale zooming. Coastlines retain complex, organic geographic structure with bays, peninsulas, straits, and island chains; internal biome, forest, and highland regions read clearly without feeling like featureless blobs or repetitive noise. Mountains are terrain masses and folded chains with readable valleys, not primarily mountain-symbol stamps.

Elevation uses shading bands and shadows that modify the underlying biome color. Default contour lines are excluded. Mountain-to-foothill transition strength is adjustable. Rivers are prominent, smoothly pathed, and geographically believable. Lakes and oceans share a water language. Shore and wetland effects primarily shade adjacent land so coastal placement remains clear.

GM editing uses dark-mode studio controls and clean cartographic lines. Campaign adds a restrained fantasy treatment: paper texture, vignette, light shadows, longitude/latitude markings, and ink-like roads that can be reduced or disabled.

### Rich Territory Colors & Dual Landmass / Territory Label Hierarchy
- Terrain stays primary. Territories use a **distinct, high-contrast cartographic palette** (crimson, cobalt, emerald, plum, ochre, teal, etc.) with crisp border contrast and subtle translucent fills so realms read clearly without hiding underlying geography. Unselected boundaries stay legible; selected realms gain stronger outline, fill, and non-color selection cues. River-following borders remain distinguishable from the river.
- **Landmass/continent names persist even when political territories exist.** Geographic landmass labels and political kingdom labels use **distinct typographic hierarchy** (for example, wide-tracked geographic serif for continents/islands vs. distinct political realm typography) and **smart collision-avoiding placement** so both remain readable without overlapping or suppressing continent names.

Visual detail follows scale:
- **World:** Terrain and biomes, continent/landmass names, country names, nameless settlement dots.
- **Region:** Settlement names, important site icons, routes, and relevant political detail.
- **Local approach / Settlement / Building:** Progressive scale handoff.

An unrealized settlement uses a black dot with a white outline; a realized settlement uses a white dot with a black outline. Site icons share this inversion.

### Crisp World-Zoom Terrain Pixels & Localized Biome Blending
World terrain is anchored to a deterministic hierarchical pixel grid rather than static screen-space overlays or blurred full-map image upscaling:
- **At full world zoom, base terrain pixels, coastlines, mountain ridges, and snow caps render crisply without full-map bilinear blur.**
- As the GM zooms in, visible world cells deterministically subdivide into finer sub-pixels (`1x`, `2x`, `4x`, `8x`) derived from underlying elevation, moisture, biome, and edited/protected masks. Zooming in applies **subtle, localized biome blending strictly along adjacent biome transitions** while keeping coastlines, rivers, and subdivided pixel edges sharp.
- Zooming increases geometric and pixel-grid clarity seamlessly in world coordinates—never shifting, swimming, or re-orienting visual details when panning, and never silently creating unrequested settlement or interior entities.

---

## 14. Accessibility and Visual Hierarchy

No gameplay or editing state relies on hue alone. Value contrast, outlines, icons, patterns, and labels make terrain, categories, realization, selection, and warnings interpretable with color-vision differences. TV readability is the practical benchmark, especially in Presentation Mode.

---

## 15. 1.0 Scope, Development in Antigravity, and Success Criteria

The Generation Spine: **world → editing → politics/routes and settlement anchors → settlement → building → interior → furnishing/contents → dungeon → Campaign presentation and round-trip exchange**.
