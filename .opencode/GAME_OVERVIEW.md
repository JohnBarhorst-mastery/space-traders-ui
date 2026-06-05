# SpaceTraders Game Overview

> Reference for AI agents. Covers game systems, mechanics, and flow diagrams for every
> major loop. API details (endpoints, caching, retry) are in `ARCHITECTURE.md`.

---

## What Is SpaceTraders

SpaceTraders is a multiplayer space-trading game played entirely via REST API. There is no
client — agents are just programs (or UIs like this one) that issue HTTP requests to move
ships, trade goods, mine asteroids, and fulfill contracts.

**Key facts:**
- The universe **resets periodically** (roughly weekly). `GET /` returns `resetDate` and
  `serverResets.next`. All agents, ships, credits, and progress wipe on reset. Waypoint
  data (positions, types, traits) is stable within a cycle — hence the 7-day SQLite TTL.
- An agent's `symbol` (3–14 chars, uppercase) prefixes every ship it owns: `BADGER-1`, `BADGER-2A`, etc.
- Credits **can go negative** (e.g. crew wages, loan payments).
- Leaderboards track `mostCredits` and `mostSubmittedCharts`.

---

## Starting State

Registering a new agent (`POST /register`) gives you:

| Item | Details |
|---|---|
| **Credits** | 175,000 |
| **Ships** | 1× Command Frigate (your main ship) + 1× Probe |
| **Contract** | One offered contract from your starting faction |
| **Token** | JWT bearer token — never expires unless you reset |
| **HQ** | Waypoint in your faction's home system |

**Faction choice** determines starting location. The API recommends **COSMIC** as the
starter faction — it has the most connections to the rest of the universe via jump gates.
Faction `isRecruiting` must be `true` to register with it.

---

## Ship Nav Status Machine

Every action in the game is gated by a ship's `nav.status`. This is the single most
important mechanic to understand.

```
                         ┌─────────────────────────────────────────────────┐
                         │                                                 │
              POST orbit │                                     arrives at  │
                         ▼                                     nav.route   │
                    ┌─────────┐    POST navigate (same system) .arrival    │
                    │         │──────────────────────────────────────────► │
                    │IN_ORBIT │    POST warp     (other system, warp drive) │
                    │         │──────────────────────────────────────────► │
                    │         │    POST jump     (jump gate, instant*)     │ ◄── *jump is
                    └────┬────┘                                            │     instant;
                         │                               ┌────────────┐   │     no transit
                POST dock │                               │            │   │
                         │                               │ IN_TRANSIT │◄──┘
                         ▼                               │            │
                    ┌─────────┐                          └────────────┘
                    │         │
                    │ DOCKED  │
                    │         │
                    └─────────┘
```

### What each status enables

| Status | Enabled Actions | Blocked Actions |
|---|---|---|
| `DOCKED` | Buy/sell cargo, refuel, repair, scrap, install/remove mounts & modules, deliver contract cargo, negotiate contract, pay crew wages | Navigate, warp, extract, survey, scan |
| `IN_ORBIT` | Navigate, warp, jump, extract, siphon, survey, scan systems/waypoints/ships, chart | Buy/sell, refuel, repair, mount installation |
| `IN_TRANSIT` | Nothing (read-only) | Everything |

**`orbit` and `dock` are idempotent** — safe to call when already in that state.
`IN_TRANSIT` cannot be manually exited; you wait for `nav.route.arrival`.

---

## Travel Methods

Three ways to move ships. Method determines range, cost, and speed.

### Comparison

| Method | Range | Fuel Cost | Speed | Special Requirement |
|---|---|---|---|---|
| **Navigate** | Same system | Distance-based | ETA via engine speed + flight mode | None |
| **Warp** | Any system | Distance-based | ETA via engine speed + flight mode | `MODULE_WARP_DRIVE` installed |
| **Jump** | Connected jump gates only | None (fuel) | **Instant** | Antimatter purchased automatically |

---

### Navigate (intra-system)

```
ship IN_ORBIT
      │
POST /my/ships/{s}/navigate  { waypointSymbol }
      │
      ├─ destination must be within same system
      ├─ fuel consumed (distance × flight mode multiplier)
      ├─ ShipConditionEvent[] may be returned (nav wear)
      │
      ▼
status → IN_TRANSIT
nav.route.arrival = calculated ETA
      │
      │  (wait for real time to pass)
      │
      ▼
status → IN_ORBIT at destination
```

