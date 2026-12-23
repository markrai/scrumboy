# Scrumboy Design Decisions

This document records intentional product, UX and architectural decisions, including their rationale and accepted trade-offs, to preserve design intent during future development.

## DEC-001: Activity-based Omni tag ordering

**Date:** 2026-12-23  
**Status:** Accepted  
**Category:** UX

On member boards, unselected Omni tag pills in Browse mode (empty search) are ordered by:

1. Most recent activity across associated, non-archived stories, descending.
2. Number of associated active stories, descending.
3. Tag name, alphabetically, with a deterministic tie-break.

Moving a story between lanes updates its activity timestamp and may consequently reorder its associated tag pills. This behavior is intentional.

**Rationale:** The Omni tag rail should reflect the evolving activity of the board, bringing recently relevant categories into immediate reach.

**Accepted trade-off:** Tag positions are not static. Reduced spatial predictability is an acceptable consequence of activity-based relevance.

Applied tag selection order and typed-search relevance ranking remain unchanged. This decision applies to member-board Browse mode; public read-only boards retain their existing count-then-name ordering.

**Implementation references:** [Member Browse comparator](../internal/httpapi/web/modules/views/board-filters.ts), [active tag projection](../internal/store/tags.go), [story move timestamp](../internal/store/todos.go).
