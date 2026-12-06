"""Helpers shared by the detection tests."""

import shapely
from shapely.geometry import Polygon


def overlapping_pairs(polygons: list[Polygon], others: list[Polygon] | None = None) -> list[tuple[int, int, float]]:
    """Pairs sharing more than 0.5% of the smaller shape (spec 0007's overlap check)."""
    targets = polygons if others is None else others
    tree = shapely.STRtree(targets)
    found = []
    for a, polygon in enumerate(polygons):
        for b in tree.query(polygon, predicate="intersects").tolist():
            if others is None and b <= a:
                continue
            shared = polygon.intersection(targets[b]).area
            if shared > 0.005 * min(polygon.area, targets[b].area):
                found.append((a, b, shared))
    return found