**Flight modes** (set via `PATCH /my/ships/{s}/nav`, takes effect immediately):

| Mode | Speed Multiplier | Fuel Multiplier | Notes |
|---|---|---|---|
| `DRIFT` | 0.1× | ~0× | Can travel on empty tank; extremely slow |
| `STEALTH` | 0.5× | 1× | Reduced sensor visibility |
| `CRUISE` | 1× | 1× | Default balanced mode |
| `BURN` | 2× | 2× | Fastest; double fuel burn |

Travel time formula: `round(round(max(1, distance)) × (modeMultiplier / engineSpeed) + 15)` seconds.
Fuel cost: DRIFT=1, BURN=max(2, 2×distance), CRUISE/STEALTH=max(1, distance).
Engine `speed` stat directly reduces travel time — higher is faster.

---

### Warp (inter-system)

Same flow as Navigate but crosses system boundaries. Requires `MODULE_WARP_DRIVE` installed
in a module slot. Same fuel and time mechanics apply. Status goes `IN_TRANSIT` for the full
journey duration.

---

### Jump (instant, jump gate network)

```
ship IN_ORBIT at a JUMP_GATE waypoint
      │
GET /systems/{s}/waypoints/{w}/jump-gate
      │  → connections: [ "X1-OTHER-GATE1", "X1-FAR-GATE2", ... ]
      │
POST /my/ships/{s}/jump  { waypointSymbol: "X1-OTHER-GATE1" }
      │
      ├─ 1× ANTIMATTER auto-purchased from local market
      │   (market must stock it; credits decrease by market price)
      ├─ cooldown triggered (scale with reactor power output)
      │
      ▼
status → IN_ORBIT at destination jump gate   ← instant, no IN_TRANSIT
```

Jump gates form a network. A gate's `connections[]` lists only direct neighbors —
multi-hop routes must be planned manually. Not all systems are reachable by jump alone;
warp covers the gaps.

---

## Waypoints & Traits

### Waypoint Types

| Type | Primary Use |
|---|---|
| `PLANET` | Civilization — markets, shipyards, contracts |
| `GAS_GIANT` | Siphoning gases (LIQUID_HYDROGEN, HYDROCARBON, etc.) |
| `MOON` | Secondary markets/bases |
| `ORBITAL_STATION` | Trade hubs, faction outposts |
| `JUMP_GATE` | Inter-system instant travel |
| `ASTEROID_FIELD` | Primary mining location (dense ore deposits) |
| `ASTEROID` | Single asteroid; mineable |
| `ENGINEERED_ASTEROID` | Modified asteroid; mineable |
| `DEBRIS_FIELD` | Salvage mining |
| `ASTEROID_BASE` | Base on asteroid; may have market |
| `FUEL_STATION` | Refueling only |
| `NEBULA` | Exploration / scanning |
| `GRAVITY_WELL` / `ARTIFICIAL_GRAVITY_WELL` | Anomalies |

Waypoints have `orbitals[]` (child waypoints that orbit them) and an optional `orbits`
field (parent symbol). Moon symbols inherit their planet's prefix.

---

### Traits → Activities

Traits are what actually unlock actions at a waypoint — not the type.

| Trait | Unlocks |
|---|---|
| `MARKETPLACE` | Buy/sell cargo, refuel |
| `SHIPYARD` | Purchase ships, repair, scrap, install/remove mounts & modules |
| `MINERAL_DEPOSITS` | Extractable minerals present |
| `COMMON_METAL_DEPOSITS` | Iron, copper, aluminum ore |
| `PRECIOUS_METAL_DEPOSITS` | Gold, silver, platinum ore |
| `RARE_METAL_DEPOSITS` | Uranite, meritium ore |
| `METHANE_POOLS` | Methane siphoning (gas giants) |
| `ICE_CRYSTALS` | Ice water, ammonia ice extraction |
| `EXPLOSIVE_GASES` | Explosive gas deposits |
| `TRADING_HUB` | High-volume market; more stable prices |
| `UNDER_CONSTRUCTION` | Can supply construction materials |
| `UNCHARTED` | Actual traits hidden until charted or scanned |
| `STRIPPED` | Resources depleted (modifier, not trait) |

