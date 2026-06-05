# Ship Action Conditions Reference

Derived from `space-traders-oas.json` (SpaceTraders v2.3.0). Use this as the source of truth when building ship action UI.

## Nav status

| Status | Meaning |
|---|---|
| `DOCKED` | Ship is landed at the waypoint. Can access market, shipyard, etc. Cannot navigate or extract. |
| `IN_ORBIT` | Ship is above the waypoint. Can navigate, extract, scan. Cannot access market or shipyard. |
| `IN_TRANSIT` | Ship is traveling. Almost all actions locked until arrival. |

---

## Action conditions

### Always available (not IN_TRANSIT)

| Action | Endpoint | Condition |
|---|---|---|
| Change Flight Mode | `PATCH /my/ships/{s}/nav` | `status !== IN_TRANSIT`. Changes speed/fuel tradeoff. |

Flight modes: `DRIFT` (no fuel), `STEALTH` (low detection), `CRUISE` (balanced), `BURN` (fast, double fuel).

---

### DOCKED → IN_ORBIT

| Action | Endpoint | Condition |
|---|---|---|
| Orbit | `POST /my/ships/{s}/orbit` | `status === DOCKED`. Idempotent. |

---

### IN_ORBIT → DOCKED

| Action | Endpoint | Condition |
|---|---|---|
| Dock | `POST /my/ships/{s}/dock` | `status === IN_ORBIT`. Idempotent. |

---

### IN_ORBIT — navigation

| Action | Endpoint | Condition |
|---|---|---|
| Navigate | `POST /my/ships/{s}/navigate` | `status === IN_ORBIT`. Target must be in the same system. Consumes fuel based on distance and flight mode. |
| Warp | `POST /my/ships/{s}/warp` | `status === IN_ORBIT` + ship has `MODULE_WARP_DRIVE_*` module. Target can be in another system. |
| Jump | `POST /my/ships/{s}/jump` | `status === IN_ORBIT` + `waypoint.type === JUMP_GATE`. Instantaneous. Consumes one unit of antimatter from local market. Target must be a connected gate. |

---

### IN_ORBIT — resource extraction (all place ship on cooldown)

| Action | Endpoint | Waypoint type | Ship hardware |
|---|---|---|---|
| Extract | `POST /my/ships/{s}/extract` | `ASTEROID`, `ASTEROID_FIELD`, `ENGINEERED_ASTEROID`, `DEBRIS_FIELD` | `MOUNT_MINING_LASER_*` mount |
| Extract with Survey | `POST /my/ships/{s}/extract/survey` | Same as extract | Same as extract; survey object required in body |
| Siphon | `POST /my/ships/{s}/siphon` | `GAS_GIANT` | `MOUNT_GAS_SIPHON_*` mount + `MODULE_GAS_PROCESSOR_I` module |
| Survey | `POST /my/ships/{s}/survey` | Same as extract | `MOUNT_SURVEYOR_*` mount |

**Extract / Siphon response:** `{ extraction/siphon: { shipSymbol, yield: { symbol, units } }, cooldown, cargo, events }`  
**Survey response:** `{ surveys: Survey[], cooldown }` — `Survey.size`: `SMALL | MODERATE | LARGE`; `Survey.deposits: { symbol }[]`; `Survey.expiration`: ISO datetime

**Cooldown schema:** `{ shipSymbol, totalSeconds, remainingSeconds, expiration? }` — `expiration` is optional; use `remainingSeconds` as source of truth.

---

### IN_ORBIT — scanning (places ship on cooldown)

| Action | Endpoint | Ship hardware |
|---|---|---|
| Scan Systems | `POST /my/ships/{s}/scan/systems` | `MOUNT_SENSOR_ARRAY_*` mount |
| Scan Waypoints | `POST /my/ships/{s}/scan/waypoints` | `MOUNT_SENSOR_ARRAY_*` mount |
| Scan Ships | `POST /my/ships/{s}/scan/ships` | `MOUNT_SENSOR_ARRAY_*` mount |

---

### DOCKED — marketplace (waypoint must have `MARKETPLACE` trait)

| Action | Endpoint | Additional condition |
|---|---|---|
| Refuel | `POST /my/ships/{s}/refuel` | `MARKETPLACE` trait + market must sell `FUEL` (trait check is sufficient as proxy) + `fuel.current < fuel.capacity`. Optional body: `{ units?, fromCargo? }`. |
| Purchase Cargo | `POST /my/ships/{s}/purchase` | `MARKETPLACE` trait + market must list the good + `cargo.units < cargo.capacity` |
| Sell Cargo | `POST /my/ships/{s}/sell` | `MARKETPLACE` trait + market must accept the good + `cargo.units > 0` |

**Market data visibility:** `market.tradeGoods` and `market.transactions` are only populated when a ship is present at the waypoint. `market.exports/imports/exchange` are always returned.

---

### DOCKED — shipyard (waypoint must have `SHIPYARD` trait)

