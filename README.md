# LAR - MindMap

A system-agnostic **Foundry VTT (v12–v14)** module for interactive campaign mind maps, NPC/faction relationship boards, reputation tracking, and personal player maps — built by **Lovebringer's Animated Realms**.

* **LAR Ecosystem Hub (Optional):** [LAR Hub](https://github.com/Lovebringer-F/Lar-hub)
* **Support & 4K Animated Battlemaps:** [Patreon — Lovebringer's Animated Realms](https://www.patreon.com/larbattlemaps)

---

## Features

* **Interactive Node-Link Boards:** Create card nodes, text nodes, lockable groups/fields, and cross-map portal links with curved, straight, or orthogonal connections.
* **Foundry Document Linking:** Drag and drop Actors, Journals, Items, or Scenes directly onto the canvas; right-click any linked card to open its sheet.
* **Reputation Sidebar:** Track party and individual character standing across factions and NPCs with custom folders, colors, auto-calculated averages, and optional reputation badges directly on nodes.
* **Shared & Personal Maps:** Maintain GM-controlled shared maps (with visibility toggles and optional GM approval for player edits) alongside private personal player maps.
* **Real-Time Collaboration:** Live socket sync across connected players, multi-select (`Ctrl + Click` / box select), search, saved default camera views, and customizable themes & fonts.
* **Optional Mobile Integration:** Works seamlessly with **[LAR - Daggerheart IRL](https://github.com/Lovebringer-F/lar-daggerheart-irl)** and **[LAR Hub](https://github.com/Lovebringer-F/Lar-hub)** for viewing/editing boards on phones and tabletop TVs.
* **Bilingual UI:** Full English and Russian localization.

---

## Installation

1. Open Foundry VTT → **Add-on Modules → Install Module**.
2. Paste the Manifest URL into the **Manifest URL** field at the bottom:
   ```text
   https://github.com/Lovebringer-F/simple-mindmap/releases/latest/download/module.json
   ```
3. Click **Install**, then enable **LAR - MindMap** in your world's **Manage Modules** menu.

> **Package ID Note:** This module keeps its legacy package ID (`simple-mindmap`) so existing worlds retain all saved maps, reputation data, and integrations without migration.

---

## Controls Quick Reference

* **Right-drag:** Pan canvas
* **Scroll wheel:** Zoom in / out
* **Drag node:** Move element
* **Edge port or `Shift + Drag`:** Create connection
* **Double-click:** Edit card, text, group, or link
* **Right-click node:** Open linked Foundry document
* **`Ctrl + Click` / Drag box:** Multi-select
* **`Delete`:** Remove selected elements

---

## Privacy & Local Data

All boards, notes, and reputation entries are stored strictly inside your own Foundry VTT world data. This module has zero external servers, telemetry, or tracking.

---

## Transparency: AI-Assisted Development

This module is designed, tested, and maintained by a solo creator (**Lovebringer's Animated Realms**) and was built with **significant AI assistance** for writing, structuring, and refactoring the code.

Everything in this repository is open for inspection — bug reports, suggestions, and pull requests are always welcome.

---

## Support & Feedback

* **Patreon (4K Animated Battlemaps & Module Support):** [https://www.patreon.com/larbattlemaps](https://www.patreon.com/larbattlemaps)
* **Bug Reports & Feature Requests:** [GitHub Issues](https://github.com/Lovebringer-F/simple-mindmap/issues)