A waypoint can have multiple traits. A planet might have both `MARKETPLACE` and `SHIPYARD`.
Check `waypoint.traits[].symbol` — never assume by type alone.

---

### Charting Uncharted Waypoints

```
ship at an UNCHARTED waypoint (any nav status)
      │
traits are hidden — only UNCHARTED shows in traits[]
      │
POST /my/ships/{s}/chart
      │
      ├─ traits permanently revealed universe-wide (all agents see them)
      ├─ one-time credit reward deposited (scales with trait rarity)
      │
      ▼
returns: chart, waypoint (with real traits), transaction (reward), agent
```

Scanning (`MOUNT_SENSOR_ARRAY`) also reveals traits locally but does **not** permanently
chart the waypoint for other agents.

---

## Markets

### Price Visibility

```
GET /systems/{s}/waypoints/{w}/market
      │
      ├─ Always visible (no ship needed):
      │    exports[]    — goods this market produces and sells
      │    imports[]    — goods this market buys
      │    exchange[]   — goods that can be bought or sold here
      │
      └─ Only visible when a ship is present at the waypoint:
           tradeGoods[]   — live purchasePrice, sellPrice, supply, activity, tradeVolume
           transactions[] — recent buy/sell history
```

To get live prices you must navigate a ship to the market. This is intentional game design —
price discovery requires presence.

---

### Supply, Activity & Price Dynamics

**Supply level** affects prices and availability:

| Level | Meaning |
|---|---|
| `SCARCE` | Very low stock; highest prices to buy, lowest to sell |
| `LIMITED` | Below normal |
| `MODERATE` | Normal baseline |
| `HIGH` | Above normal |
| `ABUNDANT` | Oversupplied; cheapest to buy, best to sell |

**Activity level** indicates production/consumption strength:

| Level | Meaning |
|---|---|
| `WEAK` | Surplus (export) or lack of demand (import) |
| `GROWING` | Developing market |
| `STRONG` | Healthy, near max throughput |
| `RESTRICTED` | Bottleneck — upstream supply or demand missing |

**`tradeVolume`** is the maximum units per transaction AND a price volatility signal:
low `tradeVolume` = large price swings per trade; high `tradeVolume` = more stable prices.

---

### Buy / Sell Rules

| Action | Precondition |
|---|---|
| Buy from market | Ship `DOCKED` at `MARKETPLACE` waypoint |
| Sell to market | Ship `DOCKED` at `MARKETPLACE`; market must `import` or `exchange` the good |
| Max units per transaction | `tradeVolume` of the good |

Markets will not buy their own `exports` — you cannot sell iron ore to a market that
exports iron ore.

---

### Refueling

```
POST /my/ships/{s}/refuel
      │
      ├─ Option A (default): ship DOCKED at MARKETPLACE that sells FUEL
      │   body: { units?: number }   ← omit for full tank
      │   1 FUEL unit purchased = +100 ship fuel capacity filled
      │
      └─ Option B (fromCargo): refuel from FUEL already in cargo
           body: { fromCargo: true }
           no marketplace required
```

Fuel is always capped at the frame's `fuelCapacity`. Crew wages are also paid when docking
at a civilized (faction-controlled) waypoint — factor this into credit planning.

---

## Trade Goods

### Categories (highlights)

| Category | Examples |
|---|---|
| **Raw ores** (mined) | `IRON_ORE`, `COPPER_ORE`, `GOLD_ORE`, `PLATINUM_ORE`, `URANITE_ORE`, `MERITIUM_ORE` |
| **Raw minerals** (mined) | `QUARTZ_SAND`, `SILICON_CRYSTALS`, `PRECIOUS_STONES`, `AMMONIA_ICE`, `ICE_WATER`, `DIAMONDS` |
| **Gases** (siphoned) | `LIQUID_HYDROGEN`, `LIQUID_NITROGEN`, `HYDROCARBON`, `ANTIMATTER`, `EXOTIC_MATTER` |
| **Processed metals** (refined) | `IRON`, `COPPER`, `SILVER`, `GOLD`, `PLATINUM`, `ALUMINUM`, `URANITE`, `MERITIUM` |
| **Industrial goods** | `FUEL`, `FAB_MATS`, `MACHINERY`, `ELECTRONICS`, `SHIP_PLATING`, `SHIP_PARTS`, `EXPLOSIVES` |
| **Consumer goods** | `FOOD`, `CLOTHING`, `MEDICINE`, `DRUGS`, `JEWELRY`, `FABRICS`, `FERTILIZERS` |
| **Advanced tech** | `ADVANCED_CIRCUITRY`, `MICROPROCESSORS`, `NANOBOTS`, `QUANTUM_DRIVES`, `AI_MAINFRAMES` |
| **Ship components** (tradeable) | `FRAME_MINER`, `MOUNT_MINING_LASER_I`, `MODULE_CARGO_HOLD_I`, etc. — all ship parts |