| Action | Endpoint | Additional condition |
|---|---|---|
| Repair Ship | `POST /my/ships/{s}/repair` | `SHIPYARD` trait + any component `condition < 1` |
| Scrap Ship | `POST /my/ships/{s}/scrap` | `SHIPYARD` trait |
| Purchase Ship | `POST /my/ships` | Any ship in your fleet at a `SHIPYARD` waypoint |
| Install Mount | `POST /my/ships/{s}/mounts/install` | `SHIPYARD` trait + mount in cargo hold |
| Remove Mount | `POST /my/ships/{s}/mounts/remove` | `SHIPYARD` trait + mount installed on ship |
| Install Module | `POST /my/ships/{s}/modules/install` | Module in cargo hold |
| Remove Module | `POST /my/ships/{s}/modules/remove` | Module installed on ship |

---

### Location-aware (any nav status, not IN_TRANSIT for most)

| Action | Endpoint | Condition |
|---|---|---|
| Negotiate Contract | `POST /my/ships/{s}/negotiate/contract` | `waypoint.faction` present (faction at current waypoint) + agent has < 1 offered/active contract |
| Deliver Contract | `POST /my/contracts/{id}/deliver` | `ship.nav.waypointSymbol === contract.terms.deliver[i].destinationSymbol` + required cargo present |
| Supply Construction | `POST /systems/{sys}/waypoints/{wp}/construction/supply` | `waypoint.isUnderConstruction === true` + required cargo present |
| Jettison Cargo | `POST /my/ships/{s}/jettison` | `cargo.units > 0` — available at any status |
| Transfer Cargo | `POST /my/ships/{s}/transfer` | Receiving ship at same waypoint in same nav status + receiving ship has capacity |
| Refine | `POST /my/ships/{s}/refine` | `MODULE_ORE_REFINERY_I`, `MODULE_MICRO_REFINERY_I`, or `MODULE_FUEL_REFINERY_I` installed + refineable cargo present. 100 raw → 10 processed. |

---

## Waypoint types reference

| Type | Extract | Siphon | Jump gate | Notes |
|---|---|---|---|---|
| `ASTEROID` | ✓ | — | — | |
| `ASTEROID_FIELD` | ✓ | — | — | |
| `ENGINEERED_ASTEROID` | ✓ | — | — | |
| `DEBRIS_FIELD` | ✓ | — | — | |
| `GAS_GIANT` | — | ✓ | — | |
| `JUMP_GATE` | — | — | ✓ | |
| `PLANET`, `MOON`, `ORBITAL_STATION`, `ASTEROID_BASE`, `FUEL_STATION` | — | — | — | Dock for market/shipyard access |

---

## Waypoint traits reference (actionable subset)

| Trait | Enables |
|---|---|
| `MARKETPLACE` | Refuel, buy/sell cargo |
| `SHIPYARD` | Repair, scrap, purchase ships, install/remove mounts |
| `UNCHARTED` | Waypoint details unknown until surveyed/scanned |
| `UNDER_CONSTRUCTION` | Supply construction site |

---

## Mount / module hardware reference

| Symbol | Type | Enables |
|---|---|---|
| `MOUNT_MINING_LASER_I/II/III` | Mount | Extract |
| `MOUNT_GAS_SIPHON_I/II/III` | Mount | Siphon |
| `MOUNT_SURVEYOR_I/II/III` | Mount | Survey |
| `MOUNT_SENSOR_ARRAY_I/II/III` | Mount | Scan |
| `MODULE_GAS_PROCESSOR_I` | Module | Required for siphon (alongside gas siphon mount) |
| `MODULE_ORE_REFINERY_I` | Module | Refine ore |
| `MODULE_MICRO_REFINERY_I` | Module | Refine (small capacity) |
| `MODULE_FUEL_REFINERY_I` | Module | Refine fuel |
| `MODULE_WARP_DRIVE_I/II/III` | Module | Warp to other systems |
| `MODULE_JUMP_DRIVE_I/II/III` | Module | (historical — jump is now waypoint-based via JUMP_GATE) |

---

## Data availability in ShipDetail

`ShipDetail` fetches:
- `ship` — always (contains `nav.status`, `nav.waypointSymbol`, `mounts`, `modules`, `cooldown`, `fuel`, `cargo`, frame/reactor/engine condition)
- `waypoints` — when `status !== IN_TRANSIT` (SQLite-backed, cheap after first orbit). Current waypoint found via `waypoints.find(w => w.symbol === ship.nav.waypointSymbol)`.

The current waypoint provides: `type` (for extract/siphon/jump), `traits` (for MARKETPLACE/SHIPYARD), `faction` (for negotiate contract), `isUnderConstruction` (for supply).

Market trade goods and transaction history are only returned by `GET /systems/{s}/waypoints/{wp}/market` when a ship is present — a separate fetch not currently performed in ShipDetail.

---

## Implementation files

- `lib/ship-capabilities.ts` — pure functions checking conditions from `Ship` + `Waypoint`
- `lib/actions/ships.ts` — server actions: orbit, dock, navigate, patchNav, refuel, extract, siphon, survey
- `components/ships/NavControls.tsx` — client component; imports capability helpers; drives action buttons
- `components/ships/ShipDetail.tsx` — async server component; fetches ship + waypoints; passes `currentWaypoint` to NavControls