### Raw → Processed chain

Mining produces raw ores. Selling raw ore is profitable but selling processed metal is
more so. On-ship refining converts at a fixed **100 raw → 10 processed** ratio (10% yield)
using an `MODULE_ORE_REFINERY_I` or `MODULE_MICRO_REFINERY_I` module.

```
IRON_ORE (×100) ──[refine]──► IRON (×10)
COPPER_ORE       ──────────►  COPPER
GOLD_ORE         ──────────►  GOLD
PLATINUM_ORE     ──────────►  PLATINUM
URANITE_ORE      ──────────►  URANITE
MERITIUM_ORE     ──────────►  MERITIUM
HYDROCARBON      ──────────►  FUEL
```

`GET /market/supply-chain` returns an `exportToImportMap` that shows which raw exports feed
which processed imports — useful for planning trade routes between systems.

---

## Contracts

### Contract Types

| Type | Task |
|---|---|
| `PROCUREMENT` | Buy goods from anywhere; deliver to destination |
| `TRANSPORT` | Pick up goods at a source; deliver to destination |
| `SHUTTLE` | Transport passengers or crew |

### Lifecycle

```
                                            ┌──────────────────────────┐
                                            │   partial delivery ok    │
                                            │   (unitsFulfilled++)     │
                                            ▼                          │
[negotiate] ──► OFFERED ──► [accept] ──► ACCEPTED ──► [deliver] ──────┘
                  │                        │                           │
           deadlineToAccept           onAccepted credits          all terms met?
           must not pass              deposited immediately             │
                                                                       YES
                                                                        │
                                                                   [fulfill]
                                                                        │
                                                                   FULFILLED
                                                                  onFulfilled credits
                                                                  deposited
```

**Rules:**
- Max **1 active or offered contract** at a time — negotiate is blocked if you already have one
- `deadlineToAccept` must not have passed before accepting
- `terms.deadline` is the fulfillment deadline — missing it doesn't auto-fail but may have
  reputation consequences
- Deliver (`POST .../deliver`) requires ship `DOCKED` at `destinationSymbol` with goods in cargo
- Multiple partial deliveries are supported — cargo is removed incrementally
- Fulfill only succeeds once all `unitsFulfilled >= unitsRequired` for every delivery term

### Negotiate a New Contract

```
ship at a waypoint controlled by a faction (waypoint.faction.symbol set)
      │
agent has 0 active or offered contracts
      │
POST /my/ships/{s}/negotiate/contract
      │
      ▼
new OFFERED contract added — must still explicitly accept it
```

---

## Mining & Extraction

### Equipment Required

| Activity | Required Mount | Required Module | Target Waypoint |
|---|---|---|---|
| Mine ores | `MOUNT_MINING_LASER_I/II/III` | — | Asteroid, Asteroid Field, Debris Field |
| Siphon gases | `MOUNT_GAS_SIPHON_I/II/III` | `MODULE_GAS_PROCESSOR_I` | Gas Giant |
| Survey | `MOUNT_SURVEYOR_I/II/III` | — | Any extractable |
| Refine on-ship | — | `MODULE_ORE_REFINERY_I` or `MODULE_MICRO_REFINERY_I` | (in-flight) |

### Extraction Loop

```
navigate to asteroid / asteroid field
      │
status → IN_ORBIT  (required for all extraction actions)
      │
      ├── [optional] POST survey
      │         │
      │         ├─ requires MOUNT_SURVEYOR
      │         ├─ returns Survey[] { signature, deposits[], size, expiration }
      │         ├─ deposits[] with duplicates = higher probability for that type
      │         ├─ size: SMALL / MODERATE / LARGE (extractions before exhausted)
      │         ├─ triggers cooldown
      │         └─ survey can be shared/reused by multiple ships simultaneously
      │
      │                        ┌────────────────────────────────────────────────┐
      ▼                        │                                                │
POST extract                   │  wait for cooldown.remainingSeconds            │
  OR                           │  GET cooldown → 204 means ready                │
POST extract/survey { survey } ◄┘                                               │
      │                                                                         │
      ├─ yield: { symbol: TradeSymbol, units: int } added to cargo               │
      ├─ ShipConditionEvent[] may degrade frame/reactor/engine condition         │
      ├─ triggers cooldown                                                       │
      │                                                                         │
      ├── cargo full? ─── NO ──────────────────────────────────────────────────►┘
      │
     YES
      │
      ├── [optional] POST refine  (requires ORE_REFINERY module)
      │         │
      │         ├─ 100 raw ore → 10 processed metal (10% yield)
      │         ├─ triggers cooldown
      │         └─ returns produced[], consumed[]
      │
      ▼
navigate to MARKETPLACE waypoint
      │
POST dock
      │
POST sell  (repeat per cargo type)
      │
credits increase — repeat loop
```

### Gas Siphoning (variant)

Same loop as above but at a **Gas Giant** waypoint. Replace extract with:

```
POST /my/ships/{s}/siphon
      │
      ├─ requires MOUNT_GAS_SIPHON + MODULE_GAS_PROCESSOR
      ├─ yields: LIQUID_HYDROGEN, LIQUID_NITROGEN, HYDROCARBON, etc.
      └─ triggers cooldown; ShipConditionEvent[] possible
```

No survey mechanic for siphoning — yield type is determined by the gas giant's composition.

### Deposit Types (mining laser targets)

`QUARTZ_SAND` · `SILICON_CRYSTALS` · `PRECIOUS_STONES` · `ICE_WATER` · `AMMONIA_ICE` ·
`IRON_ORE` · `COPPER_ORE` · `SILVER_ORE` · `ALUMINUM_ORE` · `GOLD_ORE` · `PLATINUM_ORE` ·
`DIAMONDS` · `URANITE_ORE` · `MERITIUM_ORE`

Survey `deposits[]` lists which of these are present. Duplicates in the list raise the
probability of extracting that type. Submit the full Survey object unmodified — the
signature is cryptographically validated and any modification fails the request.

---

## Ship Components & Condition

### Three Components

Every ship has three degradable components: **Frame**, **Reactor**, **Engine**.
Each has two independent metrics:

| Metric | Range | Repairable? | Effect |
|---|---|---|---|
| `condition` | 0.0 – 1.0 | **Yes** — repair at Shipyard | Performance degrades as condition falls |
| `integrity` | 0.0 – 1.0 | **No** — permanent wear | Determines maximum achievable performance |
| `quality` | integer | N/A | Affects parts needed to repair and parts recovered on scrap |

> A fully repaired ship (`condition = 1.0`) with low `integrity` still performs worse than
> a new ship. Integrity is permanent wear that accumulates over the ship's lifetime.

### Condition Events

Actions return `ShipConditionEvent[]` in their response when wear occurs. Each event targets
one component (`FRAME`, `REACTOR`, or `ENGINE`) and decrements its condition.

Common event triggers and their sources:

| Event | Typical Source |
|---|---|
| `HULL_MICROMETEORITE_STRIKES` | Navigation through asteroid regions |
| `VIBRATION_DAMAGE_FROM_DRILLING` | Mining/extraction |
| `ENERGY_SPIKE_FROM_MINERAL` | Extracting certain ore types |
| `CORROSIVE_MINERAL_CONTAMINATION` | Extracting corrosive materials |
| `ATMOSPHERIC_ENTRY_HEAT` | Entering atmosphere |
| `REACTOR_OVERLOAD` | High power draw (jumps, heavy extraction) |
| `STRUCTURAL_STRESS_FRACTURES` | Navigation in unstable regions |
| `ELECTROMAGNETIC_FIELD_INTERFERENCE` | Scanning near anomalies |

### Repair / Scrap Flow

```
ship condition degraded (check ship.frame/reactor/engine.condition < 1.0)
      │
navigate to SHIPYARD waypoint → POST dock
      │
GET /my/ships/{s}/repair   ← preview repair cost (no charge)
      │
POST /my/ships/{s}/repair
      │
      ├─ condition restored to 1.0 for all components
      ├─ integrity unchanged (permanent)
      └─ credits decrease by repair cost

─── OR ───

POST /my/ships/{s}/scrap
      │
      ├─ GET scrap first to preview credit return
      ├─ ship permanently removed from fleet
      └─ credits increase (higher quality ships return more)
```

---

## Shipyard & Ship Outfitting

### Buying a Ship

```
GET /systems/{s}/waypoints/{w}/shipyard
      │
      ├─ No ship present: sees shipTypes[] only (available types, no prices)
      └─ Own ship present: sees ships[] with purchasePrice, full specs, transactions[]
            │
            ├─ supply level affects availability and price
            └─ activity level indicates demand/production

POST /my/ships  { shipType, waypointSymbol }
      │
      ├─ a ship you own must be at that waypoint
      ├─ credits decrease by purchasePrice
      └─ new Ship added to fleet with unique symbol (e.g. BADGER-3C)
```

### Ship Type Highlights

| Type | Role | Notes |
|---|---|---|
| `SHIP_PROBE` | Satellite / scout | Cheap; no combat; good for mapping/charting |
| `SHIP_MINING_DRONE` | Excavator | Compact miner; limited cargo |
| `SHIP_SIPHON_DRONE` | Harvester | Targets gas giants |
| `SHIP_COMMAND_FRIGATE` | Command | Starting ship; well-rounded; highest module slots |
| `SHIP_LIGHT_HAULER` | Transport | Good cargo capacity; fast |
| `SHIP_HEAVY_FREIGHTER` | Hauler | Large cargo; slow |
| `SHIP_BULK_FREIGHTER` | Hauler | Largest cargo; very slow |
| `SHIP_ORE_HOUND` | Excavator | Mining-optimized; has refinery module |
| `SHIP_REFINING_FREIGHTER` | Refinery + Haul | Carries ore refinery; trades cargo for processing |
| `SHIP_SURVEYOR` | Surveyor | Surveyor mounts; supports mining fleets |
| `SHIP_EXPLORER` | Explorer | Warp drive; long-range scouting |
| `SHIP_INTERCEPTOR` | Interceptor | Fast; light cargo |
| `SHIP_LIGHT_SHUTTLE` | Transport | Passenger/crew ferry |

### Installing & Removing Mounts

```
ship DOCKED at SHIPYARD waypoint
      │
mount must be in ship's cargo (bought from market or removed from another ship)
      │
POST /my/ships/{s}/mounts/install  { symbol: "MOUNT_MINING_LASER_II" }
      │
      ├─ flat fee charged (shipyard.modificationsFee per mount)
      ├─ mount removed from cargo
      └─ mount added to ship.mounts[]

POST /my/ships/{s}/mounts/remove   { symbol: "MOUNT_MINING_LASER_II" }
      │
      ├─ flat fee charged
      └─ mount returned to cargo
```

### Installing & Removing Modules

Same flow as mounts but uses `moduleSlots` instead of `mountingPoints`.
Fee is charged per slot the module occupies (multi-slot modules cost more).

**Module highlights:**

| Module | Effect |
|---|---|
| `MODULE_CARGO_HOLD_I/II/III` | +cargo capacity (I=small, III=large) |
| `MODULE_JUMP_DRIVE_I/II/III` | Enables jump travel (range scales with tier) |
| `MODULE_WARP_DRIVE_I/II/III` | Enables warp travel (range scales with tier) |
| `MODULE_ORE_REFINERY_I` | On-ship ore refining (100:10 ratio) |
| `MODULE_GAS_PROCESSOR_I` | Required for gas siphoning |
| `MODULE_MICRO_REFINERY_I` | Smaller refinery; fewer slots |
| `MODULE_SHIELD_GENERATOR_I/II` | Defensive shields |
| `MODULE_SENSOR_ARRAY_I` | Enables scan operations |

---

## Factions

Factions exist in the game data but are **not yet mechanically active** in v2.3.0. Their
traits, reputation, and diplomacy systems are stubbed. What does work:

- Factions control systems and waypoints (`waypoint.faction.symbol`)
- Your starting faction determines your HQ waypoint
- Contracts are issued by factions
- `GET /my/factions` returns a reputation score per faction (currently cosmetic)

The 19 faction symbols: `COSMIC` `VOID` `GALACTIC` `QUANTUM` `DOMINION` `ASTRO` `CORSAIRS`
`OBSIDIAN` `AEGIS` `UNITED` `SOLITARY` `COBALT` `OMEGA` `ECHO` `LORDS` `CULT` `ANCIENTS`
`SHADOW` `ETHEREAL`

**Start with COSMIC** unless you have a specific reason not to.

---

## Systems & Universe

### System Types

| Type | Notes |
|---|---|
| `NEUTRON_STAR` | Dense; often resource-rich waypoints |
| `RED_STAR` / `ORANGE_STAR` / `BLUE_STAR` | Standard star types |
| `YOUNG_STAR` | Active; higher volatility modifiers |
| `WHITE_DWARF` | Older system; often established markets |
| `BLACK_HOLE` | Gravitational anomalies; travel penalties |
| `HYPERGIANT` | Large system; many waypoints |
| `NEBULA` | Visibility effects; scanning utility |
| `UNSTABLE` | Random modifiers; high risk |

System `x`/`y` are absolute sector coordinates. Waypoint `x`/`y` are relative positions
**within** the system (not sector coords). Distance for travel time uses waypoint coords.

### Jump Gate Network

Each `JUMP_GATE` waypoint has a `connections[]` array of other gate symbols it links to.
The network is not fully connected — some systems require warp travel to reach from the
nearest gate. Probe a system's jump gate with `GET .../jump-gate` to see its neighbors.

### Scanning (requires `MOUNT_SENSOR_ARRAY`)

| Scan Type | Endpoint | Result | Cooldown |
|---|---|---|---|
| Systems | `POST .../scan/systems` | Nearby systems + distance from ship | Yes |
| Waypoints | `POST .../scan/waypoints` | Full waypoint traits (bypasses UNCHARTED locally) | Yes |
| Ships | `POST .../scan/ships` | Nearby ships: symbol, nav, frame, mounts | Yes |

Waypoint scanning does **not** permanently chart waypoints — use `POST .../chart` for that.

---

## Status Gate Reference

Master cheat-sheet: what nav status and waypoint trait each action requires.

| Action | Required Nav Status | Required Waypoint Trait |
|---|---|---|
| Navigate (intra-system) | `IN_ORBIT` | — |
| Warp (inter-system) | `IN_ORBIT` | — (needs WARP_DRIVE module) |
| Jump (jump gate) | `IN_ORBIT` | Waypoint type `JUMP_GATE` |
| Extract resources | `IN_ORBIT` | Extractable type (ASTEROID, ASTEROID_FIELD, etc.) |
| Siphon gases | `IN_ORBIT` | Waypoint type `GAS_GIANT` |
| Survey | `IN_ORBIT` | Extractable type |
| Scan systems / waypoints / ships | `IN_ORBIT` | — (needs SENSOR_ARRAY mount) |
| Chart waypoint | `IN_ORBIT` or `DOCKED` | — |
| Buy cargo | `DOCKED` | `MARKETPLACE` |
| Sell cargo | `DOCKED` | `MARKETPLACE` (good must be import or exchange) |
| Refuel (from market) | `DOCKED` | `MARKETPLACE` (market sells FUEL) |
| Refuel (from cargo) | `DOCKED` | — |
| Repair ship | `DOCKED` | `SHIPYARD` |
| Scrap ship | `DOCKED` | `SHIPYARD` |
| Purchase ship | `DOCKED` (any owned ship present) | `SHIPYARD` |
| Install / remove mount | `DOCKED` | `SHIPYARD` |
| Install / remove module | `DOCKED` | `SHIPYARD` |
| Deliver contract cargo | `DOCKED` | Must be at contract's `destinationSymbol` |
| Negotiate contract | `DOCKED` or `IN_ORBIT` | Waypoint controlled by a faction |
| Accept / fulfill contract | Any | — |
| Transfer cargo between ships | Same status (both docked or both orbiting) | Same waypoint |
| Supply construction site | `DOCKED` (implied) | `UNDER_CONSTRUCTION` |
